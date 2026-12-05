# ADR-0015: Suspension appeals and optional remediation (resolves #176)

## Status

**Proposed, revision 2 (2026-12-04), documentation only. Nothing here is implemented.** Revision 1 was reviewed and returned
(five findings, all addressed below; see "Review disposition"). Decisions A-D are settled. Awaiting approval before acceptance.
Builds on ADR-0010 §8 (appeals are first-class governance records), ADR-0012 (Admin protection), ADR-0014 (durable audit outbox).
Changes no existing governance policy.

## Context

ADR-0010 §8 / GOV-L8 require appeals as first-class governance records (submission, review, decision, actor, timestamps, notes, audit),
accepted appeals returning the account to `ACTIVE` with a fresh session, and remediation as an **optional policy outcome**.
The appeal policy itself is deferred. Facts established from the repository (not assumed):

- **F1. A suspended user cannot authenticate.** `login()` throws `ACCOUNT_SUSPENDED` (no session); suspension purges refresh sessions;
  `accountStateMiddleware` blocks every route after `/api/v1/auth` for `HARD_SUSPENDED`.
- **F2.** `app.js` order is: `securityHeaders`, `json`, `cookieParser`, `cors`, `requestLogger`, `csrfOriginGuard`, health router,
  **`authMiddleware`** (global, advisory, reads the DB when a valid cookie is present), `/api/v1/auth`, **`accountStateMiddleware`**,
  `contributionRestrictionMiddleware`, domain routers (incl. `/api/v1/accounts`).
- **F3.** The login limiter is `createRateLimiter({ windowMs: 60_000, maxRequests: 10, keyPrefix: "auth:login:" })` on the shared
  `defaultStore`, keyed `auth:login:<clientIp>` (IP only, not email).
- **F4.** Events already have `APPEAL_SUBMITTED` and `APPEAL_RESOLVED` (#172) but no outcome field; neither fixes a state pair.
- **F5.** The audit pipeline copies a **fixed field list** in five places: `GovernanceEvent` schema, `validateGovernanceEventInput`,
  `toPayload()`, `canonicalEventContent()` (the same-key poison comparison), and, for deferred delivery, `governanceOutboxEntrySchema`,
  `stageTransitionEvent` and `entryToInput`. A new event field that is not added to all of them is silently dropped on deferred delivery
  or ignored by the conflict check.
- **F6.** Submit and reject do not change account state, so `accountStateVersion` cannot pin them or derive their event keys.
- **F7.** Admin accounts are never product-suspended or muted (ADR-0012); a suspended Admin exists only through an out-of-band Operator act.

## Policy decisions (this ADR's own; **not** inherited from #176)

| # | Decision | Notes |
| --- | --- | --- |
| P1 | **At most 2 appeals per suspension**, at most one `OPEN`. | Chosen to bound storage and allow one re-appeal. Constant `MAX_APPEALS_PER_SUSPENSION = 2`; it is also the array-cap bound in §3, so changing it requires re-reviewing §3. |
| P2 | A second appeal is allowed only after the first was **rejected**. | `WITHDRAWN` cannot precede it (withdrawal ends the suspension). |
| P3 | **Temporary suspensions are appealable**, but an appeal is actionable only while the suspension is **still effective** (§5). | Indefinite ones are appealable until lifted. |
| P4 | A suspended **Admin cannot appeal** (Operator-managed). | ADR-0012. |
| P5 | Statement 1..2000 chars (normalized as ADR-0007 `note`); no attachments. Reject note required; accept note optional; notes <= 2000. | `evidence` in GOV-L8 is satisfied by statement text in V2. |
| P6 | **Remediation is a non-blocking, recorded expectation.** It is never enforced and never gates restoration. | See §2. |
| P7 | The owner can read the **current/most recent suspension cycle** only; earlier cycles are Admin/audit only. | See §3, §6. |
| P8 | No notifications (no infrastructure; ADR-0008 deferral stands). | Outcome is visible by status read. |

## Decision

### 1. Roles of the three records

`User.suspensionAppeals` (embedded, bounded) = current cycle, readable by the owner. `GovernanceEvent` = immutable, unbounded audit
history, **complete enough to reconstruct every appeal** (§4). `User.governanceOutbox` (ADR-0014) = durable delivery of the events.

### 2. Remediation: requested, not required

Decision and remediation are separate facts. A decision is `ACCEPTED | REJECTED`. On `ACCEPTED` the Admin may record
`remediation: { requested: boolean, instructions?: string<=2000 }` (`instructions` required iff `requested`; absent = none requested).
It is a **recorded expectation**: nothing enforces it, no existing policy makes it a precondition, and **acceptance restores the account
immediately**. Visible to the appellant and Admins. Completion/waiver tracking is deferred (parking lot); no status field exists that
nothing could advance. Naming is deliberate (`requested`, not `required`) so the data never implies enforcement.

### 3. Storage: bounded, current-cycle, embedded

`User.suspensionAppeals`: `select: false`, stripped by `toJSON`, no DTO returns it raw. Entry: `_id` (appeal id, generated at staging
time), `status` (`OPEN | ACCEPTED | REJECTED | WITHDRAWN`), `statement`, `submittedAt`, `decidedAt?`, `decidedBy?` (Admin id; never
exposed to the owner), `decisionNote?`, `remediation?`.

- **Capped at `MAX_APPEALS_PER_SUSPENSION` (2) by the atomic filter** (`suspensionAppeals.1` absent), not by convention. Worst case per
  cycle is about 2 x 3 x 2000 characters, far below 16 MB.
- It describes the **current suspension cycle**. The `HARD_SUSPEND` write `$unset`s it, so growth is bounded per cycle however often an
  account is suspended. Closed entries stay readable after restoration (accept, withdraw) until the next suspension, so the owner can read
  the outcome (§6). The reset **never touches `governanceOutbox`**, so undelivered intents survive a re-suspension.
- Rejected: unbounded array (unbounded across suspensions); a separate `Appeal` collection (sixth collection, and a decision could no
  longer commit atomically with restoration and its audit intents; no transactions); a single slot (cannot hold the re-appeal).
- Retention on deletion (#177-#179) is for those issues to decide; this ADR only guarantees the audit events carry the content (§4).

### 4. Audit contract: events carry the full appeal payload

Every private datum that the embedded array holds, and that a later suspension would discard, is preserved in an immutable event **before**
the reset can occur (the event intent commits in the same write as the datum, ADR-0014).

| Event | `actorType` / `actor` | States (prev -> result) | Private data retained |
| --- | --- | --- | --- |
| `APPEAL_SUBMITTED` | `USER` / the appellant's id (owner-initiated) | `HARD_SUSPENDED -> HARD_SUSPENDED` | `reason` = **statement** (required) |
| `APPEAL_RESOLVED` `outcome: ACCEPTED` | `USER` / the deciding Admin's id | `HARD_SUSPENDED -> ACTIVE` | `reason` = decision note (optional), `remediationRequested`, `remediationInstructions` |
| `APPEAL_RESOLVED` `outcome: REJECTED` | `USER` / the deciding Admin's id | `HARD_SUSPENDED -> HARD_SUSPENDED` | `reason` = decision note (**required**) |
| `APPEAL_RESOLVED` `outcome: WITHDRAWN` by Admin lift | `USER` / the lifting Admin's id | `HARD_SUSPENDED -> ACTIVE` | none |
| `APPEAL_RESOLVED` `outcome: WITHDRAWN` by expiry | `SYSTEM` / absent | `HARD_SUSPENDED -> ACTIVE` | none |

**Actor convention (verified against the implementation).** `ACTOR_TYPES` is `USER | SYSTEM` only (`domain/governance-event.js`); `USER`
requires an `actor` id, `SYSTEM` requires it absent; `OPERATOR` is reserved by ADR-0012 but not implemented. Existing Admin mute, suspend and
lift events already use `actorType: USER` with `actor` = the Admin's user id (`account-governance.service.js`), and expiry lifts use `SYSTEM`.
Appeal events follow that convention: **there is no `ADMIN` actor type**. "Performed by an Admin" is expressed by authorization (the
service requires `ADMIN` + `ACTIVE`, section 6) plus the actor id, exactly as for every other governance event. Introducing an `ADMIN`
actor type would change the enum, schema, validator and every existing event's meaning, so it is **not** proposed here (see "Open points").

Every appeal event carries `references: [{ type: "APPEAL", id: appealId }]`. Keys (state does not change on submit/reject, F6):
`APPEAL_SUBMITTED:<target>:<appealId>` and `APPEAL_RESOLVED:<target>:<appealId>` (one resolution per appeal; the outcome is part of the
canonical content, so a same-key event with a different outcome is a conflict). State-changing events keep `<ACTION>:<target>:<version+1>`.
Every restoration (Admin lift, expiry, accepted appeal) **also** emits `SUSPENSION_LIFTED`, so lift history stays complete; accept and
withdraw therefore write **two** intents in one update.

New optional, immutable `GovernanceEvent` fields: `outcome` (`ACCEPTED | REJECTED | WITHDRAWN`), `remediationRequested` (boolean),
`remediationInstructions` (<= 2000). **Complete end-to-end change list (all required; F5):**

1. `models/GovernanceEvent.js`: the three fields (immutable, trimmed, bounded).
2. `domain/governance-event.js`: constants; `ACTION_SPECS` tightened (`APPEAL_SUBMITTED` previous = result = `HARD_SUSPENDED`); rules:
   `outcome` required on and only on `APPEAL_RESOLVED`; ACCEPTED/WITHDRAWN require `HARD_SUSPENDED -> ACTIVE`, REJECTED requires
   `HARD_SUSPENDED -> HARD_SUSPENDED`; `remediation*` only on ACCEPTED; `remediationInstructions` required iff `remediationRequested`;
   `reason` required for `APPEAL_SUBMITTED` and for REJECTED. (No code writes these actions today; implementation re-greps to confirm
   there are no legacy events to migrate.)
3. `services/governance-event.service.js` `toPayload()`: copies the three fields.
4. `canonicalEventContent()`: includes `outcome`, `remediationRequested`, `remediationInstructions` (normalized; absent -> `null`).
   Legacy events and legacy outbox entries lack them on both sides, so they still compare equal; two events with the same key and a
   different `outcome`/`remediationRequested`/`remediationInstructions` are now a **poison conflict** (ADR-0014).
5. `models/User.js` `governanceOutboxEntrySchema`: the three fields.
6. `services/governance-audit.js`: `stageTransitionEvent` and `entryToInput` copy them; add
   `stageTransitionEvents(inputs[])`: validates **all** inputs before returning (any invalid input throws before any write), builds one
   `$push: { governanceOutbox: { $each: entries } }` (shared `enqueuedAt`, array order preserved, so the stable recovery sort keeps
   `SUSPENSION_LIFTED` before `APPEAL_RESOLVED`), and `settleTransitionEvents(list)` settles each event **independently and in order**,
   never throws, returns per-event results. One failing event never blocks the other; each is idempotent on its own key.
7. DTOs (allowlists, no raw documents): admin history projection adds the three fields and keeps `reason` Admin-only; the **affected-user
   projection exposes only `outcome` and `remediationRequested`**, never reason/statement/note/instructions (those reach the owner only
   through the appeal record, §6).
8. `verify-models.js` and tests updated for the new fields (§Verification).

### 5. Atomicity, expiry precedence and conformance with ADR-0014

Every transition is one conditional single-document write that also `$push`es its intent(s); delivery goes through
`settleTransitionEvent(s)`. No direct `GovernanceEvent` insert and no state-first/event-second write anywhere. Restoration guarantees
(state/version pin, `authGeneration` bump, generation-bound cleanup by the winner only, no resurrection of old sessions, fresh session on
next login because the account is `ACTIVE`) are **reused**: accept is a third mode of `restoreAccount`, not a parallel implementation.

"Effective" below means: `kind = INDEFINITE`, or `kind = TEMPORARY` and `expiresAt > now`, where `now` is the writing call's own clock
(the clock the expiry filter `expiresAt <= now` already uses).

| Operation | Atomic filter (besides `_id`, `NOT_ADMIN_FILTER`) | Update | Intents |
| --- | --- | --- | --- |
| submit | `HARD_SUSPENDED`, pinned `accountStateVersion`, **effective**, no `OPEN` entry, `suspensionAppeals.1` absent, last entry (if any) `REJECTED` | `$push` entry | `APPEAL_SUBMITTED` |
| reject | `HARD_SUSPENDED`, pinned version, **effective**, `elemMatch {_id, status: OPEN}` | positional decision | `APPEAL_RESOLVED` (REJECTED) |
| accept | as reject | decision **+ restoration** (`ACTIVE`, `$unset` restriction, `$inc` version and `authGeneration`) | `SUSPENSION_LIFTED` + `APPEAL_RESOLVED` (ACCEPTED) |
| lift / expiry (existing core) | existing filter **plus** the observed appeal state pinned: the exact `OPEN` appeal id, or "no `OPEN` entry" | existing restoration + close the open entry `WITHDRAWN` | existing lift event **+** `APPEAL_RESOLVED` (WITHDRAWN) if one was open |

- **Expiry precedence (finding 3).** A temporary suspension that is no longer effective cannot receive a new appeal or decision.
  Service flow, by operation: pre-read; if the restriction is expired, **resolve expiry first** (`expireSuspensionIfDue`, which
  withdraws an open appeal, exactly as `login()` already does), then:
  - **submit and Admin decide (accept/reject)** return `INVALID_STATE` (`SUSPENSION_ENDED`);
  - **owner status does not fail**: after resolving expiry it re-reads and **returns the restored account state and the now-closed
    (`WITHDRAWN`) appeal**, so the owner can read the outcome (section 6). Status never returns `INVALID_STATE` for an ended suspension.
  Otherwise (still effective) all three proceed. The **effective** predicate in the decision/submit filter closes the read/write race: if expiry becomes due between the
  Admin's read and write, the write matches zero documents; the zero-match diagnosis re-reads and reports `INVALID_STATE`/`STATE_RACE`
  (never `FORBIDDEN`, ADR-0007 rule) and expiry then wins. A decision whose own `now` is before `expiresAt` that commits before the expiry
  write is legitimate (it was decided while effective); whichever write commits first changes state/version/appeal status and the other
  loses on its pin. Clock skew between writers is not modelled (limitation).
- **Submit vs lift:** pinning the appeal state in the lift filter means an appeal submitted between the lift's read and write makes the
  lift match zero documents (admin lift: `STATE_RACE`; expiry: not lifted this tick, retried by the next request/login/status/sweep).
  Submit cannot win after a lift: its filter pins `HARD_SUSPENDED` and the version.
- ADR-0014 clarification (additive): for events whose write does not change `accountStateVersion` the key derives from the appeal id
  (above); uniqueness holds because the filter admits exactly one committing write per appeal transition.

### 6. Surfaces, mounting and authorization (server-side)

**Appellant surface: independent credential authentication, no session (Decision A).**
`POST /api/v1/suspension-appeals` (submit) and `POST /api/v1/suspension-appeals/status` (read). Body: `email`, `password` (+ `statement`).

- **Mounted before the global `authMiddleware`** (next to the health router, after `csrfOriginGuard`/CORS/JSON), and **only because** they
  authenticate independently: they never read `req.actorContext`, never read cookies, and so cannot be affected by, or trigger, the
  cookie-driven actor resolution (DB lookup, lazy expiry lift) of `authMiddleware`. A static app-order test pins this, and a test sends
  valid cookies (including another user's) and proves they are ignored. (Alternative considered in review: after `authMiddleware`, before
  `accountStateMiddleware`, still ignoring `actorContext`; rejected as it gives cookie-bearing requests no benefit and keeps a side effect.)
- Credentials are verified by **the same verification path as `login()`** (extracted into one shared function, including its
  unknown-email handling, so the endpoints are not a new enumeration oracle); failure is the uniform `INVALID_CREDENTIALS`.
- **Rate limiting uses the actual login limiter instance** (one exported instance/constant, not a second limiter with the same prefix):
  same `defaultStore`, same `auth:login:<clientIp>` key, same 10/min window, so appeal attempts and logins draw from **one budget** and
  the endpoints cannot be used to bypass the login limit. The shared budget is an accepted UX trade-off.
- **Submit** is allowed only for an eligible `HARD_SUSPENDED` non-Admin account (§5, P1-P4); otherwise `INVALID_STATE`/`FORBIDDEN`.
- **Status (finding 1) is an owner-authorized read for any state in which the owner exists**: `HARD_SUSPENDED` returns the suspension
  info (`kind`, `expiresAt`, `safeReason`, `appealAvailable`) plus this cycle's appeals; `ACTIVE`/`MUTED` returns `accountState` plus the
  **most recent cycle's closed appeals** (so an accepted appeal's decision note and remediation instructions, and a withdrawn appeal's
  outcome, stay readable after restoration). `DELETION_PENDING`/`PERMANENTLY_DELETED` are out of scope here (#177-#179) and return
  `INVALID_STATE`. The `INVALID_STATE`-for-non-suspended rule of revision 1 is **withdrawn** for status; it remains only for submit.
- Owner DTO (allowlist): `{ id, status, statement, submittedAt, decidedAt, decisionNote, remediation: { requested, instructions } }`;
  never `decidedBy`, never raw `User`/`GovernanceEvent` documents. Expired temporary suspensions are resolved (lifted, appeal withdrawn)
  before the read.

**Admin review surface: behind active-account enforcement (finding 4).** `GET /api/v1/appeals?status=OPEN` (queue; oldest-first by the
**open appeal's** `submittedAt` with the appeal `_id` tie-breaker, see the query below; paginated with the shared `page`/`limit` bounds, allowlist DTO, only **effective** suspensions so non-actionable appeals
are not listed), `GET /api/v1/accounts/:userId/appeals`, `POST /api/v1/accounts/:userId/appeals/:appealId/accept` and `/reject`.

- Mounted **after `accountStateMiddleware`** (same position as `/api/v1/accounts`), so a suspended Admin is blocked at the HTTP layer.
- The **service enforces it again** (defense in depth; `requireRole` alone cannot know account state): it reads the actor's current
  `role` and `accountState` and requires `ADMIN` + `ACTIVE`, else `FORBIDDEN`. Then, in ADR-0012 order: load target -> target
  protection (`NOT_ADMIN_FILTER`; **no self-targeting**: `actor.id !== target.id`) -> state. The actor re-read is not atomic with the
  write (an Operator suspending an Admin mid-request is a documented residual race; the middleware blocks the next request).
- Only ADMIN may decide. EXPERT/USER get `FORBIDDEN`.

**Review queue query and index (Decision B).** `submittedAt` lives inside the `suspensionAppeals` array, which can hold a `REJECTED` and
an `OPEN` entry with different timestamps, so neither sorting on the array path nor an index on it orders by the **open** appeal. The
queue is therefore defined as an aggregation that extracts the single `OPEN` entry **before** sorting:

```
User.aggregate([
  { $match: { "suspensionAppeals.status": "OPEN", accountState: "HARD_SUSPENDED", role: { $ne: "ADMIN" },
              $or: [ { "accountRestriction.kind": "INDEFINITE" },
                     { "accountRestriction.kind": "TEMPORARY", "accountRestriction.expiresAt": { $gt: now } } ] } },
  { $unwind: "$suspensionAppeals" },
  { $match: { "suspensionAppeals.status": "OPEN" } },          // keeps only the open entry (at most one per account)
  { $sort:  { "suspensionAppeals.submittedAt": 1, "suspensionAppeals._id": 1 } },   // oldest first; appeal _id is the unique tie-breaker
  { $skip: (page - 1) * limit }, { $limit: limit },
  { $project: <allowlist: appealId, userId, name, submittedAt, kind, expiresAt, submission summary> }
])
```

- The total (`total`, `totalPages`) comes from a second aggregation with the **same two `$match` stages** followed by `$count`; the two
  reads are not atomic with each other (an appeal decided between them can shift a count by one), which is acceptable for a queue and is
  documented. An empty queue is a successful empty page.
- **Ordering is total and deterministic:** an account has at most one `OPEN` entry, so `(openEntry.submittedAt, openEntry._id)` is unique;
  pages neither overlap nor skip across ties.
- **The index does not provide the order and the ADR does not claim it does.** One partial index
  `{ "suspensionAppeals.submittedAt": 1 }` with `partialFilterExpression: { "suspensionAppeals.status": "OPEN" }` is used only to
  **locate the candidate accounts** (those that currently hold an open appeal), so the first `$match` never scans `users`; the first
  `$match` includes the equality so the planner can use the partial index. The extract-sort-page then runs **in memory over that candidate
  set**, which is bounded by the number of currently open appeals (a small, self-limiting set: at most one per suspended account).
  Revisit trigger: if the open set grows to the point where the in-memory sort or `$skip` cost matters, add a denormalized
  `openAppealSubmittedAt` written and cleared in the same atomic updates as the appeal status (index-ordered, keyset pagination); not
  justified now.
- **Required proof (not just index use):** an `explain` test shows the first stage uses the partial index and no `COLLSCAN` on `users`; and
  ordering is proven with adversarial data in which a naive sort on the array's minimum would be wrong: account A has an **earlier
  `REJECTED`** appeal and a **later `OPEN`** one, B and C have single `OPEN` appeals between them, so the expected order is B, C, A (not A
  first); plus identical `submittedAt` values ordered by appeal `_id`, a page boundary that falls on a tie, no duplicates or gaps across
  all pages, and expired-temporary, non-`HARD_SUSPENDED` and decided-appeal accounts excluded.

### 7. Privacy

Statement, decision note and remediation instructions are visible only to the appellant (via status) and Admins; never in public DTOs,
`/auth/me`, the directory list, logs, error bodies or the affected-user event projection. `suspensionAppeals` follows the outbox's
`select: false` + `toJSON` strip.

## Decisions settled (A-D)

- **A.** Per-request email + password; no session, no restricted token; the actual login limiter instance, store and keying (§6).
- **B.** Admin review queue, pagination, oldest-first, partial index: in scope (§6).
- **C.** Remediation is recorded only, as `requested` (a non-blocking expectation); completion/waiver tracking deferred (§2).
- **D.** Keep `APPEAL_RESOLVED`; add optional `outcome` and remediation fields end to end (§4).

## Review disposition (revision 1 findings)

| Finding | Resolution |
| --- | --- |
| 1 Accepted/withdrawn appeals unreadable after restoration | Status is an owner read for `HARD_SUSPENDED`, `ACTIVE`, `MUTED`; closed appeals of the most recent cycle stay readable (§3, §6). |
| 2 Appeal content not durably preserved | Statement, note, outcome, remediation requested/instructions are in immutable events committed with the datum (§4). |
| 3 Outbox/canonicalization underspecified | Full eight-point change list, `stageTransitionEvents`/`settleTransitionEvents` semantics, legacy compatibility, poison on content mismatch (§4). |
| 4 Mounting conflicts with real app order; suspended Admin | Order stated from `app.js` (F2); appellant routes before `authMiddleware` only because they authenticate independently; Admin routes after `accountStateMiddleware` plus service-level `ADMIN` + `ACTIVE` check (§6). |
| 5 Expiry can lose to a late decision | Effective predicate pinned in submit/decide filters, expiry-first resolution, race semantics (§5). |
| Review-2 corrections | (a) status after expiry returns the restored state + `WITHDRAWN` appeal, only submit/decide get `INVALID_STATE` (section 5); (b) actor attribution follows the real `USER`/`SYSTEM` enum and conventions (section 4); (c) queue extracts the `OPEN` entry before sorting, with a tie-breaker and an ordering proof; the index only locates candidates (section 6). |
| Policy defaults / remediation naming | P1-P8 recorded as this ADR's decisions; `required` renamed `requested`, non-blocking (§2). |

## Open points (not blocking acceptance of the rest)

- **Actor attribution.** The requested `ADMIN` actor type does not exist in the implementation (section 4). Recommended: keep `USER` + the
  Admin's id (existing convention, zero schema change). If an explicit role-level distinction in the audit trail is wanted, that is a
  separate ADR (it would touch the enum, schema, validator, DTOs and every existing governance event), not part of #176.

## Consequences

- Appeals work without weakening suspension: no suspended session exists; the only new pre-auth write surface is rate-limited with the login budget.
- `restoreAccount` gains the appeal pin and a third mode; ADR-0014's API gains `stageTransitionEvents`/`settleTransitionEvents` (additive).
- One additive `User` field, one partial index, three additive event fields; no migration, no new collection, no transaction.
- Re-appeal after rejection is allowed once; any further challenge requires an Admin lift (existing).

## Out of scope

Notifications; remediation completion/waiver tracking; attachments; appeals of mute, Expert revocation, deletion (#177-#180);
reviewer assignment/second review; SLA timers; restricted sessions; owner access to cycles before the most recent one; Admin-suspension appeals.

## Verification the implementation must prove (real MongoDB, replica set **and** standalone, as #204)

- Concurrency: submit vs lift; submit vs submit (one wins); accept vs reject; accept vs lift; reject vs lift; **expiry vs decision and
  expiry vs submit, forced at the read/write boundary with hooks**; submit after expiry.
- Crash at every ADR-0014 boundary for submit, reject, accept, withdraw; exactly one `SUSPENSION_LIFTED` + one `APPEAL_RESOLVED` per accept/withdraw;
  deferred delivery preserves all three new fields; same key with a different `outcome`/`remediationRequested`/`remediationInstructions` is poison;
  legacy-shaped intents still deliver; both events of a two-intent write recover independently and in order.
- Old refresh sessions unusable after accept; next login issues a fresh session.
- Cap of 2 enforced atomically; re-appeal only after rejection; bounded growth across repeated suspend/appeal cycles; reset leaves the outbox intact.
- Owner status: readable in `HARD_SUSPENDED`, after accept, after withdrawal, after expiry; not after a later re-suspension (reset); no `decidedBy`;
  affected-user event projection never exposes reason/statement/note/instructions.
- Admin: non-Admin, suspended Admin (HTTP and service), self-target, Admin target, decision by EXPERT, all rejected; queue ordering proof (adversarial
  rejected-then-open data, ties, page boundaries), pagination, expired suspensions hidden, partial-index plan.
- Credential endpoints: wrong password, unknown email (indistinguishable), non-suspended submit, suspended Admin, cookies ignored (including a valid
  Admin cookie), shared login budget (logins consume the appeal budget and vice versa), static app-order pin.
- Privacy: no HTTP surface leaks statement/note/instructions/outbox.

## References

#176, #204; ADR-0006, 0007 (zero-match rule), 0010 (§8, §13, §14), 0012, 0014; GOV-L3/L4/L5/L8/L14, GOV-S8, GOV-D1-D10.
