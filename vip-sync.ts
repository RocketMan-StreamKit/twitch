import { TwitchApi } from './api';
import {
  resolveAddonChatSender,
  sendChatMessageWithCredentials,
} from './chat-sender';
import { getMissingScopes, registerScopeRequest } from './scopes';
import {
  getSettings,
  reloadSettings,
  type TwitchAddonSettings,
} from './settings';

/** OAuth scope required to read, grant and revoke VIP status. */
export const VIP_SCOPE = 'channel:manage:vips';

/** How often the scheduler checks whether a sync is due. */
const SCHEDULER_TICK_MS = 60 * 1000;

/** Delay before persisting tenure changes (batches bursts of sub events). */
const SAVE_DEBOUNCE_MS = 2000;

/** Helix drops chat messages longer than this. */
const CHAT_MESSAGE_MAX_LENGTH = 500;

/** Minimum pause between two replies to the info command (anti-spam). */
const COMMAND_COOLDOWN_MS = 15 * 1000;

/** Default info-command replies used when the setting is empty. */
const DEFAULT_COMMAND_REPLY = {
  en: 'Get VIP for free by keeping a paid subscription for {months}+ months. VIP is checked every {interval} min; currently {users} users have it.',
  ru: 'VIP выдаётся автоматически при платной подписке от {months} мес. Проверка раз в {interval} мин; сейчас VIP у {users} зрителей.',
  uk: 'VIP видається автоматично при платній підписці від {months} міс. Перевірка раз на {interval} хв; зараз VIP у {users} глядачів.',
} as const;

/** Tenure learned from EventSub, keyed by lowercase login. */
type TenureCache = Record<string, { months: number; updatedAt: string }>;

/** First time a paid subscriber was seen in the subscribers list, keyed by lowercase login. */
type PaidLedger = Record<string, { firstSeen: string }>;

/** Persisted VIP sync state inside addon private storage. */
type VipSyncStorage = {
  /** Highest `cumulative_months` seen per login. */
  tenure?: TenureCache;
  /** First observation of a paid subscription per login. */
  ledger?: PaidLedger;
  /** Unix ms of the last finished sync. */
  lastRunAt?: number;
  /** Users that should be VIP according to the rules at the last finished sync. */
  desiredCount?: number;
};

type StorageRoot = { vipSync?: VipSyncStorage };

/** Outcome of one VIP sync run. */
export type VipSyncResult = {
  /** Logins (or ids) granted VIP. */
  added: string[];
  /** Logins (or ids) whose VIP was revoked. */
  removed: string[];
  /** Human-readable problems (unknown users, API errors). */
  errors: string[];
  /** Number of users that should be VIP according to the rules. */
  desiredCount: number;
  /** True when the run was skipped or interrupted before finishing. */
  skipped?: string;
};

let tenureCache: TenureCache | null = null;
let ledger: PaidLedger | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let running = false;
let stopRequested = false;
let scopeRequested = false;
let activeBroadcasterId: string | null = null;
let lastCommandAt = 0;
/** Credited paid months per user id from the current/last run (for chat templates). */
let creditedMonths = new Map<string, number>();

/**
 * Reads the persisted VIP sync state, filling the in-memory caches on first use.
 * @example
 * const { tenure } = loadState(); // { alice: { months: 5, updatedAt: '…' } }
 */
const loadState = (): { tenure: TenureCache; ledger: PaidLedger } => {
  if (!tenureCache || !ledger) {
    const stored = storage.Read<StorageRoot>()?.vipSync;
    tenureCache = { ...(stored?.tenure ?? {}) };
    ledger = { ...(stored?.ledger ?? {}) };
  }
  return { tenure: tenureCache, ledger };
};

/**
 * Writes the in-memory caches (and the optional last-run time) into private storage.
 * @param lastRunAt Unix ms of a finished sync, when it should be recorded.
 * @param desiredCount Users that should be VIP at that sync, when known.
 * @example
 * persistState(Date.now(), 12);
 */
const persistState = (lastRunAt?: number, desiredCount?: number): void => {
  const { tenure, ledger: paid } = loadState();
  const root = storage.Read<StorageRoot>() ?? {};
  storage.Write<StorageRoot>({
    ...root,
    vipSync: {
      tenure,
      ledger: paid,
      lastRunAt: lastRunAt ?? root.vipSync?.lastRunAt,
      desiredCount: desiredCount ?? root.vipSync?.desiredCount,
    },
  });
};

/**
 * Remembers the highest subscription length reported for a user by EventSub.
 * Always records, even when VIP sync is disabled, so tenure is known once it is enabled.
 * @param login Twitch login of the subscriber.
 * @param months `cumulative_months` from the event.
 * @example
 * recordSubscriptionTenure('Alice', 7);
 */
export const recordSubscriptionTenure = (
  login: string | undefined,
  months: number
): void => {
  const key = login?.trim().toLowerCase();
  const value = Math.max(0, Math.floor(Number(months) || 0));
  if (!key || value <= 0) {
    return;
  }

  const { tenure } = loadState();
  if ((tenure[key]?.months ?? 0) >= value) {
    return;
  }
  tenure[key] = { months: value, updatedAt: new Date().toISOString() };

  if (saveTimer) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistState();
  }, SAVE_DEBOUNCE_MS);
};

/**
 * Counts whole calendar months between two dates.
 * @param start Start date.
 * @param end End date (defaults to now).
 * @example
 * monthsSince(new Date('2026-01-15'), new Date('2026-04-14')); // 2
 */
const monthsSince = (start: Date, end: Date = new Date()): number => {
  if (end < start) {
    return 0;
  }
  let total =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) {
    total -= 1;
  }
  return Math.max(0, total);
};

/**
 * Splits a manual list into lowercase tokens (logins or numeric ids).
 * @param text Raw text separated by new lines, commas, semicolons or spaces.
 * @example
 * parseManualList('@Alice, 12345\nbob'); // ['alice', '12345', 'bob']
 */
export const parseManualList = (text: string): string[] => {
  const tokens = text
    .split(/[\s,;]+/)
    .map(token => token.trim().replace(/^@/, '').toLowerCase())
    .filter(Boolean);
  return [...new Set(tokens)];
};

/**
 * Parses manual tenure overrides. Accepts `login=3`, `login:3` or `login 3` per line.
 * @param text Raw settings text.
 * @example
 * parseKnownMonths('alice=6\n@bob: 2'); // Map { 'alice' => 6, 'bob' => 2 }
 */
export const parseKnownMonths = (text: string): Map<string, number> => {
  const result = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^@?([^\s=:,;]+)\s*[=:,;\s]\s*(\d+)$/);
    if (match) {
      result.set(match[1].toLowerCase(), Math.min(240, Number(match[2])));
    }
  }
  return result;
};

/**
 * Waits for the given number of milliseconds.
 * @param ms Delay in milliseconds.
 * @example
 * await sleep(1000);
 */
const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * Decides which users should be VIP: manual list plus subscribers with enough paid months.
 * @param broadcasterId Channel owner id (never given VIP).
 * @param settings Current addon settings.
 * @param errors Collects problems (unknown manual entries).
 * @returns Map of user id → login (or id when the login is unknown).
 * @example
 * const desired = await buildDesiredVips('123', getSettings(), []);
 */
const buildDesiredVips = async (
  broadcasterId: string,
  settings: TwitchAddonSettings,
  errors: string[]
): Promise<Map<string, string> | null> => {
  const subscribers = await TwitchApi.GetSubscribers(broadcasterId);
  if (!subscribers) {
    errors.push('Failed to read the subscribers list');
    return null;
  }

  const { tenure, ledger: paid } = loadState();
  const nowIso = new Date().toISOString();
  const eligibleSubs = subscribers.filter(
    sub =>
      sub.user_id !== broadcasterId &&
      (settings.vipSyncIncludeGifted || !sub.is_gift)
  );

  let ledgerChanged = false;
  for (const sub of eligibleSubs) {
    if (!paid[sub.user_login]) {
      paid[sub.user_login] = { firstSeen: nowIso };
      ledgerChanged = true;
    }
  }
  if (ledgerChanged) {
    persistState();
  }

  const known = parseKnownMonths(settings.vipSyncKnownMonths);
  const desired = new Map<string, string>();
  creditedMonths = new Map();

  for (const sub of eligibleSubs) {
    const fromEvent = tenure[sub.user_login]?.months ?? 0;
    const firstSeen = paid[sub.user_login]?.firstSeen;
    const fromLedger = firstSeen ? monthsSince(new Date(firstSeen)) : 0;
    const fromKnown = known.get(sub.user_login) ?? known.get(sub.user_id) ?? 0;
    const credited = Math.max(fromEvent, fromLedger, fromKnown);
    if (credited >= settings.vipSyncMinPaidMonths) {
      desired.set(sub.user_id, sub.user_login);
      creditedMonths.set(sub.user_id, credited);
    }
  }

  const manual = parseManualList(settings.vipSyncManualList);
  if (manual.length > 0) {
    const ids = manual.filter(token => /^\d+$/.test(token));
    const logins = manual.filter(token => !/^\d+$/.test(token));
    const users = await TwitchApi.GetUsers({ logins, ids });
    const byId = new Map(users.map(user => [user.id, user]));
    const byLogin = new Map(users.map(user => [user.login, user]));
    for (const token of manual) {
      const user = /^\d+$/.test(token) ? byId.get(token) : byLogin.get(token);
      if (!user) {
        errors.push(`User not found: ${token}`);
        continue;
      }
      if (user.id !== broadcasterId) {
        desired.set(user.id, user.login);
      }
    }
  }

  return desired;
};

/**
 * Replaces `{token}` placeholders in a template; unknown tokens stay unchanged.
 * @param template Chat template from settings.
 * @param vars Values by lowercase token name.
 * @example
 * applyTemplate('VIP for @{login}', { login: 'alice' }); // 'VIP for @alice'
 */
const applyTemplate = (
  template: string,
  vars: Record<string, string>
): string =>
  template.replace(/\{([a-z_]+)\}/gi, (match, key: string) => {
    const value = vars[key.toLowerCase()];
    return typeof value === 'string' ? value : match;
  });

/**
 * Sends a chat message as the bot (or the main account); logs instead of throwing.
 * @param message Final message text (trimmed to the Twitch limit).
 * @param broadcasterId Channel owner user id.
 * @example
 * await sendVipChat('VIP granted to @alice', '123');
 */
const sendVipChat = async (
  message: string,
  broadcasterId: string
): Promise<void> => {
  const text = message.trim().slice(0, CHAT_MESSAGE_MAX_LENGTH);
  if (!text) {
    return;
  }
  const credentials = await resolveAddonChatSender();
  if (
    !credentials ||
    !(await sendChatMessageWithCredentials(text, credentials, broadcasterId))
  ) {
    console.warn('[Twitch VIP sync] chat message was not sent');
  }
};

/**
 * Answers the configured info command with the AutoVIP rules.
 * Ignored when VIP sync or the command is disabled, or during the cooldown.
 * @param content Normalized chat message text.
 * @example
 * await handleVipChatCommand('!vip'); // posts the info reply to chat
 */
export const handleVipChatCommand = async (content: string): Promise<void> => {
  const settings = getSettings();
  const command = settings.vipSyncCommand.toLowerCase();
  if (
    !settings.vipSyncEnabled ||
    !command ||
    !activeBroadcasterId ||
    content.trim().split(/\s+/)[0]?.toLowerCase() !== command ||
    Date.now() - lastCommandAt < COMMAND_COOLDOWN_MS
  ) {
    return;
  }
  lastCommandAt = Date.now();

  const lang = LANG.current;
  const template =
    settings.vipSyncCommandReply.trim() ||
    DEFAULT_COMMAND_REPLY[lang === 'ru' || lang === 'uk' ? lang : 'en'];
  const users = storage.Read<StorageRoot>()?.vipSync?.desiredCount ?? 0;
  await sendVipChat(
    applyTemplate(template, {
      months: String(settings.vipSyncMinPaidMonths),
      users: String(users),
      interval: String(settings.vipSyncIntervalMinutes),
    }),
    activeBroadcasterId
  );
};

/**
 * Runs one VIP synchronization for the authorized channel.
 * @param broadcasterId Channel owner user id (token user).
 * @example
 * const result = await runVipSync('123');
 * // { added: ['alice'], removed: [], errors: [], desiredCount: 4 }
 */
export const runVipSync = async (
  broadcasterId: string
): Promise<VipSyncResult> => {
  const result: VipSyncResult = {
    added: [],
    removed: [],
    errors: [],
    desiredCount: 0,
  };

  if (running) {
    result.skipped = 'already running';
    return result;
  }
  if (!TwitchApi.accessToken) {
    result.skipped = 'not authorized';
    return result;
  }

  if (getMissingScopes([VIP_SCOPE]).length > 0) {
    if (!scopeRequested) {
      scopeRequested = true;
      await registerScopeRequest('twitch', VIP_SCOPE);
    }
    result.skipped = `missing scope ${VIP_SCOPE}`;
    return result;
  }

  running = true;
  stopRequested = false;
  try {
    const settings = await reloadSettings();
    const desired = await buildDesiredVips(
      broadcasterId,
      settings,
      result.errors
    );
    const vips = await TwitchApi.GetVips(broadcasterId);
    if (!desired || !vips) {
      if (!vips) {
        result.errors.push('Failed to read the VIP list');
      }
      result.skipped = 'Twitch data unavailable';
      return result;
    }
    result.desiredCount = desired.size;

    const current = new Map(vips.map(vip => [vip.user_id, vip.user_login]));
    const toAdd = [...desired].filter(([id]) => !current.has(id));
    const toRemove = settings.vipSyncRemoveUnlisted
      ? [...current].filter(([id]) => !desired.has(id))
      : [];

    const queue: ['add' | 'remove', string, string][] = [
      ...toAdd.map(([id, login]): ['add', string, string] => [
        'add',
        id,
        login,
      ]),
      ...toRemove.map(([id, login]): ['remove', string, string] => [
        'remove',
        id,
        login,
      ]),
    ];

    for (let i = 0; i < queue.length; i += 1) {
      if (stopRequested) {
        result.skipped = 'stopped';
        break;
      }
      const [action, id, login] = queue[i];
      const outcome = await TwitchApi.SetVip(action, broadcasterId, id);
      const message = outcome.message ?? '';
      if (outcome.success) {
        (action === 'add' ? result.added : result.removed).push(login);
        const template =
          action === 'add'
            ? settings.vipSyncGrantMessage
            : settings.vipSyncRevokeMessage;
        if (template.trim()) {
          // shortcut: one chat line per user, a first sync can post many; add batching if it gets noisy.
          await sendVipChat(
            applyTemplate(template, {
              login,
              months: String(creditedMonths.get(id) ?? 0),
              min_months: String(settings.vipSyncMinPaidMonths),
            }),
            broadcasterId
          );
        }
      } else if (action === 'add' && /already a vip/i.test(message)) {
        // Nothing to do: the user is already VIP.
      } else if (action === 'add' && /moderator/i.test(message)) {
        // Twitch refuses VIP for moderators; skip silently.
      } else if (action === 'remove' && /not a vip|404/i.test(message)) {
        // Already removed.
      } else {
        result.errors.push(`${action} ${login}: ${message}`);
      }
      if (i + 1 < queue.length) {
        await sleep(getSettings().vipSyncRequestDelayMs);
      }
    }

    persistState(Date.now(), result.desiredCount);
    console.log(
      `[Twitch VIP sync] +${result.added.length} -${result.removed.length} errors=${result.errors.length} desired=${result.desiredCount}`
    );
    return result;
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
    console.error('[Twitch VIP sync] failed:', error);
    return result;
  } finally {
    running = false;
  }
};

/**
 * Shows a short summary notification for a finished sync.
 * @param result Outcome of {@link runVipSync}.
 * @example
 * notifyVipSyncResult({ added: ['a'], removed: [], errors: [], desiredCount: 1 });
 */
const notifyVipSyncResult = (result: VipSyncResult): void => {
  const summary = result.skipped
    ? ` (${result.skipped})`
    : ` +${result.added.length} −${result.removed.length}`;
  const errorsPart = result.errors.length
    ? `, errors: ${result.errors.length}`
    : '';
  const text = `${summary}${errorsPart}`;
  notify.Send({
    id: 'twitch_vip_sync',
    type: result.errors.length || result.skipped ? 'warning' : 'success',
    title: {
      en: 'Twitch VIP sync',
      ru: 'Синхронизация VIP Twitch',
      uk: 'Синхронізація VIP Twitch',
    },
    message: {
      en: `VIP sync finished${text}`,
      ru: `Синхронизация VIP завершена${text}`,
      uk: `Синхронізацію VIP завершено${text}`,
    },
    temp: true,
  });
};

/**
 * Starts the scheduler that runs VIP sync every configured number of minutes.
 * @param broadcasterId Channel owner user id (token user).
 * @example
 * startVipSync('123');
 */
export const startVipSync = (broadcasterId: string): void => {
  stopVipSync();
  activeBroadcasterId = broadcasterId;
  schedulerTimer = setInterval(() => {
    void (async () => {
      const settings = await reloadSettings();
      if (!settings.vipSyncEnabled || running || !activeBroadcasterId) {
        return;
      }
      const last = storage.Read<StorageRoot>()?.vipSync?.lastRunAt ?? 0;
      if (Date.now() - last < settings.vipSyncIntervalMinutes * 60 * 1000) {
        return;
      }
      await runVipSync(activeBroadcasterId);
    })().catch(error => console.error('[Twitch VIP sync] tick failed:', error));
  }, SCHEDULER_TICK_MS);
};

/**
 * Stops the scheduler and interrupts a sync that is in progress.
 * @example
 * stopVipSync();
 */
export const stopVipSync = (): void => {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  if (running) {
    stopRequested = true;
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    persistState();
  }
  activeBroadcasterId = null;
};

events.On('twitchVipSyncRun', async () => {
  if (!activeBroadcasterId) {
    return;
  }
  notifyVipSyncResult(await runVipSync(activeBroadcasterId));
});
