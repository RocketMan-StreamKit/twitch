import { TwitchApi } from './api';

/**
 * Logins (lowercase) of widespread chat bots. Twitch does not mark bots in the
 * chatters list, so they are recognised by login.
 */
const KNOWN_BOT_LOGINS: ReadonlySet<string> = new Set([
  'nightbot',
  'streamelements',
  'streamlabs',
  'moobot',
  'fossabot',
  'wizebot',
  'sery_bot',
  'commanderroot',
  'anotherttvviewer',
  'soundalerts',
  'supibot',
]);

/** Chatter fields needed to decide whether to skip it. */
type ChatterIdentity = {
  /** Twitch user id. */
  user_id: string;
  /** Twitch login (lowercase). */
  user_login: string;
};

/**
 * Removes the streamer, the bot account connected to the addon and widespread
 * chat bots from a chatters list, so that only viewers remain.
 * @param chatters Chatters returned by Twitch.
 * @param broadcasterId Twitch user id of the streamer.
 * @example
 * const viewers = await excludeNonViewers(chatters, '123');
 * // [{ user_id: '1', user_login: 'alice', … }] without 'nightbot' and '123'
 */
export const excludeNonViewers = async <T extends ChatterIdentity>(
  chatters: T[],
  broadcasterId: string
): Promise<T[]> => {
  const botAccount = TwitchApi.botAccessToken
    ? await TwitchApi.GetMe(TwitchApi.botAccessToken)
    : null;
  const botId = botAccount?.id ?? null;
  const botLogin = botAccount?.login?.toLowerCase() ?? null;

  return chatters.filter(chatter => {
    if (chatter.user_id === broadcasterId || chatter.user_id === botId) {
      return false;
    }
    const login = chatter.user_login.toLowerCase();
    return login !== botLogin && !KNOWN_BOT_LOGINS.has(login);
  });
};
