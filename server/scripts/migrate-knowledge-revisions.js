import { createHash } from "node:crypto";
import { appendFile, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EJSON } from "bson";

import { connectDB, disconnectDB } from "../src/config/db.js";
import { Knowledge } from "../src/models/Knowledge.js";
import { KnowledgeRevision } from "../src/models/KnowledgeRevision.js";
import { insertKnowledgeRevision, findKnowledgeRevisionByNumber, findKnowledgeRevisionById } from "../src/repositories/knowledge-revision.repository.js";

const BATCH_SIZE = 250;
const STATUSES = new Set(["draft", "pending_review", "approved", "rejected"]);
const SNAPSHOT_FIELDS = ["knowledgeId", "revisionNumber", "authorId", "title", "body", "category", "topics", "region", "regionKey", "submittedAt", "submissionId", "legacySourceUpdatedAt"];

function parseArgs(argv) {
  const value = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : null; };
  return { apply: argv.includes("--apply"), backupDir: value("--backup-dir"), reportFile: value("--report"), confirmPause: argv.includes("--confirm-knowledge-writes-paused") };
}

function canonical(value) {
  if (value === undefined) return { $missing: true };
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && value._bsontype === "ObjectId") return String(value);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function sameValue(left, right) { return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right)); }

function sourceFingerprint(document) {
  const fields = [
    "_id", "status", "author", "title", "body", "category", "topics",
    "region", "regionKey", "createdAt", "updatedAt", "reviewHistory",
    "publishedRevisionId", "pendingRevisionId", "latestRejectedRevisionId",
    "workingRevision", "revisionSequence", "submissionLease",
  ];
  const source = Object.fromEntries(fields.map((field) => [
    field,
    Object.hasOwn(document, field) ? document[field] : undefined,
  ]));
  return JSON.stringify(canonical(source));
}

function snapshotFromLegacy(document) {
  const snapshot = {
    knowledgeId: document._id, revisionNumber: 1, authorId: document.author,
    title: document.title, body: document.body, submittedAt: null, submissionId: null,
    legacySourceUpdatedAt: document.updatedAt instanceof Date ? document.updatedAt : null,
  };
  for (const field of ["category", "topics", "region", "regionKey"]) {
    if (Object.hasOwn(document, field)) snapshot[field] = document[field];
  }
  return snapshot;
}

function compareSnapshot(existing, expected) {
  return SNAPSHOT_FIELDS.filter((field) => !sameValue(existing[field], expected[field]));
}

function hasAnyRevisionState(document) {
  return document.publishedRevisionId != null || document.pendingRevisionId != null ||
    document.latestRejectedRevisionId != null || document.workingRevision != null ||
    (document.revisionSequence != null && document.revisionSequence !== 0) || document.submissionLease != null;
}

function expectedPointerField(status) {
  if (status === "approved") return "publishedRevisionId";
  if (status === "pending_review") return "pendingRevisionId";
  if (status === "rejected") return "latestRejectedRevisionId";
  return "workingRevision";
}

function workingSnapshotFromLegacy(document) {
  const working = { revisionNumber: 1, editVersion: 0, title: document.title, body: document.body };
  for (const field of ["category", "topics", "region", "regionKey"]) {
    if (Object.hasOwn(document, field)) working[field] = document[field];
  }
  return working;
}

function pointerPatch(status, revisionId, document) {
  if (status === "draft") return { revisionSequence: 1, workingRevision: workingSnapshotFromLegacy(document) };
  const field = expectedPointerField(status);
  return { revisionSequence: 1, [field]: revisionId };
}

function exactFieldFilter(document, field) {
  return Object.hasOwn(document, field) ? { [field]: document[field] } : { [field]: { $exists: false } };
}

function sourceIdentityFilter(document) {
  const filter = {
    _id: document._id,
    status: document.status,
    publishedRevisionId: { $in: [null] },
    pendingRevisionId: { $in: [null] },
    latestRejectedRevisionId: { $in: [null] },
    workingRevision: { $in: [null] },
    revisionSequence: { $in: [null, 0] },
    submissionLease: { $in: [null] },
  };
  for (const field of ["author", "title", "body", "category", "topics", "region", "regionKey", "updatedAt", "reviewHistory"]) {
    Object.assign(filter, exactFieldFilter(document, field));
  }
  return filter;
}


async function writeExclusive(path, contents) {
  const handle = await open(path, "wx");
  try { await handle.writeFile(contents); await handle.sync(); }
  finally { await handle.close(); }
}

async function appendReport(reportFile, value) {
  if (reportFile) await appendFile(reportFile, `${JSON.stringify(value)}\n`, { flag: "a" });
}

async function writeBackup(collectionName, documents, backupDir) {
  const path = resolve(backupDir, `${collectionName}.ejson`);
  const temporaryPath = `${path}.tmp-${process.pid}`;
  await rm(temporaryPath, { force: true });
  const hash = createHash("sha256");
  let count = 0;
  const handle = await open(temporaryPath, "wx");
  try {
    for await (const document of documents) {
      const line = EJSON.stringify(document, { relaxed: false }) + "\n";
      hash.update(line); await handle.write(line); count += 1;
    }
    await handle.sync();
  } finally { await handle.close(); }
  await rename(temporaryPath, path);
  return { collection: collectionName, file: path, count, sha256: hash.digest("hex") };
}

async function createBackup(backupDir) {
  await mkdir(backupDir, { recursive: false });
  const knowledge = await writeBackup("knowledge", Knowledge.collection.find({}).sort({ _id: 1 }), backupDir);
  const revisions = await writeBackup("knowledgeRevisions", KnowledgeRevision.collection.find({}).sort({ _id: 1 }), backupDir);
  const manifest = { type: "aquaveda-knowledge-revision-backup", createdAt: new Date().toISOString(), database: Knowledge.db.name, collections: [knowledge, revisions] };
  await writeExclusive(resolve(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

async function preflightDocument(document) {
  if (!STATUSES.has(document.status)) return { state: "conflict", reason: "unknown-status" };
  if (document.author == null || typeof document.title !== "string" || typeof document.body !== "string") {
    return { state: "conflict", reason: "missing-required-legacy-fields" };
  }
  if (!hasAnyRevisionState(document)) {
    if (document.status === "draft") {
      const orphanCount = await KnowledgeRevision.countDocuments({ knowledgeId: document._id, revisionNumber: 1 });
      if (orphanCount > 0) return { state: "conflict", reason: "draft-has-unexpected-submitted-snapshot" };
      return { state: "eligible", snapshot: null, existingSnapshot: false };
    }
    const snapshot = snapshotFromLegacy(document);
    const count = await KnowledgeRevision.countDocuments({ knowledgeId: document._id, revisionNumber: 1 });
    if (count > 1) return { state: "conflict", reason: "duplicate-revision-number-records" };
    const existing = count === 1 ? await findKnowledgeRevisionByNumber(document._id, 1) : null;
    if (existing) {
      const mismatches = compareSnapshot(existing, snapshot);
      if (mismatches.length) return { state: "conflict", reason: "duplicate-snapshot-content-mismatch", fields: mismatches };
    }
    return { state: "eligible", snapshot, existingSnapshot: Boolean(existing) };
  }

  if (document.revisionSequence !== 1 || document.submissionLease != null) {
    return { state: "conflict", reason: "partial-or-inconsistent-revision-state" };
  }
  const expected = expectedPointerField(document.status);
  const pointers = ["publishedRevisionId", "pendingRevisionId", "latestRejectedRevisionId"];
  const wrongPointers = pointers.filter((field) => field !== expected && document[field] != null);
  if (wrongPointers.length) return { state: "conflict", reason: "multiple-or-inconsistent-parent-pointers", fields: wrongPointers };

  if (expected === "workingRevision") {
    const submittedSnapshots = await KnowledgeRevision.countDocuments({ knowledgeId: document._id });
    if (submittedSnapshots > 0) {
      return { state: "conflict", reason: "draft-has-unexpected-submitted-snapshot" };
    }
    if (!document.workingRevision || !sameValue(document.workingRevision, workingSnapshotFromLegacy(document))) {
      return { state: "conflict", reason: "working-revision-does-not-match-legacy-content" };
    }
    return { state: "migrated" };
  }

  if (document.workingRevision != null) {
    return { state: "conflict", reason: "submitted-record-has-unexpected-working-revision" };
  }

  const revisionId = document[expected];
  if (revisionId == null) return { state: "conflict", reason: "expected-parent-pointer-missing" };
  const revision = await findKnowledgeRevisionById(revisionId);
  if (!revision || String(revision.knowledgeId) !== String(document._id) || revision.revisionNumber !== 1) {
    return { state: "conflict", reason: "revision-pointer-target-missing-or-mismatched" };
  }
  const expectedSnapshot = snapshotFromLegacy(document);
  const mismatches = compareSnapshot(revision, expectedSnapshot);
  if (mismatches.length) return { state: "conflict", reason: "parent-snapshot-content-mismatch", fields: mismatches };
  return { state: "migrated" };
}

export async function migrateKnowledgeRevisions({ apply = false, backupDir = null, reportFile = null, confirmPause = false, hooks = {} } = {}) {
  if (apply && (!backupDir || !confirmPause || !reportFile)) {
    throw new Error("--apply requires --backup-dir, --report, and --confirm-knowledge-writes-paused.");
  }
  const summary = { mode: apply ? "apply" : "dry-run", scanned: 0, eligible: 0, alreadyMigrated: 0,
    insertedSnapshots: 0, reusedSnapshots: 0, attachedParents: 0, conflicted: 0, failed: 0 };
  const eligibleIds = new Set();
  const sourceFingerprints = new Map();
  if (reportFile) {
    await mkdir(dirname(resolve(reportFile)), { recursive: true });
    await writeExclusive(resolve(reportFile), `${JSON.stringify({ type: "knowledge-revision-migration", startedAt: new Date().toISOString(), mode: summary.mode })}\n`);
  }
  await appendReport(reportFile, { type: "preflight-started", at: new Date().toISOString() });

  // Full preflight precedes backup/index/data writes. It also recognizes an
  // exact orphan snapshot from an interrupted prior run as safely resumable.
  for await (const document of Knowledge.collection.find({}).sort({ _id: 1 })) {
    summary.scanned += 1;
    const result = await preflightDocument(document);
    if (result.state === "eligible") {
      summary.eligible += 1;
      eligibleIds.add(String(document._id));
      sourceFingerprints.set(String(document._id), sourceFingerprint(document));
    } else if (result.state === "migrated") {
      summary.alreadyMigrated += 1;
    } else {
      summary.conflicted += 1;
    }
    await appendReport(reportFile, { type: "preflight-record", id: String(document._id), ...result, snapshot: undefined });
  }
  await appendReport(reportFile, { type: "preflight-complete", summary: { ...summary } });
  await hooks.afterPreflight?.({ summary: { ...summary }, eligibleIds: new Set(eligibleIds) });
  if (summary.conflicted > 0) return { summary, backup: null, blocked: true };
  if (!apply) return { summary, backup: null, blocked: false };

  // Re-read once more after preflight and before the backup/index/write phase.
  // This does not replace the operator's required write pause, but narrows the
  // gap and ensures every source still matches the preflight classification.
  for await (const document of Knowledge.collection.find({}).sort({ _id: 1 })) {
    const id = String(document._id);
    if (!eligibleIds.has(id)) continue;
    const currentFingerprint = sourceFingerprint(document);
    const expectedFingerprint = sourceFingerprints.get(id);
    if (currentFingerprint !== expectedFingerprint) {
      summary.conflicted += 1;
      await appendReport(reportFile, {
        type: "preflight-drift",
        id,
        expected: "unchanged-source-snapshot",
        actual: "changed-source-snapshot",
        reason: "source-changed-between-preflight-and-apply",
      });
    }
  }
  if (summary.conflicted > 0) {
    await appendReport(reportFile, { type: "preflight-aborted", summary: { ...summary } });
    return { summary, backup: null, blocked: true };
  }

  // Backup both source and destination collections before index or data writes.
  const backup = await createBackup(resolve(backupDir));
  await appendReport(reportFile, { type: "backup-complete", backup });
  await KnowledgeRevision.createIndexes();
  await appendReport(reportFile, { type: "indexes-verified", index: "knowledge_revision_knowledge_number_unique" });

  const batch = [];
  let secondPassEligible = 0;
  for await (const document of Knowledge.collection.find({}).sort({ _id: 1 })) {
    const id = String(document._id);
    if (!eligibleIds.has(id)) continue;
    const preflight = await preflightDocument(document);
    if (preflight.state === "migrated") {
      secondPassEligible += 1;
      summary.alreadyMigrated += 1;
      await appendReport(reportFile, { type: "record-already-migrated", id, phase: "apply-recheck" });
      continue;
    }
    if (preflight.state !== "eligible") {
      summary.conflicted += 1;
      await appendReport(reportFile, { type: "record-conflict", id, reason: "source-changed-after-preflight" });
      break;
    }
    secondPassEligible += 1;
    batch.push({ document, snapshot: preflight.snapshot, existingSnapshot: preflight.existingSnapshot });
    if (batch.length >= BATCH_SIZE) {
      await applyBatch(batch, summary, reportFile); batch.length = 0;
      if (summary.failed || summary.conflicted) break;
    }
  }
  if (batch.length && summary.failed === 0 && summary.conflicted === 0) await applyBatch(batch, summary, reportFile);
  const complete = summary.failed === 0 && summary.conflicted === 0 &&
    secondPassEligible === summary.eligible &&
    summary.attachedParents + summary.alreadyMigrated === summary.scanned;
  const result = { summary, backup, blocked: !complete };
  await appendReport(reportFile, { type: complete ? "migration-complete" : "migration-stopped", completedAt: new Date().toISOString(), ...result });
  return result;
}

async function applyBatch(items, summary, reportFile) {
  for (const { document, snapshot, existingSnapshot } of items) {
    try {
      let revision = null;
      if (document.status !== "draft") {
        revision = existingSnapshot ? await findKnowledgeRevisionByNumber(document._id, 1) : null;
        if (revision) {
          const mismatches = compareSnapshot(revision, snapshot);
          if (mismatches.length) {
            summary.conflicted += 1;
            await appendReport(reportFile, { type: "record-conflict", id: String(document._id), reason: "duplicate-snapshot-content-mismatch", fields: mismatches });
            return;
          }
          summary.reusedSnapshots += 1;
        } else {
          try {
            revision = await insertKnowledgeRevision(snapshot);
            summary.insertedSnapshots += 1;
          } catch (error) {
            if (error?.code !== 11000) throw error;
            revision = await findKnowledgeRevisionByNumber(document._id, 1);
            if (!revision) throw error;
            const mismatches = compareSnapshot(revision, snapshot);
            if (mismatches.length) {
              summary.conflicted += 1;
              await appendReport(reportFile, { type: "record-conflict", id: String(document._id), reason: "duplicate-snapshot-content-mismatch", fields: mismatches });
              return;
            }
            summary.reusedSnapshots += 1;
          }
        }
      }

      const patch = pointerPatch(document.status, revision?._id ?? null, document);
      const update = await Knowledge.collection.updateOne(sourceIdentityFilter(document), { $set: patch });
      if (update.modifiedCount === 1) {
        summary.attachedParents += 1;
        await appendReport(reportFile, { type: "record-migrated", id: String(document._id), revisionId: revision ? String(revision._id) : null, status: document.status });
        continue;
      }

      const latest = await Knowledge.collection.findOne({ _id: document._id });
      const expected = pointerPatch(document.status, revision?._id ?? null, document);
      const exact = latest && latest.revisionSequence === 1 &&
        Object.entries(expected).every(([key, value]) => sameValue(latest[key], value)) &&
        sameValue(latest.title, document.title) && sameValue(latest.body, document.body) &&
        sameValue(latest.reviewHistory, document.reviewHistory);
      if (exact) {
        summary.alreadyMigrated += 1;
        await appendReport(reportFile, { type: "record-already-migrated", id: String(document._id), revisionId: revision ? String(revision._id) : null });
      } else {
        summary.conflicted += 1;
        await appendReport(reportFile, { type: "record-conflict", id: String(document._id), reason: "parent-changed-during-migration" });
        return;
      }
    } catch (error) {
      summary.failed += 1;
      await appendReport(reportFile, { type: "record-failed", id: String(document._id), error: error?.name ?? "Error" });
      return;
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await connectDB();
  try {
    const result = await migrateKnowledgeRevisions(args);
    console.log(JSON.stringify(result, null, 2));
    if (result.blocked) process.exitCode = 2;
  } finally { await disconnectDB(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[migrate-knowledge-revisions] failed: ${error?.name ?? "Error"}: ${error?.message ?? "unknown"}`);
    process.exitCode = 1;
  });
}