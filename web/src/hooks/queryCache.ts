interface CachedQuery<T> {
  data: T | undefined;
  error: Error | null;
  updatedAt: number;
  inFlight: Promise<T> | null;
  inFlightForced: boolean;
  inFlightStarted: boolean;
  invalidated: boolean;
  generation: number;
}

const queryCache = new Map<string, CachedQuery<unknown>>();

export function readCache<T>(key: string): CachedQuery<T> | undefined {
  return queryCache.get(key) as CachedQuery<T> | undefined;
}

export function fetchCached<T>(
  key: string,
  fetcher: () => Promise<T>,
  force: boolean,
  staleTimeMs: number,
): Promise<T> {
  let entry = readCache<T>(key);
  if (!entry) {
    entry = {
      data: undefined,
      error: null,
      updatedAt: 0,
      inFlight: null,
      inFlightForced: false,
      inFlightStarted: false,
      invalidated: false,
      generation: 0,
    };
    queryCache.set(key, entry);
  }

  if (
    !force &&
    entry.data !== undefined &&
    Date.now() - entry.updatedAt < staleTimeMs
  ) {
    return Promise.resolve(entry.data);
  }
  if (
    entry.inFlight &&
    (!entry.inFlightStarted || (!force && !entry.invalidated))
  )
    return entry.inFlight;

  // Supersede an initial read immediately. For an ongoing refresh, reserve
  // one trailing request now so later events and remounts can share it.
  const previous = entry.inFlightForced ? entry.inFlight : null;
  const generation = ++entry.generation;
  const request = (previous?.catch(() => undefined) ?? Promise.resolve())
    .then(() => {
      // A logout or access change must also discard queued reads.
      if (queryCache.get(key) !== entry) throw new Error("Read invalidated");
      if (entry!.inFlight === request) entry!.inFlightStarted = true;
      return fetcher();
    })
    .then((data) => {
      if (entry!.generation === generation) {
        entry!.data = data;
        entry!.error = null;
        entry!.updatedAt = Date.now();
      }
      return data;
    })
    .catch((error: unknown) => {
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      if (entry!.generation === generation) entry!.error = normalized;
      throw normalized;
    })
    .finally(() => {
      if (entry!.inFlight === request) {
        entry!.inFlight = null;
        entry!.inFlightForced = false;
        entry!.inFlightStarted = false;
      }
    });
  entry.inFlight = request;
  entry.inFlightForced = force;
  entry.inFlightStarted = false;
  entry.invalidated = false;
  return request;
}

/** Discard stale data, keeping only the scheduling state of an active read. */
export function invalidateAsyncCache(key: string): void {
  const entry = queryCache.get(key);
  if (!entry?.inFlight) {
    queryCache.delete(key);
    return;
  }
  entry.data = undefined;
  if (entry.inFlightStarted) {
    // Even without an active listener, the old response must not warm
    // the cache or be shared with a view that mounts after this event.
    entry.invalidated = true;
    entry.generation++;
  }
}

/** Drop a cache family when an invalidation cannot name every affected key. */
export function invalidateAsyncCachePrefix(prefix: string): void {
  for (const key of queryCache.keys()) {
    if (key.startsWith(prefix)) invalidateAsyncCache(key);
  }
}

/** Drop all identity-bound data when the authenticated principal changes. */
export function clearAsyncCache(): void {
  queryCache.clear();
}
