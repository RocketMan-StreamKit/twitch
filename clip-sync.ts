import { TwitchApi, TwitchHelixClip } from './api';
import { reloadSettings } from './settings';

/** Server storage key read by other RocketMan products. */
const STORAGE_KEY = 'clips';
/** Newest clips kept on the server. */
const MAX_CLIPS = 200;
/** Delay between checks for new clips. */
const POLL_INTERVAL_MS = 2 * 60 * 1000;
/**
 * Minimum window re-read on every check: new clips show up in Get Clips with a
 * delay, and `vod_offset` of live clips is filled in later.
 */
const REFRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** First window of the initial download; every next one is twice as long. */
const BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Twitch clips did not exist before this date. */
const CLIPS_LAUNCH_MS = Date.UTC(2016, 4, 1);
/** Upper bound of pages read for one window. */
const MAX_PAGES = 20;

/** Clip record stored on the server. */
export type StoredClip = TwitchHelixClip & {
  /**
   * When the clipped moment was broadcast (ISO 8601), which differs from
   * `created_at` for clips made from a past broadcast. Null when Twitch does
   * not provide the source recording or the offset in it.
   */
  moment_at: string | null;
};

let timer: ReturnType<typeof setTimeout> | null = null;
/** Incremented on every start and stop so that outdated runs exit. */
let generation = 0;
/** Copy of the server list; null until it has been read. */
let stored: StoredClip[] | null = null;
/** Set after the initial download so a channel without clips is not rescanned. */
let backfilled = false;

/**
 * Reads every clip of the channel created inside the window.
 * @param broadcasterId Twitch user id of the channel.
 * @param from Window start (epoch ms).
 * @param to Window end (epoch ms).
 * @example
 * await fetchWindow('123', Date.now() - 3600000, Date.now());
 */
const fetchWindow = async (
  broadcasterId: string,
  from: number,
  to: number
): Promise<TwitchHelixClip[]> => {
  const clips: TwitchHelixClip[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await TwitchApi.ListClips(
      broadcasterId,
      new Date(from).toISOString(),
      new Date(to).toISOString(),
      cursor
    );
    if (!result.success) {
      throw new Error(result.message || 'Failed to list Twitch clips');
    }
    clips.push(...result.clips);
    cursor = result.cursor;
    if (!cursor) {
      break;
    }
  }
  return clips;
};

/**
 * Collects the newest clips by walking windows back in time, because Get Clips
 * cannot sort by date.
 * @param broadcasterId Twitch user id of the channel.
 * @example
 * const clips = await fetchNewest('123');
 */
const fetchNewest = async (
  broadcasterId: string
): Promise<TwitchHelixClip[]> => {
  const clips: TwitchHelixClip[] = [];
  let to = Date.now();
  let span = BACKFILL_WINDOW_MS;
  while (clips.length < MAX_CLIPS && to > CLIPS_LAUNCH_MS) {
    const from = Math.max(CLIPS_LAUNCH_MS, to - span);
    clips.push(...(await fetchWindow(broadcasterId, from, to)));
    to = from;
    span *= 2;
  }
  return clips;
};

/**
 * Merges fetched clips into the known list, newest first.
 * @param known Clips already stored.
 * @param fetched Clips returned by Twitch.
 * @param starts Broadcast start times by video id.
 * @example
 * const next = mergeClips([], fetched, starts);
 */
const mergeClips = (
  known: StoredClip[],
  fetched: TwitchHelixClip[],
  starts: Map<string, string>
): StoredClip[] => {
  const byId = new Map(known.map(clip => [clip.id, clip]));
  for (const clip of fetched) {
    const previous = byId.get(clip.id);
    const start = starts.get(clip.video_id);
    const momentAt =
      start && typeof clip.vod_offset === 'number'
        ? new Date(Date.parse(start) + clip.vod_offset * 1000).toISOString()
        : null;
    byId.set(clip.id, {
      id: clip.id,
      url: clip.url,
      embed_url: clip.embed_url,
      broadcaster_id: clip.broadcaster_id,
      creator_id: clip.creator_id,
      creator_name: clip.creator_name,
      video_id: clip.video_id,
      game_id: clip.game_id,
      language: clip.language,
      title: clip.title,
      view_count: clip.view_count,
      created_at: clip.created_at,
      thumbnail_url: clip.thumbnail_url,
      duration: clip.duration,
      vod_offset: clip.vod_offset,
      // The recording expires on Twitch, so a resolved moment is never dropped.
      moment_at: momentAt ?? previous?.moment_at ?? null,
    });
  }
  return [...byId.values()]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, MAX_CLIPS);
};

/**
 * Describes the list without view counts, which change too often to be worth
 * a server write on their own.
 * @param clips Clip list.
 * @example
 * if (fingerprint(a) !== fingerprint(b)) save(b);
 */
const fingerprint = (clips: StoredClip[]): string =>
  JSON.stringify(clips.map(clip => ({ ...clip, view_count: 0 })));

/**
 * Runs one check: reads new clips and writes the list when it changed.
 * @param broadcasterId Twitch user id of the channel.
 * @param run Generation of the caller, used to abandon outdated runs.
 * @example
 * await syncClips('123', generation);
 */
const syncClips = async (broadcasterId: string, run: number) => {
  const settings = await reloadSettings();
  if (!settings.shareClips) {
    return;
  }

  if (!stored) {
    const saved = await serverStorage.get<StoredClip[]>(STORAGE_KEY);
    if (!saved.success) {
      console.warn('Twitch clips: server storage read failed:', saved.error);
      return;
    }
    if (run !== generation) {
      return;
    }
    // Clips of a previously connected account are discarded.
    stored = (Array.isArray(saved.value) ? saved.value : []).filter(
      clip => clip.broadcaster_id === broadcasterId
    );
  }
  const known = stored;

  let fetched: TwitchHelixClip[];
  if (known.length === 0) {
    if (backfilled) {
      const now = Date.now();
      fetched = await fetchWindow(broadcasterId, now - REFRESH_WINDOW_MS, now);
    } else {
      fetched = await fetchNewest(broadcasterId);
    }
  } else {
    const now = Date.now();
    // Reaches back to the newest known clip to cover time the app was closed.
    const from = Math.min(
      Date.parse(known[0].created_at),
      now - REFRESH_WINDOW_MS
    );
    fetched = await fetchWindow(broadcasterId, from, now);
  }

  const videoIds = [
    ...new Set(fetched.map(clip => clip.video_id).filter(Boolean)),
  ];
  const starts = await TwitchApi.GetArchiveStartTimes(videoIds);
  if (run !== generation) {
    return;
  }

  const next = mergeClips(known, fetched, starts);
  if (fingerprint(next) !== fingerprint(known)) {
    const result = await serverStorage.set(STORAGE_KEY, next);
    if (!result.success) {
      console.warn('Twitch clips: server storage write failed:', result.error);
      return;
    }
    if (run !== generation) {
      return;
    }
    stored = next;
  }
  backfilled = true;
};

/**
 * Stops watching for clips and forgets the cached list.
 * @example
 * stopClipSync();
 */
export const stopClipSync = () => {
  generation++;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  stored = null;
  backfilled = false;
};

/**
 * Starts watching the channel for new clips, whether it is live or not.
 * @param broadcasterId Twitch user id of the authorized broadcaster.
 * @example
 * startClipSync('123456');
 */
export const startClipSync = (broadcasterId: string) => {
  stopClipSync();
  const run = generation;
  const tick = async () => {
    try {
      await syncClips(broadcasterId, run);
    } catch (error) {
      console.warn('Twitch clips sync failed:', error);
    }
    if (run === generation) {
      timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
    }
  };
  void tick();
};
