# Session refresh coordination (#294)

## Problem (diagnosed, not assumed)

A session can be recovered by two callers: the **bootstrap** (access token expired at page load) and the **keep-alive timer**. Only the timer
took the cross-tab Web Lock; the bootstrap called `POST /auth/refresh` directly. Reproduced deterministically (real provider and client, `fetch`
stubbed, strict single-use server model):

| Scenario (old code) | Requests | Result |
| --- | --- | --- |
| One tab, no Strict Mode | `/me, /refresh` | correct |
| React Strict Mode (the double effect of `next dev`) | `/me, /me, /refresh, /refresh` (overlapping) | the loser's 401 was applied last: UI **anonymous** with a valid server session |
| Two tabs loading together | two refreshes | one tab authenticated, the other **anonymous** |

Production with one tab sends one refresh; duplicates come from Strict Mode (development) and from several tabs. Which of the two a given screenshot
showed cannot be established from the screenshot alone. The server (#291) is idempotent for a retry of the same refresh token inside a 60 s recovery
window, so duplicates are normally absorbed there; the client must not depend on that window.

A second, independent defect was found in the timer path: a refresh in flight while the user logs in again (or a terminal 401 for the old session)
could overwrite or **sign out the newer session**.

There is no generic 401-recovery or retry in the API client, so no refresh recursion path exists (asserted by tests).

## Design (`src/lib/auth-refresh.ts`, one coordinator per `AuthProvider`)

1. **Same context: single-flight.** Concurrent callers (bootstrap run twice by Strict Mode, bootstrap plus timer, focus plus visibility) join one promise and
   get one shared outcome (success or failure). A local promise is not presented as cross-tab coordination.
2. **Across tabs: exclusive Web Lock** `aquaveda-auth-refresh` around the whole recovery, for bootstrap and timer alike. A waiter that acquires the lock after
   a peer refreshed asks the **authoritative state** (`/me`, cookies are shared) and adopts it instead of rotating again. The `localStorage` marker only decides
   *when* asking is worthwhile (marker newer than this cycle, or unreadable); it is never proof that a peer succeeded. An uncontended refresh costs no extra request.
3. **No Web Locks (explicit fallback):** this also covers a lock manager that **rejects before granting the lock** (sandboxed frame, `SecurityError`); a refresh that
   already started under the lock is never repeated. Single-flight still applies; an expected rejection is **verified with `/me` before concluding "signed out"**. Residual
   risk: two tabs may send a refresh at the same instant; the server admits one rotation and answers the other with the same successor, so neither loses the session.
   If `/me` itself fails during that verification, its (transient) error is surfaced, never "signed out", so the caller retries with the existing bounded backoff.
4. **Supersession:** a keep-alive refresh records the auth generation when it starts. If a login, logout or manual retry happened meanwhile, its result is
   discarded (success or failure) and the normal schedule resumes: a stale refresh can neither overwrite nor sign out a newer session.
5. **Unchanged:** terminal 4xx (except 408/429) clears client state; network, timeout, 408, 429 and 5xx keep the bounded backoff; no refresh is ever retried by the
   coordinator; no token or cookie value is read or logged; backend rotation, replay handling and session invalidation are untouched.

Tests: `auth-refresh.test.ts` (coordinator), `auth-provider.coordination.test.tsx` (end to end against a strict single-use server), `auth-provider.supersede.test.tsx`.
