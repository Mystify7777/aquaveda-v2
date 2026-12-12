# ADR-0018: In-app notification delivery (Issue #319)

## Status

Proposed — design workstream for Issue #319. This document is a review proposal, not an accepted product or persistence contract. No notification schema, route, worker, or UI is implemented by this ADR yet.

## Context

AquaVeda currently exposes workflow state through canonical resource pages and derived read models. Users must revisit those pages to discover events that require their attention. ADR-0008 §9 explicitly deferred notifications and requires recipient identity, consent, privacy, deduplication, rate limits, provider ownership, and acknowledgement semantics to be decided before implementation.

The repository has a relevant reliability precedent: ADR-0014 uses a same-document outbox because multi-document transactions are not a supported deployment assumption. That ADR is specifically about account-governance events; it is not a generic notification system and must not be reused as one without preserving its guarantees.

## Goals

- Deliver an in-app inbox and unread count for events that need a user's attention.
- Derive recipients from authoritative domain records on the server.
- Preserve the privacy contract of each source domain.
- Make event delivery bounded, retryable, observable, and idempotent.
- Keep notification records as user-facing projections, never as domain authority.
- Start with in-app delivery. Email and push are explicitly outside the MVP.

## Non-goals

- A generic event bus or arbitrary publish/subscribe framework.
- Broadcasting every public event to every user, follower, or visitor.
- Client-supplied recipient IDs.
- Replacing canonical Issue, Discussion, Knowledge, Project, or governance histories.
- Email, push, SMS, or third-party delivery providers in the first release.
- Inventing retention periods or legal-retention rules.

## Proposed decision

### 1. In-app only, with explicit event types

The MVP stores a typed notification projection per recipient. Each event type has a server-owned recipient resolver and an explicit visibility rule. The frontend renders copy from the type and allowlisted resource metadata; it does not receive arbitrary domain documents or raw event payloads.

The initial event catalogue should be deliberately narrow:

| Source event | Recipient(s) | Notification visibility and payload |
| --- | --- | --- |
| Remediation grant offered | Designated grantee only | Private. May identify the grantor and link to the Issue. Never disclose the pending grantee to other users. |
| Grant accepted / declined / released | Original grantor | Private to the grantor. No private note or unrelated participant data. |
| Grant withdrawn / revoked | Affected grantee | Private to the grantee. Do not include the private withdrawal/revocation reason. |
| Remediation progress noted | Issue reporter | Public progress note is already on the Issue timeline; notification contains only the Issue reference and event type, not a second copy of the note. |
| Resolution submitted | Issue reporter | Issue reference and event type only. The public resolution note remains on the Issue page. |
| Verification passed / failed | Reporter and relevant remediation participants, excluding the actor who performed the action | Outcome type and Issue reference. No extra authority is implied. |
| Resolution dispute raised | Resolver of the challenged cycle | Generic private notice. Do not include disputant identity, dispute ID, or reason in notification content. |
| Dispute dismissed / upheld / closed verified | Disputant; resolver may receive a generic update where the ADR-0008 visibility matrix permits | Outcome only. Never include disputant identity or raw dispute history. |
| New Discussion comment/reply | Discussion author, excluding the author if they caused the event | Link to the Discussion. Do not notify every previous commenter or all Community users in the MVP. |
| Knowledge review decision | Knowledge author | Decision type and Knowledge reference. Rejected feedback remains governed by the Knowledge review visibility contract. |

Project participation notifications are deferred until the Project domain exposes a specific event contract and recipient rule. Account-governance notifications are also deferred to a separate event matrix: Admin targeting, deletion, suspension, and appeal visibility must follow ADR-0010 and must not be inferred from role alone.

A recipient resolver must deduplicate recipients before staging an event. The actor is excluded unless the event explicitly requires a self-notification.

### 2. Recipient and visibility rules

- Recipient IDs are computed inside the domain service from the authoritative source document and current domain relationships. HTTP request bodies never choose recipients.
- A notification is visible only to its `recipientId`. There is no public notification feed.
- The stored payload is an allowlist: event type, canonical resource type/id, creation time, and only the minimal actor reference needed by that event's visibility contract.
- Do not store raw Issue remediation history, dispute history, moderation reasons, private review notes, comment bodies, or arbitrary source DTOs in a notification.
- A notification does not grant permission to open its target. The canonical route re-evaluates current authorization and visibility.
- If a source becomes hidden, deleted, or inaccessible, opening its notification must not bypass that source's normal 404/authorization behavior. The inbox may render a generic unavailable-resource state.

### 3. Persistence proposal

Add a dedicated `Notification` collection with an explicit schema:

```text
Notification
├── _id
├── recipientId       ObjectId (ref User)
├── eventKey          string
├── type              enum
├── resourceType      enum
├── resourceId        ObjectId
├── actorId           ObjectId | absent (event-specific)
├── createdAt         Date
└── readAt            Date | null
```

- Unique index: `(recipientId, eventKey)`. This is the idempotency boundary.
- Inbox index: `(recipientId, readAt, createdAt DESC, _id DESC)`.
- No copied resource title/body or free-form message. The UI resolves a safe label from the event type and canonical resource reference.
- No separate `acknowledgedAt` in the MVP. `readAt` means the recipient has opened or explicitly marked the notification as read; opening the linked resource and marking read are separate client actions.
- Notifications are not domain history and can be deleted under a future explicit retention policy. Retention duration remains undecided and must not be guessed in code.

This adds a new collection and therefore requires explicit approval before implementation.

### 4. Durable event staging and delivery

Use a source-local, same-document outbox where a domain mutation must reliably produce a notification:

1. The domain service derives the recipient set and builds a small, validated notification intent before the source write.
2. The intent is appended to the source document's private `notificationOutbox` in the same conditional single-document write as the domain event.
3. A bounded worker reads pending intents from indexed, source-specific outbox queries.
4. For each recipient, the worker upserts a Notification using the unique `(recipientId, eventKey)` key.
5. After all recipients are durably inserted, the worker removes the intent from the source document.
6. Delivery failure leaves the intent pending. A repeated insert for the same key and same content is a no-op. A same-key/different-content conflict is poison: retain and flag it; never overwrite or invent a notification.

This follows ADR-0014's single-document atomicity and idempotent-sink principles, but each domain adapter owns its own atomic source write. Do not add a separate-collection outbox write after the domain mutation; that recreates the lost-event gap. Do not add a generic event bus.

The worker must use bounded batches, deterministic event keys, structured failure logs, retry counters/age metrics, and safe concurrent execution across API instances. The exact trigger and claim mechanism must be validated against the existing runtime lifecycle before implementation; no scheduler infrastructure is assumed to exist.

Content/account deletion workers must not silently discard pending intents. Their interaction with source-local outboxes must be specified alongside #317 and #177/#178 before those deletion flows are implemented.

### 5. API and inbox behavior

Proposed authenticated API:

```http
GET   /api/v1/notifications?page=1&limit=20
GET   /api/v1/notifications/unread-count
PATCH /api/v1/notifications/:notificationId/read
POST  /api/v1/notifications/read-all
```

- All routes require an authenticated actor; the service scopes every query and mutation to that actor's `recipientId`.
- List order: `createdAt DESC, _id DESC`, using the repository's existing bounded `page`/`limit` pagination convention.
- Read operations are idempotent. A read mutation cannot alter another user's notification.
- Unread count is derived from `readAt: null`; it is not a separately incremented counter that can drift.
- The inbox is an in-app surface reachable from a header indicator. Loading, empty, error, unread, and responsive states must be accessible without relying on color alone.
- No polling cadence is selected here. Prefer bounded refresh on navigation/focus initially; live push updates are not an MVP requirement.

### 6. Preferences and account state

The product must decide whether in-app notifications are enabled by default and whether users can opt out by category. The proposed default is in-app delivery enabled for the initial MVP, with no external-channel consent implied. Preference storage and UI should not be added until the product decision is accepted.

Account-state handling must be explicit:
- MUTED accounts remain read-capable under ADR-0010; notification access should follow that read-capability boundary.
- HARD_SUSPENDED, DELETION_PENDING, and PERMANENTLY_DELETED accounts cannot use the normal authenticated application surface. The notification API must not become an alternate access path.
- Whether events are queued, suppressed, or retained for later visibility during those states remains an explicit decision; do not infer it from the account-state middleware.

### 7. Retention, rate limiting, and abuse controls

No retention duration is selected in this proposal. Before implementation, decide:
- Notification retention and cleanup cadence.
- Per-event deduplication behavior and whether repeated events can be grouped.
- Per-recipient and per-source rate limits.
- Whether a burst is collapsed into a summary or rejected.
- Maximum pending outbox size and poison-event operator visibility.
- Whether stale notifications are retained when their source is deleted.

The MVP must not fan out to all users. The event catalogue is the primary spam boundary; rate limits are an additional safeguard, not a substitute for narrow recipient selection.

### 8. Tests required

- Recipient resolvers derive IDs from source records and ignore client-supplied recipient fields.
- Every event type has positive and negative visibility tests.
- Dispute notifications never leak reason, disputant identity, dispute ID, or raw history.
- Pending remediation grants notify only the designated grantee.
- Notification creation is idempotent under retries and concurrent workers.
- Same-key/different-content poison is retained and observable.
- Outbox staging is atomic with the source mutation; failed source writes stage no intent.
- Worker batches are bounded and safe across multiple instances.
- Inbox list/count/read/read-all are recipient-scoped and cannot mutate another user's records.
- Account-state and source-deletion behavior are tested once their policies are accepted.
- Frontend loading, empty, unread, error, keyboard and screen-reader states are covered.

## Decisions still requiring product/architecture approval

1. Approve the event catalogue and recipient matrix above.
2. Approve a new Notification collection and its indexes.
3. Select notification preference defaults and per-category opt-out behavior.
4. Decide retention duration and cleanup policy.
5. Decide queue/suppression behavior for suspended and deletion-pending accounts.
6. Validate the worker trigger and poison-event operator visibility.
7. Define how source deletion drains or disposes of pending outbox intents.
8. Decide whether the MVP includes any Project or account-governance event types.

Until these are accepted, implementation should not add schema, API, worker, or UI behavior based on these proposals.
