# Knowledge revision lifecycle migration runbook

This procedure is additive and resumable. It is an operator-run migration, not an application-startup task.

## Safety invariants

- ADR-0016 must remain Accepted. Do not run this migration if the deployed code does not contain the KnowledgeRevision model and unique (knowledgeId, revisionNumber) index.
- Back up both the knowledges and knowledgerevisions collections before any index or data writes.
- Pause all Knowledge author/reviewer writes for the entire apply window. Keep public reads online. Do not rely only on UI hiding; stop or gate write routes at the deployment/orchestration layer.
- Never run against production until the backup has been verified and the dry-run report contains zero conflicts.
- The migration never changes legacy status, title, body, category, topics, region, regionKey or reviewHistory. It creates revision metadata only.
- Drafts receive an embedded workingRevision and no KnowledgeRevision snapshot. Pending/approved/rejected records get exactly one version-1 immutable snapshot and the matching parent pointer.
- Legacy snapshots use submittedAt: null and submissionId: null because no authoritative submission timestamp/client idempotency key exists in legacy data. updatedAt is kept only as legacySourceUpdatedAt.
- A duplicate snapshot is reused only after comparing all immutable content/provenance fields. A mismatch blocks preflight; it is never overwritten or deleted.
- Any conflict, error, missing pointer, incomplete report or failed verification means revision writes must remain disabled.

## 1. Prepare and back up

1. Confirm the target MONGO_URI is the intended database. The migration command uses the backend environment loader and requires MONGO_URI.
2. Record a maintenance window and pause all Knowledge author/reviewer writes. Public reads may continue.
3. Create a new, empty, access-controlled backup directory and a separate new report file location. Do not reuse a prior run directory or report file.
4. Take an independent provider-native database backup/snapshot according to the database operator's retention policy. The migration also creates its own Extended JSON backup for knowledges and knowledgerevisions, with per-file SHA-256 checksums, counts and a manifest. The tool backup is additional evidence, not a replacement for the provider-native backup.
5. Confirm the server binary and migration CLI are the exact release under review. Do not run from a dirty/unreviewed working tree.

## 2. Dry run / preflight

From the server/ directory:

```bash
npm ci
npm run migrate:knowledge-revisions -- --report ./migration-evidence/dry-run.jsonl
```

Dry run does not create a backup, index or document write. It reports scanned legacy records, records eligible for migration, already-migrated records whose pointer and snapshot are consistent, and conflicts such as unknown status, missing required fields, duplicate revision-number content mismatch, partial revision pointers or unsafe orphan state.

Review the full JSONL report. A zero-conflict result is mandatory. Do not manually edit data to make the migration pass without a separately reviewed remediation plan and a fresh backup.

## 3. Apply

With Knowledge writes still paused, run the apply command using a new backup directory and new report file:

```bash
npm run migrate:knowledge-revisions -- \
  --apply \
  --backup-dir ./migration-evidence/backup-YYYYMMDD-HHMMSS \
  --report ./migration-evidence/apply-YYYYMMDD-HHMMSS.jsonl \
  --confirm-knowledge-writes-paused
```

The command re-runs full preflight before writes, backs up both collections, creates/verifies the unique index, re-reads source records to detect drift, processes deterministic _id-ordered batches of 250, and stops on the first conflict or write failure.

The command exits non-zero if any conflict or failure occurs. A partial apply is not rolled back by deleting snapshots. It remains safe to diagnose and resume after fixing the cause: preflight recognizes exact parent states and exact orphan snapshots, and fails closed on mismatches. Always take a fresh backup/report directory for every new run.

## 4. Verify before enabling writes

Before re-enabling author/reviewer writes, independently verify:

- Every Knowledge record is either fully migrated or a documented operator-approved exception.
- approved -> publishedRevisionId; pending_review -> pendingRevisionId; rejected -> latestRejectedRevisionId; draft -> workingRevision.
- All non-draft pointers resolve to exactly one revision with the same knowledgeId and revisionNumber=1.
- Revision author/title/body/metadata equal the preserved legacy source values.
- Legacy submittedAt and submissionId are null; provenance is in legacySourceUpdatedAt.
- Root Knowledge status, title, body, discovery metadata and reviewHistory are unchanged.
- No duplicate (knowledgeId, revisionNumber) keys exist.
- Report summary shows zero conflicts and failures and every scanned record is accounted for.

Run the complete backend verification suite against real MongoDB. Run public Learn list/detail/search/facets/related-content regression and the existing Playwright browser suite. Only then enable subsequent revision-write API milestones.

## 5. Failure and recovery

- Preflight conflict: no migration writes have been made. Resolve with a separately reviewed data correction, back up again, rerun dry run.
- Backup failure: migration exits before creating indexes or modifying Knowledge. Do not proceed until a complete backup manifest and files exist.
- Unique-index failure: backup exists; no revision records should have been migrated yet. Investigate duplicate keys and resolve with a reviewed remediation plan.
- Mid-batch failure/conflict: inserted snapshots are never deleted. Parent state is conditional, and rerun preflight distinguishes exact orphan snapshots (safe to reuse) from conflicting content (blocked). Do not enable revision writes until rerun completes successfully.
- Restore: restore both collections from the same pre-migration provider-native snapshot for a full rollback. Do not restore only one collection or manually delete snapshots/parent pointers. If later write milestones have been enabled, coordinate with the application owner before restoring because post-migration revisions may exist.

## 6. Operational defaults for subsequent milestones

- Maximum submission lease: 15 minutes.
- Orphan grace: 24 hours after lease expiry + 5 minutes clock skew.
- Collector schedule: hourly, bounded, non-overlapping and idempotent.
- Collector may delete only old, unreferenced exact snapshot IDs after rechecking pendingRevisionId, publishedRevisionId, and latestRejectedRevisionId; it must skip matching unexpired submission leases.
