import { TwitchApi } from './api';
import { handleAutoClipRecord, resetAutoClipState } from './auto-clip';
import { resetAutoFollowModeState } from './auto-follow-mode';
import { resetAutoShoutoutState } from './auto-shoutout';
import {
  resolveDashboardChatSender,
  sendChatMessageWithCredentials,
} from './chat-sender';
import { startChatMonitor, stopChatMonitor } from './chat-monitor';
import { startClipSync, stopClipSync } from './clip-sync';
import { PLATFORM } from './constants';
import { TwitchEventSubClient } from './eventsub';
import { syncMissingChannelPointRewards } from './reward-sync';
import { syncOnlineRewards } from './reward-lifecycle';
import { reloadSettings } from './settings';
import { notifyConnectionStatus } from './status-notify';
import { STATUS_REASONS } from './status-reason';
import { startVipSync, stopVipSync } from './vip-sync';
import {
  refreshViewerCount,
  reportViewerOffline,
  stopViewerCountPolling,
} from './viewer-count';

let eventSub: TwitchEventSubClient | null = null;
let starting = false;
let badgesRefreshTimer: ReturnType<typeof setInterval> | null = null;
let emotesRefreshTimer: ReturnType<typeof setInterval> | null = null;
let broadcasterId: string | null = null;
let broadcasterLogin: string | null = null;

export const getBroadcasterLogin = (): string | null => broadcasterLogin;

const BADGES_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
const EMOTES_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h

export const startTwitchTracking = async () => {
  if (starting || !TwitchApi.accessToken) {
    return;
  }

  starting = true;
  stopTwitchTracking();

  status.Update({ current: 'connecting', message: undefined });

  try {
    const user = await TwitchApi.GetMe();
    if (!user || !TwitchApi.accessToken) {
      status.Update({
        current: 'offline',
        message: STATUS_REASONS.profileFailed,
      });
      notifyConnectionStatus('offline');
      reportViewerOffline();
      return;
    }

    broadcasterId = user.id;
    broadcasterLogin = user.login;
    await reloadSettings();
    await refreshChatBadges(user.id);
    await refreshChatEmotes(user.id);
    if (!badgesRefreshTimer) {
      badgesRefreshTimer = setInterval(() => {
        if (!broadcasterId) {
          return;
        }
        void refreshChatBadges(broadcasterId);
      }, BADGES_REFRESH_INTERVAL_MS);
    }

    if (!emotesRefreshTimer) {
      emotesRefreshTimer = setInterval(() => {
        if (!broadcasterId) {
          return;
        }
        void refreshChatEmotes(broadcasterId);
      }, EMOTES_REFRESH_INTERVAL_MS);
    }

    await TwitchApi.clearWebSocketEventSubSubscriptions();

    eventSub = new TwitchEventSubClient(user);
    await eventSub.start();
    await startChatMonitor(user.id);
    await refreshViewerCount(user.id);
    startClipSync(user.id);
    startVipSync(user.id);

    void syncMissingChannelPointRewards()
      .then(() => syncOnlineRewards())
      .catch(error => {
        console.error(
          'Failed to sync Twitch channel-point rewards on connect:',
          error
        );
      });

    void dashboard.onChatSend(async ({ text, system }) => {
      if (!broadcasterId) {
        throw new Error('Twitch is not authorized');
      }
      const credentials = await resolveDashboardChatSender({ system });
      if (!credentials) {
        throw new Error('Twitch is not authorized');
      }
      const sent = await sendChatMessageWithCredentials(
        text,
        credentials,
        broadcasterId
      );
      if (!sent) {
        throw new Error('Twitch chat message was not sent');
      }
    });

    void dashboard.onRecord(payload => {
      if (!broadcasterId) {
        return;
      }
      handleAutoClipRecord(payload, broadcasterId);
    });
  } catch (error) {
    console.error('Twitch tracking failed to start:', error);
    notifyConnectionStatus('error');
    stopTwitchTracking({ notify: false, keepStatus: true });
    status.Update({ current: 'error', message: STATUS_REASONS.startFailed });
  } finally {
    starting = false;
  }
};

/**
 * Stops Twitch tracking and releases all timers and connections.
 * @param options.notify Set `false` to skip the "disconnected" notification.
 * @param options.keepStatus Set `true` to keep the status already set by the caller (e.g. error with a reason).
 * @example
 * stopTwitchTracking({ notify: false, keepStatus: true });
 */
export const stopTwitchTracking = (options?: {
  notify?: boolean;
  keepStatus?: boolean;
}) => {
  void dashboard.offChatSend();
  void dashboard.offRecord();
  resetAutoClipState();
  stopClipSync();
  stopVipSync();
  resetAutoShoutoutState();
  resetAutoFollowModeState();
  stopChatMonitor();
  eventSub?.stop();
  eventSub = null;
  broadcasterId = null;
  broadcasterLogin = null;
  stopViewerCountPolling();
  if (badgesRefreshTimer) {
    clearInterval(badgesRefreshTimer);
    badgesRefreshTimer = null;
  }
  if (emotesRefreshTimer) {
    clearInterval(emotesRefreshTimer);
    emotesRefreshTimer = null;
  }
  if (!options?.keepStatus) {
    status.Update({ current: 'offline', message: undefined });
  }
  reportViewerOffline();
  if (options?.notify !== false) {
    notifyConnectionStatus('offline');
  }
};

const refreshChatBadges = async (channelId: string) => {
  if (!TwitchApi.accessToken) {
    return;
  }

  const [globalSets, channelSets] = await Promise.all([
    TwitchApi.GetGlobalChatBadges(),
    TwitchApi.GetChannelChatBadges(channelId),
  ]);

  const mapping = new Map<string, { url: string; title?: string }>();

  const ingest = (
    sets: Awaited<ReturnType<typeof TwitchApi.GetGlobalChatBadges>>
  ) => {
    for (const set of sets) {
      for (const version of set.versions ?? []) {
        const url =
          version.image_url_1x || version.image_url_2x || version.image_url_4x;
        if (!url) {
          continue;
        }
        const badgeId = `${set.set_id}/${version.id}`;
        const title =
          version.title || version.info || `${set.set_id} ${version.id}`;
        mapping.set(badgeId, { url, title });
      }
    }
  };

  ingest(globalSets);
  ingest(channelSets);

  const badges = [...mapping.entries()].map(([id, info]) => ({
    id,
    url: info.url,
    title: info.title,
  }));
  if (badges.length === 0) {
    return;
  }
  await dashboard.registerChatBadges(badges);
};

const refreshChatEmotes = async (channelId: string) => {
  if (!TwitchApi.accessToken) {
    return;
  }

  const [globalEmotes, channelEmotes] = await Promise.all([
    TwitchApi.GetGlobalChatEmotes(),
    TwitchApi.GetChannelChatEmotes(channelId),
  ]);

  const mapping = new Map<string, string>();

  const ingest = (
    emotes: Awaited<ReturnType<typeof TwitchApi.GetGlobalChatEmotes>>
  ) => {
    for (const emote of emotes) {
      const word = emote?.name;
      if (typeof word !== 'string' || !word) {
        continue;
      }

      const url =
        emote.images?.url_1x || emote.images?.url_2x || emote.images?.url_4x;
      if (!url) {
        continue;
      }

      mapping.set(word, url);
    }
  };

  // Channel emotes should override global ones when names collide.
  ingest(globalEmotes);
  ingest(channelEmotes);

  const emotes = [...mapping.entries()].map(([word, url]) => ({
    word,
    url,
  }));

  if (emotes.length === 0) {
    return;
  }

  await dashboard.registerChatEmotes({
    platforms: [PLATFORM],
    emotes,
  });
};
