/** Server storage key read by other RocketMan products. */
const STORAGE_KEY = 'viewers';
/** How long entries are kept (STR-16). */
const RETENTION_MS = 12 * 60 * 60 * 1000;
/**
 * Max size of the stored list in bytes of JSON. Well below the 5 MB addon
 * limit so the `clips` key always keeps its room.
 */
const MAX_BYTES = 3 * 1024 * 1024;
/** Share of the oldest entries dropped when the server reports `quota_exceeded`. */
const QUOTA_TRIM_SHARE = 0.2;

/** Server storage key with the viewers who are in chat right now. */
const ONLINE_STORAGE_KEY = 'viewers_now';
/**
 * Max size of the online snapshot in bytes of JSON. Together with `viewers`
 * (3 MB) it leaves room for `clips` inside the 5 MB addon limit.
 */
const ONLINE_MAX_BYTES = 1024 * 1024;
/** Rough size of one viewer inside the snapshot, used to cut an oversized list. */
const ONLINE_VIEWER_BYTES = 80;

/** Viewer who is in chat at the moment of a snapshot. */
export type OnlineViewer = {
  /** Twitch user id. */
  uid: string;
  /** Twitch login: lowercase account name (`l` = login). */
  l: string;
  /** Display name: the nickname as the viewer wrote it, with their own letter case (`n` = name). */
  n: string;
};

/** Value of the `viewers_now` key. */
export type OnlineSnapshot = {
  /** When the chatters list was received from Twitch (ISO 8601). */
  at: string;
  /** Real number of viewers in chat, even when `viewers` was cut. */
  count: number;
  /** Viewers in chat at `at`. */
  viewers: OnlineViewer[];
  /** True when `viewers` holds only a part of `count` because of the size limit. */
  truncated: boolean;
  /** True after the addon stopped watching the chat: `viewers` is then empty and not a real chat state. */
  stopped: boolean;
};

/** True once a snapshot was written, so a stop knows to mark it as stopped. */
let onlineWritten = false;

/** One visit of a viewer to the chat. */
export type ViewerVisit = {
  /** Twitch user id. */
  uid: string;
  /** Twitch login: lowercase account name (`l` = login). */
  l: string;
  /** Display name: the nickname as the viewer wrote it, with their own letter case (`n` = name). */
  n: string;
  /** When the viewer entered the chat (ISO 8601). */
  joined_at: string;
  /** When the viewer left the chat (ISO 8601); null while still present. */
  left_at: string | null;
};

/** Visits stored on the server, newest first. */
let visits: ViewerVisit[] = [];
/** Open visits (viewer is in chat) by Twitch user id. */
let open = new Map<string, ViewerVisit>();
/** True when `visits` differs from what was last written. */
let dirty = false;
/** Incremented on every start and stop so that outdated runs exit. */
let generation = 0;
/** Serializes storage calls so a start never reads data before a stop wrote it. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs a storage task after all previous ones.
 * @param task Async task.
 * @example
 * await enqueue(async () => serverStorage.get('viewers'));
 */
const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
};

/**
 * Drops entries older than the retention window and the oldest ones above the
 * size budget.
 * @example
 * prune();
 */
const prune = () => {
  const border = Date.now() - RETENTION_MS;
  const fresh = visits.filter(visit => {
    const last = Date.parse(visit.left_at ?? visit.joined_at);
    return visit.left_at === null || last >= border;
  });
  let size = JSON.stringify(fresh).length;
  while (size > MAX_BYTES && fresh.length > 0) {
    // About 120 bytes per entry; trim in steps to avoid re-measuring each time.
    const cut = Math.max(1, Math.ceil((size - MAX_BYTES) / 120));
    fresh.splice(fresh.length - cut, cut);
    size = JSON.stringify(fresh).length;
  }
  if (fresh.length !== visits.length) {
    visits = fresh;
    dirty = true;
  }
};

/**
 * Writes the list to the server when it changed.
 * @param run Generation of the caller; outdated runs write nothing.
 * @example
 * await flush(generation);
 */
const flush = async (run: number) => {
  if (!dirty || run !== generation) {
    return;
  }
  prune();
  let result = await serverStorage.set(STORAGE_KEY, visits);
  if (!result.success && result.error === 'quota_exceeded') {
    visits = visits.slice(
      0,
      Math.floor(visits.length * (1 - QUOTA_TRIM_SHARE))
    );
    result = await serverStorage.set(STORAGE_KEY, visits);
  }
  if (!result.success) {
    console.warn('Twitch viewers: server storage write failed:', result.error);
    return;
  }
  dirty = false;
};

/**
 * Writes who is in chat right now under the `viewers_now` key. Written on
 * every poll, so `at` also shows that the addon is alive.
 * @param run Generation of the caller; outdated runs write nothing.
 * @param chatters Current chatters keyed by Twitch user id.
 * @param at When the chatters list was received (ISO 8601).
 * @example
 * await writeOnline(generation, new Map([['1', { login: 'a', name: 'A' }]]), new Date().toISOString());
 */
const writeOnline = async (
  run: number,
  chatters: Map<string, { login: string; name: string }>,
  at: string
) => {
  if (run !== generation) {
    return;
  }
  const maxViewers = Math.floor(ONLINE_MAX_BYTES / ONLINE_VIEWER_BYTES);
  const viewers: OnlineViewer[] = [];
  for (const [userId, user] of chatters) {
    if (viewers.length >= maxViewers) {
      break;
    }
    viewers.push({ uid: userId, l: user.login, n: user.name });
  }
  const snapshot: OnlineSnapshot = {
    at,
    count: chatters.size,
    viewers,
    truncated: viewers.length < chatters.size,
    stopped: false,
  };
  const result = await serverStorage.set(ONLINE_STORAGE_KEY, snapshot);
  if (!result.success) {
    console.warn('Twitch viewers: online snapshot write failed:', result.error);
    return;
  }
  onlineWritten = true;
};

/**
 * Loads the stored list and closes visits left open by a previous session.
 * @example
 * await startViewerActivity();
 */
export const startViewerActivity = async () => {
  generation++;
  const run = generation;
  open = new Map();
  visits = [];
  dirty = false;

  await enqueue(async () => {
    const saved = await serverStorage.get<ViewerVisit[]>(STORAGE_KEY);
    if (run !== generation) {
      return;
    }
    if (!saved.success) {
      console.warn('Twitch viewers: server storage read failed:', saved.error);
      return;
    }
    const now = new Date().toISOString();
    visits = (Array.isArray(saved.value) ? saved.value : []).map(visit => {
      if (visit.left_at !== null) {
        return visit;
      }
      // The previous session ended without seeing the viewer leave.
      dirty = true;
      return { ...visit, left_at: now };
    });
  });
};

/**
 * Closes every open visit, writes the list and forgets the cached state.
 * @example
 * stopViewerActivity();
 */
export const stopViewerActivity = () => {
  generation++;
  const hadOnline = onlineWritten;
  onlineWritten = false;
  if (visits.length === 0 && open.size === 0 && !hadOnline) {
    return;
  }
  const now = new Date().toISOString();
  for (const visit of open.values()) {
    visit.left_at = now;
    dirty = true;
  }
  open = new Map();
  if (dirty) {
    // A restart resets the module state at once, so write a snapshot.
    const snapshot = visits;
    dirty = false;
    void enqueue(async () => {
      const result = await serverStorage.set(STORAGE_KEY, snapshot);
      if (!result.success) {
        console.warn('Twitch viewers: final write failed:', result.error);
      }
    });
  }
  if (hadOnline) {
    // Nobody watches the chat any more, so the old list must not look current.
    const stopped: OnlineSnapshot = {
      at: now,
      count: 0,
      viewers: [],
      truncated: false,
      stopped: true,
    };
    void enqueue(async () => {
      const result = await serverStorage.set(ONLINE_STORAGE_KEY, stopped);
      if (!result.success) {
        console.warn('Twitch viewers: stop snapshot failed:', result.error);
      }
    });
  }
};

/**
 * Applies a new chatters snapshot: a viewer missing from `open` entered, an
 * open viewer missing from the snapshot left. A returning viewer gets a new
 * entry.
 * @param chatters Current chatters keyed by Twitch user id.
 * @example
 * await recordViewerSnapshot(new Map([['1', { login: 'a', name: 'A' }]]));
 */
export const recordViewerSnapshot = async (
  chatters: Map<string, { login: string; name: string }>
) => {
  const run = generation;
  const now = new Date().toISOString();

  for (const [userId, visit] of open) {
    if (!chatters.has(userId)) {
      visit.left_at = now;
      open.delete(userId);
      dirty = true;
    }
  }

  const entered: ViewerVisit[] = [];
  for (const [userId, user] of chatters) {
    if (open.has(userId)) {
      continue;
    }
    const visit: ViewerVisit = {
      uid: userId,
      l: user.login,
      n: user.name,
      joined_at: now,
      left_at: null,
    };
    open.set(userId, visit);
    entered.push(visit);
  }
  if (entered.length > 0) {
    visits = [...entered.reverse(), ...visits];
    dirty = true;
  }

  try {
    await enqueue(() => flush(run));
    await enqueue(() => writeOnline(run, chatters, now));
  } catch (error) {
    console.warn('Twitch viewers sync failed:', error);
  }
};
