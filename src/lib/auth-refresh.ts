/**
 * Coordinated session refresh (#294).
 *
 * WHY. Two callers can recover a session: the bootstrap (an expired access token found at page load) and the keep-alive
 * timer. Before this module only the timer took the Web Lock; the bootstrap called `/auth/refresh` directly, so a single
 * logical recovery could become several requests: React Strict Mode runs the mount effect twice in development
 * (`/me, /me, /refresh, /refresh`), and every additional browser tab loading at the same time did the same. The server is
 * idempotent for a retry of the SAME refresh token inside its 60 s recovery window (#291: a concurrent loser reuses the
 * winner's encrypted successor), so such duplicates are not fatal, but they are wasted rotations that the client must not
 * depend on, and a duplicate whose answer was misread as "signed out" would drop a valid session.
 *
 * WHAT. One coordinator per AuthProvider (so Strict Mode's re-run shares it) with two layers:
 *
 *  1. SAME CONTEXT: single-flight. While a refresh is in flight every caller joins that SAME promise and receives the same
 *     outcome (success or failure). A local promise is NOT cross-tab coordination and is not presented as such.
 *  2. ACROSS CONTEXTS (tabs): an exclusive Web Lock around the whole recovery. A waiter that acquires the lock after a peer's
 *     refresh does not rotate again: it asks the authoritative state (`/me`) whether it is already signed in. Cookies are
 *     shared by all tabs, so that answer is the truth; the timestamp marker only decides WHEN asking is worthwhile, it is never
 *     treated as proof that a peer succeeded.
 *
 * WITHOUT Web Locks (unsupported browser, or a lock manager that rejects before granting the lock) cross-tab serialisation is impossible. The path is explicit, not silent: same-context
 * single-flight still applies, and when a refresh is rejected the coordinator verifies with `/me` before concluding "signed
 * out" (a peer may have rotated first). Residual risk there: two tabs may both send a refresh at the same instant; the server
 * admits one rotation and answers the other with the same successor (recovery window), so neither tab loses the session.
 *
 * Safe under rotation: this module only REDUCES the number of refresh requests; it never retries a refresh, never reuses a
 * token, never reads or logs a token or cookie value, and a failed refresh never triggers another one.
 */
export const REFRESH_LOCK_NAME = "aquaveda-auth-refresh";
export const REFRESH_COORDINATION_KEY = "aquaveda-auth-refreshed-at";

export type RefreshOutcome<U> = {
  user: U;
  /** true: THIS context rotated the session. false: it adopted a session a peer (or the cookie jar) already had. */
  rotated: boolean;
  /** When the session was last refreshed (ms since epoch): now if rotated, the peer's marker (or now) if adopted. */
  completedAt: number;
};

export type RefreshCoordinatorDeps<U> = {
  /** POST /auth/refresh. Resolves the user, or rejects. */
  refresh: () => Promise<U>;
  /** GET /auth/me. Resolves the signed-in user or null. */
  getCurrentUser: () => Promise<U | null>;
  /** The server's expected "session is gone" answer (401 REFRESH_FAILED). */
  isExpectedRejection: (error: unknown) => boolean;
  now?: () => number;
  /** Resolved at CALL time (so tests and late-defined globals work). */
  getLocks?: () => Pick<LockManager, "request"> | undefined | null;
  getStorage?: () => Pick<Storage, "getItem" | "setItem"> | undefined | null;
};

const defaultLocks = () => (typeof navigator !== "undefined" ? navigator.locks : undefined);
const defaultStorage = () => {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined; // access can throw when storage is blocked
  }
};

export function createRefreshCoordinator<U>(deps: RefreshCoordinatorDeps<U>) {
  const now = deps.now ?? Date.now;
  const getLocks = deps.getLocks ?? defaultLocks;
  const getStorage = deps.getStorage ?? defaultStorage;
  let inflight: Promise<RefreshOutcome<U>> | null = null;

  /** `null` when storage is unusable (then the marker says nothing, in either direction). */
  const readMarker = (): number | null => {
    try {
      const storage = getStorage();
      if (!storage) return null;
      const raw = storage.getItem(REFRESH_COORDINATION_KEY);
      const value = raw ? Number(raw) : 0;
      return Number.isFinite(value) ? value : 0;
    } catch {
      return null;
    }
  };
  const writeMarker = () => {
    try {
      getStorage()?.setItem(REFRESH_COORDINATION_KEY, String(now()));
    } catch {
      // Storage can be disabled; Web Locks (where present) still serialise.
    }
  };

  async function recover(since: number, locked: boolean): Promise<RefreshOutcome<U>> {
    const marker = readMarker();
    // A peer MAY have refreshed since this cycle began: the marker moved, or it cannot be read at all.
    const peerMayHaveRotated = marker === null || marker > since;
    if (peerMayHaveRotated && locked) {
      const current = await deps.getCurrentUser();
      if (current) return { user: current, rotated: false, completedAt: Math.max(marker ?? 0, since) || now() };
    }
    try {
      const user = await deps.refresh();
      writeMarker();
      return { user, rotated: true, completedAt: now() };
    } catch (error) {
      // No lock means no serialisation: before concluding "signed out", ask whether a peer got there first.
      if (!locked && deps.isExpectedRejection(error)) {
        const current = await deps.getCurrentUser();
        if (current) return { user: current, rotated: false, completedAt: now() };
      }
      throw error;
    }
  }

  /**
   * Run the recovery under the Web Lock. If the lock manager rejects BEFORE our callback ever ran (the lock could not be
   * acquired in this context: sandboxed frame, SecurityError, ...), Web Locks are unusable here and we take the SAME explicit
   * verified fallback as "no Web Locks". If the callback DID run, any rejection is the recovery's own outcome and is rethrown
   * as is: a refresh that actually started is never repeated.
   */
  async function lockedRecover(
    locks: Pick<LockManager, "request">,
    since: number,
  ): Promise<RefreshOutcome<U>> {
    let entered = false;
    try {
      return await locks.request(REFRESH_LOCK_NAME, () => {
        entered = true;
        return recover(since, true);
      });
    } catch (error) {
      if (entered) throw error;
      return recover(since, false);
    }
  }

  return {
    /**
     * `since`: when the caller's recovery cycle started (bootstrap: the page load; timer: the last refresh). Concurrent callers
     * share the first caller's operation.
     */
    refresh(options: { since: number }): Promise<RefreshOutcome<U>> {
      if (inflight) return inflight;
      const locks = getLocks();
      const operation = locks ? lockedRecover(locks, options.since) : recover(options.since, false);
      inflight = Promise.resolve(operation).finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}
