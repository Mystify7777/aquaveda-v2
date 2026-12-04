# Governance audit recovery (ADR-0014, #204)

Decision: `docs/adr/ADR-0014-durable-governance-audit-consistency.md`. Event contract: `docs/architecture/governance-audit-events.md`.

## Guarantee

A committed account-state transition (MUTE, MUTE_LIFTED, HARD_SUSPEND, SUSPENSION_LIFTED; admin action or request-path,
login-path or sweep expiry) always has its audit event **or** a durable intent on the same `User` document, written in
the same single-document atomic write as the state change. Failed/interrupted delivery is retried and recovered; an event
is never invented or duplicated.

## Deployment prerequisites

None beyond single-document atomicity (no replica set, no transactions). The recovery loop runs inside every API process
(`src/server.js`: after `listen`, stopped before DB disconnect), once immediately (crash recovery) then every 60 s
(`RECOVERY_INTERVAL_MS`, not an env var). Idempotent, so multiple instances are safe. One-off processes (bootstrap CLI)
do not run it; any running server recovers their intents.
Discovered, outside this ADR: #262 Issue dispositions require transactions; that is enforced only for tests/CI and is neither
documented nor verified for production.

## Behavior

| Situation | Result |
| --- | --- |
| Normal | State + intent commit together; event inserted and intent removed in-request; response has `eventId`. |
| Event store fails | 3 in-process attempts; then the call **still succeeds** with `eventId: null`, failure logged, intent kept. |
| Crash after state write | Next start (or any server's next tick) delivers it. |
| Crash after event insert, before `$pull` | Re-delivery finds the identical event, removes the intent. No duplicate. |
| Concurrent recoveries | Unique `idempotencyKey`: one event. |
| Same key, different content | **Poison**: not retried, intent kept and flagged, existing event never overwritten. |

## Monitoring (log prefix `[governance-audit]`)

| Line | Level | Action |
| --- | --- | --- |
| `audit event delivery deferred; durable intent retained for recovery` | error | Check MongoDB health; recovery will deliver. Alert if frequent. |
| `recovered pending audit events` | info | None. |
| `audit events still pending` (`pending, poison, oldestEnqueuedAt, oldestAgeMs`) | warn | Alert if `oldestAgeMs` > ~15 min or repeated across ticks. |
| `POISON: audit intent cannot be delivered (kept, flagged, not retried)` | error | Alert on any; investigate manually. |
| `recovery tick failed` | error | Check MongoDB connectivity. |

`getGovernanceOutboxStats()` returns the same numbers. Shell (**metadata only; never project `reason`, it is private**):

```js
db.users.aggregate([
  { $match: { "governanceOutbox.key": { $exists: true } } }, { $unwind: "$governanceOutbox" },
  { $group: { _id: null, pending: { $sum: 1 },
      poison: { $sum: { $cond: [{ $eq: ["$governanceOutbox.poison", true] }, 1, 0] } },
      oldest: { $min: "$governanceOutbox.enqueuedAt" } } } ])
db.users.find({ "governanceOutbox.key": { $exists: true } },
  { "governanceOutbox.key": 1, "governanceOutbox.action": 1, "governanceOutbox.enqueuedAt": 1,
    "governanceOutbox.attempts": 1, "governanceOutbox.lastError": 1, "governanceOutbox.poison": 1 })
```

Healthy steady state: zero pending. `/health` and `/ready` are unchanged (not a readiness condition).

## Failure modes

| Failure | Effect | Recovery |
| --- | --- | --- |
| Event insert failing, rest of DB up | Transitions succeed with `eventId: null`; intents accumulate | Automatic when inserts work |
| MongoDB fully down | Transitions fail before the state write | None needed |
| Crash at any boundary | See ADR-0014 table | Automatic on restart and each tick |
| Poison intent | State committed, event **not** written, intent flagged | Manual: compare the existing event with the same `idempotencyKey` (metadata only). No tool ships with #204; Operator-tooling follow-up |
| Account deleted while holding an intent | Intent (and private reason) lost | #177/#178 **must** deliver pending intents first |
| Backup restore | Intents/events may disagree | Treat as incident; compare for the window |
| Long delivery outage | Entries are small; document stays far below 16 MB | Resolve outage; watch `oldestAgeMs` |

## Not covered

HTTP surface for the outbox, poison-resolution tooling, retention changes, event meanings, private-reason visibility.
