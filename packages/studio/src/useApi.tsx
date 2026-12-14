import { useCallback, useEffect, useRef, useState } from 'react';

const REFRESH_MS = 10_000;

export type ReloadResult<T> =
  | { ok: true; data: T; etag?: string }
  | { ok: false; status: number; error: string };

export type Resource<T> = {
  data?: T;
  error?: string;
  etag?: string;
  /** True only when the most recent settled request for `path` succeeded (or was committed). */
  lastOk: boolean;
  /** Invalidate cached confirmation and discard any older in-flight GETs while keeping displayed data. */
  invalidateOk: () => void;
  reload: () => Promise<void>;
  /** Fetch right now and report whether a fresh 2xx response actually arrived. */
  fetchFresh: () => Promise<ReloadResult<T>>;
  /**
   * Commit an authoritative snapshot produced by a local write (PUT).
   * Advances the monotonic request generation so any in-flight GET started
   * before this write is discarded when it arrives.
   */
  commit: (data: T, etag?: string) => void;
};

/**
 * GET `path`, again when the page regains focus and every 10 seconds while visible.
 * A network failure or 5xx is temporary and keeps the data already loaded. A 4xx means the record
 * itself is wrong: `error` is set even after a success, and lists can still use the last `data`.
 * `etag` is the revision of the last good response; `reload` fetches right now.
 */
export function useApi<T>(path: string): Resource<T> {
  const [state, setState] = useState<{ path: string; data?: T; error?: string; etag?: string; text?: string; lastOk: boolean }>({
    path,
    lastOk: false,
  });
  const loadRef = useRef<() => Promise<ReloadResult<T>>>(() => Promise.resolve({ ok: false, status: 0, error: '' }));
  const commitRef = useRef<(data: T, etag?: string) => void>(() => undefined);
  const invalidateRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let live = true;
    let busy = false;
    let latest = 0;

    async function load(force = false): Promise<ReloadResult<T>> {
      if (busy && !force) return { ok: false, status: 0, error: '' };
      busy = true;
      // A forced reload (or local commit) wins over any request already on its way.
      const seq = ++latest;
      try {
        const response = await fetch(path, { cache: 'no-store' });
        const text = await response.text();
        const body = JSON.parse(text);
        if (!live || seq !== latest) return { ok: false, status: 0, error: '' };
        const etag = response.headers.get('ETag') ?? undefined;
        if (response.ok) {
          // Unchanged responses keep the same objects, so nothing re-renders.
          setState(old => {
            if (old.path === path && old.text === text && old.etag === etag && old.error === undefined && old.lastOk) return old;
            return { path, text, data: body as T, etag, lastOk: true };
          });
          return { ok: true, data: body as T, etag };
        }
        const message = String(body?.error?.message ?? response.status);
        setState(old => {
          const loaded = old.path === path ? old.data : undefined;
          if (response.status >= 500 && loaded !== undefined) {
            return old.lastOk ? { ...old, lastOk: false } : old;
          }
          if (old.path === path && old.text === text && old.etag === etag && !old.lastOk) return old;
          return { path, text, data: loaded, etag: old.etag, error: message, lastOk: false };
        });
        return { ok: false, status: response.status, error: message };
      } catch {
        // Keep what is shown; mark the latest fetch as unsuccessful until a later refresh succeeds.
        if (live && seq === latest) {
          setState(old => (old.path === path && old.lastOk ? { ...old, lastOk: false } : old));
        }
        return { ok: false, status: 0, error: '' };
      } finally {
        if (seq === latest) busy = false;
      }
    }

    loadRef.current = () => load(true);
    commitRef.current = (data, etag) => {
      if (!live) return;
      latest++;
      busy = false;
      setState({ path, data, etag, text: undefined, error: undefined, lastOk: true });
    };
    invalidateRef.current = () => {
      if (!live) return;
      latest++;
      busy = false;
      setState(old => (old.path === path && old.lastOk ? { ...old, lastOk: false } : old));
    };

    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path]);

  const reload = useCallback(async () => { await loadRef.current(); }, []);
  const fetchFresh = useCallback(() => loadRef.current(), []);
  const commit = useCallback((data: T, etag?: string) => { commitRef.current(data, etag); }, []);
  const invalidateOk = useCallback(() => { invalidateRef.current(); }, []);
  return state.path === path
    ? { data: state.data, error: state.error, etag: state.etag, lastOk: state.lastOk, invalidateOk, reload, fetchFresh, commit }
    : { lastOk: false, invalidateOk, reload, fetchFresh, commit };
}
