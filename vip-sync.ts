import { TwitchApi } from './api';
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
 * @example
 * persistState(Date.now());
 */
const persistState = (lastRunAt?: number): void => {
  const { tenure, ledger: paid } = loadState();
  const root = storage.Read<StorageRoot>() ?? {};
  storage.Write<StorageRoot>({
    ...root,
    vipSync: {
      tenure,
      ledger: paid,
      lastRunAt: lastRunAt ?? root.vipSync?.lastRunAt,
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

  for (const sub of eligibleSubs) {
    const fromEvent = tenure[sub.user_login]?.months ?? 0;
    const firstSeen = paid[sub.user_login]?.firstSeen;
    const fromLedger = firstSeen ? monthsSince(new Date(firstSeen)) : 0;
    const fromKnown = known.get(sub.user_login) ?? known.get(sub.user_id) ?? 0;
    const credited = Math.max(fromEvent, fromLedger, fromKnown);
    if (credited >= settings.vipSyncMinPaidMonths) {
      desired.set(sub.user_id, sub.user_login);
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

    persistState(Date.now());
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
