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

/** One visit of a viewer to the chat. */
export type ViewerVisit = {
  /** Twitch user id. */
  user_id: string;
  /** Twitch login. */
  login: string;
  /** Display name. */
  name: string;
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
  if (visits.length === 0 && open.size === 0) {
    return;
  }
  const now = new Date().toISOString();
  for (const visit of open.values()) {
    visit.left_at = now;
    dirty = true;
  }
  open = new Map();
  if (!dirty) {
    return;
  }
  // A restart resets the module state at once, so write a snapshot.
  const snapshot = visits;
  dirty = false;
  void enqueue(async () => {
    const result = await serverStorage.set(STORAGE_KEY, snapshot);
    if (!result.success) {
      console.warn('Twitch viewers: final write failed:', result.error);
    }
  });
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
      user_id: userId,
      login: user.login,
      name: user.name,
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
  } catch (error) {
    console.warn('Twitch viewers sync failed:', error);
  }
};
