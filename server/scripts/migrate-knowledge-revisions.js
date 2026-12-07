import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EJSON } from "bson";

import { connectDB, disconnectDB } from "../src/config/db.js";
import { Knowledge } from "../src/models/Knowledge.js";
import { KnowledgeRevision } from "../src/models/KnowledgeRevision.js";

const BATCH_SIZE = 250;
const STATUSES = new Set(["draft", "pending_review", "approved", "rejected"]);
const SNAPSHOT_FIELDS = ["knowledgeId", "revisionNumber", "authorId", "title", "body", "category", "topics", "region", "regionKey", "submittedAt", "submissionId", "legacySourceUpdatedAt"];

function parseArgs(argv) {
  const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  return {
    apply: argv.includes("--apply"),
    backupDir: value("--backup-dir"),
    reportFile: value("--report"),
    confirmPause: argv.includes("--confirm-knowledge-writes-paused"),
  };
}

function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && value._bsontype === "ObjectId") return String(value);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function sameValue(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function snapshotFromLegacy(document) {
  return {
    knowledgeId: document._id,
    revisionNumber: 1,
    authorId: document.author,
    title: document.title,
    body: document.body,
    category: document.category ?? null,
    topics: Array.isArray(document.topics) ? document.topics : [],
    region: document.region ?? "",
    regionKey: document.regionKey ?? "",
    submittedAt: null,
    submissionId: null,
    legacySourceUpdatedAt: document.updatedAt instanceof Date ? document.updatedAt : null,
  };
}

function compareSnapshot(existing, expected) {
  const mismatches = [];
  for (const field of SNAPSHOT_FIELDS) {
    if (!sameValue(existing[field], expected[field])) mismatches.push(field);
  }
  return mismatches;
}

function pointerPatch(status, revisionId, document) {
  const set = { revisionSequence: 1 };
  if (status === "approved") set.publishedRevisionId = revisionId;
  else if (status === "pending_review") set.pendingRevisionId = revisionId;
  else if (status === "rejected") set.latestRejectedRevisionId = revisionId;
  else if (status === "draft") {
    set.workingRevision = {
      revisionNumber: 1,
      editVersion: 0,
      title: document.title,
      body: document.body,
      category: document.category ?? null,
      topics: Array.isArray(document.topics) ? document.topics : [],
      region: document.region ?? "",
      regionKey: document.regionKey ?? "",
    };
  }
  return set;
}

function sourceIdentityFilter(document) {
  return {
    _id: document._id,
    status: document.status,
    author: document.author,
    title: document.title,
    body: document.body,
    category: document.category ?? null,
    topics: Array.isArray(document.topics) ? document.topics : [],
    region: document.region ?? "",
    regionKey: document.regionKey ?? "",
    publishedRevisionId: { $in: [null] },
    pendingRevisionId: { $in: [null] },
    latestRejectedRevisionId: { $in: [null] },
    workingRevision: { $exists: false },
    revisionSequence: { $in: [null, 0] },
  };
}

async function writeExclusive(path, contents) {
  const handle = await open(path, "wx");
  try { await handle.writeFile(contents); await handle.sync(); }
  finally { await handle.close(); }
}

async function writeBackup(collectionName, documents, backupDir) {
  const path = resolve(backupDir, `${collectionName}.ejson`);
  const temp = `${path}.tmp-${process.pid}`;
  await rm(temp, { force: true });
  const hash = createHash("sha256");
  let count = 0;
  const handle = await open(temp, "wx");
  try {
    for await (const document of documents) {
      const line = EJSON.stringify(document, { relaxed: false }) + "\n";
      hash.update(line);
      await handle.write(line);
      count += 1;
    }
    await handle.sync();
  } finally { await handle.close(); }
  await rename(temp, path);
  return { collection: collectionName, file: path, count, sha256: hash.digest("hex") };
}

async function createBackup(backupDir) {
  await mkdir(backupDir, { recursive: false });
  const knowledge = await writeBackup("knowledge", Knowledge.collection.find({}).sort({ _id: 1 }), backupDir);
  const revisions = await writeBackup("knowledgeRevisions", KnowledgeRevision.collection.find({}).sort({ _id: 1 }), backupDir);
  const manifest = {
    type: "aquaveda-knowledge-revision-backup",
    createdAt: new Date().toISOString(),
    database: Knowledge.db.name,
    collections: [knowledge, revisions],
  };
  await writeExclusive(resolve(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

export async function migrateKnowledgeRevisions({ apply = false, backupDir = null, reportFile = null, confirmPause = false } = {}) {
  if (apply && (!backupDir || !confirmPause || !reportFile)) {
    throw new Error("--apply requires --backup-dir, --report, and --confirm-knowledge-writes-paused.");
  }

  const summary = {
    mode: apply ? "apply" : "dry-run",
    scanned: 0,
    eligible: 0,
    alreadyMigrated: 0,
    insertedSnapshots: 0,
    reusedSnapshots: 0,
    attachedParents: 0,
    conflicted: 0,
    failed: 0,
  };
  const records = [];
  let backupManifest = null;

  if (apply) {
    // The backup directory must be new. Both collections are backed up before any data writes.
    backupManifest = await createBackup(backupDir);
  }

  // Ensure the duplicate arbiter exists before processing any records.
  if (apply) await KnowledgeRevision.createIndexes();

  const cursor = Knowledge.collection.find({}).sort({ _id: 1 });
  const batch = [];
  for await (const document of cursor) {
    summary.scanned += 1;
    const status = document.status;
    if (!STATUSES.has(status)) {
      summary.conflicted += 1;
      records.push({ id: String(document._id), result: "conflict", reason: "unknown-status", status });
      continue;
    }

    const hasRevisionState = Boolean(
      document.publishedRevisionId || document.pendingRevisionId || document.latestRejectedRevisionId || document.workingRevision || document.revisionSequence
    );
    if (hasRevisionState) {
      const expectedPointer = status === "approved" ? "publishedRevisionId" : status === "pending_review" ? "pendingRevisionId" : status === "rejected" ? "latestRejectedRevisionId" : "workingRevision";
      const correct = (expectedPointer === "workingRevision" && document.workingRevision?.revisionNumber === 1) ||
        (expectedPointer !== "workingRevision" && document[expectedPointer]);
      const otherPointers = ["publishedRevisionId", "pendingRevisionId", "latestRejectedRevisionId"].filter((field) => field !== expectedPointer && document[field]);
      if (correct && otherPointers.length === 0 && document.revisionSequence === 1) {
        summary.alreadyMigrated += 1;
        records.push({ id: String(document._id), result: "already-migrated" });
      } else {
        summary.conflicted += 1;
        records.push({ id: String(document._id), result: "conflict", reason: "partial-or-inconsistent-revision-state" });
      }
      continue;
    }

    summary.eligible += 1;
    const snapshot = snapshotFromLegacy(document);
    const pointers = pointerPatch(status, null, document);
    if (!apply) {
      records.push({ id: String(document._id), result: "would-migrate", status, revisionNumber: 1 });
      continue;
    }
    batch.push({ document, snapshot, pointers });
    if (batch.length >= BATCH_SIZE) {
      await applyBatch(batch, summary, records);
      batch.length = 0;
    }
  }

  if (apply && batch.length > 0) await applyBatch(batch, summary, records);
  const report = {
    type: "knowledge-revision-migration-report",
    completedAt: new Date().toISOString(),
    summary,
    backup: backupManifest,
    records,
  };
  if (reportFile) await writeExclusive(resolve(reportFile), JSON.stringify(report, null, 2) + "\n");
  return report;
}

async function applyBatch(items, summary, records) {
  for (const { document, snapshot, pointers } of items) {
    let revisionId;
    try {
      try {
        const created = await KnowledgeRevision.create({ ...snapshot });
        revisionId = created._id;
        summary.insertedSnapshots += 1;
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const existing = await KnowledgeRevision.findOne({ knowledgeId: document._id, revisionNumber: 1 }).lean();
        if (!existing) throw error;
        const mismatches = compareSnapshot(existing, snapshot);
        if (mismatches.length > 0) {
          summary.conflicted += 1;
          records.push({ id: String(document._id), result: "conflict", reason: "duplicate-snapshot-content-mismatch", fields: mismatches });
          continue;
        }
        revisionId = existing._id;
        summary.reusedSnapshots += 1;
      }

      const patch = pointerPatch(document.status, revisionId, document);
      const update = await Knowledge.collection.updateOne(sourceIdentityFilter(document), { $set: patch });
      if (update.modifiedCount === 1) {
        summary.attachedParents += 1;
        records.push({ id: String(document._id), result: "migrated", revisionId: String(revisionId), status: document.status });
        continue;
      }

      // A resume after a previous successful attach is idempotent only if every
      // expected pointer and preserved root value is already present.
      const latest = await Knowledge.collection.findOne({ _id: document._id });
      const expected = pointerPatch(document.status, revisionId, document);
      const match = latest && Object.entries(expected).every(([key, value]) => sameValue(latest[key], value));
      if (match && latest.revisionSequence === 1) {
        summary.alreadyMigrated += 1;
        records.push({ id: String(document._id), result: "already-migrated-after-race", revisionId: String(revisionId) });
      } else {
        summary.conflicted += 1;
        records.push({ id: String(document._id), result: "conflict", reason: "parent-changed-during-migration" });
      }
    } catch (error) {
      summary.failed += 1;
      records.push({ id: String(document._id), result: "failed", error: error?.name ?? "Error" });
    }
  }
}

function sameValue(left, right) { return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right)); }

function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && value._bsontype === "ObjectId") return String(value);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await connectDB();
  try {
    const report = await migrateKnowledgeRevisions(args);
    console.log(JSON.stringify({ ...report, records: undefined }, null, 2));
    if (report.summary.conflicted || report.summary.failed) process.exitCode = 2;
  } finally { await disconnectDB(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[migrate-knowledge-revisions] failed: ${error?.name ?? "Error"}: ${error?.message ?? "unknown"}`);
    process.exitCode = 1;
  });
}