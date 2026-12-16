# Resolution disputes implementation (#198)

This note records the implementation of the accepted ADR-0008 dispute contract. ADR-0008 remains authoritative; this document records code-level choices and verification surfaces rather than changing policy.

## Persistence and domain

- `Issue.disputeHistory[]` is an embedded append-only event log. There is no separate collection and no mutable dispute status.
- Event types are `raised`, `dismissed`, `upheld`, and `closed_verified`.
- `resolutionRef` is the zero-based index of the `in_progress -> resolved` entry in `statusHistory`. The resolver is always read from that referenced entry.
- Open disputes are derived by replaying raises and matching closing events for the same `disputeId`.
- The current-cycle disputed boolean is true only while the Issue is `resolved` and at least one dispute for its current resolution reference remains open.

## Operations and limits

| Operation | Route | Rules |
|---|---|---|
| Raise | `POST /api/v1/issues/:issueId/disputes` | Authenticated non-resolver; required reason |
| Dismiss | `POST /api/v1/issues/:issueId/disputes/:disputeId/dismiss` | EXPERT => `basis: merit`; ADMIN => `basis: abuse`; required note |

Limits enforced by the domain service:

- One open dispute per user per resolution cycle.
- Five open disputes per resolution cycle.
- Twenty `raised` events per Issue lifetime.
- Five raise requests per client IP per rolling hour, using the existing trusted-proxy-aware in-memory rate limiter and a dedicated key prefix.

The rate limiter is process-local, like the existing authentication limiters. A multi-instance backend deployment will need a shared store to enforce a global limit.

## Atomicity

Raise and dismissal first read the Issue, derive the current cycle and open-dispute set, then conditionally append one event while pinning both:

- `statusHistory` length; and
- `disputeHistory` length (treating an absent legacy field as length zero).

Verification and failed-verification use the same two pins. In the same single-document update as the status transition, they append `closed_verified` or `upheld` for every open dispute in the current cycle. A stale snapshot produces `STATE_RACE`; no half-transition or partial closure is written.

## Visibility and DTO boundaries

- Raw `disputeHistory` is removed by the Issue JSON transform and is never included by public DTO mappers.
- Public activity contains only `resolution_disputed` and `dispute_closed` events. Actor, reason, dismissal note, and dispute ID are omitted; close outcome is public.
- The public Issue detail exposes only `resolutionDisputed: boolean`, not counts.
- The resolver sees reasons and dismissal notes but not disputant identity or a dismissal reference.
- A disputant sees only their own records.
- Current EXPERT/ADMIN reviewers see all records. A non-resolver reviewer receives the dispute reference needed by the dismissal route and the raiser profile.
- Workflow capabilities are computed by the same domain predicates used by the services. Mutation endpoints always re-authorize.

## Verification

The implementation adds:

- pure domain tests for resolution references, event replay, cycle boundaries, and caps;
- projection tests for public redaction and resolver/disputant/reviewer visibility;
- real-Mongo service tests for caps, role changes, event closure, legacy missing fields, and stale-snapshot races;
- route tests for authentication, validation, privacy, and rate limiting;
- frontend/API tests for the subordinate challenge action, disclosure, reviewer dismissal, and public timeline outcomes.

Run the repository CI workflow before treating this implementation as complete.
