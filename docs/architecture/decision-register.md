# Decision register

This is the single canonical decision register for AquaVeda v2,
consolidating decisions from the Domain Model, Persistence Design,
Phase D (service implementation), Authentication (architecture), and
Authorization & Ownership Policy milestones. It was previously split
across two files (`docs/domain/decision-register.md` and this file);
that split was accidental, not an intentional two-register
architecture, and the files had begun to drift. This document
supersedes both.

Domain Model milestone: produced through a staged review — full
entity-by-entity analysis → four decision clusters (Issue lifecycle,
Knowledge lifecycle, Issue↔Project, Recommendation), each proposed and
reviewed independently → cross-entity consistency review.

Persistence Design milestone: mapped the settled domain model onto
MongoDB/Mongoose without foreclosing anything left open above, then
underwent its own ADR assessment.

Phase D milestone: implemented and tested the five domain service
operations against the approved persistence schemas. Verified end-to-end
against real MongoDB, not just written — see below.

Authentication milestone: architecture reviewed and locked through four
rounds of proposal → correction (deployment topology, cookie transport,
security posture, scope boundary, session storage, JWT design, rotation
guarantee, logout semantics). Implementation Phases A–H are **complete,
reviewed, and verified for real against real MongoDB: 127/127 tests,
30 suites, 0 failures**. Phase G (Zod validation) added Zod schemas for
`register`/`login`. Phase H (cookie deployment config) resolved the
final deployment-dependent question: this deployment's topology is
genuine cross-site (frontend/backend on different registrable domains)
→ `SameSite=None` as the code default (corrected from an initial `lax`
default during review — see "🔒 Locked — Authentication, Phase H"
below), `Secure` forced whenever `SameSite=None`, `COOKIE_DOMAIN`
unset. Authentication is fully closed.

D-3a remains unresolved (see below) and is unaffected by Persistence
Design's, Phase D's, or Authentication's completion — this register is
not a record of a fully closed project state, only of the decisions
made so far.

## 🔒 Locked — Domain Model (see ADR-0003, ADR-0004, `domain-model.md`)

- Issue lifecycle: 5-state graph, transition authority, `resolverId !==
  verifierId`, EXPERT-only verification, `acknowledged` mandatory,
  failed-verification routes to `in_progress` only, `verified` terminal
  for V2.
- Knowledge lifecycle: `draft → pending_review → approved | rejected →
  draft`, EXPERT-only review authority, `reviewerId !== authorId`,
  mandatory rejection feedback, content locked during `pending_review`, no
  re-review of approved content in V2.
- Issue ↔ Project: `Issue 0..* Project`, immutable required origin
  reference, creation gated to Issue status ∈ `{acknowledged, in_progress,
  resolved, verified}`, independent ownership, independent lifecycles, no
  automatic Issue authority from Project membership.
- Recommendation: derived service output, no persistence, no
  ownership/lifecycle/authority, Invariant 7 as a service-boundary
  authority contract (not conflict detection), reasoning required on every
  response.
- Cross-entity principle: ownership, participation, contribution,
  governance, and domain verification are distinct and never inferred
  from one another without an explicit rule.

## 🔒 Locked — Persistence Design (see ADR-0005, ADR-0006, `persistence-design.md`)

- Five collections: User, Issue, Knowledge, Comment, Project. Recommendation
  is not persisted, confirming the Domain Model conclusion held under
  persistence-level scrutiny.
- `Issue.statusHistory` and `Knowledge.reviewHistory` are embedded
  subdocument arrays on their parent documents — not separate collections,
  not a shared generic history abstraction (consistent with the Domain
  Model milestone's rejection of a generic history primitive, ADR-0005).
- `Issue.statusHistory` includes the initial creation entry —
  `{fromStatus: null, toStatus: "open", actor: reportedBy, timestamp:
  createdAt}` — so it is the complete lifecycle log, not just
  post-creation transitions. `Knowledge.reviewHistory` records review
  decisions only (approve/reject), with no synthetic entry for
  `draft`/`pending_review`.
- Resolver, verifier, and reviewer identity live only inside history
  entries — no flat `resolvedBy`, `verifiedBy`, or `reviewer` field on
  either entity. The `resolved → verified` authorization check derives
  the resolver's identity by reading the most recent `statusHistory`
  entry at verification time, never from a stored field.
- Knowledge review-history embedding rests on a **V2 capacity assumption**
  (not domain-bounded, since revision cycles have no cap) — named
  reconsideration conditions are recorded in ADR-0005, not treated as
  permanent.
- Project↔Issue: reference held on `Project` (`originIssue`), not an array
  on `Issue` — avoids the same unbounded-array pattern already corrected
  once in v1 (`Issue.comments[]`).
- Project `contributors`: embedded `ObjectId` array. Explicitly does not
  grant, resolve, or imply any Issue lifecycle authority, and does not
  resolve D-3a.
- Comment `parentComment`: one-level nesting is a service/domain
  validation rule, not a schema constraint; no `parentComment` index
  proposed, since no established access pattern queries it directly.
- `Comment.refType` uses `"WIKI"` for Knowledge-targeted comments, not
  `"KNOWLEDGE"` — deliberate, carried forward from v1's proven API shape,
  not an inconsistency to "fix."
- Lifecycle transitions on Issue and Knowledge use conditional
  state-conditioned atomic writes (expected-state-gated updates), not a
  generic version field, for the currently identified concurrency class —
  scoped explicitly, not a blanket rejection of optimistic concurrency
  elsewhere.
- No multi-document transactions required under the current model — a
  direct consequence of embedded history and reference-only relationships,
  not an independent policy.
- `resolverId !== verifierId` and `reviewerId !== authorId` are service-
  layer invariants, not schema-enforceable — `immutable: true` on
  `reportedBy`/`author`/`originIssue` is defense-in-depth only, not the
  primary enforcement mechanism.
- Validation boundary split: Mongoose enforces structural GeoJSON shape
  only (`type: "Point"`, 2-tuple `coordinates`); geographic-range
  validation (longitude ∈ [-180, 180], latitude ∈ [-90, 90]) is owned by
  the Zod schema at the API boundary, not the Mongoose schema — see
  `server/src/validation/issue.validation.js`. Consistent with the
  general Zod-vs-Mongoose split in `persistence-design.md`: Zod validates
  input DTOs from the network, Mongoose enforces index-backed constraints
  and BSON-level storage shape, business logic lives in services.

## 🔒 Locked — Phase D (service implementation, verified)

Verified end-to-end against real MongoDB: `npm run verify:models`
(38/38), `npm run verify:validation` (44/44), `npm test` — full service
suite green, including all three concurrency tests (Issue
`open → acknowledged` race, Issue `resolved → verified` race, Knowledge
`approve`/`reject` race).

- **Five service operations implemented and tested**, one file per
  entity under `server/src/services/`:
  - `issue.service.js` — `createIssue`, `changeStatus`
  - `knowledge.service.js` — `createKnowledge`, `submitForReview`,
    `approve`, `reject`, `revise`
  - `comment.service.js` — `createComment`
  - `project.service.js` — `createProject`
- **Error contract**: one `DomainError` class, one `code` field.
  `DomainErrorCode` values: `VALIDATION_FAILED`, `NOT_FOUND`,
  `UNAUTHORIZED` (missing actor identity only), `FORBIDDEN` (identified
  actor, insufficient permission), `INVALID_STATE`, `INVALID_PARENT`,
  `TARGET_NOT_FOUND`, `STATE_RACE`, `AUTHORIZATION_POLICY_UNRESOLVED`
  (D-3a's concrete representation in code — see below).
- **`AUTHORIZATION_POLICY_UNRESOLVED` is D-3a made concrete.**
  `changeStatus()` throws this error, distinct from `FORBIDDEN`, for
  every attempt at `acknowledged → in_progress` or `in_progress →
  resolved`, unconditionally, for every role. No one can move an Issue
  past `acknowledged` through the service layer. This is working-as-
  designed, not a bug — do not close it by inventing a `REMEDIATOR`
  role, Project-membership authority, or any assignment model. D-3a is
  resolved only by a future Project/Act authorization design session.
- **Actor context boundary**: every service function takes
  `actorContext = { id, role }` as an opaque input. Services never
  decode JWTs, read headers, or query session state — authenticating a
  request and producing `actorContext` is Authentication's job, not
  Phase D's.
- **D-COMMENT-1 (locked)**: a reply must target the exact same
  `(refType, refId)` as its parent. Cross-target replies and
  reply-to-reply are both rejected. Implemented and tested.
- **CastError translation**: every service's first read of a
  caller-supplied ID is wrapped in try/catch, translating a malformed-ID
  Mongoose `CastError` into `DomainError(VALIDATION_FAILED)`, via the
  existing `wrapMongooseValidationError` helper already present in each
  file. Necessary because no Zod/route boundary exists yet to guarantee
  valid ID shape before services are called.
- **Env loading is anchored in `server/src/config/db.js`, not
  `server/src/server.js`.** `dotenv/config` is imported inside `db.js`
  itself, and `connectDB()` takes an explicit `{ envVar }` param
  (default `"MONGO_URI"`). Any code path that needs the database —
  `server.js` at app startup, `tests/helpers/testDb.js` at test
  setup, or any future script — gets a populated `process.env`
  automatically, because all of them ultimately import `db.js`.
  - **Problem this fixed:** `dotenv/config` was previously imported
    only in `server.js`. The test suite imports `db.js` directly via
    `testDb.js` and never touches `server.js`, so `process.env` was
    never populated when running `npm test` — failing with `Missing
    required environment variable: MONGO_URI` even though `.env` was
    correct and the app connected fine under `npm start`.
  - **Do not** remove the `dotenv/config` import from `db.js` as
    apparently-unused or redundant with `server.js`'s own import — it
    is the reason tests (and any other non-`server.js` entry point)
    receive environment variables at all.
- **Tests use `TEST_MONGO_URI`, never `MONGO_URI`, with an enforced
  guard, not just a convention.** `setupTestDb()` calls
  `connectDB({ envVar: "TEST_MONGO_URI" })` explicitly and throws
  before connecting if `TEST_MONGO_URI === MONGO_URI`. This is a
  runtime check, not documentation-only, specifically so a
  misconfigured `.env` can't cause a test run to operate on the
  development database.
- **Test discovery convention**: executable test files are named
  `*.test.js` anywhere under `server/tests/`, run via
  `node --test --test-concurrency=1 "tests/**/*.test.js"`. Non-test
  helpers (e.g. `tests/helpers/testDb.js`) are excluded by the glob,
  not by naming discipline alone.

## 🔒 Locked — Authentication (architecture locked; Phases A–H complete, reviewed, and verified for real — 127/127 tests, 30 suites)

Full derivation, options considered, and rejected alternatives:
`docs/architecture/authentication-milestone-review-draft.md`,
`authentication-scope-boundary-analysis.md`,
`authentication-session-storage-design.md`,
`authentication-architecture-decision-report.md`, and the implementation
narrative in `authentication-implementation-plan.md`.

**Implementation status**: `authentication-implementation-plan.md`'s
Phases A (dependency/config foundation), B (Session persistence), C
(auth service layer), D (token/credential utilities), E (middleware),
and F (routes + `app.js` wiring) are complete, reviewed, and verified
against real MongoDB — `npm run verify:models` 44/44, `npm run
verify:validation` 44/44, `npm test` **113/113**, including the strict
single-use-refresh concurrency test (exactly one of two simultaneous
identical-token refresh attempts succeeds) and the middleware's
changed-role-reflected-freshly test (the same, still-valid access token
reflects a role change made after issuance — the concrete proof role is
never trusted from the token). Phase F's own review details, including
its required error-leak fix, are recorded further below.
Two real bugs were found and fixed during a focused post-implementation
review of Phases A–D before they were accepted as done: a registration
partial-failure ordering issue (token signing could fail after the
User/Session were already persisted, risking a permanently-stuck
account) and an unguarded `verifyPassword` crash path on a
malformed/corrupted stored hash (fixed with explicit hex and
scrypt-parameter validation, covered by 12 new tests). Phase E's own
review found no defects requiring correction — one style suggestion and
one architectural observation (database failures during role lookup
currently look identical to "not authenticated") were both explicitly
marked non-blocking, deferred to a future milestone if ever pursued.
`server/src/middleware/auth.js` was unit-tested but not yet wired into
the real Express request pipeline at the end of Phase E — confirmed as
an intentional Phase F dependency, not a Phase E gap.

**Phase F (routes + `app.js` wiring)** is implemented and reviewed.
`server/src/routes/auth.routes.js` provides the five-endpoint auth API,
grep-verified self-contained (a regex matching actual `from "..."`
import specifiers, not naive substring search — the naive version
false-positived on this router's own documentation prose) against
`issue.service.js`/`knowledge.service.js`/`comment.service.js`/
`project.service.js`. `app.js` now wires
`cookie-parser → cors → authMiddleware (global) → routes`. Two new
dependencies added: `cookie-parser`, `cors`.

Two service-contract gaps were found and fixed *before* wiring, not
patched around afterward: `refresh()` returned only tokens but the
route needs `{ user }` in its response (fixed by resolving the user
fresh, consistent with L11); `logout()` took a bare `sid` but a route
only ever has the raw refresh-token cookie (fixed to accept the raw
token and verify internally, staying idempotent for every failure
mode). Duration parsing (JWT lifetimes, `Session.expiresAt`, cookie
`maxAge`) was consolidated into one shared function rather than three
independently-written regexes that could silently drift apart.

Phase F's review required one fix: `sendDomainError()` originally
forwarded `err.message` for ANY error, including unmapped/unexpected
ones — a real risk of leaking raw Mongoose/library/internal detail to
a client. Fixed so only errors with a known, mapped `DomainErrorCode`
have their message forwarded; anything else is logged in full
server-side and always returns a fixed generic body. Verified with a
real, currently-reachable scenario (a non-string password reaching
`crypto.scrypt` with no Zod validation in front of it yet — that's
Phase G). Two smaller cleanup items were also applied: a misleading
cookie-path comment (`Path=/api/v1/auth` scopes the refresh cookie to
the whole auth namespace, not just the two routes that read it — cookie
paths are prefix-based, not a per-route allowlist) and three dedicated
CORS regression tests (allowed origin gets credentialed headers,
disallowed origin gets none, no-Origin requests aren't blocked).

**Verification status, stated precisely rather than assumed**: the
first real local run after the required fix caught two bugs — in the
*newly-added tests themselves*, not the implementation: an `/me` test
asserted a field `actorContext` never carries (by design, only
`{ id, role }` — the test was wrong), and a self-containment test's
naive substring search false-positived on the router's own explanatory
comment (fixed to match only real import statements, re-verified to
still catch a genuine violation). Both fixes verified standalone, then
confirmed with a full local re-run: **113/113, 0 failures, against real
MongoDB.**

(Bookkeeping note: an earlier claim of "114 tests" came from Claude's
own sandbox, which has no `mongod` — a connection-failure run there
counts a suite whose setup hook throws as one aggregate entry, distinct
from how later suites' children are tallied as `cancelled`, producing
an off-by-one artifact specific to that broken environment. Both
environments report identical `suites: 28`, confirming no test was
actually missing — 113 is the correct, real total, established by an
actual successful run.)

**Phase G (Zod validation)** is implemented and reviewed.
`server/src/validation/auth.validation.js` provides `registerSchema`
(name: trimmed, 1–100 chars; email: trimmed, lowercased, valid format;
password: 8–128 chars, no composition rules) and `loginSchema` (same
email canonicalization; password checked only for presence — does NOT
enforce registration password-length rules, since a login attempt must
still reach credential verification regardless of whether the password
satisfies today's registration policy). Wired into `/register` and
`/login` only, via `parsed.data` — not raw `req.body` — which is what
actually delivers the canonicalization forward. No schema added for
`/refresh`, `/logout`, or `/me`.

A real, currently-reachable bug was found and fixed during this phase,
not invented: `login()`'s `User.findOne({ email })` never normalized
casing (Mongoose's `lowercase: true` only fires on save, not on a query
filter), so a user could register with one casing and fail to log in
with another. Fixed with a local `canonicalizeEmail()` helper applied
in **both** `register()` and `login()` directly, not only in Zod —
necessary because every service function in this project is also
callable directly by tests, bypassing Zod/routes entirely.

Reviewed with three minor cleanup items, all applied: a stale
Phase-F-era "No Zod validation yet" comment in `auth.routes.js`, stale
"Phase C" labeling in `verify-validation.js`'s header/output (a
verification script shouldn't permanently encode milestone numbering),
and one route-level test that claimed to prove name-trimming but only
checked that registration succeeded — strengthened to assert the actual
returned (trimmed) name. `npm run verify:validation` confirmed
**63/63** offline after cleanup (44 original + 19 new). **Closed**:
full local `npm test` re-confirmation against real MongoDB came back
clean as part of the Phase H run below (127/127) — no Phase-G-specific
regression found.

Phase H (cookie deployment specifics — `SameSite`, `Domain`) is
implemented, locked, and **verified for real: 127/127 tests, 30 suites,
against real MongoDB**. See "🔒 Locked — Authentication, Phase H" above
for the resolved values.

- **Deployment topology**: Topology B — frontend and backend deploy
  independently; the browser talks to the API over HTTPS as a separate
  deployment unit. Cookie/CORS configuration must be correct for genuine
  cross-origin operation, not tuned loosely for local same-origin
  convenience.
- **Browser token transport**: HttpOnly cookies only, for both access
  and refresh tokens. No `localStorage`, no `sessionStorage`, no
  frontend-managed bearer headers, ever.
- **Cookie attributes**: `HttpOnly: true` (all environments) and
  `Secure: true` (production, and now also whenever `SameSite=None`)
  are locked outright. `Path` is locked (`/` for access, the auth
  namespace for refresh). `SameSite`/`Domain` were deployment-dependent
  and are now resolved (Phase H, above): **`SameSite` does not default
  to "cross-site" merely because Topology B separates the
  deployments** — the relevant fact is *registrable domain*, not
  deployment independence. This deployment's frontend/backend are
  confirmed to be on genuinely different registrable domains, so
  `SameSite=None` (with mandatory `Secure`) applies. Had they instead
  been sibling subdomains of one parent domain, `SameSite=Lax` would
  have applied instead.
- **Security posture**: proportionate to a low-friction community
  platform — correctness, reasonable security, maintainability, low
  friction, operational simplicity, in that order. Not banking-grade
  ceremony; do not add heavyweight security infrastructure (device
  fingerprinting, reuse-detection systems, MFA, etc.) without a concrete
  requirement.
- **Milestone scope**: authentication infrastructure **and** a
  five-endpoint minimal auth API (`POST /auth/register`,
  `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`,
  `POST /auth/refresh`). General domain routes (Issue, Knowledge,
  Comment, Project) remain fully deferred to a future Routes milestone.
- **Scope boundary test**: an endpoint belongs to Authentication iff its
  responsibility is establishing, resolving, or terminating an
  authenticated session/identity — not merely because it happens to be
  implemented via a particular file. Today that means it never invokes
  a pre-existing domain service; that file-level fact is a consequence
  of the responsibility boundary, not its definition.
- **`actorContext` contract unchanged**: `{ id, role }`, opaque input to
  every domain service, exactly as Phase D established. Authentication
  middleware is the sole producer. No domain service signature changes.
- **D-3a remains fully unresolved.** `AUTHORIZATION_POLICY_UNRESOLVED`
  stays exactly as Phase D implemented it for
  `acknowledged → in_progress` and `in_progress → resolved`.
  Authentication establishes identity and role; it does not, and must
  not be used to, determine remediation authority. The arrival of real
  roles via Authentication is not itself a resolution mechanism.
- **Refresh-token/session storage**: a dedicated `Session` collection,
  not a `User`-embedded field. Governing rationale is separation of
  responsibility, lifecycle, retention, and invalidation semantics
  between identity and session — independent of rotation strategy or
  write frequency. Collection is named `Session`, not `RefreshToken`,
  since it may eventually carry more than a token hash (revocation
  metadata, last-used timestamps, device metadata if ever justified).
- **JWT payload — identity only, no role.** Role is never trusted from
  a token; always resolved fresh from the database on every request
  that needs `actorContext` (this is the specific V1 defect being
  corrected — V1's JWT middleware trusted the decoded payload's role
  without a DB lookup). Payload composition differs by token:
  - **Access token: `{ sub }` only.** Confirmed against a concrete
    test, not assumed: access-token verification only ever needs a
    `User` lookup by `sub` for role resolution, never a `Session`
    lookup, so `sid` has no consuming code path there. Adding `sid` to
    the access token for hypothetical future revocation-propagation use
    is rejected — no current requirement calls for instant
    access-token revocation, and the proportionate mechanism for
    bounding post-logout/revocation exposure is the token's short
    lifetime (see logout/expiry entry below), not a per-request session
    lookup on the hot path of every authenticated request.
  - **Refresh token: `{ sub, sid }`.** `sid` (the `Session` document's
    own `_id`) is required so refresh can resolve the exact `Session`
    being rotated, rather than resolving by `userId` alone — the latter
    breaks as soon as multiple concurrent sessions exist, which the
    `Session`-collection design deliberately doesn't preclude.
- **Credential storage**: refresh tokens are stored server-side only as
  hashes (`Session.tokenHash`), never as raw tokens — consistent with
  `User.passwordHash`'s existing pattern.
- **Session expiry enforcement**: a MongoDB TTL index on
  `Session.expiresAt` handles eventual physical cleanup but is **not**
  the expiry check itself — the TTL monitor's sweep is periodic, not
  real-time. The service layer must independently verify
  `expiresAt > now` before treating any session as valid, regardless of
  whether MongoDB has physically deleted an expired document yet.
- **Refresh strategy — simple rotation.** Each successful refresh
  invalidates the prior `Session` document and issues a new one. No
  reuse-detection system, no device fingerprinting.
- **Single-use refresh guarantee is a locked architectural requirement,
  not an implementation detail.** Once a refresh token has been used to
  rotate, that exact token must never succeed again — a second attempt
  with the same superseded token must fail, unconditionally, regardless
  of timing. Only the technical mechanism enforcing this under
  concurrent requests is left to implementation planning (recommended:
  reuse the same conditional-atomic-update discipline already proven
  for Issue/Knowledge lifecycle transitions under ADR-0006, rather than
  inventing a new pattern).
- **Logout does not, and cannot, invalidate an already-issued
  unexpired access token — this is intended behavior, not a gap.**
  Logout deletes the current `Session` document, immediately
  invalidating the refresh token. The access token is a stateless JWT
  verified without any DB/session lookup, so it continues to
  authenticate requests until its own short natural expiry
  (`JWT_ACCESS_EXPIRES`). This is the accepted proportionate trade-off
  under the locked security posture, not a bug to be fixed by adding a
  per-request session-validity check to the access-token path — doing
  so would reintroduce exactly the per-request `Session` lookup the JWT
  payload decision above rejected.

## ⏸️ Deferred

| Item | Note |
|---|---|
| User suspension/deactivation | No current requirement; adding a status field now would be speculative |
| Expert role acquisition mechanism | **Resolved by #91** — see "🔒 Locked — Expert Authority (#91)". ADMIN provisioning remains #89 |
| Comment deletion (soft/hard) | No v1 precedent, no current requirement |
| Project status field | Explicitly decided against for V2; revisit only if the Act milestone proves a need |
| Leaving a project | No v1 precedent, no current requirement |
| Admin governance of already-approved Knowledge | Real future need, not solved by extending approval authority now |
| Re-review of approved Knowledge | Out of scope for V2 |
| Issue recurrence / reopening `verified` | Parked; a future `relatedIssue` reference is the likely shape, not un-terminaling `verified` |

## 🔧 Implementation detail (resolved when the relevant schema is written, no ADR needed)

- Issue `category`/`severity`: **resolved (Issue #67)** — optional, canonical enum vocabularies defined in `server/src/domain/issue-classification.js`; see `domain-model.md` (Issue → Classification).

## 🟢 Established (already correct, not reopened)

- One-level comment threading (carried from v1, no pressure to change).
- Dashboard data stays fully derived via aggregation, no persistence.

## 📝 Documentation tasks (not decisions)

- Invariant-7 wording in `domain-model.md` — written as an authority
  contract, not a UI-framing note. Done.
- Plural "Projects originating from an Issue" phrasing enforced throughout
  `domain-model.md` and future docs, to prevent drift back toward an
  implied `0..1` relationship. Done.

## 🟡 The only unresolved domain dependency

**D-3a — Remediation-assertion authority.**

> **RESOLVED 2026-11-01 by ADR-0007** (explicit, EXPERT-issued, grantee-accepted, issue-scoped
> grant). The text below is retained as the historical record of the deferral; see
> "Locked — Remediation authorization" at the end of this register.

The Issue lifecycle (ADR-0003) requires `acknowledged → in_progress` and
`in_progress → resolved` to be performed by an "authorized remediation
actor." The mechanism by which a user obtains that authority is not
resolved by the Domain Model milestone, and neither Persistence Design's
nor Phase D's completion changes that:

- The `actor` field on relevant history entries (ADR-0005) is a plain
  `ObjectId ref User`, not role-gated or tied to Project membership,
  specifically so this remains a service-layer decision to make later
  rather than a schema decision already made.
- At the service layer, `changeStatus()` represents this as the
  dedicated `AUTHORIZATION_POLICY_UNRESOLVED` error code (distinct from
  `FORBIDDEN`), thrown unconditionally for both gated transitions, for
  every role. This must not be converted into `FORBIDDEN`, a role rule,
  Project-ownership authority, contributor authority, or any other
  invented authorization mechanism as part of unrelated work.

Status:

- Does not block `domain-model.md`, ADR-0003, ADR-0005, or ADR-0006 from
  documenting the rest of the Issue lifecycle and its persistence.
- Does not block Phase D's service implementation — the unresolved
  transitions are simply unreachable through the service layer today,
  which is intentional, working-as-designed behavior, not a bug.
- Does block final closure of the Issue authority matrix.
- To be resolved during Project/Act authorization design, once an actual
  Project membership/authorization model exists to attach an answer to.
- Explicitly not resolved by: inventing a `REMEDIATOR` role, an
  explicit-assignment system, or granting automatic authority from Project
  creator/contributor status. Persistence Design (`persistence-design.md`
  §3) restates this explicitly for the `contributors` array specifically.

Candidate models on record for that future design session (none selected):
automatic-by-creator, automatic-by-contributor, explicit assignment,
EXPERT/ADMIN-only, or a combination.

**Re-confirmed, not reopened, by the Authorization & Ownership Policy
milestone** — see AUTH-L5 below for the concrete evidence (no
membership/join/assignment mechanism exists anywhere in the codebase
today) gathered during that milestone's investigation.

## 🔒 Locked — Authentication, Phase H (cookie deployment config)

**Resolved topology: genuine cross-site.** Frontend and backend are
confirmed to sit on different registrable domains — not sibling
subdomains. This resolves the deployment-dependent question left open
since Phase F/G:

- **`SameSite=None`, mandatory.** `Lax` (the prior silent default)
  never sends the cookie on cross-site requests; this deployment's
  auth would appear to fail only in production. `resolveCookieSameSite()`
  (`server/src/config/env.js`) validates `COOKIE_SAME_SITE` against
  `{strict, lax, none}` at first read and throws on anything else —
  no unvalidated string reaches Express's cookie serializer.
- **`Secure` forced whenever `sameSite === "none"`**, independent of
  `NODE_ENV`. The prior production-only gate is kept as an additional
  OR term (not replaced), so a hypothetical future non-cross-site
  deployment using `lax`/`strict` keeps today's prod-only behavior
  unchanged.
- **`COOKIE_DOMAIN` stays unset (host-only).** The `Domain` attribute
  only enables sharing across subdomains of the *same* registrable
  domain — irrelevant here, since frontend/backend are different
  registrable domains entirely. `resolveCookieDomain()` validates the
  value only if one is explicitly provided (rejects whitespace or a
  domain with no dot); no forced default.
- `baseCookieOptions()` in `auth.routes.js` now calls both resolvers
  directly — no new abstraction added; `setAuthCookies`/
  `clearAuthCookies` already shared this function before Phase H and
  continue to.
- CORS (`ALLOWED_ORIGINS`, `credentials: true`) unchanged — already
  required an exact-origin allowlist (no wildcard) for credentialed
  cross-origin requests to work at all; cross-site topology makes this
  requirement load-bearing rather than incidental, but no code change
  was needed.
- D-3a untouched, as with every prior Authentication phase.

**Review correction applied before closure:** `resolveCookieSameSite()`
originally defaulted a missing `COOKIE_SAME_SITE` to `"lax"` — a
same-site default that would have silently broken production auth on
this deployment's confirmed cross-site topology, directly contradicting
Phase H's own fail-fast intent. Corrected to default to `"none"` (this
deployment's locked value); `verify-cookie-config.js`'s corresponding
check updated to match. This is a hardcoded deployment-specific
default, acceptable because this codebase serves one locked topology,
not a reusable package.

**Verification:** `npm run verify:cookie-config` — **10/10**, offline
(`resolveCookieSameSite`/`resolveCookieDomain` validation logic in
isolation, no DB). `node --check` clean on all touched files. Full
`npm test` re-run against real MongoDB, on the developer's machine,
after the default fix: **127/127 tests, 30 suites, 0 failures** —
closing Phase H and the previously-open Phase G re-confirmation
together in the same run. (An earlier draft cited 128 tests; that was
an arithmetic error against the actual reported run — 126 tests/29
suites before Phase H, +1 test/+1 suite added, 127/30 is correct.)

## 🔒 Locked — Authorization & Ownership Policy (implemented, reviewed, and verified for real — 138/138 tests, 32 suites)

**Status: implementation complete and verified.** Promoted from
`authorization-architecture-decision-report.md`, implementation plan
in `authorization-implementation-plan.md`, both reviewed. Full suite
re-run against real MongoDB after implementation: **138/138 tests, 32
suites, 0 failures** (127 prior + 11 new in `authorization.service.test.js`,
1 new suite). Offline verify scripts unaffected: `verify:models` 44/44,
`verify:validation` 63/63, `verify:cookie-config` 10/10.

Full derivation, inventory table, and rejected alternatives:
`docs/architecture/authorization-architecture-decision-report.md`.
Restated here only as locked conclusions.

- **AUTH-L1 — `requireActor(actorContext)` is a shared primitive.
  Implemented.** Was duplicated byte-for-byte across all four domain
  services (`issue.service.js`, `knowledge.service.js`,
  `comment.service.js`, `project.service.js`). Now extracted into
  `server/src/services/authorization.js`, imported by all four, with
  no behavior change — throws `UNAUTHORIZED` iff `!actorContext?.id`,
  exactly as before. Pure deduplication, no new policy.

- **AUTH-L2 — `requireRole(actorContext, role)` is single-role-only,
  permanently. Implemented.** Signature takes exactly one role string,
  never an array or set. Not an implementation detail deferred for
  later convenience — locked specifically so Product Invariant 9
  ("Experts verify. Admins govern. Neither substitutes for the other.")
  stays structurally impossible to violate at any call site. Now live
  at all 5 call sites (corrected from an initially-missed count of 4 —
  see below): `issue.service.js`'s `authorizeTransition()` at
  `open→acknowledged`, `resolved→verified`, `resolved→in_progress`
  (the first of these was found only during implementation, not in the
  original investigation report's inventory — corrected retroactively
  in both this entry and `authorization-implementation-plan.md`), and
  `knowledge.service.js`'s `approve()`/`reject()`. The thrown message
  is intentionally canonical ("Forbidden: insufficient role
  privileges") rather than the 5 previously-distinct sentences — a
  deliberate, reviewed normalization; the specific role and actor's
  actual role are carried in `details.requiredRole`/`details.actualRole`,
  not in prose. A future request to widen this to accept multiple
  roles (e.g. `["EXPERT", "ADMIN"]`) is a reopening of this decision,
  not an extension of it, and requires its own review.

- **AUTH-L3 — Ownership is operation-specific authority, not a
  universal rule.** Confirmed by direct inspection: only Knowledge's
  `author` field currently grants any right (`submitForReview`,
  `revise` — both author-only, both narrow). Issue's `reportedBy`,
  Project's `creator`, and Comment's `author` grant **zero** rights
  today; no operation reads them for authorization purposes at all.
  "Ownership automatically grants authority" is explicitly **rejected**
  as a general project rule — Issue's own design already contradicts
  it (a reporter has no special status-change authority over their own
  report; that authority is role-based or D-3a-gated, never
  reporter-based). No generic `requireOwner(doc, actorContext, field)`
  is introduced. If `knowledge.service.js` grows a third ownership
  check, a same-file, Knowledge-specific helper may be justified then —
  that is not decided here, and is explicitly not the same thing as a
  cross-entity generic.

- **AUTH-L4 — ADMIN's lack of a concrete capability is an
  acknowledged, open gap — not resolved, not manufactured.** Every
  existing operation that could plausibly be governance-shaped
  (Issue's transitions, Knowledge's `approve`/`reject`) already has a
  settled EXPERT-based or D-3a-gated authority story under ADR-0003/
  ADR-0004; re-purposing any of them to ADMIN would contradict an
  already-locked decision, not extend one. The one deferred item that
  actually matches "governance over something existing" — admin
  governance of already-approved Knowledge — remains in the ⏸️
  Deferred table below, unsolved, pending a concrete shape (unpublish?
  flag? re-review trigger?) that does not exist yet. No ADMIN-only
  operation is added as part of this milestone. Invariant 9's
  governance half remains asserted in product docs and
  unimplemented in code — stated here explicitly so it is not mistaken
  for an oversight.

- **AUTH-L5 — D-3a remains explicitly unresolved.** Re-confirmed by
  this milestone's own investigation, not merely carried forward
  unexamined: `Project.contributors` is written once (empty array, at
  creation) and never read or written by any other service function —
  there is no join operation, no assignment mechanism, no membership
  concept for D-3a's candidate models
  (`automatic-by-creator`/`automatic-by-contributor`/`explicit
  assignment`) to attach to. `AUTHORIZATION_POLICY_UNRESOLVED` in
  `issue.service.js` is untouched by this milestone, exactly as it was
  before. See "🟡 The only unresolved domain dependency" above for the
  full standing decision — this entry does not restate or supersede
  it, only confirms it survived this milestone's review unchanged.

**Explicitly not locked here** (no evidence found to justify locking):
a generic `requireOwner()`, any multi-role/role-set authorization API,
any ADMIN-gated operation, any edit/delete operation on any entity, any
Project membership model. See the decision report's §7 "Out of scope"
for the complete list.

## 🔒 Locked — Routes (implemented, reviewed, and verified for real — 232/232 tests, 54 suites)

**Status: implementation complete.** Full derivation:
`docs/architecture/routes-milestone-discovery-report.md`,
`docs/architecture/routes-implementation-plan.md` (Checkpoints A–F, all
reviewed). Implementation, review, and full regression verification
narrative: `docs/architecture/checkpoint-e-incident-report.md` (6 test
failures surfaced during Checkpoint E's real MongoDB run — 1 genuine
product gap, fixed; 5 defects in a pre-existing test file not authored
as part of this milestone, corrected — full root-cause analysis there).

Final state: exactly 9 domain routes, 1:1 with the 9 existing service
operations (2 Issue, 5 Knowledge, 1 Comment, 1 Project — confirmed by
direct enumeration, no extras), plus `auth.routes.js`'s pre-existing 5
routes migrated onto the shared response infrastructure (ROUTE-L5). No
GET/listing/edit/delete route exists anywhere. Full suite verified for
real against real MongoDB: **232/232 tests, 54 suites, 0 failures**.
Offline verify scripts unaffected: `verify:models` 44/44,
`verify:validation` 71/71, `verify:cookie-config` 10/10.

Restated below only as locked conclusions, resolving
`routes-milestone-discovery-report.md` §8's open decisions.

- **ROUTE-L1 — Route handlers never resolve identity themselves.**
  Every route consumes the existing global `authMiddleware`'s
  `req.actorContext` (populated `{id, role}` or `null`) and passes it
  straight to the relevant service function as that function's first
  argument. No domain router parses cookies, verifies JWTs, or
  duplicates `authMiddleware`'s job — that remains its sole, exclusive
  owner, unchanged from the Authentication milestone.

- **ROUTE-L2 — Exact route inventory: exactly 9 routes, 1:1 with the 9
  existing service operations** (`createIssue`, `changeStatus`,
  `createKnowledge`, `submitForReview`, `approve`, `reject`, `revise`,
  `createComment`, `createProject`). No retrieval/listing route (none
  exist to route to), no edit/delete route (none exist), no route
  invented merely because REST convention suggests one "should" exist.
  `changeStatus` uses `PATCH /api/v1/issues/:issueId/status` (a
  partial-state-update semantic, the one deliberate departure from
  `auth.routes.js`'s all-`POST` precedent, chosen because that router
  has no analogous "transition a resource's state" operation to model
  against). Every other write operation uses `POST`, matching
  `auth.routes.js`'s existing convention.

  **Amended (Issue #48, backend public read contracts):** 7 public GET
  routes added — 2 Issue, 2 Knowledge, 2 Project, 1 Comment:
  `GET /api/v1/issues`, `GET /api/v1/issues/:issueId`,
  `GET /api/v1/knowledge`, `GET /api/v1/knowledge/:knowledgeId`,
  `GET /api/v1/projects`, `GET /api/v1/projects/:projectId`,
  `GET /api/v1/comments` (thread read, via `?refType=&refId=` query
  params, not a path segment). This is an explicit, reviewed amendment
  to the "no retrieval/listing route" clause above — not a silent
  reopening. Justification: the frontend's F3 phase (Explore/Learn/Act
  list and detail views) was blocked entirely on these not existing
  (`routes-milestone-discovery-report.md` and
  `frontend-phase-plan.md` §0/§7 both flagged this explicitly as the
  major F3 blocker). None of these 7 routes call `requireActor`/
  `requireRole` — they are genuinely anonymous-accessible, not merely
  unenforced (Product Invariant: anonymous users must still be able to
  browse Explore). Knowledge's 2 read routes hard-code
  `status: "approved"` at the service layer, never caller-controlled,
  and return `NOT_FOUND` (never a distinguishing status) for a real but
  non-approved article — no policy anywhere permits exposing draft/
  pending_review/rejected content, and a uniform 404 avoids confirming
  such content's existence to an anonymous prober. All actor references
  (`reportedBy`/`author`/`creator`/`contributors`) are populated with
  `{_id, name, role}` only — never email or `passwordHash` — since no
  approved policy permits exposing a contributor's email to any
  visitor. **The same approved-only visibility rule extends to Comment
  threads on WIKI targets**: `getCommentThread("WIKI", refId)` checks
  the underlying Knowledge article's status and returns the same
  `TARGET_NOT_FOUND` (not a distinguishing error) for a thread attached
  to a non-approved article — corrected during review after the initial
  implementation only checked the article's *existence*
  (`targetExists()`), not its publication status, which would have let
  an anonymous caller read comments on a draft. `targetExists()` itself
  is deliberately unmodified — `createComment`'s write path still uses
  it as-is and is unaffected, since authors/reviewers are allowed to
  comment on non-approved Knowledge; only the new public *read* path
  gained the additional check. Issue threads have no equivalent
  moderation concept and need no such check. D-3a is untouched — none
  of these functions read or affect Issue status authority. Full derivation: Issue #48's own acceptance
  criteria; implementation review in
  `docs/architecture/checkpoint-issue-48-implementation-notes.md`.

  **Amended (Issue #74, authenticated Knowledge workflow reads):** 3
  authenticated GET routes added to Knowledge (now 5 write + 2 public
  read + 3 workflow read = 10; domain routes total 19):
  `GET /api/v1/knowledge/mine`, `GET /api/v1/knowledge/review-queue`,
  `GET /api/v1/knowledge/:knowledgeId/workflow`. Justification: #51's
  review lifecycle (submit/approve/reject/revise) had no reachable
  target — the public reads are approved-only by design, so a reviewer
  could not discover or read a `pending_review` article, and an author
  could not find their own draft/pending/rejected articles without
  remembering an internal ID. Read-only; no lifecycle state, role,
  permission, schema field, or index is added; D-3a untouched. The
  decisions below are locked with this amendment.

- **ROUTE-L2a — Workflow authorization (Issue #74).** All three routes
  call `requireActor` in the service (401 when unauthenticated).
  `GET /mine`: the owner filter is `actorContext.id` only — no
  caller-supplied author is accepted (an `?author=` param is ignored).
  `GET /review-queue`: `requireRole(actor, "EXPERT")` — the same exact
  single-role rule as `approve`/`reject` (AUTH-L2); ADMIN is forbidden
  (403), consistent with the locked EXPERT-only, not EXPERT-or-ADMIN,
  review authority. `GET /:knowledgeId/workflow`: readable iff the
  caller is the article's author, or is an EXPERT and the article is
  `pending_review`. Every other case — including a nonexistent id — is
  the same `NOT_FOUND` (never `FORBIDDEN`), for the reason
  `getApprovedKnowledgeById` documents: a distinguishing error would
  confirm that a specific non-public article exists. Authorization is
  decided on the raw document before any population. A malformed id is
  `VALIDATION_FAILED` (400).

- **ROUTE-L2b — Review queue excludes the caller's own submissions
  (Issue #74, decision 1).** Chosen: exclude (`author != actor.id`).
  Reason: `approve`/`reject` already hard-forbid `reviewerId ===
  authorId`, so an own-authored item in the queue could only yield an
  item whose every action fails. This is derived from the existing
  invariant, not a new rule. Rejected alternative: include and let the
  action return 403 — worse UX, and it would push the self-review check
  into the frontend. Consequence: an EXPERT's own pending article is
  reachable through `/mine` and `/:knowledgeId/workflow` (author rule),
  not the queue.

- **ROUTE-L2c — List items are summaries; the detail read carries the
  body (Issue #74, decision 2).** Chosen: `/mine` and `/review-queue`
  return `{_id, title, region, status, author, createdAt, updatedAt}`
  — no `body`, no `reviewHistory`. Only `/:knowledgeId/workflow` returns
  `body` and `reviewHistory`. Reason: article bodies are unbounded, and a
  50-item page of full bodies is the largest payload in the API; the
  detail route is required regardless (a reviewer must read the article
  before deciding), so bodies in lists would be a second source of the
  same data. Deliberate refinement of #74's draft text, which allowed
  either shape.

- **ROUTE-L2d — Separate workflow DTO; public DTO untouched (Issue
  #74).** `server/src/services/knowledge.dto.js` maps lean documents by
  explicit allow-list (never the Mongoose document; no `__v`). Actors
  are `{_id, name, role}` only, for `author` and, on the detail shape,
  `reviewHistory[].reviewer` (populated) plus `feedback`. A reference
  that no longer resolves maps to `null`. The public #48 reads still
  return the existing shape (author populated, `reviewer` an
  unpopulated id) — locked by regression tests. `/mine` and
  `/review-queue` are registered before the public `/:knowledgeId`
  (route-order regression test). Query validation: `/mine` accepts an
  optional `status` enum of the four existing states plus
  `paginationQuerySchema`; `/review-queue` accepts pagination only.
  Ordering: `/mine` by `updatedAt` desc; `/review-queue` by `updatedAt`
  asc (oldest first) — no `submittedAt` field is added because content
  is immutable while `pending_review`, so `updatedAt` equals submission
  time for every queue item; `_id` breaks ties. No new index: the
  existing `{status}` and `{author}` indexes serve both queries
  (`persistence-design.md`: approved indexes only).

- **Known finding, out of scope for #74:** the *public* Knowledge detail
  returns `reviewHistory`, including rejection `feedback` and
  unpopulated reviewer ids, for an article that was rejected and later
  approved. Not changed here (the public contract is locked by #74). A
  narrower public DTO is a candidate follow-up.

- **ROUTE-L2e — Public Issue discovery extends `GET /api/v1/issues`
  (Issue #41).** No new endpoint and no new route count: the existing
  public list gains optional, combinable parameters `category`,
  `severity`, `q` (text) and `bbox`. Anonymous, read-only, no new
  fields, canonical envelopes unchanged; a request without the new
  parameters behaves exactly as before. Full contract (parameters,
  bounds, ordering, MongoDB strategy, exclusions):
  `docs/architecture/issue-discovery-contract.md`. Locked decisions:
  (a) **one geographic representation**, `bbox=west,south,east,north`
  (longitude first, edges inclusive, west < east, ±85° latitude, ≤10°
  per axis, 400 not clamp); radius/`$near` is deliberately out because
  it forces distance ordering and breaks counted stable pagination, and
  a "near me" client can compute a bbox; (b) **ordering is always
  `createdAt` desc then `_id` desc** (the `_id` tiebreaker is new and
  backward compatible); (c) **`q`: indexed `$text` candidates + per-term whole-word
  verification.** Every term is required as a whole word in title or
  description; case-insensitive, diacritics significant, no stemming,
  query syntax neutralised (quotes separate terms, metacharacters are
  literal). `$text` alone is insufficient: quoted-phrase matching is a
  substring test over an OR-selected candidate set, so a term matched
  inside a longer word ("main" in "maintenance") whenever another term
  supplied the candidate — found by probing a real `mongod` and fixed in
  review. The regex check runs only on index candidates, so the endpoint
  stays index-bound (an unindexed regex scan was rejected for a public
  anonymous endpoint). Consequence, locked: a term with no letter or
  digit has no index token, so it cannot locate documents itself — a
  query of only such terms is accepted and empty; alongside a searchable
  term it is still required and checked literally on that term's
  candidates (narrows, never widens, never dropped). Clients strip
  standalone punctuation. This adds the `issue_text_search` index
  (persistence-design amended accordingly); (d) **`bbox` is a
  `$centerSphere` candidate circle that strictly encloses the box, plus
  exact planar bounds**: verified against a real `mongod` that a GeoJSON
  `$geometry` polygon from the corners is wrong at the edges (great-circle
  arcs) and that `$box` is a collection scan on a 2dsphere index;
  (e) `category` and `severity` are exact matches on the canonical
  vocabularies; unclassified (`""`) is not filterable and no semantics
  are invented; (f) service-layer re-validation of the new parameters
  against the same definitions (`domain/issue-search.js`), because
  services are also called directly. Issue lifecycle, authentication
  and D-3a are untouched.

- **ROUTE-L3 — No route-level "must be authenticated" gate.** Confirmed
  by direct inspection (discovery report §0/§2a): all 9 domain-service
  operations already call `requireActor()` as their first line. A
  route-level check before calling the service would be redundant with
  behavior the service already guarantees, and would reintroduce the
  exact duplication AUTH-L1 consolidated away — at a different layer,
  not eliminated. No route in this milestone performs such a check;
  `UNAUTHORIZED` reaches the client exclusively via the service throwing
  it, translated by ROUTE-L4's shared error mapping.

- **ROUTE-L4 — One shared HTTP/domain-error mapping utility, used by
  every router.** A single `DomainErrorCode → HTTP status` table
  (generalizing `auth.routes.js`'s previously router-local
  `ERROR_STATUS_MAP`) covers every code in the codebase, not just the
  Authentication-specific subset. Within that table:
  `AUTHORIZATION_POLICY_UNRESOLVED` maps to HTTP 409, with
  `code: "AUTHORIZATION_POLICY_UNRESOLVED"` distinguishing it from
  `INVALID_STATE`/`STATE_RACE`, which also use 409 — all three
  represent a state/policy conflict at the same HTTP-semantic level, so
  they share a status; the response body's `code` field — already part
  of the standard failure envelope (ROUTE-L6) — is what an API consumer
  actually branches on to tell them apart, not the status code alone.
  This is never silently folded into `FORBIDDEN`'s 403 — `FORBIDDEN`
  means "this actor specifically lacks permission";
  `AUTHORIZATION_POLICY_UNRESOLVED` means "no policy exists yet to
  evaluate anyone against," a materially different fact that must
  remain visible to callers. D-3a itself remains completely unresolved
  by this decision — this only fixes how its already-unresolved state
  is represented over HTTP. Any error with an unmapped code is logged
  server-side in full and returns a fixed generic 500 body, never
  forwarding `.message` — the same principle `auth.routes.js`'s
  original `sendDomainError` already established, now shared rather
  than router-local.

- **ROUTE-L5 — `auth.routes.js` is migrated onto the shared utility
  (ROUTE-L4), as part of this milestone, not deferred.**
  `auth.routes.js`'s local `ERROR_STATUS_MAP`/`sendDomainError`
  (Authentication milestone) is replaced by the shared version —
  deliberately reopening that file rather than leaving the
  inconsistency in place. Justification: the discovery report's §5
  confirmed `auth.routes.js`'s response envelope does not conform to
  the frontend's `ApiResponse<T>` contract at all (`{success, user}`,
  no `data`/`message`) — a real, already-existing defect, not a
  hypothetical one. Fixing envelope conformance only in the 4 new
  domain routers while leaving `auth.routes.js` non-conforming would
  leave the actual defect in place. `auth.routes.js`'s *authentication
  business logic* (token issuance, cookie handling, refresh rotation,
  all locked under Authentication's L1–L17) is explicitly untouched —
  only its error/response *presentation* layer is migrated.

- **ROUTE-L6 — Every HTTP response, across all routers (including
  `auth.routes.js` and the global 404/error-handler fallbacks in
  `app.js`), conforms exactly to the frontend's existing `ApiResponse<T>`
  contract** (`src/lib/api/types.ts`): success →
  `{success: true, data: <resource>, message: <string>}`; failure →
  `{success: false, data: null, message: <string>, code?: <string>}`.
  No route returns a bespoke shape. This closes the confirmed gap from
  the discovery report's §5 across the entire HTTP surface, not just
  the 4 new domain routers.

**Explicitly not locked here**: any GET/listing route, any edit/delete
route, D-3a resolution in any form (ROUTE-L4 changes only its HTTP
*representation*, not the underlying unresolved policy), any change to
`authMiddleware`'s advisory (non-rejecting) behavior.

---

## 🔒 Locked — Expert Authority (#91)

Status: implemented and merged (#98); later extended by EXP-L9–L20 (#124). The offline counts recorded at the time (verify:models 45/45, verify:validation 85/85) are point-in-time, not current. DB-backed tests run against `mongo:7` in CI (#84); no pass count is recorded here.

| ID | Decision |
|---|---|
| EXP-L1 | Expert acquisition is a **governance** act: `USER → apply → ADMIN approval → EXPERT`. Reviewer authority = `requireRole(ctx, "ADMIN")`. Never `ADMIN \|\| EXPERT` (AUTH-L2); EXPERT does not decide who becomes EXPERT (self-perpetuating reviewer class). Resolves the D-2 deferral. ADMIN provisioning stays #89. |
| EXP-L2 | Persistence: embedded `User.expertApplication { status, history[] }`; absence = never applied. No new collection, no flat `reviewer`/`verifiedBy` (ADR-0005). |
| EXP-L3 | Lifecycle: `none→pending`, `pending→approved`, `pending→rejected`, `rejected→pending` (re-apply, same object, append-only history). `approved` terminal. Every transition, including `null→pending`, is a history entry `{fromStatus,toStatus,actor,note?,timestamp}`. |
| EXP-L4 | Approval is one conditional atomic write on `{_id, role:"USER", "expertApplication.status":"pending"}` setting `role:"EXPERT"` + status + `$push` history (ADR-0006). Invariant `role==="EXPERT" ⇔ status==="approved"` holds for applied users; no transaction. Losers get `STATE_RACE`. |
| EXP-L5 | Client never supplies role, status, applicant, or reviewer. Applicant = actor; reviewer = actor; bodies are `.strict()`. Only USER may apply (stored role authoritative). Reviewer cannot decide own application. |
| EXP-L6 | Contract (`/api/v1/expert-application`): `POST /` apply, `GET /me` own status (`none` if absent; no reviewer identity), `GET /` pending queue (ADMIN), `POST /:userId/approve`, `POST /:userId/reject {note?}` (ADMIN). Queue oldest-first by `updatedAt`; excludes email. |
| EXP-L7 | Role takes effect immediately: `authMiddleware` reads role fresh from DB per request (L11); no session revocation needed. |
| EXP-L8 | Dev/test provisioning: `tests/helpers/expert.js` drives the real apply+approve services with a fixture ADMIN (direct write, because #89 owns ADMIN provisioning). No HTTP endpoint, not importable from `src/`. |

Deferred: frontend applicant/admin surfaces; ADMIN provisioning CLI (#89); notifications; application motivation/evidence fields; expert profiles. Dependency chain: #89 → #91 → #90.

---

## 🔒 Locked — Knowledge Moderation Workflow (#90)

Status: implemented. Offline checks pass; DB-backed suites (incl. `knowledge.moderation.test.js`) - pass.

| ID | Decision |
|---|---|
| MOD-L1 | Lifecycle unchanged (ADR-0004): `draft → pending_review → approved \| rejected → draft`. #90's "create → pending" is create (draft) + submit (pending_review); no state added. Authority unchanged: EXPERT-only review, `reviewer ≠ author`, ADMIN has no Knowledge review authority. |
| MOD-L2 | **Finding:** the public reads (`GET /knowledge`, `GET /knowledge/:id`) returned the raw document, exposing `reviewHistory[].feedback` from earlier rejection cycles of later-approved articles. Moderation feedback is private to the author and EXPERT reviewers. Fixed at the route layer with `toPublicKnowledgeDTO` (same public shape minus `feedback` and storage internals; reviewer stays an unpopulated id). Service return types unchanged. |
| MOD-L3 | Test fixtures acquire EXPERT only through the real #91 lifecycle (`promoteToExpertViaLifecycle`); the end-to-end suite does it over HTTP. ADMIN fixtures remain direct writes until #89. |

---

## 🔒 Locked — Local ADMIN Provisioning (#89)

Status: implemented. Offline checks pass; DB-backed suite (`provision-admin.test.js`) pass.

| ID | Decision |
|---|---|
| ADM-L1 | Mechanism: `npm run provision:admin` (`server/scripts/provision-admin.js`, logic in `provision-admin-lib.js`). Lives under `scripts/`, never imported by `src/`, no HTTP surface. The stale `seed:users` script (pointing at a nonexistent `src/seed/seedUsers.js`) was removed: a generic user seeder is exactly the broad elevation tool this decision avoids. |
| ADM-L2 | Fail-closed boundary, all required, checked before any DB connection: `NODE_ENV !== production`; `ALLOW_DEV_ADMIN_PROVISIONING === "true"`; `MONGO_URI` loopback host AND database ending `_dev`. No bypass. `NODE_ENV` alone is never proof. **`MONGO_URI` is the only database setting**: the validated string is carried in the resolved config and `connectDB({ uri })` (new explicit-URI option; env lookup bypassed) connects to exactly that string, so the checked target and the used target cannot differ (an earlier revision validated a separate `DEV_MONGO_URI` while connecting via `MONGO_URI` — fixed in the #103 review; covered by mutation-checked wiring tests). Shared host/suffix guard extracted to `scripts/local-db-guard.js` (E2E guard now delegates; its `_e2e` behavior unchanged). Consequence: the dev database must be named `*_dev`. |
| ADM-L3 | One explicit identity (`ADMIN_BOOTSTRAP_EMAIL`), validated by the registration schema, hashed by the production `hashPassword`. Created directly (no session/tokens). Existing ADMIN → no-op (password never overwritten; mismatch only reported). Existing USER/EXPERT with that email → refused, untouched. No credentials in the repo; output never contains password, hash or tokens. |
| ADM-L4 | Authority unchanged: ADMIN governs (EXP-L1) and has no Knowledge review authority (#90). The provisioned account authenticates through the normal login path and is recognized by `authMiddleware`'s fresh role read. |

Deferred: production/staging ADMIN bootstrap (out of scope; needs its own decision), ADMIN credential rotation.

---

## 🔒 Locked — Production Bootstrap Credential Input (#110)

Status: merged (PR #117); BSC-L4 resolved by #118. Builds on #102 (bootstrap CLI) and #109 (target validation, unchanged).

| ID | Decision |
|---|---|
| BSC-L1 | The ADMIN password is accepted only from (a) `ADMIN_PASSWORD`/`ADMIN_BOOTSTRAP_PASSWORD` via platform secret injection or (b) a hidden TTY prompt entered twice, unmodified (no trim). `--password` is **removed** and refused before any other processing, even with an env password present. No echoing fallback exists: no TTY and no env password → refusal. Rejected alternative: keep `--password` with a documentation warning (a documented footgun is still a footgun; argv is exposed via process listings and history). |
| BSC-L2 | Hidden input is `scripts/secret-prompt.js` (raw mode, no echo, no mask). Terminal state is restored on submit, Ctrl+C/Ctrl+D, stream error/end, external SIGINT/SIGTERM/SIGHUP, and synchronously on process `exit`. Signal contract: restore, reject, then **re-raise the same signal** so default termination semantics hold (the prompt runs before any DB connection, so nothing needs graceful teardown). Keyboard Ctrl+C is a raw byte and only rejects. `PromptAborted` carries fixed message strings only; stream error details are discarded. |
| BSC-L3 | Operator-facing failures: `BootstrapRefusal` text is authored by the tool; any other error prints only `safeErrorTag()` (allowlisted `name`/safe-integer-or-token `code`, else fixed `Error`), never `.message`. One shared formatter (`src/config/safe-error.js`) serves the CLI and the `connectDB({ redactErrors: true })` listener (`logConnectionError`). Application runtime logging is unchanged (`redactErrors` defaults off). Triggering finding: an unreachable target previously printed the cluster hostname in two places. |
| BSC-L4 | **Resolved in #118:** the connection string is read only from `MONGO_URI`. `--mongo-uri` is removed. Any argv token that names a connection string (`--mongo-uri` in any spelling/case/dash/underscore form, `--uri`, `--mongo-url`, ...), with or without a value, or that looks like one (starts with `mongodb://` / `mongodb+srv://`, positional or as another flag's value) is refused by `hasCommandLineConnectionString()` immediately after the existing `--password` refusal, i.e. before the production-intent, confirmation, target and connection steps and before `MONGO_URI` is read, so there is no environment fallback and no prompt. The refusal text is fixed and never echoes argv. #109 is otherwise unchanged: expected-DB gate, TLS/loopback/dev-name rules, exact validated string passed to `connectDB({ uri })`; `--expect-db` keeps flag-over-env semantics. Rejected alternative: keep the flag but refuse credential-bearing values (still trains operators to put URIs in argv and cannot detect credentials delivered by other means). Residual: `MONGO_URI` in the process environment (documented in runbook §4.4). |

---

## 🔒 Locked — Bootstrap CLI Orchestration and Cleanup (#111)

Status: merged (PR #119). Builds on #102/#109/#110 (all behavior unchanged).

| ID | Decision |
|---|---|
| BCO-L1 | Orchestration is `runCli()` in `scripts/bootstrap-admin.js`: config → connect → bootstrap/report → cleanup, with every boundary injectable (`connect`, `bootstrap`, `prompt`, `promptSecret`, `disconnect`, log sinks). It returns the exit code and never touches `process`; `main()` wires TTY prompts and sets `process.exitCode`. Rejected alternative: module mocking (brittle against ESM; the injection seams already existed in `runBootstrap`). |
| BCO-L2 | Cleanup is attempted and awaited exactly once whenever a connection attempt began (including a rejecting or synchronously throwing `connect`); not called when the run was refused before any attempt. Replaces `main().catch(...).finally(() => disconnectDB())`, whose rejection was unhandled (raw, unsanitized output; could mask the primary error). |
| BCO-L3 | Cleanup failure never replaces the primary error (primary printed first, cleanup as an additional line). A cleanup failure after a successful operation exits `1` with an explicit "completed, not rolled back, safe to re-run" message: failing visibly beats a silent resource-release failure in ops tooling, and re-running is idempotent. All failure lines use `describeFailure` (BSC-L3). |
| BCO-L4 | Tests: `tests/bootstrap-cli.test.js` (in-process via DI plus a subprocess harness running the real `main()` with fake dependencies; no database reachable by construction). |

---

## 🔒 Locked — Expert Application Details (backend; frontend pending)

Design: `docs/architecture/expert-application-details-design.md`. Status: **backend and frontend implemented.** Extends EXP-L1–L8. Backend verified on real MongoDB in CI (1132/1133 then fixed); the frontend suite, lint and typecheck pass in the authoring sandbox, the production build compiles with the Google Fonts fetch stubbed (the sandbox blocks it), and the governance E2E has not been run there (it needs Playwright, MongoDB and a running stack): it is a merge gate.

| ID | Decision |
|---|---|
| EXP-L9 | Apply carries a strict submission `{ expertiseAreas (1-3, fixed vocabulary), experience (80-1000 trimmed), affiliation? (<=120), references? (<=3, https, no userinfo, normalized + de-duplicated), acknowledgement: { version } }`. The empty-body contract is gone (breaking). Stored on the `-> pending` history entry as `submission` (additive, not `required` in Mongoose, no migration, legacy entries have none, ADR-0005). Each attempt keeps its own submission. The server never fetches submitted URLs. |
| EXP-L10 | Acknowledgement (v1 wording settled: accuracy declaration + Expert-conduct commitment, so it now also attests the submission is truthful; unreleased, so re-pinned before release, frozen from first release, changes add a version): client sends only `version`; the service stores `{ version, textSha256, acceptedAt }`, hash computed server-side from the immutable text for that version (`ACKNOWLEDGEMENT_TEXTS`). A shipped text is never edited (add a version); CI pins each digest. The hash proves integrity against the retained canonical text, not what a browser rendered. |
| EXP-L11 | Revision pinning: approve/reject require `revision` (= `history.length` the reviewer saw, integer 1..10 000). The decision is ONE atomic conditional write whose predicate (`decisionFilter`) holds role `USER`, status `pending` and `history: { $size: revision }`; a stale or lost write is a 409, never success, never retried: `STATE_RACE` when the application is still pending but its revision differs (or the atomic write matched nothing), `INVALID_STATE` when it is no longer pending (status is checked first). `revision` is 1..10 000; the 16 MiB document limit is reached long before, and an application beyond the bound is undecidable via the API (operator repair). Reviewer DTO `revision` and `submission` come from the same history array of one read. Rejected alternative: status-only guard (lets an admin approve a re-application they never saw). |
| EXP-L12 | Decision notes (trim, then validate): reject note REQUIRED 10-500; approve note optional, when present 1-500. Enforced in request/service validation, not as a Mongoose constraint, so historical entries stay readable. |
| EXP-L13 | One pure, import-free domain module `server/src/domain/expert-application-submission.js` holds vocabulary, limits, wording and validation; Zod only adapts it (so they cannot drift). The frontend may import it through a single re-export file (same precedent as `issue-search.js`; ADR-0002 constrains what `server/` imports, not who consumes its pure modules; the build context must include `server/src/domain/`). A test enforces zero imports. |
| EXP-L14 | `POST /expert-application` reuses the existing IP-keyed in-memory `createRateLimiter` (10/hour/IP; per-instance). Re-apply cooldown deferred. Worst-case history growth (~13 KB per full cycle, estimate) is not domain-bounded; revisit at >50 attempts per user. |
| EXP-L16 | Frontend contract boundary: `src/lib/expert/submission-contract.ts` is the ONLY place the frontend reaches `server/src/domain/expert-application-submission.js` (typed re-exports; a test asserts identity with the backend values). The form, decision notes and acknowledgement all use the shared validators and wording; nothing in `src/` restates a limit or rule. The production build bundles it (verified). |
| EXP-L17 | `ExpertStatusProvider` (under `AuthProvider`) is the sole fetcher of Expert status: USER `GET /me`, ADMIN queue `limit=1` reading `total`, others nothing. Keyed `userId:role`; identity/role change hides old data and drops late responses; one in-flight read per key (Strict Mode safe); explicit `refresh()`/`setApplication()` supersede older in-flight reads; refresh on identity change, own mutations and tab-visible after 60 s; no polling. Failure: no data = error, prior data = kept but `stale`; stale or missing data is never shown as current (nav chip drops). |
| EXP-L18 | `AuthProvider.refreshUser()` re-reads `/auth/me` (fresh role, EXP-L7) into provider state without token rotation or reload; failed or superseded reads resolve `null` and change nothing. **Supersedes UI-L4** (the status page no longer tells the user to reload; on an approved application it activates Expert tools once and offers a retry). |
| EXP-L19 | Applicant UI: the form shows the contract's acknowledgement text verbatim beside its checkbox under "By submitting this application you agree to:", never pre-accepted (also not on re-apply prefill). Pending shows the read-only submission (legacy: an explicit "submitted before details were collected" message), and the timeline follows the persisted history (Submitted, Approved/Not approved dated; "Awaiting review" is the current state with no invented date; no review-time promise). Apply re-reads the real state on a stale refusal. |
| EXP-L20 | Admin UI: master-detail queue; the detail shows the full submission (plain text only; references only as safe hostname links), a Re-application block with earlier attempts and notes, and a legacy marker (still decidable). Every decision sends the `revision` shown; reject requires a note (button disabled with a visible reason), approve's note is optional; `STATE_RACE`/`INVALID_STATE` re-read the queue and show a recoverable message; the decision component is keyed by `userId:revision` so a new snapshot resets it. After a decision the queue and the nav count refresh and focus moves to the next application (or the outcome message). Knowledge review (`/learn/review`, EXPERT-only) stays separate: the queue never links to it, and ADMIN never gets it. |
| EXP-L15 | Taxonomy values are **provisional** pending domain review; they are stable keys, changing them before release needs no migration (no stored data) and after release needs a migration decision. Deploy assumption: pre-release, no compatibility shim (backend first; old clients fail closed with 400). To confirm. |

---

## 🔒 Locked — Role-Aware Expert UI (frontend over #91)

Status: implemented; frontend suite 569/569, typecheck/lint clean, build verified with mocked Google Fonts (real build blocked only by sandbox network). No backend change. Browser smoke (Playwright) not run.

| ID | Decision |
|---|---|
| UI-L1 | Entry points are discoverable per role but never authoritative: USER → "Become an Expert" (`/learn/expert-application`: apply + status); EXPERT → "Review queue" (`/learn/review`, existing Knowledge moderation, unchanged); ADMIN → "Expert applications" (`/admin/expert-applications`, governance). Shown in the desktop navbar, mobile drawer and (USER/EXPERT) the Learn workflow links via one pure helper (`lib/expert/role-links.ts`); unknown/missing roles get nothing (no default-allow). ADMIN is never shown the Knowledge review entry. |
| UI-L2 | **Superseded by EXP-L9/L11/L12** (apply now carries a strict submission; approve/reject carry `{ revision, note }`, reject note required). Original decision: the UI sends only what the #91 contract defined: apply = empty POST (applicant is the session); approve = POST by the named pending applicant; reject = optional `note` (≤500). No role, status, applicant or reviewer field exists in any request. Role grant is the backend's atomic write; the UI changes no role. |
| UI-L3 | Backend refusals are rendered, not pre-empted: non-ADMIN visiting `/admin/expert-applications` sees the backend 403; non-USER apply → 403 message; duplicate/pending/stale decisions (`INVALID_STATE`, `STATE_RACE`, `NOT_FOUND`) explain and refresh the view. In-flight guards prevent duplicate submissions. Approval requires an explicit confirm step. |
| UI-L4 | **Superseded by EXP-L18.** The session role is read at sign-in/`/auth/me`; after an applicant is approved their open session shows the old role until reload. The status page says so and offers Reload (no auth-provider change). |
| UI-L5 | No `/dashboard` exists (it and `/community` remain deferred routes); the Expert entries live in navigation and the Learn area rather than a new dashboard. |

---

## 🔒 Locked — Configuration Hygiene & Secret Boundaries (#30)

Status: implemented, reviewed, and verified.

| ID | Decision |
|---|---|
| SEC-L1 | **Canonical startup configuration validation:** `server/src/config/env.js` is the single source of truth for environment validation. `server.js` calls `validateStartupConfig()` at boot time before connecting to MongoDB or starting HTTP listeners, failing fast with clear messages if required variables (`MONGO_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`) are missing or invalid. |
| SEC-L2 | **Cryptographic key separation:** `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` must be distinct cryptographic keys. Access vs. refresh secret equality (`JWT_ACCESS_SECRET === JWT_REFRESH_SECRET`) is blocked at startup and point-of-use (`getAccessSecret()`, `getRefreshSecret()`), preserving token confusion defense-in-depth. |
| SEC-L3 | **Production security hygiene:** When `NODE_ENV === "production"`, JWT secrets must be at least 32 characters in length (256-bit entropy), must not contain predictable placeholder patterns (`test-`, `secret`, `changeme`, etc.), and `ALLOWED_ORIGINS` must be explicitly configured without wildcards (`*`). |
| SEC-L4 | **Token lifetime validation & ordering:** `JWT_ACCESS_EXPIRES` and `JWT_REFRESH_EXPIRES` are strictly validated at startup. Durations must be positive integer + unit (`s/m/h/d`), and access token lifetime must be strictly less than refresh token lifetime (`JWT_ACCESS_EXPIRES < JWT_REFRESH_EXPIRES`). |
| SEC-L5 | **Database separation protection:** `testDb.js`'s test database protection is strengthened via `assertTestDatabaseSeparation()`. In addition to verbatim string equality, canonical URI comparison (`isSameMongoDatabase`) normalizes loopback aliases (`localhost`, `127.0.0.1`, `::1`), default ports, and query parameters to prevent tests from wiping development databases. Tests targeting any database ending in `_dev` are strictly refused. |
| SEC-L6 | **Repository and logging hygiene:** Version control explicitly ignores private keys and certificates (`*.key`, `*.cert`, `*.crt`, `*.pfx`, `*.p12`) while unblocking `.env.example`. HTTP request logging (`requestLogger`) restricts logs to `{method, path, status, durationMs}`, logging no bodies, query strings, headers, or cookies. |

---

## 🔒 Locked — Human-readable locations (#134)

Status: implemented; backend `npm test` 1227/1227 against real MongoDB, `verify:models` 47/47, `verify:validation` 86/86, frontend 810/810, typecheck clean. Provider choice for production is **open** (see `geocoding-provider-comparison.md`).

| ID | Decision |
|---|---|
| LOC-L1 | Issue ID is displayed and copyable on every card/detail for every status, independent of `isProjectEligible` (which still gates only project-creation wording/behavior). |
| LOC-L2 | `Issue.locationLabel` is optional, trimmed, <= 200 chars, no index, no migration. Pure contract in `server/src/domain/location-label.js` (re-exported to the frontend via `src/lib/issues/location-contract.ts`). Normalization (NFC, whitespace collapse, control/bidi/zero-width removal); `<`/`>` rejected; blank = absent. `POST /api/v1/issues` accepts it additively. |
| LOC-L3 | The label is **untrusted display text**: never geometry, never used for authorization, eligibility, search or geo filters; rendered only as a React text node; never presented as a verified address. Canonical coordinates remain the only authoritative location. |
| LOC-L4 | Labels are persisted at report time; nothing is resolved at read time (zero provider calls on Explore). Missing label => "Location not named". Legacy issues unaffected. |
| LOC-L5 | **No reverse geocoding.** GPS and manual-coordinate reports are unlabeled. Exact or rounded device coordinates are never sent to a provider; only user-typed query text leaves the server. |
| LOC-L6 | `GET /api/v1/geocode/search?q=` (authenticated, per-IP limited 20/min, `q` 3..200, submit-driven). Adapter: identifying User-Agent, app-wide spacing (default 1.1 s), bounded wait queue (429 when full), TTL+LRU cache with in-flight de-duplication, 4 s timeout, all upstream failures => 503 `GEOCODER_UNAVAILABLE` with no provider detail, query text never logged. Per-process cache/throttle (same limitation as the rate limiter). |
| LOC-L7 | Provider config lives in `config/env.js` (`resolveGeocoderConfig`, validated at startup). Public OSMF Nominatim is development-only; production without `GEOCODER_BASE_URL` disables the feature; production + public OSMF host fails startup; production requires `GEOCODER_USER_AGENT`. Attribution text/URL configurable and returned with results. |
| LOC-L8 | Report form: place search primary; "Use my current location" kept; manual lat/lng collapsed under "Enter coordinates" (auto-expanded on invalid typed coordinates). A chosen place sets coordinates + label together; any other change to coordinates (manual edit, GPS) clears the label so it can never describe different coordinates. Provider failure never blocks reporting. |
| LOC-L9 | New `DomainErrorCode.GEOCODER_UNAVAILABLE` (503). One new route (`/api/v1/geocode/search`); route-count lock amended for it. |
| LOC-L10 | (Review pass) The label contract is enforced identically at the schema **and** `createIssue()` (same `domain/location-label.js` rules; non-string, markup and over-length labels are `VALIDATION_FAILED` for direct service callers too). Place-search submit respects the loading state (Enter == Search button). The report form discloses that search text is sent to a third-party service and device location is not. |

---

## 🔒 Locked — HTTP security headers (#129)

Full rationale/ownership: `docs/architecture/http-security-headers.md`.

| ID | Decision |
|---|---|
| HDR-L1 | Web headers are set once in `next.config.ts` `headers()` (source `/:path*`) from `src/lib/security-headers.ts`; API headers are set by `middleware/security-headers.js`, mounted first in `createApp()`. No path is covered by both. `X-Powered-By` removed on both. |
| HDR-L2 | Values: `nosniff`; `X-Frame-Options: DENY`; web `Referrer-Policy: strict-origin-when-cross-origin` (**never** `no-referrer`/`same-origin`: OSM tiles require a Referer), API `no-referrer`; `Permissions-Policy` deny-list with only `geolocation=(self)` on web. |
| HDR-L3 | HSTS is hosting-owned and not set by the app; CSP is a separate compatibility decision (findings recorded). Production headers are unverified until the deployed-URL checklist is run. |
| HDR-L4 | No `helmet` dependency (its defaults would each need to be disabled/analyzed). Revisit if the header set grows. |
## 🔒 Locked — Authentication security audit (#27)

Full report: `docs/architecture/authentication-security-audit-27.md`. Release assessment: CONDITIONAL PASS.

| ID | Decision |
|---|---|
| AUD-L1 | Rate-limit client identity trusts forwarded headers only through `TRUSTED_PROXY_HOPS` (Nth entry from the right; `X-Real-IP` never). Default 0 outside production; production startup requires an explicit value. Supersedes the "first `X-Forwarded-For` entry" rule of #42. |
| AUD-L2 | The limiter's reaper evicts a key only when `newest hit + that key's window` has passed; live counters are never evicted. |
| AUD-L3 | No change to JWT/Session architecture, cookies, CORS/CSRF, D-3a or L14/L17 (reuse detection and access-token-after-logout remain accepted trade-offs). F-03…F-07 are documented, not implemented. |
| AUD-L4 | **JWT verification contract (#139, resolves F-05).** Issued tokens use **HS256** (`JWT_ALGORITHM` in `auth-tokens.js`, passed explicitly to both `jwt.sign` calls; the library default, so issued tokens are unchanged). Verification of **both** access and refresh tokens is **pinned to HS256** through the library's `algorithms` option and **requires `exp`**. The library validates `exp` only when present and has no option to require it, so presence is checked explicitly after `jwt.verify` and fails with the library's own `JsonWebTokenError`. A token with another algorithm (HS384/HS512 even with the correct secret, `none`), no `exp`, a non-numeric `exp`, or an expired `exp` is rejected. Callers are unchanged: the middleware still treats any failure as anonymous, `refresh()` still throws the generic `REFRESH_FAILED`, `logout()` is still an idempotent no-op; no library error, algorithm name or claim detail reaches an HTTP response. Claims, lifetimes, secrets, cookies, rotation, actor context and D-3a are untouched; no `maxAge`/`iat` rule was added. |

---

## 🔒 Locked — Remediation authorization (ADR-0007, resolves D-3a)

Full decision: `docs/adr/ADR-0007-remediation-authorization.md` (revised 2026-11-01 after review). Design only; no code yet.

| ID | Decision |
|---|---|
| REM-L1 | Remediation authority = an explicit **issue-scoped grant**, embedded as `Issue.remediation {grantId, actor, grantedBy, grantedAt, acceptedAt}`; single assignee; absent = unassigned. Never a role, never Project membership, never inferred from ownership/ADMIN. `acceptedAt`: null = pending, timestamp = accepted, once; removal keeps the history event. |
| REM-L2 | EXPERT grants/withdraws; only the grantee accepts/declines/releases; ADMIN may only revoke (note required). Allowed only in `acknowledged`/`in_progress`. Volunteering is not stored and confers nothing. |
| REM-L3 | `acknowledged → in_progress` and `in_progress → resolved` require the **accepted** grantee; nobody else, of any role. Verify/reject rules unchanged (EXPERT, resolver ≠ verifier); failed verification keeps the grant. |
| REM-L4 | Every grant-dependent write filters on the exact `grantId` read in the pre-read (atomic, extends ADR-0006; prevents ABA replacement races). Zero-match ⇒ `NOT_FOUND`/`STATE_RACE`, never `FORBIDDEN`; the pre-read may return `FORBIDDEN` for demonstrable unauthorization. Not idempotent. |
| REM-L5 | New embedded append-only `remediationHistory[]` typed events (separate from `statusHistory`); `statusHistory` gains optional `note` (≤2000, plain text, untrusted, non-empty when required: resolve/verify/reject/withdraw/revoke). A note has the audience of its own history. |
| REM-L6 | Visibility by two independent rules, enforced in server DTOs: **role-based** (current EXPERT/ADMIN read workflow records, evaluated per request, so promotion/demotion changes it) and **participation-based** (other users read only events where they are performer/grantee, unaffected by role changes). Public sees `statusHistory`(+notes), the accepted assignee and the public activity log. Withdraw/revoke notes are role-based only; raw arrays are never returned. |
| REM-L7 | `AUTHORIZATION_POLICY_UNRESOLVED` no longer emitted (enum retained pending cleanup). No new error codes. Additive schema, no migration, no index until the "my assignments" query exists. |
| REM-L8 | **Adaptive self-grant:** an EXPERT may grant themselves iff `expertCount < SELF_GRANT_EXPERT_THRESHOLD` (default 5, `0` disables, validated at startup); otherwise a different EXPERT must grant. The count is a policy input outside the atomic filter (documented limitation, not an atomic guarantee); basis recorded on the private event; existing grants are unaffected by threshold changes. With one EXPERT a self-resolved issue waits in `resolved`; no verification bypass. |
| REM-L9 | **Public issue activity log:** per-issue, chronological, append-only, visible to all, from submission through `verified`; a derived read model over `statusHistory` + `remediationHistory` (no new storage) covering **successful** Issue-document mutations only, with per-event redaction (no grantee before acceptance, no responsibility-event notes, no `grantId`, no policy metadata such as self-grant). Equal-timestamp order is a presentation tie-break, not causal. V2 does not merge comments/Projects/future sources. Delivered with the detail read only. |
| REM-L10 | Grant validity is independent of the grantor's or grantee's later role changes; remedies are EXPERT `withdraw` and ADMIN `revoke`. |

### Implementation amendments (Issue #140)

| ID | Decision |
|---|---|
| REM-L11 | **`Issue` JSON serialization strips `remediation` and `remediationHistory`** (`toJSON` transform): routes serialize raw documents, so without it pending grantees and private notes leak through list/detail/PATCH responses. Verified at the HTTP boundary by real-HTTP tests. The accepted assignee is not publicly served until the routes/DTO slice. |
| REM-L12 | **Every lifecycle transition pins the observed `statusHistory` length in its atomic filter** (concurrency correctness requirement, extends ADR-0006). A status can return to a previously observed value, so pinning `status` alone left the verification-independence check open to an ABA race (reproduced: the new resolver could verify their own resolution). Grant-dependent transitions additionally pin the exact `grantId`. Do not remove when refactoring `changeStatus`. |
| REM-L13 | Check ordering never distinguishes "no grant" from "someone else's pending grant" for non-grantees (`FORBIDDEN` uniformly); the grantee of a pending grant gets `INVALID_STATE` (`GRANT_NOT_ACCEPTED`). Note validation follows authorization. |
| REM-L14 | **SUPERSEDED by RT-142-2 (#142): `PATCH /issues/:id/status` was removed.** Historical text: `PATCH /issues/:id/status` is unchanged; for start/resolve without an accepted grant it now returns **403 FORBIDDEN** (was 409 `AUTHORIZATION_POLICY_UNRESOLVED`, which no service emits any more; enum and mapping retained). ROUTE-L4's D-3a example is historical. |
| REM-L15 | `createProject` reads only `Issue.status`; Project operations never read or write remediation state. |

## 🔒 Locked — Issue HTTP contract for ADR-0007 (Issue #142)

Exposes ADR-0007 over HTTP **without changing its domain policy**. Backend only; no frontend, persistence, index, collection, transaction or migration change. Status: implemented; full backend suite verified against real MongoDB (1453/1453) before the PR; pending architecture review and CI.

| ID | Decision |
|---|---|
| RT-142-1 | **Routes** (base `/api/v1/issues`): `GET /` and `GET /:id` public; `GET /:id/workflow` (actor required); `POST /` ; lifecycle `POST /:id/{acknowledge,start,resolve,verify,fail-verification}`; remediation `POST /:id/remediation/{grant,accept,decline,release,withdraw,revoke}`. Explicit operations, 1:1 with domain services; ROUTE-L2's inventory is amended again. No route checks a role, a grant or an edge; services own authorization (ROUTE-L1/L3). |
| RT-142-2 | **`PATCH /:id/status` is removed** (breaking; REM-L14 superseded). It could not carry a `note`, and kept a second path to every transition. A removed route returns 404 and mutates nothing (tested). No frontend caller existed. |
| RT-142-3 | **Explicit source edge.** `changeStatus(actor, id, target, { note, expectedFrom })`: `expectedFrom` is checked in the pre-read, together with legality and before authorization, and reports `INVALID_STATE` like an illegal transition. Needed because `start` and `fail-verification` share the target `in_progress`. The atomic filter (status + `statusHistory` length + grant pins, REM-L4/L12) is **unchanged**. |
| RT-142-4 | **Edge contracts.** acknowledge `open→acknowledged` (EXPERT, note optional); start `acknowledged→in_progress` (accepted grantee, optional); resolve `in_progress→resolved` (accepted grantee, note **required**); verify `resolved→verified` (EXPERT, not the resolver, note **required**); fail-verification `resolved→in_progress` (EXPERT, note **required**, accepted grant stays active). Notes follow ADR-0007 §6; "required" is enforced by the service after authorization, so Zod does not mark it required. |
| RT-142-5 | **Explicit DTO allowlists** in `services/issue.dto.js`: public summary (list), created-issue (201, pre-#142 contract preserved), public detail (= summary + `assignee` + `activity`), workflow, mutation. No document spreading, **no raw-document fallback** (a mapper failure is a generic 500). Never present in any Issue response: `remediation`, `remediationHistory`, `grantId`, `grantedBy`, self-grant metadata (`selfGrant`, `expertCount`, `threshold`), `__v`. The model `toJSON` strip stays as defense-in-depth only. |
| RT-142-6 | **Public detail carries `activity`** (ADR-0007 §8; derived by `projectPublicActivityLog`) and `assignee` (`{actor, acceptedAt}`, only for an **accepted** grant; pending ⇒ `null`). List items carry neither. No `/activity` route. |
| RT-142-7 | **Workflow DTO** `{state, assignee, pending, events}` is built per request from `projectWorkflowView` for the actual `req.actorContext` (never cached/shared). `pending = {actor, grantor, grantedAt}`: `grantor` is the public HTTP field name for the domain projection's `grantedBy` (the projection is unchanged; the HTTP mapper renames it so the forbidden raw key never appears). Pending details are visible only to role-based viewers, the grantee and the grantor; everyone else sees `unassigned`. `grantId` and policy metadata are stripped **even for role-based viewers** (stricter than ADR §7: no client operation needs them). Participant `withdrawn`/`revoked` events expose `{type, performerRole, timestamp}` only. |
| RT-142-8 | **Mutation responses** are `{ issue, workflow }`: the updated public issue **without** `activity` (clients refetch the detail) and the performing viewer's own workflow view. |
| RT-142-9 | **Failure `reason`.** The envelope stays `{success, data, message, code}` with an optional, additive `reason` from the fixed set in `http/reasons.js` (module-private lookup behind a predicate; the exported list is frozen) (`GRANT_EXISTS`, `GRANT_ALREADY_ACCEPTED`, `GRANT_NOT_ACCEPTED`, `NO_GRANT`, `SELF_GRANT_NOT_PERMITTED`). `err.details` is never forwarded; `expertCount`/`threshold` never leave the server. Extending the set is a contract change. |
| RT-142-10 | **Validation boundary.** Zod checks shape only (`granteeId` ObjectId, `note` string). A malformed `:issueId` is rejected by the **service** (`CastError` → `VALIDATION_FAILED` 400), not by a route param schema, and ADMIN-only `revoke` answers 403 before loading the issue (ADR-0007 order). No rate limiting added (out of scope). |
| RT-142-11 | **Out of scope / follow-ups:** frontend `Issue`/`ApiFailure` typings (`actorProfile`, `assignee`, `activity`, `reason`), timeline and grant/transition UI, slimming `statusHistory` out of list items, rate limits on Issue writes, removing the dead `AUTHORIZATION_POLICY_UNRESOLVED` enum value. |

### Compatibility ledger (#142)

| Change | Kind | Detail |
|---|---|---|
| `PATCH /issues/:id/status` | **Breaking (removed)** | Replaced by the explicit action routes (RT-142-1/2). |
| `__v` removed from every Issue response | Removal | Mongoose artifact; now excluded by allowlist. |
| `POST /issues` 201 | **Preserved** (decision at review) | Dedicated `toCreatedIssueDTO`: `reportedBy` stays the reporter id string, history entries carry no `actorProfile`; only the persistence-only `__v` is removed. Aligning it with GET and the frontend type is a coordinated follow-up. Covered by DTO and HTTP tests. |
| `statusHistory[].actor` | **Preserved** | Still an id string. `statusHistory[]._id` also preserved. |
| `statusHistory[].actorProfile` | Additive | Public actor or `null`. |
| Detail: `assignee`, `activity` | Additive | RT-142-6. |
| Failure envelope: `reason` | Additive, optional | RT-142-9. |
| List shape and pagination | Preserved | Items keep `statusHistory`; no `activity`/`assignee`. |
| Anonymous list/detail reads | Preserved | No actor required. |
| Error codes and HTTP status mapping | Preserved | No new codes. |

## 🔒 Locked — Liveness and readiness (#127)

Full contract: `docs/architecture/health-and-readiness.md`.

| ID | Decision |
|---|---|
| HLT-L1 | `GET /api/v1/health` stays **liveness**: unchanged `200 {status, timestamp}`, no MongoDB dependency. `GET /api/v1/ready` is **readiness**: `200 {"status":"ready"}` / `503 {"status":"unavailable"}`, `Cache-Control: no-store`. Bodies are fixed literals; no connection string, host, credential, driver error, stack or topology data is ever returned. |
| HLT-L2 | Readiness is `mongoose.connection.readyState === 1` (`isDatabaseReady()` in `config/db.js`), no query, no parallel health mechanism. Verified against a real `mongod`: loss flips it to 0 almost immediately, the driver's own reconnect returns it to 1 (about 5–10 s). A silent partition is detected on the driver heartbeat (default 10 s). |
| HLT-L3 | Both probes are mounted **before** `authMiddleware`: that middleware reads the database when a valid access cookie is present, so a probe behind it was not independent of MongoDB. Probes still pass the security headers, CORS and request logger. |
| HLT-L4 | The Playwright server wait moved from `/api/v1/health` to `/api/v1/ready`. The old wait meant "database connected" only because `server.js` does not listen before the first connect; the smoke suite needs the database, so it now waits on the endpoint that says so. Startup order is unchanged. |
| HLT-L5 | Readiness must not be used as a restart/liveness signal (a database outage would restart every healthy instance). No other dependency is added to readiness until the API cannot serve without it. |

## 🔒 Locked — Dashboard read contract (#53)

Full contract: `docs/architecture/dashboard-contract.md`. **No approved metric list existed in the repository; this contract is bounded to the evidence found at inspection** (derived-only decision, F4 plan wording, the "my reported Issues" note) plus the explicit decisions below.

| ID | Decision |
|---|---|
| DSH-L1 | `GET /api/v1/dashboard`: authenticated (any role, existing `requireActor`), no role variants, no parameters, shared envelope, `Cache-Control: private, no-store`. Response shape `{ platform: { issues, knowledge, projects }, mine: { issuesReported, knowledge, projects } }` exactly as documented; zero-filled, no ids/timestamps/raw fields. |
| DSH-L2 | **Users-by-role is excluded.** No approved source authorizes exposing role counts. Adding it is a separate, explicit, additive decision. |
| DSH-L3 | `platform` is strictly `issues`, `knowledge`, `projects`: aggregates of already-public data. It must not grow into activity, trends, remediation, recommendations, comments, leaderboards or anything about another user. |
| DSH-L4 | `mine.projects` is `{ created, contributing }` with disjoint semantics (creator excluded from `contributing`; duplicates not double counted). |
| DSH-L5 | Derived only: no new collection, model or index. Project `creator`/`contributors` indexes remain deferred (persistence design); **revisit trigger:** profiling shows Dashboard latency attributable to those counts, or the Project collection becomes large. Seven parallel queries is an implementation detail, not a requirement. |
| DSH-L6 | `mine` confers no authority and implies no remediation/assignment view (D-3a untouched). Issues, Knowledge and Project data are read-only here; nothing is written. |
| DSH-L7 | **Frontend (#54).** `/dashboard` lives under `(protected)` and consumes only `GET /api/v1/dashboard` via the existing `apiRequest`/`useApiResource`; no client-side aggregation, no new auth or HTTP abstraction, no charts or extra metrics. Errors render generic copy (never the server message); a 401 follows the established sign-in behavior; zero-filled data is a successful render. The navigation test's deferred-route list drops `/dashboard`. |

## 🔒 Locked — Frontend API request lifetime (#128)

Contract: `docs/architecture/nextjs-patterns.md` ("Request lifetime"). Frontend only; no backend, envelope, auth, cookie or CORS change.

| ID | Decision |
|---|---|
| APIC-L1 | `apiRequest` is time-bounded (`DEFAULT_API_TIMEOUT_MS` = 15 s, per-call `timeoutMs` validated to a finite number in [1, 2^31-1] ms; invalid values reject with a `TypeError`, never coerced) across fetch **and** body read, using one internal `AbortController` composed with the caller's `signal`; the request is genuinely aborted (not `Promise.race`). No retries, backoff or request library. |
| APIC-L2 | Timeout is `kind: "network"` with `reason: "timeout"` (`isApiTimeout`), chosen so the 11 existing sites that branch on `kind === "network"` keep their "unreachable" behavior with no edits. Caller abort is a new `kind: "aborted"` (`isApiAbort`), a cancellation rather than a failure. HTTP/response semantics and a non-abort body-read failure are unchanged. |
| APIC-L3 | `useApiResource` passes the fetcher an `AbortSignal` aborted on unmount, key change and reload, and never turns an abort into a visible error; the stale-result guard remains. The five hook consumers (Dashboard, My Knowledge, review queue, workflow article, expert queue) forward the signal through a trailing `{ signal }` on their API functions. |
| APIC-L4 | Known presentation limit: a timeout shows the existing "service is unreachable" copy. A dedicated "taking too long" message is a deliberate follow-up, not part of #128. 15 s is a policy default; revisit if hosting cold starts routinely exceed it. |

## 🔒 Locked — Issue progression, accountability and escalation (ADR-0008, #136)

Full decision: `docs/adr/ADR-0008-issue-progression-and-escalation.md`; analysis: `docs/architecture/issue-progression-design.md`. Documentation only: nothing here is implemented yet. Does not alter ADR-0003, ADR-0005, ADR-0006 or ADR-0007.

| ID | Decision |
|---|---|
| PRG-L1 | **Escalation = a stored, attributable workflow record, and it is inert:** never changes `Issue.status`, never creates/accepts/alters/reads a grant, confers no authority; its only effect is an EXPERT performing an existing operation. The `high-severity-escalation` recommendation id is kept (derived guidance; user-facing copy says "guidance") (D-11). |
| PRG-L2 | **No new status** (no `disputed`/`stalled`/`reopened`). `resolved → in_progress` stays failed verification only; there is no reopen. Disputes are an overlay. A dispute on `verified` is not supported; recurrence stays parked (D-8). |
| PRG-L3 | **Dispute** = embedded append-only `Issue.disputeHistory[]` (`raised`/`dismissed`/`upheld`/`closed_verified`, `disputeId`, `resolutionRef`, actor, timestamp, note, `basis`); open disputes are derived; no sixth collection, no mutable status field (D-2). An **open** dispute exists only while `resolved` (raising is rejected in every other status); closed dispute history is append-only and remains afterwards. |
| PRG-L4 | **Who:** raise = any signed-in user except the cycle's resolver (no authority). Dismiss = EXPERT (`merit`) or ADMIN (`abuse` only); ADMIN can never uphold (D-5). **The resolver of the challenged cycle can neither raise nor dismiss a dispute against their own resolution, whatever their role** (independent review). |
| PRG-L5 | **Closure is atomic with the transition:** `fail-verification` closes all open disputes `upheld`, `verify` closes them `closed_verified`, in the same write, pinned on both history lengths; a concurrent raise/dismiss gives `STATE_RACE`, never a partial close. |
| PRG-L6 | **Abuse bounds** (D-3): 1 open per user per cycle, 5 open per cycle, 20 raised per Issue lifetime, plus a rate limiter on raise (Issue write routes have none today). Evidence is text-only initially (D-7). |
| PRG-L7 | **Progress notes** (D-1, approved): `progress` event in `remediationHistory`, accepted grantee only, `in_progress` only, note required, grant-pinned, cap 50 per grant; public log entry `progress_noted` with the assignee and a **public** note (the one exception to private responsibility-event notes). |
| PRG-L8 | **Stalls and "request attention" are derived, not stored** (D-6): `nextAction` (stable code), `waitingSince`, boolean `resolutionDisputed` (no count, D-10), and EXPERT needs-attention queues ordered by age. No thresholds, SLA labels or deadlines. A pending grant is indistinguishable from none for non-participants. |
| PRG-L9 | **Visibility** (D-4): the resolver sees the dispute **reason**, not the disputant's identity; this is *privacy by interface, not guaranteed anonymity* and the product must not promise anonymity. Raw `disputeHistory` is never returned; public/list payloads carry none of it. |
| PRG-L10 | **Public activity-log projection** extended: `progress_noted`, `resolution_disputed` (no actor, no note), `dispute_closed` (+ outcome type). The log stays derived; comments/Projects remain out. |
| PRG-L11 | **Deferred (D-9 and others):** external-authority referral, notifications, evidence attachments/links, dispute on `verified`/recurrence. Recorded in the parking lot, not implemented. |
| PRG-L12 | **Future UI principle:** three distinct element kinds on the Issue detail (derived attention, lifecycle actions, resolution dispute); no generic "Escalate" button; the dispute action is visually subordinate to lifecycle actions and states what the resolver will see. |
| PRG-L13 | **Execution order:** ADR/register → derived read model → timeline UI → lifecycle action UI → progress notes → dispute domain → dispute HTTP/DTO/log → dispute UI. |

## Implemented — Derived Issue progress read model (ADR-0008 slice 2, #148)

Implements the derived read model of ADR-0008 §6. Read-only and derived: no new status, schema, collection, index or mutation. **Each row is tagged:** `[ADR-0008]` marks what ADR-0008 already decided; `[impl #148]` marks a choice made while implementing this slice (the ADR deferred it), pending review and not an ADR decision.

| ID | Decision |
|---|---|
| PRG-148-1 | `[ADR-0008 §6]` **Derived fields on the Issue detail read:** `nextAction` (stable code: `awaiting_acknowledgement`, `awaiting_responsible_party`, `awaiting_start`, `work_in_progress`, `awaiting_verification`, `verified`), `waitingSince`, `resolutionDisputed`. Derived by the pure `domain/issue-progress.js`; not in list items; nothing stored. `[impl #148]` They are **flat** on the DTO, the mapper derives them itself (so no detail response can omit them), they also appear in the `issue` part of a lifecycle mutation response (same mapper), and the `POST /issues` 201 does not carry them. |
| PRG-148-2 | `[ADR-0008 §6]` **Identical for every viewer.** A pending grant counts as "no responsible party": its `nextAction` equals that of no grant, and only an ACCEPTED grant yields `awaiting_start` / `work_in_progress`. No threshold, SLA label or deadline (D-6). `[impl #148]` "Accepted" is defined in one place, `responsibilityOf`: a grant id AND an acceptance time; the queue query is its exact complement for `unassigned`, so they cannot disagree, including for malformed grants. |
| PRG-148-3 | `[ADR-0008 §6]` **`waitingSince`** is the timestamp of the latest status change (the report time while `open`); a grant never moves it. `[impl #148]` **Exact rule, identical in the pure derivation and the aggregation:** the timestamp of the LAST `statusHistory` entry (not "the last entry that has one"); else `createdAt`; else `null` (unknown). **Never the current time.** A non-array history counts as absent. An unknown age is an explicit `null` and sorts **last** in a queue, so it never poses as the oldest. |
| PRG-148-4 | `[ADR-0008 §6]` **`resolutionDisputed` is a boolean** (no count). `[impl #148]` **It is `false` for every Issue today only because dispute storage does not exist yet** (ADR-0008 slices 6-7). That is a current implementation limitation, **not** an assertion that disputes cannot exist, and consumers must not read `false` as "a dispute is impossible". The slice that adds `disputeHistory` replaces `deriveResolutionDisputed`; the contract field is already in place. |
| PRG-148-5 | `[ADR-0008 §6]` **Needs-attention queues** named `unacknowledged` (`open`), `unassigned` (`acknowledged`/`in_progress` with **no accepted grant**: none, or offered but not accepted; the ADR's "unassigned or unaccepted"), `awaiting_verification` (`resolved`); ordered by `waitingSince`; EXPERT-oriented; no thresholds. `verified` is in no queue. `[impl #148]` **Route and shape:** `GET /api/v1/issues/attention?queue=<name>&page&limit` (one queue per request, `queue` required, shared pagination, limit ≤ 50), registered before `GET /:issueId`; response `{ queue, items, page, limit, total, totalPages }`; `Cache-Control: private, no-store`. Order: oldest `waitingSince` first, **ties broken by `_id` ascending** (a total order, so equal ages page deterministically). The aggregation projects slim rows **before** sorting (histories never enter the sort). No index added: revisit with evidence. |
| PRG-148-6 | `[ADR-0008 §6 + AUTH-L2]` **Authorization is EXPERT only, enforced in the service** (`requireActor`, then the single-role `requireRole(actor, "EXPERT")`); the route carries no authorization of its own (ROUTE-L3). Anonymous 401; USER and ADMIN 403 (Invariant 9: experts, not admins). Authorization runs before input is examined. `[impl #148]` ADMIN is excluded because `requireRole` is deliberately single-role, not because the ADR said "not ADMIN". |
| PRG-148-7 | `[impl #148]` **Row contract** `{ _id, title, category, severity, status, nextAction, waitingSince, responsibility }`, built field by field. `responsibility` is one of the strings `none` / `pending` / `accepted`, never an object or identity. A row names no person (no reporter, no grantee, no grant id); the pending grantee stays only in the viewer-specific workflow view. |

### Compatibility ledger (#148)

| Change | Kind |
|---|---|
| `GET /issues/:id` and the lifecycle mutation `issue` part: `nextAction`, `waitingSince`, `resolutionDisputed` | Additive |
| `GET /issues/attention` | New route |
| List items, `POST /issues` 201, activity log, workflow DTO, status/history/grant semantics | Unchanged |

## Implemented — Issue-detail progression timeline (ADR-0008 slice 3, frontend)

Read-only frontend slice: `/explore/[issueId]` presents the backend's progression read model (#148) and public activity log (#142). **No backend, schema, route, mutation, progress-note, dispute or escalation change.** Tags: `[ADR-0008]` = decided by the ADR; `[impl]` = a choice made in this slice, pending review.

| ID | Decision |
|---|---|
| TL-1 | `[ADR-0008 §6/§11]` The backend owns every derivation. The frontend renders `nextAction` (a code), `waitingSince` and `resolutionDisputed` as received and owns only the wording (`lib/issues/progress.ts`): Awaiting acknowledgement / responsible party / start, Work in progress, Awaiting verification, Verified. `waitingSince` is shown as the server's date; **no clock arithmetic and no relative durations** (so output is deterministic). An unknown or unusable `waitingSince`/`nextAction` omits that line instead of guessing. The "Responsible party" row is shown exactly when the contract supplies `assignee`, never inferred from `status`; absence is stated by `nextAction`, not by a row. |
| TL-2 | `[ADR-0008 §8]` The timeline renders the server-provided public `activity` log **as received**: server order (never re-sorted), already redacted, never merged with `statusHistory` or any other source (no second client-side history model). Entries carry a **text** kind label ("Status" or "Responsibility"), not color. Unknown future event types render a neutral line instead of disappearing. |
| TL-3 | `[ADR-0008 §8]` `resolutionDisputed` is a read-only notice ("Resolution disputed. An expert review is pending."). No dispute button, reason, disputant or history. `false` is not an assertion that disputes cannot exist (PRG-148-4). |
| TL-4 | `[impl]` The previous "Status history" list (derived from `statusHistory`) is **replaced** by the Timeline: the activity log carries the same transitions plus actors and public notes, so keeping both would duplicate history. Its assertions were ported to the timeline, not dropped. |
| TL-5 | `[impl]` Transition notes are public, user-controlled text rendered as plain React text (`whitespace-pre-line`), never interpreted as markup and never able to add headings to the page outline (the shared `UserText` renderer emits headings, so it is not used here). The actor is shown by public name, with an Expert/Admin label; ids are never shown. |
| TL-9 | `[impl]` **Layout order** (found by inspecting the real page at 375 px): header, description, **Progress**, details, **Timeline**. The first version put Progress before the description, which made the description read as part of Progress. |
| TL-6 | `[impl]` Timestamps in the timeline use a new deterministic UTC `formatDateTime`; the summary uses the existing `formatDate`. |
| TL-7 | `[impl]` The route stays **public** (anonymous read), with one `getIssue` request; no new endpoint. A detail-shaped `loading.tsx` replaces the list-shaped skeleton inherited from `explore/loading.tsx`. |
| TL-8 | `[impl]` Types: `IssueDetailData extends Issue` (assignee, activity, `nextAction`, `waitingSince`, `resolutionDisputed`); list items and the create response keep the `Issue` type. The UI is also tested against a payload recorded from the real backend (`src/test-utils/fixtures/issue-detail.resolved.json`): validated at runtime (enums, required keys, shapes) with the enumerations bound at compile time to the frontend unions; not a generated schema check. |

## 🔒 Locked — Community Discussions and Activity (ADR-0009, #163)

**Status: accepted.** ADR-0009 locks the backend/domain contract for the Community milestone. It introduces a first-class `Discussion` resource and a derived `Community Activity` projection. It does not implement either one and does not alter existing Issue, Knowledge, or Comment behavior.

- **COM-L1 — Discussion is a first-class resource.** Community Discussions are not generic Posts and are not represented as orphan Comments. MVP categories are exactly `QUESTION`, `DISCUSSION`, and `IDEA`.
- **COM-L2 — Discussion visibility is intentionally small.** MVP status is `ACTIVE` or `HIDDEN`. Only `ACTIVE` Discussions are publicly discoverable/readable. Hidden and nonexistent Discussions are indistinguishable through the anonymous public boundary. Status is server-owned.
- **COM-L3 — Creation is authenticated.** Anonymous users may read public Discussions; authenticated users may create them. The backend, not frontend role/UI state, is the authorization boundary. Author identity grants no unrelated platform authority.
- **COM-L4 — Public Discussion DTO is an explicit allowlist.** Public actor identity is `{_id, name, role}` only. Email, password, moderation internals, report records, and storage-only fields are never exposed. Creation accepts only `title`, `body`, and `category`.
- **COM-L5 — Initial Discussion routes.** `GET /api/v1/discussions`, `GET /api/v1/discussions/:discussionId`, and `POST /api/v1/discussions`. Public reads use the existing response envelope and shared `page`/`limit` pagination; ordering is `createdAt DESC, _id DESC`. No edit/delete route is implied by `updatedAt`.
- **COM-L6 — Existing Comment remains the shared primitive.** ISSUE/WIKI behavior and the one-level reply invariant remain locked. #165 decides whether `DISCUSSION` can safely be added to the existing `refType` discriminator. A separate DiscussionComment collection is not introduced unless #165 produces concrete evidence that reuse is unsafe.
- **COM-L7 — Community Activity is derived, not persisted.** One activity item represents one canonical conversation resource: `DISCUSSION`, `ISSUE`, or `KNOWLEDGE`. Community owns discovery; the underlying resource remains the canonical owner of its content and conversation.
- **COM-L8 — Activity timestamp semantics are source-specific.** For Discussions, `activityAt` is the latest public comment timestamp, or `createdAt` when there are no comments. Issue/Knowledge activity exists only when a public Comment exists, and `activityAt` is that latest public Comment timestamp. Approved-only Knowledge visibility remains authoritative.
- **COM-L9 — Activity projection shape.** Items contain a deterministic projection `id`, `type`, `activityAt`, public `title`, optional public `category`, public `commentCount`, canonical `resource {type,id}`, and a public actor where the source contract provides one. No private workflow/remediation/review/reporting data is projected.
- **COM-L10 — Activity ordering/pagination.** The internal total-order comparator is `activityAt DESC`, `sourceType ASC`, `resourceObjectId DESC`; the public projection `id` is not the sort key. MVP uses existing offset pagination (`page`, `limit`, `total`, `totalPages`); no cursor model is introduced. The same public source set must define both `items` and `total`.
- **COM-L11 — Activity is computed at read time for MVP.** Aggregation or coordinated source queries are implementation choices, but public visibility must be applied before projection, latest-comment selection and comment counts must agree, actor/target hydration must be batched, and an N+1 per-item query loop is prohibited. The implementation must not load the full eligible source population into application memory; pagination and total-count calculation must use bounded database-side aggregation or another demonstrably bounded strategy. No materialized Activity collection, event bus, or real-time projection is introduced.
- **COM-L12 — Persistence indexes.** Discussion requires the public status/creation ordering index `{status: 1, createdAt: -1, _id: -1}`. An author-oriented index is conditional on #164 establishing a real author-specific query requirement; no speculative author index is required by MVP. The existing Comment `{refType: 1, refId: 1}` index remains the primary thread access path. #165 may add the smallest evidence-backed index if its final Discussion query shape requires one.
- **COM-L13 — Public errors and privacy.** Public list emptiness is a successful empty page. Malformed ids/query values are validation failures. Hidden/nonexistent Discussions share the public not-found boundary. A hidden Discussion must be unavailable through every anonymous public read path, including Discussion detail, Comment threads, and Community Activity. Community Activity never becomes a side channel for private content.
- **COM-L14 — Discussion reporting is private and non-authoritative.** Only authenticated actors may report an ACTIVE Discussion; authors cannot report their own Discussion; anonymous reporting is not supported. Reasons are the fixed allowlist `SPAM | HARASSMENT | MISLEADING | INAPPROPRIATE | OTHER`. Reports are immutable records separate from Discussion content, one per `(discussion, reporter)` enforced by a unique index. Duplicate submission is `INVALID_STATE`; the report endpoint is additionally limited to 10 requests/hour/IP. A report never changes Discussion visibility by itself.
- **COM-L15 — Discussion moderation is governance authority.** USER may self-hide their own Discussion; EXPERT has no Discussion hide/unhide authority; ADMIN may hide or unhide any Discussion. Self-hide is non-punitive and cannot be reversed by the author. ADMIN hide/unhide requires a 1–500 character reason. Visibility transitions are conditional atomic updates and append an immutable `moderationHistory` entry in the same write; hidden content and its existing comments remain stored. Public reads continue to collapse hidden and nonexistent Discussions to the established public boundaries.
- **COM-L16 — Report review is private, minimal, and non-dashboard.** ADMIN alone may read the report-review projection. MVP does not expose reporter-visible disposition/status, report voting, report thresholds, automatic hiding, notifications, suspension, reputation, or a moderation dashboard. Moderation disposition is represented by the authoritative Discussion visibility transition and its audit history.
- **COM-L17 — Community Activity implementation is a bounded read-time projection.** #166 exposes `GET /api/v1/community/activity` using the locked `DISCUSSION | ISSUE | KNOWLEDGE` source vocabulary, source-specific public visibility, latest-public-comment activity semantics, `activityAt DESC, sourceType ASC, resourceObjectId DESC` ordering, shared page/limit pagination, and explicit public DTO projection. The implementation uses one MongoDB aggregation with database-side union, comment aggregation, actor hydration, sorting, pagination, and total calculation; it does not materialize the eligible source population in application memory or perform an N+1 request-time query loop.

Execution order: **#163 (ADR-0009) → #164 + #165 → #167 → #166 → #12**. #164 and #165 may proceed in parallel after #163. #167 owns the concrete reporting/moderation authorization and lifecycle contract and depends on the Discussion visibility model from #163/#164. #166 requires finalized Discussion, Comment, and public-visibility contracts; it need not wait for unrelated #167 work once those contracts are settled. #12 begins backend-dependent implementation after those contracts stabilize.

Full derivation and DTO sketches: `docs/adr/ADR-0009-community-domain-and-activity.md`.

## Implemented — Workflow capability read model (`workflow.actions`; prerequisite of ADR-0008 slice 4)

The server tells each viewer which lifecycle/remediation operations they may perform now, so no client infers authority from roles, status and grants (ADR-0008 §11). Backend only: read-only, schema-free, no new route. Tags: `[ADR-0008]` = required by the ADR; `[impl]` = a choice made here, pending review.

| ID | Decision |
|---|---|
| WFA-1 | `[ADR-0008 §11]` The **viewer-specific workflow view** (`GET /issues/:id/workflow` and the `workflow` part of every mutation response) gains `actions`: an explicit list of permitted operation names (bare strings, stable vocabulary order). It is **never** present in the public detail, the list, the create response or any anonymous payload. |
| WFA-2 | `[impl]` **Vocabulary = the eleven operations that exist today:** `acknowledge`, `remediation.grant`, `.withdraw`, `.revoke`, `.accept`, `.decline`, `.release`, `.start`, `.resolve`, `resolution.verify`, `resolution.fail`. ADR-0008 §3 also names `remediation.progress` and the dispute capabilities; they are added by their own slices, when their operations exist (listing them now would advertise actions with no route). |
| WFA-3 | `[ADR-0008 §11]` **One evaluator, shared facts.** `domain/workflow-actions.js` (`evaluateWorkflowActions`) is built from the SAME predicates the services enforce: `hasRole` (also used by `requireRole`), `isGrantee` and `deriveResponsibilityState` (now used by `authorizeTransition` and the grant operations in place of inline comparisons), `GRANT_OPERATION_STATUSES`, and `resolverOf` (now in the neutral `domain/issue-lifecycle.js`, also used by `authorizeTransition`). `[impl]` The services keep their own check order and error shaping (ADR-0006/0007 semantics), so drift is guarded by the **agreement matrix test**: every operation is attempted against the real services for every state × actor and must succeed exactly when listed, and be refused without effect otherwise. |
| WFA-4 | `[impl]` **Availability = state + authority only**, never parameters or notes: e.g. `remediation.grant` is offered to an EXPERT while no grant exists; which grantee is chosen (self-grant policy) is decided when the operation runs. A listed action is **not a security token**: the services re-authorize every call. |
| WFA-5 | `[ADR-0007 §2/§7, Invariant 9]` **Privacy and authority basis.** Grantee operations come from the grant RECORD, never from role, and only for the current grantee; an ordinary non-grantee USER has an empty list in every state, so a pending grant is indistinguishable from none for them. **ADMIN's role confers only `remediation.revoke`**; ADMIN is never offered `acknowledge`, `remediation.grant`, `remediation.withdraw`, `resolution.verify` or `resolution.fail`. Because ADR-0007 §2 lets the grantee be any existing user, an ADMIN who IS the current grantee (by direct grant, or by a later role change: invariant 11) is also offered that grant's participation actions (accept/decline, release/start, resolve) by the record, in addition to revoke. (An earlier draft of this row said "ADMIN never receives lifecycle actions", which contradicted ADR-0007 §2 and the existing role-change test; this is the corrected statement.) |
| WFA-6 | `[impl]` **Observation, not a change:** `resolution.fail` carries no resolver-independence rule because the existing `authorizeTransition` has none (only `verify` does), so an EXPERT who is also the resolver is offered `resolution.fail` but not `resolution.verify`. The evaluator mirrors the services; whether failed verification should also require independence is a policy question for review. |
| WFA-7 | `[impl]` **Open policy question, not decided here:** whether an ADMIN should be barred from holding a grant ("governance, not remediation") would reverse ADR-0007 §2 ("the grantee may be any existing User ... ADMIN") and invariant 11, and the existing role-change test (`lifecycle.authorization.test.js`). That needs an explicit ADR-0007 amendment plus a service change (grant-time check, and an action-time check if role changes must be covered); the evaluator would then follow, because it mirrors the services. Until then the evaluator and services agree on ADMIN-as-grantee (agreement matrix scenarios included). |

### Compatibility ledger

| Change | Kind |
|---|---|
| `workflow.actions` in the viewer-specific workflow view and mutation responses | Additive |
| `requireRole`, `authorizeTransition` and the grant operations now call shared predicates | Behavior-preserving refactor (all 1580 existing tests unchanged apart from the exact-key assertions for the additive field) |
| Public detail, list, create response, activity log, status/history/grant semantics | Unchanged |

## Locked — Authentication

### AUTH-L6 — Current account state is server-authoritative. Implemented in #173.

`User.accountState` is resolved from persistence on every authenticated request. The JWT carries no account-state authority. `HARD_SUSPENDED`, `DELETION_PENDING`, and `PERMANENTLY_DELETED` cannot establish or use normal authenticated application capabilities; `MUTED` remains authenticated/read-capable and is handled separately by #174. Refresh sessions are invalidated for blocked states. Stable HTTP error codes are `ACCOUNT_SUSPENDED`, `ACCOUNT_DELETION_PENDING`, and `ACCOUNT_PERMANENTLY_DELETED`. Governed by ADR-0010 (GOV-L1–L15).

## 🔒 Locked — Account Governance (ADR-0010, records #168; recorded by #170)

**Status: accepted (documentation only).** ADR-0010 records the decisions locked in #168. It introduces no policy of its own and changes no code, schema, route, or UI. Source: the final locked Resolution of #168 (comment-level discussion not reflected in it is not authoritative unless separately confirmed). Full text, derived lifecycle/suspension/appeal/deletion diagrams, and the state, session, data-disposition, Admin-capability, audit, and evasion-threat matrices: `docs/adr/ADR-0010-account-governance.md`. Enforcement already implemented in #173 is recorded separately as AUTH-L6 (`docs/architecture/account-state-enforcement.md`).

- **GOV-L1 — Account lifecycle.** `ACTIVE`, `MUTED`, `HARD_SUSPENDED`, `DELETION_PENDING`, `PERMANENTLY_DELETED`. Current state is queryable server-side; governance history is separate and append-only; no single enum encodes history.
- **GOV-L2 — MUTE.** Temporary contribution restriction; muted users authenticate and read. Server owns the decision; expiry is server-side (`expiresAt`), no security-critical client timer. Ownership-preserving/non-contribution operations must be classified explicitly, not implicitly blocked.
- **GOV-L3 — HARD_SUSPENDED.** Blocks authenticated activity except the suspension/appeal/recovery surface. Temporary (`expiresAt`) or indefinite (no expiry). Expiry never resurrects old sessions. Safe reason where policy permits; internal notes never exposed. Admin may lift without an appeal.
- **GOV-L4 — Sessions.** Current User/account state is resolved from persistence, never from stale JWT claims. `HARD_SUSPENDED`/`DELETION_PENDING` invalidate active refresh sessions; `PERMANENTLY_DELETED` removes remaining session records; recovery and restoration (lift/accepted appeal) require a fresh session; `MUTE` does not invalidate sessions. Access tokens may stay cryptographically valid until expiry but are unusable for blocked states.
- **GOV-L5 — Suspension response contract.** Existing envelope with stable code `ACCOUNT_SUSPENDED`. May expose kind, safe reason, expiry, appeal availability; never private notes or enforcement data. Frontend routing is not the security boundary. (`ACCOUNT_DELETION_PENDING`/`ACCOUNT_PERMANENTLY_DELETED` and HTTP 403 are #173 implementation details, not #168 decisions.)
- **GOV-L6 — Public/anonymous boundary.** Anonymous browsing remains available. Public-route blocking is not an identity-level anti-evasion mechanism.
- **GOV-L7 — Suspension evasion.** MVP enforcement is account-based. Browser storage, signed cookies, device/browser identifiers, IP/network, session history, and account-linking signals are risk signals only, never proof of identity. A future system must first document purpose, security value, bypassability, privacy impact, retention, false-positive consequences, and operator visibility. No fingerprinting or behavioral surveillance in MVP.
- **GOV-L8 — Appeals and remediation.** Appeals are first-class governance records (submission, review, decision, actor, timestamps, evidence/notes, audit). Temporary suspensions may expire without appeal where policy permits; indefinite ones remain subject to review/appeal policy. Remediation is an optional policy outcome. Accepted appeal/lift returns `ACTIVE` eligibility with a fresh session.
- **GOV-L9 — User-owned deletion and recovery.** Deletion is separate from moderation and owner-initiated; Admins get no arbitrary deletion authority. `DELETION_PENDING` invalidates sessions and is recoverable for a documented window. Recovery verifies the owner, invalidates old sessions, issues a new one, and never bypasses an outstanding suspension.
- **GOV-L10 — Permanent deletion.** Asynchronous after the recoverable boundary; no synchronous multi-collection cascade from an HTTP request; worker idempotent, retryable, observable, auditable; session and private-identity cleanup included. No retention period is invented — it requires a documented product/security/legal policy before configuration.
- **GOV-L11 — Data disposition (Model B → Model C).** Private identity/account data DELETE; public/domain contributions ANONYMIZE; governance/security audit RETAIN per policy; sessions/ephemeral credentials DELETE/PURGE. Preserve public history and chronology; remove direct identity linkage. Designed toward per-class, per-domain disposition (Model C).
- **GOV-L12 — Expert revocation.** `EXPERT → USER`, Admin actor, mandatory reason, timestamp, audit event; separate from suspension and deletion. Removes future authority only; historical approvals/reviews/verifications are not rewritten. Handling of current assignments, pending reviews, approved Knowledge, and application state is implementation policy; restoration is a separate decision.
- **GOV-L13 — Admin capability boundary.** Explicit capabilities: user directory, inspect account state, MUTE, HARD_SUSPEND, lift suspension, review appeals, Expert revoke/restore, governance history, deletion notifications. No automatic authority to promote/demote ADMIN, arbitrarily delete accounts, change passwords, impersonate users, or bypass governance controls.
- **GOV-L14 — Governance audit.** Append-only events with at least actor, target, action, reason, timestamp, previousState, resultingState, reference IDs. Families: mute/lift, hard suspend/lift, appeal submission/resolution, deletion request/recovery/permanent deletion, Expert revoke/restore. Visibility is capability-specific; private enforcement notes stay restricted.
- **GOV-L15 — Directory vs analytics.** The Admin directory is a governance surface (identity, role, account state, suspension state, registration time, governance history). Usage analytics are separate; terminology distinguishes registered users, active accounts, authenticated sessions, unique authenticated users, visits, unique visitors, and page views.

### Reconciliation notes (ADR-0010; no earlier decision rewritten)

- **GOV-X1 — Product Law 1 / Invariant 10 vs Model B anonymization: policy contradiction, must be resolved before permanent-deletion implementation (#178).** Decision required: does permanent deletion preserve internal historical attribution, public attribution, both, or neither? Not resolved by ADR-0010; the purge worker must not choose implicitly.
- **GOV-X2 — ADR-0007 invariants constrain the future Expert-revocation policy; #168 does not specify the interaction.** Unresolved policy intersection, not yet a contradiction. ADR-0007 §9 stands until the Expert-revocation policy (GOV-L12) is decided.
- **GOV-X3 — Transition-time session invalidation.** #173 invalidates at refresh/request time and defines the `accountStateVersion` increment invariant; invalidation at the moment of each transition belongs to #174–#180.
- **GOV-X4 — Terminology.** Suspension/mute/deletion/revocation apply to accounts only; Discussion `HIDDEN` (COM-L15) is content visibility.

### Deferred (not decided; see ADR-0010 "Deferred decisions")

Recoverable-deletion window and retention duration; MUTE classification of non-contribution operations and Project actions; indefinite-suspension appeal policy and "safe reason" definition; Expert-revocation handling of assignments/reviews/Knowledge/applications and restoration policy; anonymized-contribution representation and per-domain Model C rules; interaction of an outstanding suspension with `DELETION_PENDING` and unstated restriction-state transitions; Invariant 10 reconciliation (GOV-X1); external object cleanup; any evasion-risk system; Admin deletion-notification content; analytics definitions.

### Implementation notes — Account state persistence (#171; implementation-level, not locked by #168)

- **GOV-I1 — Current restriction is an optional embedded subdocument** (`User.accountRestriction`: explicit `kind` TEMPORARY|INDEFINITE, `expiresAt`, `safeReason`) plus `accountStateChangedAt`; history stays out of `User` (#172). Valid (state, restriction) combinations are defined once in `server/src/domain/account-restriction.js`. It is a stored-record validity rule, not a transition graph. Details: `docs/architecture/account-state-persistence.md`.
- **GOV-I2 — Indefinite is explicit, never a null expiry.** MUTED is TEMPORARY only (ADR-0010 §2); HARD_SUSPENDED is TEMPORARY with `expiresAt` or INDEFINITE without it.
- **GOV-I3 — Raw updates bypass validators.** Mutation services must call `validateAccountRecord` and `$inc` `accountStateVersion` atomically (extends the #173 invariant).
- **GOV-I4 — Two partial indexes** (`account_state_changed` over MUTED/HARD_SUSPENDED/DELETION_PENDING, `account_restriction_expiry`); ACTIVE users carry no entries. PERMANENTLY_DELETED is intentionally not indexed (terminal; no specified access path).
- **GOV-I5 — Pre-#173 users without stored `accountState`/`accountStateVersion` cannot refresh** (#173 reservation filters on the stored version). Mitigated by the idempotent `backfill:account-state` script; #173 code unchanged.
- **GOV-I6 — Still unresolved:** outstanding suspension under DELETION_PENDING (ADR-0010 Deferred) is not storable; governance event reference awaits #172; expiry is defined (`isRestrictionExpired`) but not yet evaluated (#174/#175).

### Implementation notes — Governance audit events (#172; implementation-level, not locked by #168)

- **GOV-A1 — Dedicated collection for the audit events** (`GovernanceEvent`), not embedded in `User`; recorded as an ADR-0010 implementation amendment because it extends the earlier "five domain collections plus Session" rule (`verify-models` 8j updated). Details: `docs/architecture/governance-audit-events.md`.
- **GOV-A2 — Eleven event families**; the validator checks event shape and facts that follow from the action name (e.g. `MUTE` → `MUTED`), NOT lifecycle legality or authorization — mutation services (#174–#180) own the transition graph and must record only transitions they have authorized and applied. `EXPERT_*` events record roles in `previousState`/`resultingState`.
- **GOV-A3 — Append-only at the application/Mongoose boundary** (all event-domain fields immutable, `createdAt` is generated metadata; update/replace/delete/bulkWrite rejected); service exposes only append and read-by-id. This does not make the data tamper-proof: raw-driver or out-of-process writes are not interceptable, and DB-level permissions are required to make the invariant authoritative (operations recommendation, before production).
- **GOV-A4 — Retries:** required unique `idempotencyKey`; same key + same content returns the original, different content → `INVALID_STATE` (`IDEMPOTENCY_KEY_CONFLICT`); recommended key `${action}:${target}:${accountStateVersion}`.
- **GOV-A5 — Privacy:** private `reason` never serialized; the only projection is the affected-user allowlist (`id`, `action`, `occurredAt`, `safeReason`); Admin projection deferred to #181.
- **GOV-A6 — Unresolved:** non-user (`SYSTEM`) actor representation; per-action reason requirements beyond `EXPERT_REVOKED`; event retention period (none invented); whether the User restriction stores an event reference.

### Implementation notes — MUTE enforcement and expiration (#174; implementation-level, not locked by #168)

- **GOV-M1 — Fail-closed contribution guard.** A MUTED actor's non-safe HTTP methods are rejected `403 ACCOUNT_MUTED` unless on an explicit allowlist, which is empty. No per-feature exceptions; authority acts are blocked too. Future write endpoints are blocked by default. Classification of every existing write route: `docs/architecture/mute-enforcement.md`. This is the classification ADR-0010 deferred, for the routes that exist; appeals/deletion/recovery must be added explicitly when built.
- **GOV-M2 — `ACCOUNT_MUTED`** is a new error code (403); ADR-0010 locks only `ACCOUNT_SUSPENDED`. No restriction details are returned yet (deferred).
- **GOV-M3 — Server-side expiry via effective state.** `authMiddleware` computes the effective state per request, so an expired mute stops blocking immediately; persisting the lift (SYSTEM `MUTE_LIFTED`, event `occurredAt` = `expiresAt`) is lazy, best-effort, idempotent and race-safe. A sweep (`liftExpiredMutes`) exists; nothing schedules it.
- **GOV-M4 — Mute/lift are conditional atomic updates** pinned on state and `accountStateVersion` with `$inc` in the same write; sessions are not invalidated by MUTE (ADR-0010 §4).
- **GOV-M5 — Event write is a second operation** (no transactions, ADR-0006): retried and idempotent (`${action}:${target}:${version}`); failure leaves a missing event, never a false one. Transaction/outbox options undecided.
- **GOV-M6 — Admin routes added:** `POST /api/v1/accounts/:userId/mute` and `/mute/lift` (ADMIN, strict bodies, explicit DTOs). Muting Admins/self: no rule invented. **Decided by ADR-0012 / GOV-T1 (#249): prohibited; enforcement #255.**

### Implementation notes — HARD_SUSPENDED lifecycle (#207; implementation-level, not locked by #168)

- **GOV-S1 — Legal transitions are explicit:** ACTIVE -> HARD_SUSPENDED and HARD_SUSPENDED -> ACTIVE (Admin lift or server expiry). MUTED, DELETION_PENDING and PERMANENTLY_DELETED sources are rejected (`409 INVALID_STATE`) as a conservative **implementation-level** safety decision, not an ADR-0010 prohibition: ADR-0010 leaves unstated restriction-state transitions (including MUTED -> HARD_SUSPENDED) deferred and none is invented. Matrix: `docs/architecture/hard-suspension.md`.
- **GOV-S2 — Explicit `kind`.** TEMPORARY requires a future `expiresAt`; INDEFINITE forbids it; an indefinite suspension can never result from omitting the expiry. No maximum duration. A HARD_SUSPEND requires a private administrative `reason` for auditability (implementation decision, stricter than MUTE; not a universal rule for other governance actions); `safeReason` is the optional user-visible explanation.
- **GOV-S3 — Sessions and credentials.** Refresh sessions are deleted at suspension (completes GOV-X3 for HARD_SUSPENDED) and stale ones at restoration, always through the generation-bound protocol of GOV-S8. **Access tokens are invalidated by a per-user credential generation** (`User.authGeneration`, `gen` claim only when non-zero, compared server-side on every request) incremented in the same atomic write that restores eligibility (lift, expiry, sweep), so no pre-suspension access token is usable after restoration and a fresh login is required (ADR-0010 §4). Bumped at restoration, not suspension, so stale tokens still reach `ACCOUNT_SUSPENDED` while suspended. Expiry discovered by a request carrying a pre-suspension token makes that request unauthenticated. MUTE never bumps it. Future fresh-session restorations (#176, #177) reuse the same in-write bump.
- **GOV-S4 — Expiry** is effective-state evaluation in `authMiddleware` and at login (otherwise an expired suspension would keep the account locked out); persistence is idempotent and race-safe with a SYSTEM `SUSPENSION_LIFTED` event at `expiresAt`. Sweep exists, is unscheduled, and enforcement never depends on it.
- **GOV-S5 — One audit seam.** All transitions call `recordTransitionEvent` (`services/governance-audit.js`); #207 adds no new state-then-event pattern. Behavior unchanged from #174 (retry, surface, never a false event); the durable model is #204's, and it replaces that one function.
- **GOV-S6 — `ACCOUNT_SUSPENDED` stays minimal** (code and message only); user-facing kind/expiry/safe reason/appeal availability are deferred to #176.
- **GOV-S7 — Unresolved at the time:** Admin self/peer suspension (no rule invented; indefinite self-suspension can lock an Admin out) - **now decided by ADR-0012 / GOV-T1-T4 (#249); enforcement #255**; MUTED -> HARD_SUSPENDED escalation (deferred, conservatively rejected). The earlier access-token window is closed by GOV-S3.

### Implementation notes — Restoration / session-cleanup race (#217, #219; implementation-level)

- **GOV-S8 — Sessions carry the credential generation; cleanup is generation-bound; security does not depend on cleanup.** `Session.authGeneration` (absent = 0, stored only when non-zero; no migration) is stamped at issuance. `refresh()` rejects any session whose generation is not the user's current one, so a pre-suspension refresh session is unusable the instant the restoring write commits, even if the process crashes before any cleanup (the unsafe alternative of merely moving the delete after the update is **not** used). One restoration core serves Admin lift, request-path expiry, login-path expiry and the sweep. Only the actor that **wins** the conditional update performs cleanup, bound to `generation <= restoredGeneration`; a loser deletes nothing; a delayed/duplicate/stale cleanup (including a delayed suspension-time cleanup) can never match a later session because generations only increase. Cleanup is best-effort and never throws, and it no longer aborts a lift (the earlier "residual sessions are purged before restoration" ordering is superseded). Reconciliation: `purgeStaleSessions` (idempotent), a login-time purge when the generation is non-zero, and the Session TTL. MUTE never cleans sessions or bumps the generation. Guarantees G1–G6 and the crash/failure table: `docs/architecture/hard-suspension.md`.
- **GOV-S9 — (closed by #204 / ADR-0014, GOV-D1–D10 below)** Originally unchanged / still open: the audit event remains a second, non-transactional write behind `recordTransitionEvent` (failure = missing event, never a false one); durable state/event atomicity is #204's scope and is **not** delivered by #219.

### Implementation notes — Admin directory read API (#181; implementation-level)

- **DIR-L1 — Read-only, ADMIN-only, three GET routes on `/api/v1/accounts`** (`/`, `/:userId`, `/:userId/history`); authorization in the service (`requireRole ADMIN`), no mutation, no ADMIN promotion/impersonation/deletion/analytics. ADMIN is checked before validation (non-ADMIN: 403, never 400 detail). `PERMANENTLY_DELETED` is **decided** as included in the default listing; #178 may refine tombstone projection/privacy. Reads never lazily lift restrictions or write events. Contract: `docs/architecture/admin-directory.md`.
- **DIR-L2 — Explicit allowlist DTOs** (`account-directory.dto.js`, `toAdminGovernanceEvent`). `email` is returned (ADMIN-only, only unique identifier, search target); `bio`, `expertApplication`, `authGeneration`, `accountStateVersion`, `passwordHash`, sessions never. State shown is the **persisted** state; `restriction.lapsed` marks an expired-but-not-yet-lifted TEMPORARY restriction.
- **DIR-L3 — Query semantics:** `.strict()` query schemas (unknown param = 400); filters `role`, `accountState` (AND); `q` 2-100 chars = case-insensitive anchored **prefix** on email/name, OR exact `_id`; regex-escaped. Order `createdAt DESC, _id DESC`; offset pagination (shared bounds). One index added: `user_directory_order`. Name-prefix search is unindexed (documented scan; revisit trigger recorded).
- **DIR-L4 — Governance history:** per-target, `occurredAt DESC, _id DESC` over `governance_event_target_history`; actors hydrated with one batched query per page; private `reason`, `references`, `idempotencyKey` excluded.
- **Open (not decided):** private-reason visibility to ADMIN (ADR-0010 §14); deletion-notification content/recipients (ADR-0010 deferred); directory read rate limiting. GOV-X1/X2 untouched.

## 🔒 Locked — Learn Knowledge Taxonomy and Faceted Discovery (ADR-0011; recorded by #226)

**Status: accepted.** Full decision: `docs/adr/ADR-0011-learn-knowledge-taxonomy-and-faceted-discovery.md`. Knowledge lifecycle and approved-only public visibility remain unchanged.

- **LRN-L1 — Cardinality.** One primary Category per article; zero or more Topic tags; one Region string per article in v1.
- **LRN-L2 — Controlled identity.** Stable immutable slugs and display names. Active terms may be assigned/filtered; retired terms remain renderable on existing articles but cannot be newly assigned, filtered, or used for related scoring.
- **LRN-L3 — Rename vs merge.** Display-name rename preserves identity. Semantic merge requires migration to a canonical slug; retired old slugs remain recognized for rendering.
- **LRN-L4 — Governance.** Source-controlled vocabulary. Additions/renames/merges/retirement require reviewed PRs and tests; persisted-reference rewrites require idempotent migration. No runtime editor in v1.
- **LRN-L5 — Region normalization.** Preserve original display values. API and migration code must call one shared server-side utility with the exact sequence: ECMAScript NFKC; collapse Unicode White_Space runs to ASCII space; trim; ECMAScript default `toLowerCase()`; then explicit alias lookup. This is not full Unicode Default Case Folding; no locale-sensitive casing or independent reimplementation. Shared test vectors include ASCII case/whitespace, NBSP, compatibility characters, accented Latin, Cyrillic, and `Straße → straße` (not `strasse`). `Bihar` and `Bihar, India` remain distinct absent an explicit reviewed alias. Blank is unclassified; unresolved legacy values are reported; no multi-region support.
- **LRN-L6 — Region facet options.** Derive only from approved articles with non-empty normalized keys; one option per canonical key. Preserve each article's source display string. Prefer an explicit alias canonical label; otherwise select the lexicographically smallest NFKC + whitespace-normalized original display variant using Unicode code-point order, with original UTF-8 byte sequence as exact-tie breaker. Sort options by canonical key using code-point order. Database iteration order and locale collation must not affect labels.
- **LRN-L7 — Facet composition.** Category single-select. Multiple Topics OR; multiple Regions OR. Category, Topic facet, Region facet, and title/body search combine with AND. Invalid/retired Category/Topic filters fail validation; unknown Region keys validly return no matches.
- **LRN-L8 — Public visibility.** Every public Learn query retains mandatory `status=approved`.
- **LRN-L9 — Search contract.** Search matches title OR body case-insensitively and never relaxes approved-only visibility. #232 must document its concrete MongoDB strategy, matching/token semantics, indexes/trade-offs, executionStats or equivalent query-plan evidence (selective and broad queries), measured latency on a representative fixture/staging dataset, scale boundary/revisit trigger, and confirmation that no unbounded case-insensitive body-regex scan was introduced without measurement and justification.
- **LRN-L10 — URL/UX.** URL-addressable state; desktop sidebar, mobile drawer/sheet; active chips, clear-all, counts, search, pagination.
- **LRN-L11 — Related Knowledge.** Candidates approved-only, exclude source, and must have at least one active Category/Topic identity. This eligibility requirement applies even when Region is the sole matching signal: such a candidate may qualify at +1 only if it has an active taxonomy identity. Score: same active Category +4; each shared active Topic +2 (max +6); same normalized Region +1. Retired terms do not contribute. Sort score DESC, `updatedAt DESC`, `_id ASC`; bounded result count.
- **LRN-L12 — V1 exclusions.** No taxonomy collection, arbitrary user tags, AI tagging/ranking, followable topics, full Unicode case-folding library, or runtime editor.
- **LRN-L13 — Existing governance.** Lifecycle, review authority, author/reviewer rules, anonymous read boundary, and approved-only visibility remain unchanged.

Implementation contracts are tracked in #228–#240. See ADR-0011 for the exact algorithm, test vectors, Region facet label selection, search verification requirements, and candidate eligibility details.

### Implementation notes — Frontend restricted-account handling (#248; implementation-level)

- **FRS-L1 — Classification is `403` + exact `code`** (`getAccountRestriction`, `src/lib/api/account-restriction.ts`): `ACCOUNT_MUTED` -> `muted`, `ACCOUNT_SUSPENDED` -> `suspended`; a bare 403, other statuses, non-`http` kinds and non-ApiErrors are never restrictions. `ApiError.code` already carried the backend code; no client change. The backend stays the only authority; no state is inferred client-side.
- **FRS-L2 — One presentation, wired at the existing seams:** `RestrictedAccountNotice` (muted: explanation, reading preserved; suspended: explanation + the existing `useAuth().logout`), `LoadError` (`error` prop) and `loadErrorMessage` for loads, and a branch ahead of the generic-403 branch in every write mapper (comment, report, draft, submit, project, discussion, issue lifecycle, knowledge, Expert) and in login. No restriction detail (reason, expiry, kind) is shown (GOV-M2/GOV-S6); no appeal/recovery path is implied (#176).
- **FRS-L3 — Contract fixture is recorded, not authored:** `src/test-utils/fixtures/account-restriction-envelopes.json` was recorded from the real Express app on real MongoDB (provenance in the file).
- **Not done / open:** `/auth/me` already returns `accountState` but the frontend does not consume it, so a suspended session still bootstraps as `authenticated` and discovers suspension per request; routing a suspended session to a dedicated surface at bootstrap is a separate decision. Server-rendered public pages are unaffected (no cookies). `use-location-search` (GET) keeps its generic failure copy.

### Implementation notes — Account state at session bootstrap (#251; implementation-level)

Resolves the "`/auth/me` returns `accountState` but the frontend ignores it" open item of FRS-L3's notes. The `/auth/me` contract is unchanged; no backend change.

- **BOOT-L1 — Architecture: state lives in the auth/session layer, presented once globally.** `AuthProvider` exposes `status` (new value `"suspended"`) and `restriction` (`"muted" | "suspended" | null`), derived only from `/auth/me`'s `accountState` (`restrictionForAccountState` in `src/lib/auth-state.js`, pure and node-tested). One app-wide `AccountRestrictionBanner` (root layout, under `Navbar`) renders the existing #248 `RestrictedAccountNotice` (`variant="banner"`); there is no second wording. Route-level consumers read `status`/`restriction` instead of re-deriving.
- **BOOT-L2 — HARD_SUSPENDED never enters the authenticated surface.** `status = "suspended"` and `user = null`, decided from the first `/auth/me` (verified against the real backend: a suspended token gets `200 {user, accountState: "HARD_SUSPENDED"}`, which previously bootstrapped as `authenticated`). `RequireAuth` shows a suspension message (not a sign-in or retry prompt) and never renders children; `AuthControls` shows "Suspended" + the existing sign-out. A refresh answering `403 ACCOUNT_SUSPENDED` at bootstrap maps to the same state (other 403s stay `session-failure`).
- **BOOT-L3 — MUTED stays authenticated.** `status = "authenticated"`, `user` kept, `restriction = "muted"`: read access and sign-out are untouched; the banner is a polite `status`, not an `alert`. Contribution failures keep the #248 per-request copy. Muted is not a global read block.
- **BOOT-L4 — Where state comes from.** `AuthUser.accountState?` is optional and set only by the `/auth/me` parser (non-string/non-null state is an unusable response). login/refresh responses carry no state, so after a successful login and after a bootstrap refresh the provider learns it from one best-effort `/auth/me` follow-up; its failure never downgrades or blocks the session (the backend and #248 still apply per request). `refreshUser` applies state the same way. Register is not followed up (new accounts are ACTIVE).
- **BOOT-L5 — Unrecognized states are "no restriction known", not an error.** ACTIVE, absent, and states the UI does not model (e.g. `DELETION_PENDING`, #177) keep current behavior; the backend remains the authority. Whether to present `DELETION_PENDING` at bootstrap is deferred to #177.
- **BOOT-L6 — Unchanged:** anonymous, `session-failure`, `unavailable` (+ bounded retry), logout, and every generic 403/401 path. Fixtures: `src/test-utils/fixtures/auth-me-envelopes.json` recorded from the real Express app on real MongoDB (provenance in file).
- **Open:** a suspended user's client-side requests on public pages still receive `403 ACCOUNT_SUSPENDED` while the cookie is present (backend `accountStateMiddleware`); the global banner explains it, sign-out clears it. No appeal/recovery/expiry wording (#176).

## 🔒 Locked — Administrator targeting and lockout protection (ADR-0012, resolves #249)

**Status: accepted (documentation only). Policy locked; backend enforcement pending (#255).** No code, route, schema, or UI changed. Source: `docs/adr/ADR-0012-administrator-targeting-and-lockout-protection.md`. Chain: #249 policy -> #255 backend enforcement -> #250 read-only Admin UI. Related: #174, #181, #207, #219.

- **GOV-T1 — Admins are protected targets.** An ADMIN may mute, suspend, and lift only USER/EXPERT targets. Mute, suspend, and lift against **self** or **another ADMIN** (any target state) are prohibited, for every Admin, temporary or indefinite. `403 FORBIDDEN` with `details.reason` `SELF_TARGET_PROHIBITED` / `ADMIN_TARGET_PROTECTED`.
- **GOV-T2 — Higher authority is the Operator, not a role.** Restricting or restoring an Admin requires an out-of-band Operator (deployment + database access under the #102/#109/#110/#118 guardrails). ADMIN authority is insufficient; no `SUPERADMIN` role, no quorum, no peer lift.
- **GOV-T3 — I1: at least one governance-capable Admin always exists.** Capable = `role ADMIN` and *effective* state ACTIVE (persisted ACTIVE, or a TEMPORARY restriction already expired); unexpired-MUTED is not capable. No override for any authority. I1 is the required invariant. Product Admin mutations satisfy it by construction (Admin targets are untouchable), so no lock/transaction is added and the mutual-suspension race is closed by rejection. Operator tooling must preserve it under its supported model (one run at a time); concurrent Operator runs are outside that model and not technically serialized.
- **GOV-T4 — Operator guard.** The Operator restrict tool refuses when no *other* capable Admin remains (create a replacement Admin first), and recounts after the write.
- **GOV-T5 — Constraint on #177/#178.** An Admin account cannot enter DELETION_PENDING or be permanently deleted/anonymized if it is the last capable Admin. No product operation changes an ADMIN's role. Does not resolve GOV-X1.
- **GOV-T6 — Recovery is Operator-only.** No usable Admin: bootstrap CLI with a new email (works today). Restrict/restore an existing Admin: Operator tool (follow-up F2, not built). TEMPORARY restrictions self-heal by SYSTEM expiry (request path or login; the sweep is not required). INDEFINITE Admin restrictions exist only as Operator acts and end only by Operator restore. No appeal path for Admins. The bootstrap `unchanged` outcome never restores.
- **GOV-T7 — Audit.** Rejected Admin-targeting requests append no event. Operator actions use the existing action families with a new `actorType: "OPERATOR"` (actor absent) and a required private reason including a change-record id; reserved in `governance-audit-events.md`, implemented by F2.
- **GOV-T8 — Endpoint contract (enforcement: #255).** Order: authenticate, ADMIN actor, validate, load target (404), **target protection**, state preconditions. The atomic write pins `role` besides state/version; zero-match never infers FORBIDDEN. Rejections change no state, version, session, or event. #255 owns self-target, Admin-target, and last-capable-Admin protection, the atomic role/state/version checks, the rejection semantics, and the tests; implementation only, this ADR remains the authority.
- **GOV-T9 — UI contract.** No mute/suspend/lift controls for rows with `role ADMIN` or `id` = signed-in user; explanatory line instead; the server stays authoritative. #250 is read-only: it consumes this for presentation only and implements no governance mutation.
- **GOV-T10 — Compliance gap (open until #255):** the current endpoints still permit self/peer restriction. Follow-ups to file: F2 Operator restrict/restore tool + `OPERATOR` actor type; F3 last-Admin guard in #177/#178; F4 runbook recovery section (section 7 added now, documents the gap); F5 optional directory affordance flag. Out of scope: Admin credential reset, Admin appeals, multi-person approval, Admin promotion/demotion, GOV-X1/X2.

### Implementation notes — Administrator targeting enforcement (#255; implementation-level)

Implements GOV-T1/T3/T7/T8 for the product path. ADR-0012 is unchanged. Detail and limitations: `docs/architecture/admin-targeting-enforcement.md`.

- **GOV-T11 — Enforced in the service, not the route.** `assertTargetNotProtected` (pure rule in `domain/admin-targeting.js`) runs after the target load and before state preconditions in `muteAccount`, `suspendAccount`, and the admin-mode lift core: self -> `403 FORBIDDEN` `SELF_TARGET_PROHIBITED`; any other ADMIN (any state) -> `403 FORBIDDEN` `ADMIN_TARGET_PROTECTED`. Both reasons were added to the client-safe allowlist (`http/reasons.js`), an additive API contract change. Request-shape validation still precedes the target load.
- **GOV-T12 — The atomic write pins `role`, state, and `accountStateVersion`.** `NOT_ADMIN_FILTER` is in every product write filter (mute, suspend, both lifts). The role pin is required because a role change does not bump the version. Zero-match -> `STATE_RACE` / `NOT_FOUND`, never `FORBIDDEN`. SYSTEM expiry carries no role pin (ADR-0012 D2); verified by a test on the filter.
- **GOV-T13 — Supported guarantee.** A product operation never commits on an ADMIN-at-write-time account (G1); mutual Admin restriction through the product is impossible (G2); I1 holds for the product path by construction, **not by count/write/recount** (G3). No lock or transaction added. The Operator path (F2, unbuilt) relies on a single-Operator-run procedure and is not technically serialized.
- **GOV-T14 — Rejections are side-effect free**: no account field, version, `authGeneration`, session, or event change (snapshot-tested for every operation and state).
- **GOV-T15 — Test seams and fixtures.** New inert hook `governanceTestHooks.afterTargetRead` (mute/suspend); lifts reuse `afterRead`. Three existing tests changed: `issue.dto.test.js` pins the exact client-safe reason set (now includes the two ADR-0012 reasons), and two others (`hard-suspension`, `mute.enforcement`) that restricted a peer Admin through the product now write the Operator-imposed state directly; their assertions are unchanged.
- **GOV-T10 update:** the product-path compliance gap is closed by #255. Still open: F2 (Operator tool + `OPERATOR` actor type), F3 (#177/#178 guard), F4 (runbook recovery section; §7 documents the gap), F5 (optional directory flag).


### Issue #199 — terminal Issue dispositions

- **DISP-1 — Dispositions are terminal metadata, not lifecycle statuses.** The five-state Issue lifecycle from ADR-0003 remains unchanged. A disposed Issue retains its lifecycle status but exposes a terminal `disposition`.
- **DISP-2 — Vocabulary.** `invalid`, `duplicate`, and `withdrawn` are explicit, distinct outcomes. Generic `reject`/cancellation terminology is not used.
- **DISP-3 — Authority.** EXPERTs may assign `invalid` or `duplicate` only from `open`; only the reporter may assign `withdrawn` from `open`. ADMIN receives no generic disposition override.
- **DISP-4 — Duplicate integrity.** A duplicate requires a distinct, existing, undisposed canonical Issue. The canonical Issue is never mutated or deleted by the disposition operation.
- **DISP-5 — Terminality and visibility.** Dispositions cannot be reopened in V2. Disposed Issues remain publicly readable with their disposition and duplicate linkage exposed.
- **DISP-6 — Audit.** The current disposition is stored alongside an append-only `dispositionHistory`. Each entry records disposition, actor, timestamp, note, and canonical Issue when applicable.
- **DISP-7 — Workflow capability.** The viewer-specific workflow exposes `disposition.invalid`, `disposition.duplicate`, and `disposition.withdraw` only when the server-side authority predicate permits them. A disposed Issue exposes no workflow actions.
- **DISP-8 — Concurrency.** Disposition writes condition on the observed open/undisposed state. A stale conditional write cannot overwrite an existing disposition.
### Implementation notes — Read-only Admin accounts UI (#250; implementation-level)

Consumer of #181 (API), #255 (enforcement) and ADR-0012 GOV-T9. Detail: `docs/architecture/admin-directory.md` ("Frontend").

- **ADMUI-L1 — Read-only by construction.** *(Detail page superseded by ADMUI-L7–L14 / #264; the directory list and `accounts.ts` remain read-only.)* `src/lib/api/accounts.ts` has only `getAccountDirectory` / `getAccountEntry` / `getAccountHistory` (a test pins the export list); the surface has no buttons or POST forms. Mutation UI waits for the mutation contracts; it must not be added here.
- **ADMUI-L2 — Role gate is UX, backend is authority.** `RequireAdmin` withholds the request from signed-in non-ADMINs; the backend's 403/401 are still rendered. Authentication stays the `(protected)` boundary.
- **ADMUI-L3 — Backend query semantics, one definition.** Roles, states and `q` bounds come from the backend domain module via `directory-contract.ts`; URL state is `role`, `accountState`, `q`, `page` (fixed order). **Strict, like #181's `.strict()` schema (review fix):** an unknown or repeated parameter, an unrecognised role/state, an invalid `q` and an invalid `page` are surfaced and nothing is sent; nothing is silently dropped or coerced, so a typo can never broaden the result (blank form values mean "not set"). The filter state type is a backend-derived union (`DirectoryAccountState`, test-pinned to `DIRECTORY_STATES`); filters restart pagination.
- **ADMUI-L4 — Allowlist rendering.** Only the documented fields are read; private/excluded fields are never rendered (injection tests); history order is the API's.
- **ADMUI-L5 — GOV-T9 honored.** Admin and self rows/detail show the operator-managed note; no governance controls exist for any row.
- **ADMUI-L6 — Not done:** no browser smoke/e2e spec (unverifiable in the authoring sandbox); no live refresh; no directory affordance flag (ADR-0012 F5, optional); the back link from detail goes to the unfiltered directory.

### Implementation notes — Admin governance mutation UI (#264; implementation-level)

Composes the existing mutation endpoints (ADR-0010) under ADR-0012/#255 on the #250 detail page. No backend/policy/privilege/Operator/appeal/deletion change. Detail: `docs/architecture/admin-directory.md` ("Admin governance mutation controls").

- **ADMUI-L7 — Controls are presentation; the backend is the authority.** Offered only for USER/EXPERT targets other than the viewer, by persisted state (`ACTIVE` -> mute/suspend, `MUTED` -> lift mute, `HARD_SUSPENDED` -> lift suspension, else none). Admin/own rows keep GOV-T9's note and get nothing; an unknown viewer gets nothing.
- **ADMUI-L8 — Separate mutation module.** `src/lib/api/account-governance.ts` (four POSTs); `accounts.ts` stays read-only (export list pinned). Limits via the backend-domain contract boundary.
- **ADMUI-L9 — Confirmation and privacy.** Suspension has an explicit confirmation step; the private `reason` is required only for suspension, never echoed or rendered after submission; `safeReason` is the only user-facing text.
- **ADMUI-L10 — Duplicate submission.** Ref-based in-flight lock, locked controls, un-abandonable in-flight dialog, actions disabled during the refresh.
- **ADMUI-L11 — Never re-send a mutation on a failure.** No client idempotency key exists and the audit event is a second write (GOV-S9), so every uncertain or stale outcome (`STATE_RACE`, `INVALID_STATE`, `404`, network/timeout/5xx/unusable response, the two ADR-0012 reasons) closes the dialog and re-reads the account and history; only `400`/`401`/`403` keep the dialog and re-send solely on the admin's own submit. The server's "reload and retry" text is never shown.
- **ADMUI-L12 — Client contract addition.** `ApiError.serverReason` preserves the backend's allowlisted failure `reason` (additive; `ApiError.reason` is still the client-side timeout marker).
- **ADMUI-L13 — In-place reconciliation.** `useApiResource().refresh()` re-fetches while keeping data on screen (`refreshing`, `refreshError`; `reload` unchanged). Shared-hook risk was audited: the detail page is the **only** caller of `refresh()` (the other 8 consumers never call it, so for them `refreshRequested` stays 0 and the effect behaves exactly as before); a key change during a refresh and `refresh()` + `reload()` in the same tick are both tested. The detail page owns both resources; a failed refresh keeps stale data with a "Try again"; a deeper history page moves to page 1.
- **ADMUI-L14 — Not done / open:** no auto-refresh of lapsed restrictions; no server capability endpoint (availability mirrors the backend preconditions, which could drift); the private reason is client-side memory (React state) while the dialog is open: the guarantee is that it is never rendered and never sent except in the intended mutation request, and clearing state is hygiene, not a security boundary (not test-pinned); **no browser/e2e coverage: a Playwright workflow over the real mutation path is a tracked follow-up (to be filed)**, since the interaction guarantees (confirmation, Escape/outside-click during a mutation, in-place refresh, page-1 return, reconciliation, no duplicate mutation) are covered only by component/integration tests; the suspension "sessions ended" wording follows ADR-0010 §4.

## 🔒 Locked — Durable governance audit consistency (ADR-0014, resolves #204)

Source: `docs/adr/ADR-0014-durable-governance-audit-consistency.md`; operations: `docs/ops/governance-audit-recovery.md`. No change to governance policy, event meanings, private-reason visibility or retention.

- **GOV-D1 — Same-document outbox.** The audit intent is `$push`ed onto `User.governanceOutbox` in the SAME conditional atomic update that changes account state, so it exists iff the transition committed. Chosen over a transaction (not a verified production prerequisite) and over reconciliation (reason/actor/safeReason not derivable from state). Revisit: a verified transaction-capable topology plus a second multi-document governance requirement.
- **GOV-D2 — Explicit two-step protocol.** `stageTransitionEvent` BEFORE the write, `settleTransitionEvent` AFTER; `recordTransitionEvent` removed. Applies to mute, suspend, admin lift, expiry lift (request, login, sweep).
- **GOV-D3 — Preserved:** conditional atomic rules, `accountStateVersion` pin, key `<ACTION>:<target>:<version+1>`, unique `idempotencyKey`, concurrent/expiry safety (a lost race stages nothing).
- **GOV-D4 — At-least-once into an idempotent sink.** Insert first, then `$pull`; a crash between re-delivers a no-op. Original `occurredAt` kept.
- **GOV-D5 — Delivery failure never fails a committed transition.** Success with `eventId: null`; intent stays (behavior change vs 5xx-after-commit; validation now precedes the write).
- **GOV-D6 — Poison.** Same-key/different-content (or invalid intent) is flagged, not retried, never overwritten, counted in stats; manual investigation.
- **GOV-D7 — Recovery loop.** Start-up + every 60 s, non-overlapping per process, idempotent across instances; started/stopped in `src/server.js`; served by partial index `user_governance_outbox_pending`.
- **GOV-D8 — Privacy.** Private reason lives in the outbox only until delivery: `select: false`, stripped by `toJSON`, in no DTO; tests assert no HTTP surface returns it.
- **GOV-D9 — Monitoring:** `[governance-audit]` log lines and `getGovernanceOutboxStats()`.
- **GOV-D10 — Rules for future callers** (#176/#177/#178/#180, Operator tools): stage, merge into the same update, settle, never insert events directly; deletion must deliver pending intents first. **Discovered, out of scope:** #262's transaction requirement is undocumented/unverified for production; `docs/engineering/testing.md` still describes a plain `mongo:7` CI service while CI runs `rs0`.

## 🔒 Locked — Suspension appeals and optional remediation (ADR-0015, resolves #176)

Source: `docs/adr/ADR-0015-suspension-appeals.md` (Accepted, with implementation amendments). Builds on GOV-L8, ADR-0012, ADR-0014.

- **APP-L1 — Policy (this ADR's own, not inherited from #176).** At most 2 appeals per suspension, one open at a time, a second only after a rejection; temporary and indefinite suspensions are appealable, actionable only while the suspension is effective; a suspended Admin cannot appeal; statement 1..2000 chars (ADR-0007 note rules), reject note required; no attachments, no notifications.
- **APP-L2 — Storage.** `User.suspensionAppeals`: embedded, capped at 2 by the atomic filter, current suspension cycle only, reset by the next `HARD_SUSPEND`, `select: false`, stripped by `toJSON`. No `Appeal` collection, no transactions. Unbounded history is `GovernanceEvent`.
- **APP-L3 — Atomicity.** Submit, reject, accept and withdrawal-on-lift/expiry are single conditional writes carrying their audit intents (ADR-0014). Accept is a mode of the existing restoration core (state/version pin, generation bump, winner-only cleanup). Lift/expiry pin the observed appeal state; submit and decisions pin "effective".
- **APP-L4 — Expiry precedence.** An ended temporary suspension takes no new appeal or decision (`SUSPENSION_ENDED`); the decision/submit filter pins `expiresAt > now`; a zero-match is `STATE_RACE`/`SUSPENSION_ENDED`, never `FORBIDDEN`. Owner status never fails on expiry: it resolves expiry and returns the restored state and the closed appeal.
- **APP-L5 — Audit contract.** `APPEAL_SUBMITTED` (statement as private reason) and `APPEAL_RESOLVED` with `outcome` (`ACCEPTED|REJECTED|WITHDRAWN`), `remediationRequested`, `remediationInstructions`; keys `APPEAL_*:<target>:<appealId>`; every restoration also emits `SUSPENSION_LIFTED`. Fields flow through schema, validator, `toPayload`, `canonicalEventContent` (same key + different content = poison), outbox schema, staging, delivery. `stageTransitionEvents` / `settleTransitionEvents` for multi-intent writes.
- **APP-L6 — Actor attribution.** `USER` + actor id for submissions, Admin decisions and Admin-initiated withdrawals; `SYSTEM`, no actor, for expiry. No `ADMIN` actor type is introduced.
- **APP-L7 — Remediation.** A non-blocking recorded expectation (`requested`, `instructions` iff requested); never gates restoration; completion/waiver tracking deferred.
- **APP-L8 — Appellant surface.** `POST /api/v1/suspension-appeals` and `/status`, per-request email + password, no session or restricted token, cookies and `actorContext` ignored, mounted before `authMiddleware` only for that reason, same verification path as `login()`, the actual login limiter instance (one shared budget).
- **APP-L9 — Owner read.** Status works in every non-deleted state; the owner sees the most recent cycle's statement, note and remediation, never `decidedBy`.
- **APP-L10 — Admin surface.** `GET /api/v1/appeals` (queue), `GET /api/v1/accounts/:id/appeals`, `POST .../appeals/:appealId/accept|reject`; behind `accountStateMiddleware`, plus a service-level ADMIN + ACTIVE re-check, no self or Admin targeting.
- **APP-L11 — Queue.** Aggregation that extracts the `OPEN` entry before sorting by `(submittedAt, appealId)`; paginated; the compound partial index `user_open_appeal_queue` only locates candidates; ordering proven with adversarial data (rejected-then-open) and the plan with `explain`.
- **APP-L12 — Privacy.** Statement, decision note and remediation instructions only on the owner status read and the Admin appeal read; never in public DTOs, `/auth/me`, directory, history, logs or the affected-user projection (which adds only `outcome` and `remediationRequested`).
- **Open / follow-ups:** an Admin read of private event content for earlier cycles; remediation completion/waiver tracking; notifications; #177–#179 must decide `suspensionAppeals` retention and deliver pending intents first; frontend (appeal form, status page, Admin queue) not built.

### Review corrections to the suspension-appeals work (ADR-0015 amendments 4 and 8, #176 review)

- **APP-L13 — Expiry resolution outcomes.** `resolveEndedSuspension` returns `resolved` or `already_resolved` (re-read confirmed) or throws `SERVICE_UNAVAILABLE` (503, retryable; new error code and HTTP mapping); it never swallows a persistence failure into "no change", and a zero-match is not an error by itself (bounded re-attempts, then unconfirmed = unavailable). Status, submit and Admin decisions share it; status never answers from a still-ended suspension. ADR-0014 staging/settlement unchanged. Login/request-path expiry (#207) keep their fail-closed behavior.
- **APP-L14 — Access-token credential generation (re-confirmed, not new).** The #207 mechanism already makes access tokens generation-bound (`gen` claim vs `User.authGeneration`, checked by the one verifier, `authMiddleware`, using the user it already loads). Accept, Admin lift and expiry bump the generation, so pre-suspension access tokens and refresh sessions are dead after restoration. **Legacy-token policy:** claim-less tokens are generation 0 and are honored only while the user's generation is 0; malformed claims are rejected at verification; there is no deployment-time forced re-authentication and no behavior change from this work. **Related finding, deliberately not changed here:** password reset deletes refresh sessions but does not bump `authGeneration`, so an already-issued access token (<= access lifetime) survives a reset; making reset bump the generation is a small, separate credential-semantics decision.


## 🔒 Accepted — Knowledge revision lifecycle (ADR-0016, Issue #290)

[ADR-0016: Knowledge publication and revision lifecycle](../adr/ADR-0016-knowledge-revision-lifecycle.md) is the accepted persistence/API decision. It introduces immutable submitted revision snapshots in a dedicated KnowledgeRevision collection, an embedded optimistic-concurrency working revision, and parent pointers that preserve the last approved public projection. It keeps review decisions embedded so approval/rejection and the public promotion remain one conditional atomic Knowledge-document write. Submission idempotency requires exact immutable-content/provenance comparison; a duplicate reuser cannot delete a snapshot. Failed submissions leave orphans for bounded deferred collection, with exact parent-pointer reference checks and a mandatory grace-period/submission-lease ordering invariant because reference-check plus delete is not atomic across collections. The parent lease makes attempt expiry enforceable in the conditional attach write. Snapshot repositories expose insert/read only, with deletion restricted to the guarded collector. ADR-0016 is accepted; its persistence changes are scoped to Knowledge revision snapshots and do not alter unrelated locked decisions.


### Issue #290 — Accepted operational constraints

ADR-0016 is accepted for implementation. Operational defaults are locked by the issue authorization comment:
- Client creates a UUID idempotency key before the first submission request, persists it across reloads/retries until the outcome is known, and reuses it for retries of that same submission. A new logical submission gets a new key.
- The server scopes idempotency to the relevant author/article submission context and persists the outcome so a matching retry returns the original result.
- Maximum submission lease: 15 minutes.
- Orphan collector grace period: 24 hours after lease expiry, plus a 5-minute clock-skew allowance. Collector eligibility must be later than lease expiry + grace + skew.
- Cleanup cadence: hourly, bounded and observable; recheck all parent references immediately before deletion.
- Migration is additive, deterministic and resumable. Back up and run dry-run/preflight before execution; create indexes first; pause Knowledge workflow mutations while preserving public reads; migrate in batches; verify counts, pointers, ownership/provenance and duplicates; enable revision workflow only after verification. Conflicts fail closed with an operator-action report. Retain legacy fields until a separate approved cleanup.


## Accepted — Knowledge inline image contract (Issue #297)

ADR-0017 records the Knowledge-only inline image architecture and Cloudinary Free selection, with a hard implementation gate on proving private/authenticated delivery in the actual target Free account. The application-facing asset ID is stable, opaque and provider-independent; Knowledge body remains a string using `![alt](asset:knowledge-image-id "Optional caption")`. Submitted revisions preserve the exact body string as the source of truth for asset references. Assets are scoped to the Knowledge identity, immutable author and logical working revision; previously published/rejected same-article assets may be carried forward by the same author. Only references from the exact currently published revision may be publicly delivered. Shared `UserText` remains unchanged. No public uploads, arbitrary URLs, HTML or SVG. See [ADR-0017](../adr/ADR-0017-knowledge-inline-images.md), Issue #297, and the coordination comment on #290.


## Proposed — In-app notifications (Issue #319)

[ADR-0018](../adr/ADR-0018-in-app-notification-delivery.md) proposes an in-app-only notification inbox, explicit event/recipient/visibility rules, a per-recipient idempotent notification projection, and source-local same-document outboxes. Product policy is now decided: in-app only; enabled by default with category-level opt-outs; read notifications expire 3 days after read; unread notifications expire no later than 30 days after creation; delivery to suspended accounts is suppressed rather than queued. The ADR remains **proposed** pending approval of the event matrix, Notification collection/indexes, worker trigger/claim mechanism, poison-event operations, source-deletion handling, and scope of Project/account-governance events. No feature implementation is authorized by this proposal alone.
