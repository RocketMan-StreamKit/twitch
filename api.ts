import {
  getClientId,
  TWITCH_API_HOSTS,
  type TwitchAuthClient,
} from './constants';
import { EVENTSUB_TYPES } from './constants';

export type TwitchBroadcaster = {
  id: string;
  login: string;
  display_name: string;
};

export type TwitchChatBadgeVersion = {
  id: string;
  image_url_1x: string;
  image_url_2x?: string;
  image_url_4x?: string;
  title?: string;
  info?: string;
};

export type TwitchChatBadgeSet = {
  set_id: string;
  versions: TwitchChatBadgeVersion[];
};

export type TwitchChatEmoteImages = {
  url_1x?: string;
  url_2x?: string;
  url_4x?: string;
};

export type TwitchChatEmote = {
  id: string;
  name: string;
  images?: TwitchChatEmoteImages;
};

export type TwitchCustomReward = {
  id: string;
  title: string;
  cost: number;
  is_enabled: boolean;
  /** When true, the reward is paused on Twitch and cannot be redeemed. */
  is_paused?: boolean;
  /** When true, the viewer must enter text to redeem the reward. */
  is_user_input_required?: boolean;
};

export type TwitchPinnedChatMessage = {
  message_id: string;
  sender_user_id: string;
  sender_user_login: string;
  sender_user_name: string;
  message?: { text?: string; fragments?: unknown };
};

export type TwitchChatter = {
  user_id: string;
  user_login: string;
  user_name: string;
};

/** Helix chat-settings snapshot used to lift and restore followers-only mode. */
export type TwitchChatSettings = {
  /** When true, only followers can send chat messages. */
  follower_mode: boolean;
  /**
   * Minutes a user must have followed before chatting.
   * `null` when followers-only mode is off; `0` means any current follower.
   */
  follower_mode_duration: number | null;
};

/** Clip object returned by Helix Get Clips (fields used by the addon). */
export type TwitchHelixClip = {
  /** Clip id / slug. */
  id: string;
  /** Public clip page URL. */
  url: string;
  /** Embeddable player URL. */
  embed_url: string;
  /** Channel the clip belongs to. */
  broadcaster_id: string;
  /** User who created the clip. */
  creator_id: string;
  /** Display name of the clip creator. */
  creator_name: string;
  /** Source video id; empty when the video is not available. */
  video_id: string;
  /** Category id of the stream at the clipped moment. */
  game_id: string;
  /** Clip language code. */
  language: string;
  /** Clip title. */
  title: string;
  /** View count at request time. */
  view_count: number;
  /** When the clip was created (RFC3339). */
  created_at: string;
  /** Preview image URL. */
  thumbnail_url: string;
  /** Length in seconds. */
  duration: number;
  /** Seconds from the video start to the clip start; null when unknown. */
  vod_offset: number | null;
};

/** Subscriber row from Helix `GET /subscriptions`. */
export type TwitchSubscriber = {
  /** Subscriber Twitch user id. */
  user_id: string;
  /** Subscriber login (lowercase). */
  user_login: string;
  /** True when the subscription was gifted to the user. */
  is_gift: boolean;
  /** Subscription tier: `1000`, `2000` or `3000`. */
  tier: string;
};

/** VIP row from Helix `GET /channels/vips`. */
export type TwitchVip = {
  /** VIP Twitch user id. */
  user_id: string;
  /** VIP login (lowercase). */
  user_login: string;
};

/** Minimal Twitch user identity from Helix `GET /users`. */
export type TwitchUserIdentity = {
  /** Twitch user id. */
  id: string;
  /** Twitch login (lowercase). */
  login: string;
};

export const TwitchApi = new (class {
  accessToken: string | null = null;
  botAccessToken: string | null = null;
  /** Twitch application (main / reserve) the main account token was issued for. */
  authClient: TwitchAuthClient = 'main';
  /** Twitch application (main / reserve) the bot account token was issued for. */
  botAuthClient: TwitchAuthClient = 'main';
  /** Helix `/users` result keyed by the OAuth token that fetched it. */
  private meByToken = new Map<string, TwitchBroadcaster>();

  /**
   * Returns the Twitch application client id a token was issued for.
   * Helix rejects a token sent with a different `Client-ID`, so the bot token uses
   * the bot's auth client and every other token uses the main account's auth client.
   * @param token OAuth access token sent with the request.
   * @example
   * const clientId = TwitchApi.clientIdForToken(TwitchApi.botAccessToken);
   */
  clientIdForToken(token?: string | null): string {
    if (token && this.botAccessToken && token === this.botAccessToken) {
      return getClientId(this.botAuthClient);
    }
    return getClientId(this.authClient);
  }

  /**
   * Builds Helix request headers for the given OAuth access token.
   * @param accessToken OAuth access token; falls back to the main account token.
   */
  private authHeaders(accessToken?: string | null) {
    const token = accessToken ?? this.accessToken;
    return {
      Authorization: `Bearer ${token}`,
      'Client-ID': this.clientIdForToken(token),
      'Content-Type': 'application/json',
    };
  }

  /**
   * Validates an OAuth token and returns granted scopes when the token is valid.
   * `invalid` means Twitch rejected the token; `unavailable` means the check could
   * not finish (network, proxy, Twitch outage), so the token must be kept.
   * @param accessToken Token to validate; defaults to the main account token.
   */
  async fetchTokenValidation(
    accessToken?: string | null
  ): Promise<
    | { status: 'valid'; scopes: string[] }
    | { status: 'invalid'; message?: string }
    | { status: 'unavailable'; message?: string }
  > {
    const token = accessToken ?? this.accessToken;
    if (!token) {
      return { status: 'invalid', message: 'No access token' };
    }

    try {
      const response = await network.request.get(
        'https://id.twitch.tv/oauth2/validate',
        { Authorization: `OAuth ${token}` }
      );
      const data = JSON.parse(response) as {
        scopes?: string[];
        status?: number;
        message?: string;
      };
      if (data.status && data.status >= 400) {
        console.warn(
          'Twitch token validation failed:',
          data.message ?? response
        );
        return {
          status: data.status === 401 ? 'invalid' : 'unavailable',
          message: data.message ?? response,
        };
      }
      return { status: 'valid', scopes: data.scopes ?? [] };
    } catch (error) {
      console.error(
        'Twitch token validation unavailable:',
        error instanceof Error ? error.message : String(error)
      );
      return {
        status: 'unavailable',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async validateTokenScopes(required: readonly string[]): Promise<boolean> {
    const validation = await this.fetchTokenValidation();
    if (validation.status !== 'valid') {
      return false;
    }

    const granted = new Set(validation.scopes);
    const missing = required.filter(scope => !granted.has(scope));
    if (missing.length > 0) {
      console.warn('Twitch token missing scopes:', missing.join(', '));
      return false;
    }
    return true;
  }

  /**
   * Returns true when the URL targets an allowed Twitch API host.
   * @param url Absolute Twitch API URL requested by another addon.
   */
  isAllowedTwitchApiUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return (
        parsed.protocol === 'https:' && TWITCH_API_HOSTS.has(parsed.hostname)
      );
    } catch {
      return false;
    }
  }

  /**
   * Proxies a Twitch API request using the addon OAuth token.
   * @param method HTTP method.
   * @param url Absolute Twitch API URL.
   * @param body Optional JSON body for POST/PUT/PATCH.
   */
  async proxyTwitchApiRequest(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown
  ): Promise<{
    ok: boolean;
    status?: number;
    body: string;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { ok: false, body: '', message: 'Twitch is not authorized' };
    }
    if (!this.isAllowedTwitchApiUrl(url)) {
      return {
        ok: false,
        body: '',
        message:
          'Only https://api.twitch.tv and https://id.twitch.tv URLs are allowed',
      };
    }

    const headers = this.authHeaders();
    try {
      let response = '';
      switch (method) {
        case 'GET':
          response = await network.request.get(url, headers);
          break;
        case 'POST':
          response = await network.request.post(url, body ?? {}, headers);
          break;
        case 'PUT':
          response = await network.request.put(url, body ?? {}, headers);
          break;
        case 'PATCH':
          response = await (
            network.request as typeof network.request & {
              patch: typeof network.request.put;
            }
          ).patch(url, body ?? {}, headers);
          break;
        case 'DELETE':
          response = await network.request.delete(url, headers);
          break;
      }

      const parsed = response?.trim()
        ? (JSON.parse(response) as {
            status?: number;
            message?: string;
            error?: string;
          })
        : null;
      const status = parsed?.status;
      const hasError =
        Boolean(parsed?.error) || (typeof status === 'number' && status >= 400);
      if (hasError) {
        return {
          ok: false,
          status,
          body: response,
          message: parsed?.message ?? parsed?.error ?? response,
        };
      }

      return { ok: true, status, body: response };
    } catch (error) {
      return {
        ok: false,
        body: '',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async GetUserProfileImage(userId: string): Promise<string | null> {
    const accessToken = this.accessToken;
    if (!accessToken || !userId) {
      return null;
    }

    try {
      const response = await network.request.get(
        `https://api.twitch.tv/helix/users?id=${encodeURIComponent(userId)}`,
        {
          Authorization: `Bearer ${accessToken}`,
          'Client-ID': this.clientIdForToken(accessToken),
        }
      );
      const data = JSON.parse(response) as {
        data?: { profile_image_url?: string }[];
      };
      const url = data.data?.[0]?.profile_image_url?.trim();
      return url || null;
    } catch (error) {
      console.error(error);
      return null;
    }
  }

  /**
   * Waits for a short delay between Helix retries.
   * @param ms Delay in milliseconds.
   * @example
   * await this.sleep(400);
   */
  private sleep(ms: number) {
    return new Promise<void>(resolve => {
      setTimeout(resolve, ms);
    });
  }

  /**
   * Returns whether a Helix error should be retried (rate limit or server error).
   * @param status HTTP status from the Helix JSON body, when present.
   * @example
   * this.isRetryableHelixStatus(429);
   */
  private isRetryableHelixStatus(status: number | undefined) {
    return (
      status === 429 || status === 500 || status === 502 || status === 503
    );
  }

  private parseHelixBody<T extends Record<string, unknown>>(
    response: string,
    fallbackMessage: string
  ):
    | { ok: true; body: T }
    | { ok: false; message: string; status?: number } {
    if (!response?.trim()) {
      return { ok: false, message: fallbackMessage };
    }

    let body: T;
    try {
      body = JSON.parse(response) as T;
    } catch {
      return { ok: false, message: fallbackMessage };
    }

    const errorBody = body as {
      error?: string;
      status?: number;
      message?: string;
    };
    if (
      errorBody.error ||
      (typeof errorBody.status === 'number' && errorBody.status >= 400)
    ) {
      return {
        ok: false,
        status: errorBody.status,
        message: errorBody.message || errorBody.error || fallbackMessage,
      };
    }

    return { ok: true, body };
  }

  async GetLiveStream(
    broadcasterId: string
  ): Promise<{ viewerCount: number } | null> {
    const accessToken = this.accessToken;
    if (!accessToken || !broadcasterId) {
      return null;
    }

    try {
      const response = await network.request.get(
        `https://api.twitch.tv/helix/streams?user_id=${encodeURIComponent(
          broadcasterId
        )}`,
        {
          Authorization: `Bearer ${accessToken}`,
          'Client-ID': this.clientIdForToken(accessToken),
        }
      );
      const parsed = this.parseHelixBody<{
        data?: { viewer_count?: number }[];
      }>(response, 'Failed to fetch Twitch stream');
      if (!parsed.ok) {
        console.warn(parsed.message);
        return null;
      }

      const stream = parsed.body.data?.[0];
      if (!stream) {
        return null;
      }

      const viewerCount = Number(stream.viewer_count);
      return {
        viewerCount: Number.isFinite(viewerCount)
          ? Math.max(0, Math.floor(viewerCount))
          : 0,
      };
    } catch (error) {
      console.error('Failed to fetch Twitch stream:', error);
      return null;
    }
  }

  /**
   * Resolves the Twitch user for the given OAuth token.
   * Cached per token so reward pause/disable batches do not spam Helix `/users`.
   * @param accessToken OAuth access token; defaults to the main account token.
   * @example
   * const me = await TwitchApi.GetMe();
   */
  async GetMe(accessToken?: string | null): Promise<TwitchBroadcaster | null> {
    const token = accessToken ?? this.accessToken;
    if (!token) {
      return null;
    }

    const cached = this.meByToken.get(token);
    if (cached) {
      return cached;
    }

    try {
      const response = await network.request.get(
        'https://api.twitch.tv/helix/users',
        {
          Authorization: `Bearer ${token}`,
          'Client-ID': this.clientIdForToken(token),
        }
      );
      const parsed = this.parseHelixBody<{
        data?: { id: string; login: string; display_name: string }[];
      }>(response, 'Failed to resolve Twitch user');
      if (!parsed.ok) {
        console.error(parsed.message);
        return null;
      }

      const user = parsed.body.data?.[0];
      if (!user) {
        return null;
      }
      const broadcaster: TwitchBroadcaster = {
        id: user.id,
        login: user.login,
        display_name: user.display_name,
      };
      this.meByToken.set(token, broadcaster);
      return broadcaster;
    } catch (error) {
      console.error('Failed to resolve Twitch user:', error);
      return null;
    }
  }

  async GetGlobalChatBadges(): Promise<TwitchChatBadgeSet[]> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return [];
    }

    try {
      const response = await network.request.get(
        'https://api.twitch.tv/helix/chat/badges/global',
        this.authHeaders()
      );

      const parsed = JSON.parse(response) as {
        data?: TwitchChatBadgeSet[];
        badge_sets?: TwitchChatBadgeSet[];
      };

      const sets = parsed.data ?? parsed.badge_sets ?? [];
      return Array.isArray(sets) ? sets : [];
    } catch (error) {
      console.error('Failed to fetch Twitch global chat badges:', error);
      return [];
    }
  }

  async GetChannelChatBadges(
    broadcasterId: string
  ): Promise<TwitchChatBadgeSet[]> {
    const accessToken = this.accessToken;
    if (!accessToken || !broadcasterId) {
      return [];
    }

    try {
      const response = await network.request.get(
        `https://api.twitch.tv/helix/chat/badges?broadcaster_id=${encodeURIComponent(
          broadcasterId
        )}`,
        this.authHeaders()
      );

      const parsed = JSON.parse(response) as {
        data?: TwitchChatBadgeSet[];
        badge_sets?: TwitchChatBadgeSet[];
      };

      const sets = parsed.data ?? parsed.badge_sets ?? [];
      return Array.isArray(sets) ? sets : [];
    } catch (error) {
      console.error('Failed to fetch Twitch channel chat badges:', error);
      return [];
    }
  }

  async GetGlobalChatEmotes(): Promise<TwitchChatEmote[]> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return [];
    }

    try {
      const response = await network.request.get(
        'https://api.twitch.tv/helix/chat/emotes/global',
        this.authHeaders()
      );
      const parsed = JSON.parse(response) as {
        data?: TwitchChatEmote[];
        emotes?: TwitchChatEmote[];
      };
      const emotes = parsed.data ?? parsed.emotes ?? [];
      return Array.isArray(emotes) ? emotes : [];
    } catch (error) {
      console.error('Failed to fetch Twitch global chat emotes:', error);
      return [];
    }
  }

  async GetChannelChatEmotes(
    broadcasterId: string
  ): Promise<TwitchChatEmote[]> {
    const accessToken = this.accessToken;
    if (!accessToken || !broadcasterId) {
      return [];
    }

    try {
      const response = await network.request.get(
        `https://api.twitch.tv/helix/chat/emotes?broadcaster_id=${encodeURIComponent(
          broadcasterId
        )}`,
        this.authHeaders()
      );
      const parsed = JSON.parse(response) as {
        data?: TwitchChatEmote[];
        emotes?: TwitchChatEmote[];
      };
      const emotes = parsed.data ?? parsed.emotes ?? [];
      return Array.isArray(emotes) ? emotes : [];
    } catch (error) {
      console.error('Failed to fetch Twitch channel chat emotes:', error);
      return [];
    }
  }

  async createEventSubSubscriptions(
    sessionId: string,
    broadcasterId: string
  ): Promise<void> {
    for (const spec of EVENTSUB_TYPES) {
      try {
        const response = await network.request.post(
          'https://api.twitch.tv/helix/eventsub/subscriptions',
          {
            type: spec.type,
            version: spec.version,
            condition: spec.condition(broadcasterId),
            transport: {
              method: 'websocket',
              session_id: sessionId,
            },
          },
          this.authHeaders()
        );
        const parsed = JSON.parse(response) as {
          data?: { id: string }[];
          error?: string;
          message?: string;
          status?: number;
        };
        if (parsed.error || parsed.status) {
          console.error(
            `EventSub subscribe rejected (${spec.type}):`,
            parsed.message ?? parsed.error ?? response
          );
        }
      } catch (error) {
        console.error(`EventSub subscribe failed (${spec.type}):`, error);
      }
    }
  }

  /**
   * Sends a chat message through the Helix Chat API.
   * @param message Message text to send.
   * @param broadcasterId Twitch user id of the channel owner.
   * @param senderId Twitch user id of the sending account.
   * @param accessToken OAuth token of the sending account; defaults to the main token.
   */
  async SendChatMessage(
    message: string,
    broadcasterId: string,
    senderId: string,
    accessToken?: string | null
  ): Promise<boolean> {
    const token = accessToken ?? this.accessToken;
    if (!token || !message.trim() || !broadcasterId || !senderId) {
      return false;
    }

    try {
      const response = await network.request.post(
        'https://api.twitch.tv/helix/chat/messages',
        {
          broadcaster_id: broadcasterId,
          sender_id: senderId,
          message: message.trim(),
        },
        this.authHeaders(token)
      );
      const parsed = JSON.parse(response) as {
        data?: { is_sent?: boolean; drop_reason?: { message?: string } }[];
        error?: string;
        message?: string;
        status?: number;
      };
      if (parsed.error || parsed.status) {
        console.error(
          'Twitch send chat message failed:',
          parsed.message ?? parsed.error ?? response
        );
        return false;
      }
      const result = parsed.data?.[0];
      if (result?.is_sent === false) {
        console.warn(
          'Twitch chat message was not sent:',
          result.drop_reason?.message ?? 'unknown reason'
        );
        return false;
      }
      return true;
    } catch (error) {
      console.error('Failed to send Twitch chat message:', error);
      return false;
    }
  }

  async ListCustomRewards(): Promise<{
    success: boolean;
    rewards: TwitchCustomReward[];
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return {
        success: false,
        rewards: [],
        message: 'Twitch is not authorized',
      };
    }

    const broadcaster = await this.GetMe();
    if (!broadcaster) {
      return {
        success: false,
        rewards: [],
        message: 'Twitch channel not found',
      };
    }

    const rewards: TwitchCustomReward[] = [];
    let cursor: string | undefined;

    try {
      do {
        const query = new URLSearchParams({
          broadcaster_id: broadcaster.id,
        });
        if (cursor) {
          query.set('after', cursor);
        }

        const response = await network.request.get(
          `https://api.twitch.tv/helix/channel_points/custom_rewards?${query}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: TwitchCustomReward[];
          pagination?: { cursor?: string };
        }>(response, 'Failed to load Twitch rewards');

        if (!parsed.ok) {
          return { success: false, rewards: [], message: parsed.message };
        }

        for (const item of parsed.body.data ?? []) {
          if (item?.id && item?.title) {
            rewards.push(item);
          }
        }
        cursor = parsed.body.pagination?.cursor;
      } while (cursor);

      return { success: true, rewards };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to load Twitch rewards';
      console.error('Failed to list Twitch custom rewards:', message);
      return { success: false, rewards: [], message };
    }
  }

  /**
   * Creates a channel-point custom reward on Twitch.
   * @param title Reward title (max 45 characters).
   * @param cost Channel points cost (minimum 1).
   * @param options Optional create fields such as background color (`#RRGGBB`).
   * @example
   * const created = await TwitchApi.CreateCustomReward('Hydrate', 100);
   * const colorful = await TwitchApi.CreateCustomReward('Hydrate', 100, {
   *   backgroundColor: '#9146FF',
   * });
   */
  async CreateCustomReward(
    title: string,
    cost = 1,
    options?: { backgroundColor?: string; userInputRequired?: boolean }
  ): Promise<{
    success: boolean;
    reward?: TwitchCustomReward;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const broadcaster = await this.GetMe();
    if (!broadcaster) {
      return { success: false, message: 'Twitch channel not found' };
    }

    const trimmedTitle = title.trim().slice(0, 45);
    if (!trimmedTitle) {
      return { success: false, message: 'Reward title is required' };
    }

    const body: {
      broadcaster_id: string;
      title: string;
      cost: number;
      is_user_input_required: boolean;
      is_enabled: boolean;
      background_color?: string;
    } = {
      broadcaster_id: broadcaster.id,
      title: trimmedTitle,
      cost: Math.max(1, Math.floor(cost)),
      is_user_input_required: options?.userInputRequired === true,
      is_enabled: true,
    };

    const backgroundColor = options?.backgroundColor?.trim();
    if (backgroundColor) {
      body.background_color = backgroundColor;
    }

    try {
      const response = await network.request.post(
        'https://api.twitch.tv/helix/channel_points/custom_rewards',
        body,
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{ data?: TwitchCustomReward[] }>(
        response,
        'Failed to create Twitch reward'
      );
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      const reward = parsed.body.data?.[0];
      if (!reward?.id) {
        return { success: false, message: 'Twitch did not return reward id' };
      }

      return { success: true, reward };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to create Twitch reward';
      console.error('Failed to create Twitch custom reward:', message);
      return { success: false, message };
    }
  }

  /**
   * Updates fields of an existing custom reward on Twitch.
   * @param rewardId Twitch reward id.
   * @param patch Fields to update (cost, is_enabled, and/or is_paused).
   * @example
   * const result = await TwitchApi.UpdateCustomReward('reward-id', { cost: 500 });
   * await TwitchApi.UpdateCustomReward('reward-id', { is_paused: true });
   */
  async UpdateCustomReward(
    rewardId: string,
    patch: {
      cost?: number;
      is_enabled?: boolean;
      is_paused?: boolean;
      is_user_input_required?: boolean;
    }
  ): Promise<{
    success: boolean;
    reward?: TwitchCustomReward;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const broadcaster = await this.GetMe();
    if (!broadcaster) {
      return { success: false, message: 'Twitch channel not found' };
    }

    const trimmedRewardId = rewardId.trim();
    if (!trimmedRewardId) {
      return { success: false, message: 'Reward id is required' };
    }

    const body: {
      cost?: number;
      is_enabled?: boolean;
      is_paused?: boolean;
      is_user_input_required?: boolean;
    } = {};
    if (typeof patch.cost === 'number' && Number.isFinite(patch.cost)) {
      body.cost = Math.max(1, Math.floor(patch.cost));
    }
    if (typeof patch.is_enabled === 'boolean') {
      body.is_enabled = patch.is_enabled;
    }
    if (typeof patch.is_paused === 'boolean') {
      body.is_paused = patch.is_paused;
    }
    if (typeof patch.is_user_input_required === 'boolean') {
      body.is_user_input_required = patch.is_user_input_required;
    }
    if (
      body.cost === undefined &&
      body.is_enabled === undefined &&
      body.is_paused === undefined &&
      body.is_user_input_required === undefined
    ) {
      return { success: false, message: 'No reward fields to update' };
    }

    const query = new URLSearchParams({
      broadcaster_id: broadcaster.id,
      id: trimmedRewardId,
    });

    const maxAttempts = 4;
    let lastMessage = 'Failed to update Twitch reward';
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const response = await (
          network.request as typeof network.request & {
            patch: typeof network.request.put;
          }
        ).patch(
          `https://api.twitch.tv/helix/channel_points/custom_rewards?${query}`,
          body,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{ data?: TwitchCustomReward[] }>(
          response,
          'Failed to update Twitch reward'
        );
        if (!parsed.ok) {
          lastMessage = parsed.message;
          if (
            attempt < maxAttempts - 1 &&
            this.isRetryableHelixStatus(parsed.status)
          ) {
            await this.sleep(400 * (attempt + 1));
            continue;
          }
          return { success: false, message: parsed.message };
        }

        const reward = parsed.body.data?.[0];
        if (!reward?.id) {
          return { success: false, message: 'Twitch did not return reward id' };
        }

        return { success: true, reward };
      } catch (error) {
        lastMessage =
          error instanceof Error
            ? error.message
            : 'Failed to update Twitch reward';
        if (attempt < maxAttempts - 1) {
          await this.sleep(400 * (attempt + 1));
          continue;
        }
        console.error('Failed to update Twitch custom reward:', lastMessage);
        return { success: false, message: lastMessage };
      }
    }

    return { success: false, message: lastMessage };
  }

  /**
   * Reuses an existing reward with the same title or creates a new one.
   * When a matching reward already exists, its cost is updated to the requested value.
   * @param title Reward title (max 45 characters).
   * @param cost Channel points cost (minimum 1).
   * @param options Optional create-only fields such as background color.
   * @example
   * const result = await TwitchApi.EnsureCustomReward('Hydrate', 100);
   * const colorful = await TwitchApi.EnsureCustomReward('Hydrate', 100, {
   *   backgroundColor: '#9146FF',
   * });
   */
  async EnsureCustomReward(
    title: string,
    cost = 1,
    options?: { backgroundColor?: string; userInputRequired?: boolean }
  ): Promise<{
    success: boolean;
    reward?: TwitchCustomReward;
    message?: string;
  }> {
    const trimmedTitle = title.trim().slice(0, 45);
    if (!trimmedTitle) {
      return { success: false, message: 'Reward title is required' };
    }

    const normalizedCost = Math.max(1, Math.floor(cost));
    const listed = await this.ListCustomRewards();
    if (!listed.success) {
      return {
        success: false,
        message: listed.message || 'Failed to load Twitch rewards',
      };
    }

    const existing = listed.rewards.find(
      reward => reward.title === trimmedTitle
    );
    if (!existing) {
      return this.CreateCustomReward(trimmedTitle, normalizedCost, options);
    }

    const needsUserInput =
      options?.userInputRequired === true &&
      existing.is_user_input_required !== true;
    if (existing.cost === normalizedCost && !needsUserInput) {
      return { success: true, reward: existing };
    }

    const updated = await this.UpdateCustomReward(existing.id, {
      cost: normalizedCost,
      ...(needsUserInput ? { is_user_input_required: true } : {}),
    });
    if (updated.success && updated.reward) {
      return updated;
    }

    const deleted = await this.DeleteCustomReward(existing.id);
    if (deleted) {
      return this.CreateCustomReward(trimmedTitle, normalizedCost, options);
    }

    return {
      success: false,
      message:
        updated.message ||
        'Failed to update Twitch reward cost for an existing reward',
    };
  }

  async GetPinnedChatMessage(
    broadcasterId: string
  ): Promise<TwitchPinnedChatMessage | null> {
    const accessToken = this.accessToken;
    if (!accessToken || !broadcasterId) {
      return null;
    }

    try {
      const query = new URLSearchParams({
        broadcaster_id: broadcasterId,
        moderator_id: broadcasterId,
      });
      const response = await network.request.get(
        `https://api.twitch.tv/helix/chat/pins?${query}`,
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{ data?: TwitchPinnedChatMessage[] }>(
        response,
        'Failed to fetch pinned chat message'
      );
      if (!parsed.ok) {
        return null;
      }
      return parsed.body.data?.[0] ?? null;
    } catch (error) {
      console.error('Failed to fetch pinned chat message:', error);
      return null;
    }
  }

  async GetChatters(broadcasterId: string): Promise<TwitchChatter[]> {
    const accessToken = this.accessToken;
    if (!accessToken || !broadcasterId) {
      return [];
    }

    const chatters: TwitchChatter[] = [];
    let cursor: string | undefined;

    try {
      do {
        const query = new URLSearchParams({
          broadcaster_id: broadcasterId,
          moderator_id: broadcasterId,
        });
        if (cursor) {
          query.set('after', cursor);
        }

        const response = await network.request.get(
          `https://api.twitch.tv/helix/chat/chatters?${query}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: TwitchChatter[];
          pagination?: { cursor?: string };
        }>(response, 'Failed to fetch chatters');

        if (!parsed.ok) {
          console.warn(parsed.message);
          return chatters;
        }

        for (const item of parsed.body.data ?? []) {
          if (item?.user_id && item?.user_login && item?.user_name) {
            chatters.push(item);
          }
        }
        cursor = parsed.body.pagination?.cursor;
      } while (cursor);

      return chatters;
    } catch (error) {
      console.error('Failed to fetch chatters:', error);
      return chatters;
    }
  }

  async DeleteCustomReward(rewardId: string): Promise<boolean> {
    const accessToken = this.accessToken;
    if (!accessToken || !rewardId) {
      return false;
    }

    const broadcaster = await this.GetMe();
    if (!broadcaster) {
      return false;
    }

    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const response = await network.request.delete(
          `https://api.twitch.tv/helix/channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(
            broadcaster.id
          )}&id=${encodeURIComponent(rewardId)}`,
          this.authHeaders()
        );
        if (response?.trim()) {
          const parsed = this.parseHelixBody<Record<string, unknown>>(
            response,
            'Failed to delete Twitch reward'
          );
          if (!parsed.ok) {
            if (
              attempt < maxAttempts - 1 &&
              this.isRetryableHelixStatus(parsed.status)
            ) {
              await this.sleep(400 * (attempt + 1));
              continue;
            }
            console.error('Failed to delete Twitch custom reward:', parsed.message);
            return false;
          }
        }
        return true;
      } catch (error) {
        if (attempt < maxAttempts - 1) {
          await this.sleep(400 * (attempt + 1));
          continue;
        }
        console.error('Failed to delete Twitch custom reward:', error);
        return false;
      }
    }

    return false;
  }

  /**
   * Creates a clip from the live broadcaster stream.
   * @param broadcasterId Twitch user id of the channel to clip.
   * @param options Optional clip title and duration (5–60 seconds, default 30).
   * @example
   * const clip = await TwitchApi.CreateClip('123', { duration: 30 });
   */
  async CreateClip(
    broadcasterId: string,
    options?: { title?: string; duration?: number }
  ): Promise<{
    success: boolean;
    id?: string;
    editUrl?: string;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const trimmedBroadcasterId = broadcasterId.trim();
    if (!trimmedBroadcasterId) {
      return { success: false, message: 'Broadcaster id is required' };
    }

    const query = new URLSearchParams({
      broadcaster_id: trimmedBroadcasterId,
    });
    const title = options?.title?.trim();
    if (title) {
      query.set('title', title.slice(0, 100));
    }
    if (
      typeof options?.duration === 'number' &&
      Number.isFinite(options.duration)
    ) {
      const duration = Math.min(60, Math.max(5, options.duration));
      query.set('duration', String(Math.round(duration * 10) / 10));
    }

    try {
      const response = await network.request.post(
        `https://api.twitch.tv/helix/clips?${query}`,
        {},
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{
        data?: Array<{ id?: string; edit_url?: string }>;
      }>(response, 'Failed to create Twitch clip');
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      const clip = parsed.body.data?.[0];
      if (!clip?.id) {
        return { success: false, message: 'Twitch did not return clip id' };
      }

      return {
        success: true,
        id: clip.id,
        editUrl: clip.edit_url,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to create Twitch clip';
      console.error('Failed to create Twitch clip:', message);
      return { success: false, message };
    }
  }

  /**
   * Fetches a single clip by id via Get Clips.
   * @param clipId Twitch clip id / slug returned by Create Clip.
   * @example
   * const clip = await TwitchApi.GetClip('AwkwardHelplessSalamanderSwiftRage');
   */
  async GetClip(clipId: string): Promise<{
    success: boolean;
    clip?: { id: string; url: string; title?: string };
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const trimmedClipId = clipId.trim();
    if (!trimmedClipId) {
      return { success: false, message: 'Clip id is required' };
    }

    try {
      const query = new URLSearchParams({ id: trimmedClipId });
      const response = await network.request.get(
        `https://api.twitch.tv/helix/clips?${query}`,
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{
        data?: Array<{ id?: string; url?: string; title?: string }>;
      }>(response, 'Failed to fetch Twitch clip');
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      const clip = parsed.body.data?.[0];
      if (!clip?.id || !clip.url) {
        return { success: false, message: 'Clip not ready yet' };
      }

      return {
        success: true,
        clip: {
          id: clip.id,
          url: clip.url,
          title: clip.title,
        },
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to fetch Twitch clip';
      console.error('Failed to fetch Twitch clip:', message);
      return { success: false, message };
    }
  }

  /**
   * Fetches one page of channel clips created inside a time window. Twitch
   * orders the results by view count, not by date.
   * @param broadcasterId Twitch user id of the channel.
   * @param startedAt Window start (RFC3339).
   * @param endedAt Window end (RFC3339).
   * @param cursor Pagination cursor from the previous page.
   * @example
   * const page = await TwitchApi.ListClips('123', '2026-01-01T00:00:00Z', '2026-01-08T00:00:00Z');
   */
  async ListClips(
    broadcasterId: string,
    startedAt: string,
    endedAt: string,
    cursor?: string
  ): Promise<{
    success: boolean;
    clips: TwitchHelixClip[];
    cursor?: string;
    message?: string;
  }> {
    if (!this.accessToken) {
      return { success: false, clips: [], message: 'Twitch is not authorized' };
    }

    try {
      const query = new URLSearchParams({
        broadcaster_id: broadcasterId,
        started_at: startedAt,
        ended_at: endedAt,
        first: '100',
      });
      if (cursor) {
        query.set('after', cursor);
      }
      const response = await network.request.get(
        `https://api.twitch.tv/helix/clips?${query}`,
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{
        data?: TwitchHelixClip[];
        pagination?: { cursor?: string };
      }>(response, 'Failed to list Twitch clips');
      if (!parsed.ok) {
        return { success: false, clips: [], message: parsed.message };
      }

      return {
        success: true,
        clips: parsed.body.data ?? [],
        cursor: parsed.body.pagination?.cursor,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to list Twitch clips';
      return { success: false, clips: [], message };
    }
  }

  /**
   * Returns start times of past broadcasts (VOD type `archive`) by video id.
   * Deleted videos, highlights and uploads are absent from the result.
   * @param videoIds Twitch video ids.
   * @example
   * const starts = await TwitchApi.GetArchiveStartTimes(['335921245']);
   * starts.get('335921245'); // '2026-01-01T18:00:00Z'
   */
  async GetArchiveStartTimes(videoIds: string[]): Promise<Map<string, string>> {
    const starts = new Map<string, string>();
    if (!this.accessToken) {
      return starts;
    }

    for (let offset = 0; offset < videoIds.length; offset += 100) {
      try {
        const query = new URLSearchParams();
        for (const id of videoIds.slice(offset, offset + 100)) {
          query.append('id', id);
        }
        const response = await network.request.get(
          `https://api.twitch.tv/helix/videos?${query}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: Array<{ id: string; type: string; created_at: string }>;
        }>(response, 'Failed to fetch Twitch videos');
        if (!parsed.ok) {
          continue;
        }
        for (const video of parsed.body.data ?? []) {
          if (video.type === 'archive') {
            starts.set(video.id, video.created_at);
          }
        }
      } catch (error) {
        // Twitch answers 404 when none of the requested videos exist anymore.
        console.warn('Failed to fetch Twitch videos:', error);
      }
    }
    return starts;
  }

  /**
   * Sends a Helix shoutout to another broadcaster (not the /shoutout chat command).
   * @param fromBroadcasterId Channel sending the shoutout (usually the streamer).
   * @param toBroadcasterId Channel receiving the shoutout.
   * @param moderatorId Token user id (broadcaster or moderator); must match the OAuth token.
   * @example
   * await TwitchApi.SendShoutout('111', '222', '111');
   */
  async SendShoutout(
    fromBroadcasterId: string,
    toBroadcasterId: string,
    moderatorId: string
  ): Promise<{ success: boolean; message?: string }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const fromId = fromBroadcasterId.trim();
    const toId = toBroadcasterId.trim();
    const modId = moderatorId.trim();
    if (!fromId || !toId || !modId) {
      return { success: false, message: 'Shoutout ids are required' };
    }
    if (fromId === toId) {
      return { success: false, message: 'Cannot shoutout your own channel' };
    }

    const query = new URLSearchParams({
      from_broadcaster_id: fromId,
      to_broadcaster_id: toId,
      moderator_id: modId,
    });

    try {
      const response = await network.request.post(
        `https://api.twitch.tv/helix/chat/shoutouts?${query}`,
        {},
        this.authHeaders()
      );
      const trimmed = response?.trim() ?? '';
      if (!trimmed) {
        return { success: true };
      }

      const parsed = this.parseHelixBody<Record<string, unknown>>(
        response,
        'Failed to send Twitch shoutout'
      );
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      return { success: true };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to send Twitch shoutout';
      console.error('Failed to send Twitch shoutout:', message);
      return { success: false, message };
    }
  }

  /**
   * Reads Helix chat settings for a channel as the given moderator.
   * @param broadcasterId Channel whose chat settings are requested.
   * @param moderatorId Token user id (broadcaster or moderator).
   * @example
   * const result = await TwitchApi.GetChatSettings('111', '111');
   * // { success: true, settings: { follower_mode: true, follower_mode_duration: 10 } }
   */
  async GetChatSettings(
    broadcasterId: string,
    moderatorId: string
  ): Promise<{
    success: boolean;
    settings?: TwitchChatSettings;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const channelId = broadcasterId.trim();
    const modId = moderatorId.trim();
    if (!channelId || !modId) {
      return { success: false, message: 'Chat settings ids are required' };
    }

    const query = new URLSearchParams({
      broadcaster_id: channelId,
      moderator_id: modId,
    });

    try {
      const response = await network.request.get(
        `https://api.twitch.tv/helix/chat/settings?${query}`,
        this.authHeaders()
      );
      const parsed = this.parseHelixBody<{
        data?: Array<{
          follower_mode?: unknown;
          follower_mode_duration?: unknown;
        }>;
      }>(response, 'Failed to fetch Twitch chat settings');
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      const row = parsed.body.data?.[0];
      if (!row) {
        return { success: false, message: 'Chat settings were not returned' };
      }

      return {
        success: true,
        settings: this.normalizeChatSettings(row),
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to fetch Twitch chat settings';
      console.error('Failed to fetch Twitch chat settings:', message);
      return { success: false, message };
    }
  }

  /**
   * Updates Helix chat settings (followers-only mode) for a channel.
   * @param broadcasterId Channel whose chat settings are updated.
   * @param moderatorId Token user id (broadcaster or moderator).
   * @param patch Fields to send to `PATCH /helix/chat/settings`.
   * @example
   * await TwitchApi.UpdateChatSettings('111', '111', { follower_mode: false });
   */
  async UpdateChatSettings(
    broadcasterId: string,
    moderatorId: string,
    patch: {
      follower_mode?: boolean;
      follower_mode_duration?: number | null;
    }
  ): Promise<{
    success: boolean;
    settings?: TwitchChatSettings;
    message?: string;
  }> {
    const accessToken = this.accessToken;
    if (!accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const channelId = broadcasterId.trim();
    const modId = moderatorId.trim();
    if (!channelId || !modId) {
      return { success: false, message: 'Chat settings ids are required' };
    }

    const body: {
      follower_mode?: boolean;
      follower_mode_duration?: number;
    } = {};
    if (typeof patch.follower_mode === 'boolean') {
      body.follower_mode = patch.follower_mode;
    }
    if (
      typeof patch.follower_mode_duration === 'number' &&
      Number.isFinite(patch.follower_mode_duration)
    ) {
      body.follower_mode_duration = Math.max(
        0,
        Math.floor(patch.follower_mode_duration)
      );
    } else if (patch.follower_mode_duration === null && patch.follower_mode) {
      body.follower_mode_duration = 0;
    }
    if (
      body.follower_mode === undefined &&
      body.follower_mode_duration === undefined
    ) {
      return { success: false, message: 'No chat settings fields to update' };
    }

    const query = new URLSearchParams({
      broadcaster_id: channelId,
      moderator_id: modId,
    });

    try {
      const response = await (
        network.request as typeof network.request & {
          patch: typeof network.request.put;
        }
      ).patch(
        `https://api.twitch.tv/helix/chat/settings?${query}`,
        body,
        this.authHeaders()
      );
      const trimmed = response?.trim() ?? '';
      if (!trimmed) {
        return { success: true };
      }

      const parsed = this.parseHelixBody<{
        data?: Array<{
          follower_mode?: unknown;
          follower_mode_duration?: unknown;
        }>;
      }>(response, 'Failed to update Twitch chat settings');
      if (!parsed.ok) {
        return { success: false, message: parsed.message };
      }

      const row = parsed.body.data?.[0];
      return {
        success: true,
        settings: row ? this.normalizeChatSettings(row) : undefined,
      };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to update Twitch chat settings';
      console.error('Failed to update Twitch chat settings:', message);
      return { success: false, message };
    }
  }

  /**
   * Maps a Helix chat-settings row to a typed snapshot.
   * @param row Raw `data[0]` object from GET/PATCH `/helix/chat/settings`.
   * @example
   * this.normalizeChatSettings({ follower_mode: true, follower_mode_duration: 0 });
   */
  private normalizeChatSettings(row: {
    follower_mode?: unknown;
    follower_mode_duration?: unknown;
  }): TwitchChatSettings {
    const durationRaw = row.follower_mode_duration;
    const duration =
      typeof durationRaw === 'number' && Number.isFinite(durationRaw)
        ? Math.max(0, Math.floor(durationRaw))
        : null;
    return {
      follower_mode: row.follower_mode === true,
      follower_mode_duration: duration,
    };
  }

  async clearWebSocketEventSubSubscriptions(): Promise<void> {
    if (!this.accessToken) {
      return;
    }

    let cursor: string | undefined;
    do {
      const query = cursor
        ? `?transport_method=websocket&after=${cursor}`
        : '?transport_method=websocket';
      let response: string;
      try {
        response = await network.request.get(
          `https://api.twitch.tv/helix/eventsub/subscriptions${query}`,
          {
            Authorization: `Bearer ${this.accessToken}`,
            'Client-ID': this.clientIdForToken(this.accessToken),
          }
        );
      } catch (error) {
        console.error(error);
        return;
      }

      let parsed: {
        data: { id: string }[];
        pagination?: { cursor?: string };
      };
      try {
        parsed = JSON.parse(response);
      } catch (error) {
        console.error(error);
        return;
      }

      for (const sub of parsed.data) {
        try {
          await network.request.delete(
            `https://api.twitch.tv/helix/eventsub/subscriptions?id=${sub.id}`,
            this.authHeaders()
          );
        } catch (error) {
          console.error(error);
        }
      }

      cursor = parsed.pagination?.cursor;
    } while (cursor);
  }

  /**
   * Reads every subscriber of the channel (all pages).
   * @param broadcasterId Channel owner user id (token user).
   * @returns Subscribers, or `null` when any page failed (callers must not act on partial data).
   * @example
   * const subs = await TwitchApi.GetSubscribers('123'); // [{ user_id: '1', user_login: 'alice', is_gift: false, tier: '1000' }]
   */
  async GetSubscribers(
    broadcasterId: string
  ): Promise<TwitchSubscriber[] | null> {
    if (!this.accessToken || !broadcasterId) {
      return null;
    }

    const subscribers: TwitchSubscriber[] = [];
    let cursor: string | undefined;
    try {
      do {
        const query = new URLSearchParams({
          broadcaster_id: broadcasterId,
          first: '100',
        });
        if (cursor) {
          query.set('after', cursor);
        }
        const response = await network.request.get(
          `https://api.twitch.tv/helix/subscriptions?${query}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: {
            user_id?: string;
            user_login?: string;
            is_gift?: boolean;
            tier?: string;
          }[];
          pagination?: { cursor?: string };
        }>(response, 'Failed to fetch subscribers');
        if (!parsed.ok) {
          console.warn(parsed.message);
          return null;
        }
        for (const item of parsed.body.data ?? []) {
          if (item?.user_id && item?.user_login) {
            subscribers.push({
              user_id: item.user_id,
              user_login: item.user_login.toLowerCase(),
              is_gift: item.is_gift === true,
              tier: item.tier ?? '1000',
            });
          }
        }
        cursor = parsed.body.pagination?.cursor;
      } while (cursor);
      return subscribers;
    } catch (error) {
      console.error('Failed to fetch subscribers:', error);
      return null;
    }
  }

  /**
   * Reads every VIP of the channel (all pages).
   * @param broadcasterId Channel owner user id (token user).
   * @returns VIPs, or `null` when any page failed (callers must not remove VIPs on partial data).
   * @example
   * const vips = await TwitchApi.GetVips('123'); // [{ user_id: '2', user_login: 'bob' }]
   */
  async GetVips(broadcasterId: string): Promise<TwitchVip[] | null> {
    if (!this.accessToken || !broadcasterId) {
      return null;
    }

    const vips: TwitchVip[] = [];
    let cursor: string | undefined;
    try {
      do {
        const query = new URLSearchParams({
          broadcaster_id: broadcasterId,
          first: '100',
        });
        if (cursor) {
          query.set('after', cursor);
        }
        const response = await network.request.get(
          `https://api.twitch.tv/helix/channels/vips?${query}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: { user_id?: string; user_login?: string }[];
          pagination?: { cursor?: string };
        }>(response, 'Failed to fetch VIPs');
        if (!parsed.ok) {
          console.warn(parsed.message);
          return null;
        }
        for (const item of parsed.body.data ?? []) {
          if (item?.user_id && item?.user_login) {
            vips.push({
              user_id: item.user_id,
              user_login: item.user_login.toLowerCase(),
            });
          }
        }
        cursor = parsed.body.pagination?.cursor;
      } while (cursor);
      return vips;
    } catch (error) {
      console.error('Failed to fetch VIPs:', error);
      return null;
    }
  }

  /**
   * Resolves Twitch users by logins and/or ids (batched by 100).
   * @param query Logins and ids to look up; unknown ones are absent from the result.
   * @example
   * const users = await TwitchApi.GetUsers({ logins: ['alice'], ids: ['42'] });
   */
  async GetUsers(query: {
    logins?: string[];
    ids?: string[];
  }): Promise<TwitchUserIdentity[]> {
    if (!this.accessToken) {
      return [];
    }

    const found = new Map<string, TwitchUserIdentity>();
    const lookups: [string, string][] = [
      ...(query.logins ?? []).map((v): [string, string] => ['login', v]),
      ...(query.ids ?? []).map((v): [string, string] => ['id', v]),
    ];

    for (let offset = 0; offset < lookups.length; offset += 100) {
      const params = new URLSearchParams();
      for (const [key, value] of lookups.slice(offset, offset + 100)) {
        params.append(key, value);
      }
      try {
        const response = await network.request.get(
          `https://api.twitch.tv/helix/users?${params}`,
          this.authHeaders()
        );
        const parsed = this.parseHelixBody<{
          data?: { id?: string; login?: string }[];
        }>(response, 'Failed to resolve Twitch users');
        if (!parsed.ok) {
          console.warn(parsed.message);
          continue;
        }
        for (const item of parsed.body.data ?? []) {
          if (item?.id && item?.login) {
            found.set(item.id, {
              id: item.id,
              login: item.login.toLowerCase(),
            });
          }
        }
      } catch (error) {
        console.error('Failed to resolve Twitch users:', error);
      }
    }

    return [...found.values()];
  }

  /**
   * Grants or revokes VIP status (needs `channel:manage:vips`).
   * @param action `add` grants VIP, `remove` revokes it.
   * @param broadcasterId Channel owner user id (token user).
   * @param userId Target user id.
   * @example
   * await TwitchApi.SetVip('add', '123', '456'); // { success: true }
   */
  async SetVip(
    action: 'add' | 'remove',
    broadcasterId: string,
    userId: string
  ): Promise<{ success: boolean; message?: string }> {
    if (!this.accessToken) {
      return { success: false, message: 'Twitch is not authorized' };
    }

    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      user_id: userId,
    });
    const url = `https://api.twitch.tv/helix/channels/vips?${query}`;

    try {
      const response =
        action === 'add'
          ? await network.request.post(url, {}, this.authHeaders())
          : await network.request.delete(url, this.authHeaders());
      if (!response?.trim()) {
        return { success: true };
      }
      const parsed = this.parseHelixBody<Record<string, unknown>>(
        response,
        'Failed to change Twitch VIP'
      );
      return parsed.ok
        ? { success: true }
        : { success: false, message: parsed.message };
    } catch (error) {
      return {
        success: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to change Twitch VIP',
      };
    }
  }
})();
