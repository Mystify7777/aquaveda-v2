export const AUTH_STATUSES = [
    "initializing",
    "authenticated",
    "anonymous",
    "session-failure",
    "unavailable",
    // Hard-suspended account recognized at bootstrap (#251): the session is not
    // "authenticated" for the application surface, and not anonymous either.
    "suspended",
];

// Cold-start recovery applies only to the initial session bootstrap, never runtime refresh.
export const AUTH_BOOTSTRAP_MAX_ELAPSED_MS = 75_000;
export const AUTH_BOOTSTRAP_INITIAL_DELAY_MS = 1_000;
export const AUTH_BOOTSTRAP_MAX_DELAY_MS = 15_000;
export const AUTH_BOOTSTRAP_JITTER_RATIO = 0.2;

/**
 * Account states the frontend interprets (#251). Everything else (ACTIVE, absent,
 * or a state the UI does not model yet, e.g. DELETION_PENDING) is "no restriction
 * known": the backend stays the authority and per-request codes (#248) still apply.
 */
const RESTRICTION_BY_ACCOUNT_STATE = Object.freeze({
    MUTED: "muted",
    HARD_SUSPENDED: "suspended",
});

export function restrictionForAccountState(accountState) {
    return typeof accountState === "string" &&
        Object.hasOwn(RESTRICTION_BY_ACCOUNT_STATE, accountState)
        ? RESTRICTION_BY_ACCOUNT_STATE[accountState]
        : null;
}

/** A refresh answered with the explicit suspension code (hard-suspension.md). */
export function isAccountSuspendedRejection(error) {
    return (
        error?.kind === "http" &&
        error.status === 403 &&
        error.code === "ACCOUNT_SUSPENDED"
    );
}

const SUSPENDED_RESULT = Object.freeze({ status: "suspended", user: null, restriction: "suspended" });

/** MUTED stays authenticated (read access, not logged out); HARD_SUSPENDED does not. */
export function sessionResultForUser(user) {
    const restriction = restrictionForAccountState(user?.accountState);
    if (restriction === "suspended") return { ...SUSPENDED_RESULT };
    return restriction
        ? { status: "authenticated", user, restriction }
        : { status: "authenticated", user };
}

export function isExpectedRefreshRejection(error) {
    return (
        error?.kind === "http" &&
        error.status === 401 &&
        error.code === "REFRESH_FAILED"
    );
}

export function statusForInitializationFailure(error) {
    return error?.kind === "network" ? "unavailable" : "session-failure";
}

export async function initializeAuthSession({ getCurrentUser, refreshSession }) {
    try {
        const currentUser = await getCurrentUser();
        if (currentUser) return sessionResultForUser(currentUser);

        let refreshedUser;
        try {
            refreshedUser = await refreshSession();
        } catch (error) {
            if (error?.kind === "network") throw error;
            if (isAccountSuspendedRejection(error)) return { ...SUSPENDED_RESULT };
            if (!isExpectedRefreshRejection(error)) throw error;
        }

        if (refreshedUser) {
            // /refresh does not report account state; learn it from /me. Best
            // effort: a failure here never downgrades a session that just refreshed.
            try {
                const resolved = await getCurrentUser();
                if (resolved) return sessionResultForUser(resolved);
            } catch {
                // fall through to the refreshed user
            }
            return sessionResultForUser(refreshedUser);
        }

        return { status: "anonymous", user: null };
    } catch (error) {
        return {
            status: statusForInitializationFailure(error),
            user: null,
        };
    }
}

function defaultSleep(ms, signal) {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve(false);
            return;
        }

        const abort = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            resolve(false);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve(true);
        }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

/**
 * Bounded cold-start recovery for the initial /me + /refresh bootstrap only.
 * The elapsed-time budget includes backoff and request time. Injected clock,
 * randomness and sleep keep the policy deterministic in tests.
 */
export async function initializeAuthSessionWithRetry({
    getCurrentUser,
    refreshSession,
    maxElapsedMs = AUTH_BOOTSTRAP_MAX_ELAPSED_MS,
    initialDelayMs = AUTH_BOOTSTRAP_INITIAL_DELAY_MS,
    maxDelayMs = AUTH_BOOTSTRAP_MAX_DELAY_MS,
    jitterRatio = AUTH_BOOTSTRAP_JITTER_RATIO,
    sleep = defaultSleep,
    now = () => Date.now(),
    random = () => Math.random(),
    signal,
}) {
    const startedAt = now();
    let result = await initializeAuthSession({ getCurrentUser, refreshSession });
    let attempt = 0;

    while (result.status === "unavailable" && !signal?.aborted) {
        const elapsed = Math.max(0, now() - startedAt);
        const remaining = maxElapsedMs - elapsed;
        if (remaining <= 0) break;

        const baseDelay = Math.min(initialDelayMs * (2 ** attempt), maxDelayMs);
        const jitter = 1 + ((Math.min(1, Math.max(0, random())) * 2) - 1) * jitterRatio;
        const delay = Math.min(Math.max(0, Math.round(baseDelay * jitter)), maxDelayMs, remaining);
        if (delay <= 0) break;

        const completed = await sleep(delay, signal);
        if (completed === false || signal?.aborted) break;
        if (now() - startedAt >= maxElapsedMs) break;

        attempt += 1;
        result = await initializeAuthSession({ getCurrentUser, refreshSession });
    }

    return result;
}

/**
 * Bounded retry wrapper for the existing /me + /refresh bootstrap contract.
 * Only an explicit "unavailable" result is retried; anonymous and
 * session-failure remain terminal. The final result preserves the classifier.
 */
export async function initializeAuthSessionWithRetry({
    getCurrentUser,
    refreshSession,
    retryDelays = AUTH_BOOTSTRAP_RETRY_DELAYS_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
    let result = await initializeAuthSession({ getCurrentUser, refreshSession });

    for (const delay of retryDelays) {
        if (result.status !== "unavailable") break;
        await wait(delay, sleep);
        result = await initializeAuthSession({ getCurrentUser, refreshSession });
    }

    return result;
}
