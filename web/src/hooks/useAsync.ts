import { ApiError } from "@/lib/api";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCached, readCache } from "./queryCache";
export { clearAsyncCache } from "./queryCache";

interface AsyncState<T> {
  data: T | undefined;
  loading: boolean;
  error: Error | null;
}

const DEFAULT_CACHE_STALE_MS = 30_000;

/**
 * Minimal async-data hook with manual refetch and cache-friendly dependency
 * tracking. We bake our own instead of pulling SWR so the bundle stays tiny
 * and the SSE invalidation flow stays explicit.
 */
export function useAsync<T>(
  fetcher: () => Promise<T>,
  deps: ReadonlyArray<unknown>,
  options: {
    cacheKey?: string;
    staleTimeMs?: number;
    retainOnError?: boolean;
  } = {},
): AsyncState<T> & { refetch: () => void } {
  const [state, setState] = useState<AsyncState<T>>({
    data: undefined,
    loading: true,
    error: null,
  });

  const latestRunId = useRef(0);

  const load = useCallback(
    (force: boolean) => {
      const runId = ++latestRunId.current;
      const cached = options.cacheKey
        ? readCache<T>(options.cacheKey)
        : undefined;
      setState((prev) => ({
        data: cached?.data ?? prev.data,
        loading: true,
        error: null,
      }));
      const request = options.cacheKey
        ? fetchCached(
            options.cacheKey,
            fetcher,
            force,
            options.staleTimeMs ?? DEFAULT_CACHE_STALE_MS,
          )
        : Promise.resolve().then(() => {
            // An unmount or immediate replacement (including Strict Mode
            // remounts) can cancel an uncached read before it hits the wire.
            if (runId !== latestRunId.current) return;
            return fetcher();
          });
      request
        .then((data) => {
          if (runId !== latestRunId.current) return;
          setState({ data, loading: false, error: null });
        })
        .catch((err: unknown) => {
          if (runId !== latestRunId.current) return;
          setState((previous) => ({
            ...previous,
            data:
              options.retainOnError &&
              !(err instanceof ApiError && [401, 403].includes(err.status))
                ? previous.data
                : undefined,
            loading: false,
            error: err instanceof Error ? err : new Error(String(err)),
          }));
        });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [options.cacheKey, options.staleTimeMs, options.retainOnError, ...deps],
  );

  const refetch = useCallback(() => {
    load(true);
  }, [load]);

  useEffect(() => {
    load(false);
    return () => {
      latestRunId.current++;
    };
  }, [load]);

  return { ...state, refetch };
}
