# ADR-0016: Knowledge publication and revision lifecycle

## Status

Accepted — approved for implementation under Issue #290.

## Context

ADR-0004 defines the original Knowledge lifecycle as draft → pending_review → approved/rejected, with rejected content returning to draft for correction. ADR-0005 embeds review decisions in the Knowledge document, and ADR-0006 requires each lifecycle decision and its history append to be one conditional atomic write.

Those decisions assume one mutable Knowledge document represents one submission. That model cannot represent an approved public version and a separate draft or pending revision at the same time. Changing the status or content of the existing document to represent an edit would either remove the last approved article from public discovery or expose unreviewed content.

Issue #290 adds a stronger requirement: a reviewer must decide on an immutable submitted snapshot, while authors may continue to edit a separate working copy after a rejection. The persistence model must therefore distinguish stable article identity, published content, editable work, and submitted snapshots.

## Accepted decision

Use the existing Knowledge document as the stable article aggregate and public projection. Keep its top-level content fields as the currently published snapshot once an article has been approved. Add one embedded editable working revision and pointers to immutable submitted revision snapshots stored in a dedicated KnowledgeRevision collection.

This is a deliberate hybrid:
- Mutable working content stays embedded in Knowledge so author saves and optimistic-concurrency checks are single-document writes.
- Every submitted revision is copied into a separate, immutable KnowledgeRevision document. Submitted content is never edited in place.
- The current published content remains in the existing top-level Knowledge fields. Public DTOs and public query shapes therefore remain stable.
- Review decisions remain embedded in Knowledge.reviewHistory and gain a revision identifier and revision number. A decision and its publication effect can be committed in one conditional Knowledge-document write.

This supersedes ADR-0005 §2 only for the storage of submitted content snapshots. It does not move reviewHistory out of Knowledge or change the existing actor-identity rule.

## Persistence model

### Knowledge: stable identity and current publication

Retain the existing top-level fields:
- _id: stable article identity.
- author: immutable owner.
- title, body, category, topics, region, regionKey: current published content once published. Before the first approval, these fields may retain the legacy initial-draft projection but are never public while status is not approved.
- status: public lifecycle status. It is approved whenever a published version exists, even if an unpublished working or pending revision also exists. Before first approval it remains draft, pending_review, or rejected as appropriate.
- reviewHistory: append-only review decisions. New entries include revisionId and revisionNumber; legacy entries remain readable without fabricated revision references.

Add:
- publishedRevisionId: reference to the immutable KnowledgeRevision currently represented by the top-level public fields. Null until first approval.
- workingRevision: nullable embedded editable snapshot containing revisionNumber, editVersion, title, body, category, topics, region, and regionKey.
- pendingRevisionId: nullable reference to the immutable submitted KnowledgeRevision currently awaiting review.
- latestRejectedRevisionId: nullable reference to the most recently rejected immutable snapshot, used as the source when the author resumes editing.
- revisionSequence: monotonically increasing per-article revision number.
- submissionLease: nullable short-lived lease containing submissionId, revisionNumber, and expiresAt. It serializes submission attempts for the current working revision and makes the maximum attempt lifetime durable and enforceable. It is not a revision reference and is cleared when the parent pointer is successfully moved or the lease expires.

The workingRevision is mutable only while it is the current working copy. Every successful save increments editVersion. revisionNumber identifies the logical revision and does not change on each save.

### KnowledgeRevision: immutable submitted snapshot

Add a dedicated collection with:
- knowledgeId: stable parent Knowledge identity.
- revisionNumber: monotonically increasing number within that article.
- authorId: the immutable article owner at submission time.
- title, body, category, topics, region, regionKey: complete submitted content and discovery metadata.
- submittedAt: immutable submission timestamp for new revisions. It is nullable for migrated legacy snapshots whose original submission time was never stored.
- submissionId: stable idempotency token for one logical submission attempt. It is generated once and must be reused unchanged by retries of that submission; it is immutable. A later edit/resubmission receives a new token.
- legacySourceUpdatedAt: original Knowledge.updatedAt for a migrated snapshot, when applicable; this is provenance, not a claimed submission time.
- createdAt: persistence timestamp.

Create a unique index on (knowledgeId, revisionNumber), and an index supporting lookup by knowledgeId and revisionNumber. The collection stores submitted snapshots only; it does not store mutable drafts. A submitted snapshot is immutable from creation. Its current lifecycle state is derived from the parent Knowledge pointers and reviewHistory, not by mutating the snapshot.

Immutability is enforced at multiple boundaries: Mongoose schema fields use immutable options where supported; the repository exposes create/read operations but no update, replace, or upsert mutation operation; and deletion is available only to the guarded orphan collector described below. Tests must prove that supported persistence paths cannot alter submitted content or provenance after insertion.

A rejected snapshot remains stored. Editing it creates a new working revision with a new revisionNumber; it never changes the rejected snapshot.

### Review history

Keep reviewHistory embedded on Knowledge, preserving ADR-0005's decision-log query pattern and ADR-0006's single-document atomicity.

New entries contain:
- decision: approved or rejected.
- reviewer, feedback when rejected, timestamp.
- revisionId and revisionNumber: the exact immutable snapshot decided upon.

The revision reference is required for every decision created after this ADR is implemented. Existing entries without a revision reference are legacy records. The migration must preserve them as-is: the old system did not retain prior content snapshots, so assigning an invented revision identity would falsely claim historical evidence that does not exist.

## Lifecycle semantics

The Knowledge status field continues to describe public publication state when a published version exists. Revision workflow state is represented separately by workingRevision and pendingRevisionId.

| Published version | Working revision | Pending revision | Knowledge.status | Public behavior |
| --- | --- | --- | --- | --- |
| None | Present | None | draft | No public article |
| None | None | Present | pending_review | No public article |
| None | None | None, latest rejection exists | rejected | No public article |
| Present | None | None | approved | Publish current top-level snapshot |
| Present | Present | None | approved | Keep prior published snapshot public |
| Present | None | Present | approved | Keep prior published snapshot public |
| Present | None | None, latest rejection exists | approved | Keep prior published snapshot public |

### Author operations

1. Create: create the stable Knowledge identity with a working revision at revision number 1. No published revision exists.
2. Save draft: update only the embedded working revision, requiring its expected editVersion. Increment editVersion on success.
3. Begin editing:
   - For an approved article with no rejected revision to resume, copy the current published fields into a new working revision.
   - When a rejected revision exists, copy that rejected snapshot instead, so the author can act on its feedback.
   - For an initially rejected article, this moves the unpublished article back to draft. For an already-published article, Knowledge.status remains approved.
4. Submit: validate the complete metadata invariant, create an immutable KnowledgeRevision snapshot from the exact working revision, then conditionally move the parent pointer from workingRevision to pendingRevisionId using the expected revisionNumber and editVersion. Clear workingRevision. If no published version exists, set status to pending_review; otherwise leave status approved.
5. While pending: the submitted snapshot is immutable. The author can read its status and feedback but cannot mutate it or create a second working revision.
6. After rejection: clear pendingRevisionId, set latestRejectedRevisionId, and append the decision. Keep status rejected when no published version exists; keep status approved when a published version exists.
7. After approval: atomically copy the reviewed snapshot's content into the top-level published fields, set publishedRevisionId, clear pendingRevisionId and latestRejectedRevisionId, and append the approval decision. Set status to approved.

### Reviewer operations

The review queue is based on Knowledge documents with a non-null pendingRevisionId, excluding the author's own submissions. Queue items include the revisionId, revisionNumber, and immutable snapshot title/metadata. Review detail loads that exact snapshot.

Approve and reject requests identify both revisionId and revisionNumber. The service verifies EXPERT authority and reviewer/author separation, loads the immutable snapshot, then performs a conditional update on Knowledge requiring the same pendingRevisionId and revisionNumber. A zero-match update is a stale decision and fails safely. Duplicate decisions cannot act on a later revision because its identifier differs.

## Atomicity and concurrency

No multi-document transaction is required for publication or review decisions.

- Draft saves are one conditional update to Knowledge, filtered by the current working revision number and editVersion. A stale editor receives a state-race response.
- Before inserting a snapshot, submission acquires a short-lived submissionLease on Knowledge with a conditional single-document update requiring the expected working revisionNumber/editVersion and no unexpired competing lease. The lease carries the stable submissionId and expiresAt. A retry with the same submissionId may resume only while that lease remains valid; a different submissionId must wait for expiry and reacquire. The grace period must exceed the maximum lease lifetime.
- Submission then creates the immutable snapshot and conditionally changes the parent pointer using the exact working revision number, editVersion, and active lease submissionId. The attach update also requires lease.expiresAt to be later than the current time and clears the lease atomically with moving workingRevision to pendingRevisionId. An expired attempt cannot attach even if its process resumes. Snapshot insertion has explicit ownership: the request records whether it inserted the document or encountered an existing document after a duplicate-key result. A request that reused an existing snapshot never owns it and must never delete it as compensation.
- Duplicate-key handling is content-aware idempotency, not blind reuse. Load the existing snapshot and compare the complete submitted payload and provenance against the expected submission: knowledgeId, revisionNumber, authorId, title, body, category, topics, region, regionKey, and submissionId. The same submissionId must be carried across retries; a different token is not the same logical submission. Reuse only when every compared value matches exactly. Preserve the existing submittedAt and createdAt on a valid retry rather than regenerating them. Any mismatch is an integrity/idempotency conflict; fail closed without overwriting or deleting the existing snapshot.
- Do not perform request-path deletion when the parent pointer update fails. Leave an unreferenced snapshot for deferred garbage collection; request-path cleanup is not part of submission correctness. A process interruption between insert and parent update may therefore leave an orphan, but it cannot become public or enter the review queue without a parent pointer.
- A bounded orphan collector may delete only snapshots older than a configured grace period and only after a fresh query confirms that no Knowledge document references the exact snapshot _id through pendingRevisionId, publishedRevisionId, or latestRejectedRevisionId. Recheck immediately before deletion; use bounded batches and make repeated runs idempotent. The collector must never delete by knowledgeId/revisionNumber alone.
- Because the reference check and delete are separate cross-collection operations, they are not atomic. The required ordering invariant is: a submission may attach a duplicate/reused snapshot only while it is younger than the collector grace period; an older unreferenced snapshot is not reusable and submission fails closed until the collector removes it, after which a fresh submission may insert a new snapshot. The grace period must exceed the maximum submissionLease lifetime. The parent lease is durable: acquiring it is a conditional Knowledge write, and attaching a snapshot requires the same submissionId plus an unexpired expiresAt in the conditional parent update. A process that resumes after lease expiry cannot attach; it must reacquire a new lease and cannot reuse a grace-expired snapshot. This prevents a new reference from being created after a collector has established eligibility. The collector also skips a snapshot if a matching unexpired submissionLease exists. The collector rechecks references immediately before deletion, and no code path may attach a grace-expired snapshot.
- The unique (knowledgeId, revisionNumber) index remains the final duplicate arbiter. Same-revision simultaneous submissions must be tested against real MongoDB, including lease acquisition/expiry, insert-owner/winner and duplicate-reuser/loser outcomes, failed parent updates, a process resuming after lease expiry, collector-versus-reference races, and retries after the grace boundary.
- Enforce snapshot immutability in the persistence layer: define immutable snapshot fields with Mongoose immutable schema options where supported; expose insert/read repository operations only (no update/replace/upsert mutation API); keep deletion exclusive to the guarded orphan collector; and test that all supported write paths reject or cannot express snapshot mutation.
- Approval is one conditional Knowledge update. The filter includes the exact pendingRevisionId and revisionNumber. The same atomic write promotes the snapshot into public fields, updates publishedRevisionId, clears the pending pointer, and appends the revision-specific review decision.
- Rejection is one conditional Knowledge update that clears the pending pointer, records the revision-specific decision, and leaves all published fields untouched.
- Starting a new working revision requires no current working or pending revision and a matching revisionSequence. Increment revisionSequence in the same parent update.
- The submit path uses both revisionNumber and editVersion. A concurrent save and submit cannot silently select different content: whichever conditional write loses returns a state race.
- A reviewer decision must never be retried against a different pending revision. The revision identifier is part of the conditional write.

## Public and authenticated API contracts

Public list, detail, search, category/topic/region facets, related-Knowledge reads, and sitemap inclusion continue to query Knowledge.status = approved and use only its top-level published fields. The public DTO remains unchanged. Working, pending, and rejected snapshots are never joined into public reads.

Authenticated workflow DTOs are extended to distinguish:
- published version and revision number;
- current working revision and editVersion;
- pending revision identity, number, and status;
- latest rejected revision and its feedback/history.

The author workflow can read its own working and pending revisions. An EXPERT can read the pending immutable snapshot for review, but cannot read another author's private working revision. Review queue summaries identify the exact revision being reviewed.

The existing author-list status filter continues to mean the stable Knowledge publication status. Add a separate revision-state filter for draft, pending_review, or rejected working/review revisions; otherwise an approved article with an unpublished revision could not be filtered correctly. Workflow DTOs must never overload the public status field to imply that pending edits are published.

Reuse the existing Knowledge workflow routes where their semantics fit. Save and submit requests carry the expected revisionNumber and editVersion. Approve/reject requests carry the explicit revisionId and revisionNumber so a reviewer decision is pinned to the snapshot they loaded. Keep the existing public Knowledge DTO and route response shape stable.

## Metadata and authorization

Apply the existing complete discovery metadata invariant to every working revision at create/save/submit boundaries and again as the final approval guard:
- exactly one active Category;
- at least one active Topic;
- non-empty Region.

Preserve ADR-0011 taxonomy identity and retired-term rules. Region display text and regionKey continue to use the shared normalization implementation. Author ownership remains on the stable Knowledge identity. Only EXPERT reviewers may approve or reject, and an author may never review their own article.

## Migration

Add an idempotent migration for existing Knowledge documents:
- approved: create or reuse a version-1 immutable snapshot and set publishedRevisionId; leave top-level public fields unchanged.
- pending_review: create or reuse a version-1 immutable snapshot and set pendingRevisionId.
- rejected: create or reuse a version-1 immutable snapshot and set latestRejectedRevisionId.

For all migrated snapshots, set submittedAt to null unless an exact submission timestamp is independently available; retain the source document's updatedAt as legacySourceUpdatedAt. Do not relabel a review-decision timestamp as a submission timestamp.
- draft: initialize workingRevision from the existing draft fields at revision number 1.

Set revisionSequence consistently. Use the unique (knowledgeId, revisionNumber) index so rerunning after an interrupted migration does not duplicate snapshots. Migration duplicate handling is also content-aware: load any existing version-1 snapshot and compare its complete immutable migrated content and provenance before reusing it; a mismatch fails closed for operator investigation. Never overwrite an existing snapshot to make the migration pass. Do not rewrite or fabricate revision references on legacy reviewHistory entries. New decisions carry exact revision references.

## Failure handling and cleanup

A stale edit, submit, or review decision is a state race, not an authorization success. A missing or foreign revision reference is not found. A pending revision pointer whose snapshot is missing is an integrity failure and must fail closed; it must never fall back to mutable root fields for review.

Orphan cleanup is deferred maintenance, not request-path rollback. The collector uses a grace period longer than the maximum permitted submission-attempt lifetime, bounded batches, exact _id reference checks across pendingRevisionId, publishedRevisionId, and latestRejectedRevisionId, and an immediate pre-delete recheck. It is idempotent and safe to rerun. Submissions must refuse to attach a grace-expired snapshot, even if its content matches; they wait for collection and then retry as a fresh insert. Since MongoDB does not make the cross-collection reference check plus delete atomic, this age/attach ordering invariant is mandatory. The implementation must enforce the submission-attempt lifetime rather than relying on a comment or client timeout.

## Consequences

Positive:
- Public article content and public DTOs remain stable while authors work on revisions.
- Submitted review snapshots are immutable and can be independently loaded by reviewer and author workflows.
- Publication and review history remain one atomic parent-document write, consistent with ADR-0006.
- The Knowledge root does not grow by storing every full article body revision.
- Legacy review history remains intact without inventing unavailable historical snapshots.

Trade-offs:
- The model adds a KnowledgeRevision collection and a parent-pointer join for workflow reads.
- Submission can leave orphan snapshots because snapshot insertion and parent-pointer update are separate writes; bounded deferred collection is required. The collector's safety depends on the enforced grace-period/maximum-attempt-lifetime ordering invariant because cross-collection reference-check plus delete is not atomic.
- Review history remains embedded and retains ADR-0005's existing capacity assumption; its size should be monitored.
- Legacy decisions cannot be linked to exact old content because V2 did not retain those snapshots.

## Required implementation sequence

1. Accept this ADR and update the decision register.
2. Add KnowledgeRevision schema, parent pointers, and an idempotent migration.
3. Implement service operations and route/DTO changes with real-Mongo concurrency tests.
4. Update author and reviewer UI to show published, working, pending, and rejected revision states.
5. Verify every public discovery surface and sitemap remains approved-only.
6. Run backend real-Mongo tests, frontend tests, browser coverage, lint, typecheck, and production build.

## Validation scenarios

The implementation must cover all scenarios listed in Issue #290, including ownership, draft/rejected edits, immutable review snapshots, public stability during revisions, exact-version promotion, rejection preservation, stale/duplicate decisions, concurrent saves/submissions, private-revision isolation, metadata validation, and public discovery/sitemap behavior.

## References

- ADR-0004: Knowledge moderation lifecycle.
- ADR-0005: Embedded lifecycle and review history for Issue and Knowledge.
- ADR-0006: Conditional state-conditioned atomic lifecycle transitions.
- ADR-0011: Learn taxonomy and faceted discovery.
- Issue #290: Author edits and versioned revisions after review.


## Accepted operational defaults and migration procedure

The implementation uses the following initial operational defaults, locked by the Issue #290 authorization:

- Maximum submission lease lifetime: **15 minutes**. The server sets and enforces this bound; a browser timeout is not an enforcement mechanism.
- Orphan-collector grace period: **24 hours after the lease expiry**, with an additional **5-minute clock-skew allowance**. A snapshot is not collector-eligible until `createdAt < now - 24h - 5m` and no matching active lease or parent reference exists. The grace interval exceeds the maximum 15-minute attempt lifetime.
- Cleanup cadence: **hourly**, bounded batches, non-overlapping per process, idempotent, with metrics/logging for candidate, deleted, referenced, leased and failed counts. Recheck exact _id references immediately before deletion.
- Client-generated submission idempotency: client creates a UUID before the first logical submission request and durably persists it until the result is known. The same UUID is reused across retries of that submission, including after reload; a new logical submission receives a new UUID. Server stores the UUID with the immutable snapshot and scopes it to the article/author submission context.

### Additive, resumable migration

The migration is a separate operator-run command, not application startup work. It must:

1. Require an explicit target database URI and a preflight/dry-run. Applying requires a successful backup artifact and explicit maintenance-window acknowledgement.
2. Create/verify the unique `(knowledgeId, revisionNumber)` index before migrating any Knowledge document.
3. Preserve every legacy Knowledge field, top-level publication projection, status, and reviewHistory entry byte-for-byte at the application value level. Do not rewrite taxonomy, region metadata, body formatting, asset references, or review decisions.
4. Insert version-1 immutable snapshots using the exact source values and a provenance record. Legacy `submittedAt` is null unless an independently authoritative submission timestamp exists; `updatedAt` is recorded only as `legacySourceUpdatedAt`. Legacy snapshots have no fabricated client idempotency UUID.
5. Attach the correct parent pointer (approved → publishedRevisionId, pending_review → pendingRevisionId, rejected → latestRejectedRevisionId, draft → workingRevision) with a conditional update. No status or public-content change is permitted.
6. Process deterministic bounded batches, record per-record results/conflicts, and resume by re-reading source plus existing snapshot. Existing duplicate keys are reused only after a complete immutable-content/provenance comparison. Mismatches fail closed and require operator action; never overwrite a conflicting snapshot.
7. Verify counts, pointer referential integrity, ownership, status-to-pointer mapping, reviewHistory preservation and duplicate conflicts before enabling revision-write routes. Public reads remain enabled during the maintenance pause; all author/reviewer Knowledge writes are paused for the migration window.
8. Keep all existing fields and legacy workflow reads until a separate cleanup decision is approved.

Backup must cover both the original Knowledge collection and the target KnowledgeRevision collection before writes. The backup manifest records database/collection names, UTC creation time, document counts and SHA-256 checksums for the exported Extended JSON files. A failed/incomplete backup blocks `--apply`. The run report is append-only per run and retained with the backup; reruns use a new run directory and never overwrite previous evidence.
