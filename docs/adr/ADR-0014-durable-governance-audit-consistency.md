# ADR-0014: Durable consistency between account-state transitions and governance audit events (resolves #204)

## Status

Accepted (2026-12-04). Closes the "audit event is a second, non-transactional write" gap (GOV-S9 / #204).
Changes no governance policy, event meaning, private-reason visibility or retention rule (ADR-0010, ADR-0012 unchanged).

## Context

Every account-governance transition is two writes on two collections: (1) a conditional atomic `findOneAndUpdate`
on `User` (state, `accountStateVersion`, restriction), pinned on expected state and version (ADR-0006); (2) an
idempotent insert into `GovernanceEvent` (unique `idempotencyKey` derived from `accountStateVersion`). A crash or
database error between them left a committed state change with **no audit event**, and nothing could repair it.
The previous seam also re-threw after 3 retries, so the caller saw a failure although state had changed.

Facts established from the repository:

- **F1.** A single-document write is atomic on every MongoDB topology (basis of ADR-0005/0006).
- **F2.** Multi-document transactions need a replica set or sharded cluster. Nothing in production code verifies
  that. Tests/CI use a replica set (`MongoMemoryReplSet`, CI `rs0`); the README documents standalone `mongod` for
  development; `docs/ops` only assumes a managed replica set. #262 introduced the first transaction without
  documenting or enforcing a production prerequisite. Passing replica-set tests prove nothing about the supported deployment.
- **F3.** The event input (private `reason`, `safeReason`, actor, expiry `occurredAt`) is not derivable from `User` state.
- **F4.** No scheduler exists: the expiry sweeps have no caller (only the request path, `middleware/auth.js`, and the
  login path, `auth.service.js`, trigger expiry). Any recovery mechanism must bring its own trigger.
- **F5.** Four write sites: mute, suspend, lift (admin), lift (expiry; request, login and sweep entry points share one core).

## Options considered

1. **Transaction** around state write + event insert. Atomic, but only on transaction-capable topologies (F2); on a
   standalone server every transition would fail. Needs a topology check that does not exist, a changed dev setup, and
   reverses ADR-0006's reasoning. Rejected.
2. **Outbox.** The intent must be atomic with the state write. Without transactions that requires it to live **in the
   same document** (F1). A separate-collection outbox written first leaves orphans when the state write loses a race
   (and same-key intents from concurrent transitions are indistinguishable); written after it leaves the gap.
   **Same-document outbox chosen.**
3. **Reconciliation** alone. Detection is possible, repair is not (F3): the reason/actor cannot be reconstructed and
   events must not be invented. Subsumed by outbox monitoring. Rejected standalone.

## Decision

**Same-document outbox with idempotent delivery and a recovery loop.**

- `stageTransitionEvent(input)` (before the write): validates the whole event input (deterministic errors now fail
  before any state change) and returns a `$push` fragment for `User.governanceOutbox`. Key = `<ACTION>:<target>:<observedVersion + 1>`,
  exact because the filter pins `accountStateVersion`.
- The existing conditional update gains the `$push`: state, version and intent commit in one single-document write.
  A lost race matches zero documents and stages nothing.
- `settleTransitionEvent(staged)` (after): idempotent `GovernanceEvent` insert, then `$pull` by key. **Never throws
  for a delivery failure**: the transition is committed and the intent durable, so the call succeeds with `eventId: null`.
- `recoverPendingGovernanceEvents` re-delivers leftovers at process start and every 60 s; idempotent and safe concurrently.
- `recordTransitionEvent` is removed (a one-call helper would reintroduce the gap).

| Crash point | Durable state | Recovery |
| --- | --- | --- |
| before the state write | nothing | none needed |
| after the write, before delivery | state + intent | insert event, pull intent |
| after the event insert, before the `$pull` | state + event + intent | re-insert is a no-op (existing event returned), pull |
| after the `$pull` | state + event | complete |

Delivery is at-least-once into an idempotent sink (unique `idempotencyKey` + "same key, same content returns the
existing event"). Same key with different content is **poison**: not retried, kept and flagged, counted in stats, never
overwritten, no event invented. Delivered events keep their original `occurredAt` (admin: call time; expiry: the
restriction's `expiresAt`), so ordering does not depend on delivery time.

**Revisit trigger:** a verified, enforced transaction-capable topology plus a second multi-document governance requirement.

## Deployment prerequisites

None beyond single-document atomicity: no replica set, no transactions. Verified on a single-node replica set (CI
topology) and a standalone `mongod`. The recovery loop runs in every API process; several instances are safe.
(Separately, #262's transaction requirement is undocumented and unverified for production: out of scope, follow-up.)

## Privacy and retention

The outbox entry carries the event's fields, including the private `reason`, only until delivery: `select: false`,
stripped by `toJSON`, in no DTO, removed by the `$pull`. Event content, visibility and retention are unchanged.

## Consequences

- A committed transition always has its event or a durable intent, for all four write sites and every expiry trigger.
- **Deliberate behavior change:** an event-persistence failure no longer 5xx's a committed transition; the call succeeds
  with `eventId: null`, the failure is logged and monitored, the event follows on delivery.
- New operational surface: recovery loop, log signals, `getGovernanceOutboxStats()`, poison entries needing manual
  investigation (no Operator tooling here). See `docs/ops/governance-audit-recovery.md`.

## Rules for future governance callers (#176, #177/#178, #180, Operator tools)

1. Derive the key from the pinned version and call `stageTransitionEvent` **before** the write.
2. Merge the fragment into the **same** conditional update that changes state.
3. Call `settleTransitionEvent` after; treat its result as the audit status; never re-throw for deferred delivery.
4. Never insert a `GovernanceEvent` directly for a state change; never write state first and the intent second.
5. Deletion/anonymization must deliver pending intents before removing an account.

## Out of scope

Admin UI, Operator tooling (poison resolution), appeals/deletion workflows, event meanings/retention, an HTTP surface
for the outbox, a standalone reconciler.

## References

#204; ADR-0005, 0006, 0010 (§4, §13), 0012; GOV-S9; `server/src/services/governance-audit.js`,
`account-governance.service.js`, `docs/architecture/governance-audit-events.md`, `docs/ops/governance-audit-recovery.md`.
