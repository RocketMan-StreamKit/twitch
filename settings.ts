/** Action applied to Twitch rewards when they become unavailable (unbound / soft stop). */
export type RewardLifecycleAction = 'none' | 'pause' | 'disable' | 'delete';

export type TwitchAddonSettings = {
  showModeratorActions: boolean;
  showJoinLeave: boolean;
  showPolls: boolean;
  showChatRaid: boolean;
  chatRaidMinViewers: number;
  showShoutout: boolean;
  showWatchStreak: boolean;
  watchStreakMinCount: number;
  showRewardRedemption: boolean;
  speakHighlightedMessages: boolean;
  /**
   * What to do with channel-point rewards when they are no longer needed
   * (trigger removed, sound/hotkey disabled, or StreamKit/addon shutting down).
   */
  rewardLifecycle: RewardLifecycleAction;
  /**
   * When true, the addon enables and unpauses rewards used by active triggers
   * if they are disabled or paused on Twitch.
   */
  autoStartRewards: boolean;
  addRewardEmoji: boolean;
  /** When true, newly generated rewards get a random Twitch background color. */
  randomRewardColor: boolean;
  showFirstUserMessage: boolean;
  showChatSubscriptions: boolean;
  colorizeMeMessages: boolean;
  /**
   * When true, creates a Twitch clip after a latest-events record includes an
   * overlay attach (timed so the trigger lands near the 5th second).
   */
  autoClipOnOverlay: boolean;
  /** When true, posts the auto-created clip URL to Twitch chat. */
  autoClipPostChat: boolean;
  /** Auto-created clip length in seconds (addon setting range: 15–60). */
  autoClipDurationSeconds: number;
  /** When true, stores information about channel clips on the StreamKit+ server. */
  shareClips: boolean;
  /** When true, sends a Helix shoutout to the raiding channel. */
  autoShoutoutOnRaid: boolean;
  /** Minimum raid viewer count required before auto-shoutout runs. */
  autoShoutoutMinViewers: number;
  /** Seconds to wait after a raid before sending the auto-shoutout. */
  autoShoutoutDelaySeconds: number;
  /**
   * When true, temporarily disables followers-only chat after an incoming raid
   * that meets the minimum raider count.
   */
  autoLiftFollowModeOnRaid: boolean;
  /** Minimum raid viewer count required before followers-only mode is lifted. */
  autoLiftFollowModeMinViewers: number;
  /** Minutes to keep followers-only mode off after a qualifying raid. */
  autoLiftFollowModeMinutes: number;
  /** When true, posts a chat message after followers-only mode is lifted. */
  autoLiftFollowModeNotifyChat: boolean;
  /**
   * Chat message template. Placeholders: `{name}`, `{login}`, `{count}`,
   * `{minutes}`.
   */
  autoLiftFollowModeNotifyText: string;
  /** When true, the addon keeps the channel VIP list in sync with the rules below. */
  vipSyncEnabled: boolean;
  /** Minutes between automatic VIP syncs (minimum 5). */
  vipSyncIntervalMinutes: number;
  /** Paid months a subscriber needs to receive VIP (0 = every subscriber). */
  vipSyncMinPaidMonths: number;
  /** When true, gifted subscriptions count as paid subscriptions. */
  vipSyncIncludeGifted: boolean;
  /** When true, VIPs that match no rule are removed from the channel. */
  vipSyncRemoveUnlisted: boolean;
  /** Raw text with logins / user ids that are always VIP (separated by new lines, commas or spaces). */
  vipSyncManualList: string;
  /** Raw text with manual tenure overrides, one `login=months` pair per line. */
  vipSyncKnownMonths: string;
  /** Pause between Helix add/remove VIP calls in milliseconds (minimum 300). */
  vipSyncRequestDelayMs: number;
  /** Chat template sent when VIP is granted (`{login}`, `{months}`, `{min_months}`); empty = silent. */
  vipSyncGrantMessage: string;
  /** Chat template sent when VIP is revoked (`{login}`); empty = silent. */
  vipSyncRevokeMessage: string;
  /** Chat command (first word, case-insensitive) that explains the VIP system; empty = disabled. */
  vipSyncCommand: string;
  /** Reply template for the command (`{months}`, `{users}`, `{interval}`); empty = localized default. */
  vipSyncCommandReply: string;
};

const REWARD_LIFECYCLE_ACTIONS: readonly RewardLifecycleAction[] = [
  'none',
  'pause',
  'disable',
  'delete',
];

const DEFAULTS: TwitchAddonSettings = {
  showModeratorActions: true,
  showJoinLeave: false,
  showPolls: true,
  showChatRaid: false,
  chatRaidMinViewers: 1,
  showShoutout: false,
  showWatchStreak: true,
  watchStreakMinCount: 3,
  showRewardRedemption: true,
  speakHighlightedMessages: false,
  rewardLifecycle: 'none',
  autoStartRewards: true,
  addRewardEmoji: true,
  randomRewardColor: false,
  showFirstUserMessage: true,
  showChatSubscriptions: true,
  colorizeMeMessages: true,
  autoClipOnOverlay: false,
  autoClipPostChat: true,
  autoClipDurationSeconds: 30,
  shareClips: true,
  autoShoutoutOnRaid: false,
  autoShoutoutMinViewers: 10,
  autoShoutoutDelaySeconds: 10,
  autoLiftFollowModeOnRaid: false,
  autoLiftFollowModeMinViewers: 10,
  autoLiftFollowModeMinutes: 10,
  autoLiftFollowModeNotifyChat: true,
  autoLiftFollowModeNotifyText: '',
  vipSyncEnabled: false,
  vipSyncIntervalMinutes: 60,
  vipSyncMinPaidMonths: 3,
  vipSyncIncludeGifted: false,
  vipSyncRemoveUnlisted: false,
  vipSyncManualList: '',
  vipSyncKnownMonths: '',
  vipSyncRequestDelayMs: 1050,
  vipSyncGrantMessage: '',
  vipSyncRevokeMessage: '',
  vipSyncCommand: '!vip',
  vipSyncCommandReply: '',
};

/**
 * Resolves the reward lifecycle setting, migrating the legacy boolean key.
 * @param params Raw addon config params.
 * @example
 * resolveRewardLifecycle({ reward_lifecycle: 'pause' }); // 'pause'
 * resolveRewardLifecycle({ delete_unused_rewards: true }); // 'delete'
 */
const resolveRewardLifecycle = (
  params: Record<string, unknown>
): RewardLifecycleAction => {
  const raw = params.reward_lifecycle;
  if (
    typeof raw === 'string' &&
    REWARD_LIFECYCLE_ACTIONS.includes(raw as RewardLifecycleAction)
  ) {
    return raw as RewardLifecycleAction;
  }
  if (params.delete_unused_rewards === true) {
    return 'delete';
  }
  return DEFAULTS.rewardLifecycle;
};

/**
 * Parses a positive integer setting (≥ 1), otherwise returns the fallback.
 * @param value Raw config value.
 * @param fallback Default when parsing fails.
 * @example
 * readPositiveInt('12', 1); // 12
 * readPositiveInt('x', 3); // 3
 */
const readPositiveInt = (value: unknown, fallback: number) => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
};

/**
 * Parses a non-negative integer setting (≥ 0), otherwise returns the fallback.
 * @param value Raw config value.
 * @param fallback Default when parsing fails.
 * @example
 * readNonNegativeInt('0', 10); // 0
 * readNonNegativeInt(-1, 10); // 10
 */
const readNonNegativeInt = (value: unknown, fallback: number) => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
};

/**
 * Parses a clip duration setting (addon range: 15–60 seconds).
 * @param value Raw config value.
 * @param fallback Default when parsing fails.
 * @example
 * readClipDurationSeconds(45, 30); // 45
 * readClipDurationSeconds(10, 30); // 30
 */
const readClipDurationSeconds = (value: unknown, fallback: number) => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const floored = Math.floor(parsed);
  if (floored < 15 || floored > 60) {
    return fallback;
  }
  return floored;
};

/** Maximum minutes followers-only mode can stay lifted after a raid. */
const MAX_FOLLOW_MODE_MINUTES = 180;

/**
 * Parses the auto-lift duration in minutes (1–180).
 * @param value Raw config value.
 * @param fallback Default when parsing fails.
 * @example
 * readFollowModeMinutes(15, 10); // 15
 * readFollowModeMinutes(0, 10); // 10
 */
const readFollowModeMinutes = (value: unknown, fallback: number) => {
  const parsed = readPositiveInt(value, fallback);
  return Math.min(MAX_FOLLOW_MODE_MINUTES, parsed);
};

/**
 * Reads the optional chat notification template (empty uses a localized default).
 * @param value Raw config value.
 * @example
 * readNotifyText('Raid from {name}'); // 'Raid from {name}'
 * readNotifyText(undefined); // ''
 */
const readNotifyText = (value: unknown) =>
  typeof value === 'string' ? value : '';

let cached: TwitchAddonSettings = { ...DEFAULTS };

export const reloadSettings = async (): Promise<TwitchAddonSettings> => {
  const params = await api.config.getParams();
  cached = {
    showModeratorActions: params.show_moderator_actions !== false,
    showJoinLeave: params.show_join_leave === true,
    showPolls: params.show_polls !== false,
    showChatRaid: params.show_chat_raid === true,
    chatRaidMinViewers: readPositiveInt(
      params.chat_raid_min_viewers,
      DEFAULTS.chatRaidMinViewers
    ),
    showShoutout: params.show_shoutout === true,
    showWatchStreak: params.show_watch_streak !== false,
    watchStreakMinCount: readPositiveInt(
      params.watch_streak_min_count,
      DEFAULTS.watchStreakMinCount
    ),
    showRewardRedemption: params.show_reward_redemption !== false,
    speakHighlightedMessages: params.speak_highlighted_messages === true,
    rewardLifecycle: resolveRewardLifecycle(params),
    autoStartRewards: params.auto_start_rewards !== false,
    addRewardEmoji: params.add_reward_emoji !== false,
    randomRewardColor: params.random_reward_color === true,
    showFirstUserMessage: params.show_first_user_message !== false,
    showChatSubscriptions: params.show_chat_subscriptions !== false,
    colorizeMeMessages: params.colorize_me_messages !== false,
    autoClipOnOverlay: params.auto_clip_on_overlay === true,
    autoClipPostChat: params.auto_clip_post_chat !== false,
    autoClipDurationSeconds: readClipDurationSeconds(
      params.auto_clip_duration_seconds,
      DEFAULTS.autoClipDurationSeconds
    ),
    shareClips: params.share_clips !== false,
    autoShoutoutOnRaid: params.auto_shoutout_on_raid === true,
    autoShoutoutMinViewers: readPositiveInt(
      params.auto_shoutout_min_viewers,
      DEFAULTS.autoShoutoutMinViewers
    ),
    autoShoutoutDelaySeconds: readNonNegativeInt(
      params.auto_shoutout_delay_seconds,
      DEFAULTS.autoShoutoutDelaySeconds
    ),
    autoLiftFollowModeOnRaid: params.auto_lift_follow_mode === true,
    autoLiftFollowModeMinViewers: readPositiveInt(
      params.auto_lift_follow_mode_min_viewers,
      DEFAULTS.autoLiftFollowModeMinViewers
    ),
    autoLiftFollowModeMinutes: readFollowModeMinutes(
      params.auto_lift_follow_mode_minutes,
      DEFAULTS.autoLiftFollowModeMinutes
    ),
    autoLiftFollowModeNotifyChat: params.auto_lift_follow_mode_notify !== false,
    autoLiftFollowModeNotifyText: readNotifyText(
      params.auto_lift_follow_mode_message
    ),
    vipSyncEnabled: params.vip_sync_enabled === true,
    vipSyncIntervalMinutes: Math.max(
      5,
      readPositiveInt(
        params.vip_sync_interval_minutes,
        DEFAULTS.vipSyncIntervalMinutes
      )
    ),
    vipSyncMinPaidMonths: Math.min(
      240,
      readNonNegativeInt(
        params.vip_sync_min_paid_months,
        DEFAULTS.vipSyncMinPaidMonths
      )
    ),
    vipSyncIncludeGifted: params.vip_sync_include_gifted === true,
    vipSyncRemoveUnlisted: params.vip_sync_remove_unlisted === true,
    vipSyncManualList: readNotifyText(params.vip_sync_manual_list),
    vipSyncKnownMonths: readNotifyText(params.vip_sync_known_months),
    vipSyncRequestDelayMs: Math.max(
      300,
      readNonNegativeInt(
        params.vip_sync_request_delay_ms,
        DEFAULTS.vipSyncRequestDelayMs
      )
    ),
    vipSyncGrantMessage: readNotifyText(params.vip_sync_grant_message),
    vipSyncRevokeMessage: readNotifyText(params.vip_sync_revoke_message),
    vipSyncCommand:
      typeof params.vip_sync_command === 'string'
        ? params.vip_sync_command.trim()
        : DEFAULTS.vipSyncCommand,
    vipSyncCommandReply: readNotifyText(params.vip_sync_command_reply),
  };
  return cached;
};

export const getSettings = (): TwitchAddonSettings => cached;
