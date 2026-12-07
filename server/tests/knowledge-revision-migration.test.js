import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { before, after, beforeEach } from "node:test";
import mongoose from "mongoose";

import { Knowledge } from "../src/models/Knowledge.js";
import { KnowledgeRevision } from "../src/models/KnowledgeRevision.js";
import { migrateKnowledgeRevisions } from "../scripts/migrate-knowledge-revisions.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";

let backupRoot;

before(async () => {
  await setupTestDb();
  backupRoot = await mkdtemp(path.join(os.tmpdir(), "aquaveda-knowledge-revision-"));
});

after(async () => {
  if (backupRoot) await rm(backupRoot, { recursive: true, force: true });
  await teardownTestDb();
});

beforeEach(async () => {
  await clearCollections();
});

function legacyKnowledge(status, overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    title: "Legacy article title",
    body: "Legacy article body stays byte-for-byte unchanged.",
    author: new mongoose.Types.ObjectId(),
    status,
    category: "water_conservation",
    topics: ["rainwater_harvesting"],
    region: "Bihar",
    regionKey: "bihar",
    reviewHistory: status === "approved"
      ? [{ decision: "approved", reviewer: new mongoose.Types.ObjectId(), timestamp: new Date("2026-01-01T00:00:00.000Z") }]
      : [],
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-02-01T00:00:00.000Z"),
    ...overrides,
  };
}

test("dry-run classifies legacy states and performs no writes", async () => {
  const docs = [
    legacyKnowledge("draft"),
    legacyKnowledge("pending_review"),
    legacyKnowledge("approved"),
    legacyKnowledge("rejected"),
  ];
  await Knowledge.collection.insertMany(docs);

  const result = await migrateKnowledgeRevisions();
  assert.equal(result.blocked, false);
  assert.equal(result.summary.scanned, 4);
  assert.equal(result.summary.eligible, 4);
  assert.equal(await KnowledgeRevision.countDocuments({}), 0);

  const afterDocs = await Knowledge.collection.find({}).toArray();
  for (const doc of docs) {
    const afterDoc = afterDocs.find((entry) => String(entry._id) === String(doc._id));
    assert.equal(afterDoc.workingRevision, undefined);
    assert.equal(afterDoc.publishedRevisionId, undefined);
    assert.equal(afterDoc.pendingRevisionId, undefined);
    assert.equal(afterDoc.latestRejectedRevisionId, undefined);
    assert.equal(afterDoc.status, doc.status);
    assert.equal(afterDoc.body, doc.body);
    assert.deepEqual(afterDoc.reviewHistory, doc.reviewHistory);
  }
});

test("apply requires backup, report and explicit write-pause acknowledgement", async () => {
  await assert.rejects(
    migrateKnowledgeRevisions({ apply: true }),
    /--apply requires --backup-dir, --report, and --confirm-knowledge-writes-paused/,
  );
});

test("apply creates snapshots only for submitted states and initializes drafts as working copies", async () => {
  const docs = [
    legacyKnowledge("draft"),
    legacyKnowledge("pending_review"),
    legacyKnowledge("approved"),
    legacyKnowledge("rejected"),
  ];
  await Knowledge.collection.insertMany(docs);
  const backupDir = path.join(backupRoot, "complete-run");
  const reportFile = path.join(backupRoot, "complete-run.jsonl");

  const result = await migrateKnowledgeRevisions({
    apply: true,
    backupDir,
    reportFile,
    confirmPause: true,
  });

  assert.equal(result.blocked, false);
  assert.equal(result.summary.attachedParents, 4);
  assert.equal(result.summary.insertedSnapshots, 3);
  assert.equal(await KnowledgeRevision.countDocuments({}), 3);

  const manifest = JSON.parse(await readFile(path.join(backupDir, "manifest.json"), "utf8"));
  assert.equal(manifest.collections.length, 2);
  assert.equal(manifest.collections.find((entry) => entry.collection === "knowledge").count, 4);
  assert.match(manifest.collections.find((entry) => entry.collection === "knowledge").sha256, /^[a-f0-9]{64}$/);
  assert.match(manifest.collections.find((entry) => entry.collection === "knowledgeRevisions").sha256, /^[a-f0-9]{64}$/);

  for (const doc of docs) {
    const migrated = await Knowledge.collection.findOne({ _id: doc._id });
    assert.equal(migrated.status, doc.status);
    assert.equal(migrated.title, doc.title);
    assert.equal(migrated.body, doc.body);
    assert.deepEqual(migrated.reviewHistory, doc.reviewHistory);
    assert.equal(migrated.revisionSequence, 1);
    if (doc.status === "draft") {
      assert.equal(migrated.workingRevision.revisionNumber, 1);
      assert.equal(migrated.workingRevision.editVersion, 0);
      assert.equal(migrated.publishedRevisionId ?? null, null);
      assert.equal(await KnowledgeRevision.countDocuments({ knowledgeId: doc._id }), 0);
    } else {
      const field = doc.status === "approved" ? "publishedRevisionId"
        : doc.status === "pending_review" ? "pendingRevisionId"
        : "latestRejectedRevisionId";
      assert.ok(migrated[field]);
      const snapshot = await KnowledgeRevision.findById(migrated[field]).lean();
      assert.equal(String(snapshot.knowledgeId), String(doc._id));
      assert.equal(snapshot.revisionNumber, 1);
      assert.equal(snapshot.authorId.toString(), doc.author.toString());
      assert.equal(snapshot.body, doc.body);
      assert.equal(snapshot.submittedAt, null);
      assert.equal(snapshot.submissionId, null);
      assert.equal(snapshot.legacySourceUpdatedAt.toISOString(), doc.updatedAt.toISOString());
    }
  }
});

test("exact pre-existing orphan snapshot is reused, not overwritten or deleted", async () => {
  const doc = legacyKnowledge("pending_review");
  await Knowledge.collection.insertOne(doc);
  const snapshotId = new mongoose.Types.ObjectId();
  await KnowledgeRevision.collection.insertOne({
    _id: snapshotId,
    knowledgeId: doc._id,
    revisionNumber: 1,
    authorId: doc.author,
    title: doc.title,
    body: doc.body,
    category: doc.category,
    topics: doc.topics,
    region: doc.region,
    regionKey: doc.regionKey,
    submittedAt: null,
    submissionId: null,
    legacySourceUpdatedAt: doc.updatedAt,
    createdAt: new Date("2026-02-02T00:00:00.000Z"),
  });
  const backupDir = path.join(backupRoot, "reuse-run");
  const reportFile = path.join(backupRoot, "reuse-run.jsonl");

  const result = await migrateKnowledgeRevisions({
    apply: true,
    backupDir,
    reportFile,
    confirmPause: true,
  });
  assert.equal(result.blocked, false);
  assert.equal(result.summary.reusedSnapshots, 1);
  assert.equal(result.summary.insertedSnapshots, 0);
  const updated = await Knowledge.collection.findOne({ _id: doc._id });
  assert.equal(updated.pendingRevisionId.toString(), snapshotId.toString());
  const saved = await KnowledgeRevision.findById(snapshotId).lean();
  assert.equal(saved.createdAt.toISOString(), "2026-02-02T00:00:00.000Z");
});

test("mismatched orphan snapshot fails preflight closed without modifying parent or snapshot", async () => {
  const doc = legacyKnowledge("approved");
  await Knowledge.collection.insertOne(doc);
  const snapshot = {
    knowledgeId: doc._id,
    revisionNumber: 1,
    authorId: doc.author,
    title: doc.title,
    body: "Different immutable body",
    category: doc.category,
    topics: doc.topics,
    region: doc.region,
    regionKey: doc.regionKey,
    submittedAt: null,
    submissionId: null,
    legacySourceUpdatedAt: doc.updatedAt,
  };
  await KnowledgeRevision.create(snapshot);
  const before = await Knowledge.collection.findOne({ _id: doc._id });
  const result = await migrateKnowledgeRevisions();
  assert.equal(result.blocked, true);
  assert.equal(result.summary.conflicted, 1);
  const afterDoc = await Knowledge.collection.findOne({ _id: doc._id });
  assert.deepEqual(afterDoc, before);
  const existing = await KnowledgeRevision.findOne({ knowledgeId: doc._id }).lean();
  assert.equal(existing.body, "Different immutable body");
});

test("draft with an unexpected submitted snapshot fails closed", async () => {
  const doc = legacyKnowledge("draft");
  await Knowledge.collection.insertOne({
    ...doc,
    revisionSequence: 1,
    workingRevision: {
      revisionNumber: 1,
      editVersion: 0,
      title: doc.title,
      body: doc.body,
      category: doc.category,
      topics: doc.topics,
      region: doc.region,
      regionKey: doc.regionKey,
    },
  });
  await KnowledgeRevision.collection.insertOne({
    knowledgeId: doc._id,
    revisionNumber: 1,
    authorId: doc.author,
    title: doc.title,
    body: doc.body,
    submittedAt: null,
    submissionId: null,
    legacySourceUpdatedAt: doc.updatedAt,
    createdAt: new Date(),
  });

  const result = await migrateKnowledgeRevisions();
  assert.equal(result.blocked, true);
  assert.equal(result.summary.conflicted, 1);
});

test("submitted record with an unexpected working copy fails closed", async () => {
  const doc = legacyKnowledge("approved");
  const revisionId = new mongoose.Types.ObjectId();
  await KnowledgeRevision.collection.insertOne({
    _id: revisionId,
    knowledgeId: doc._id,
    revisionNumber: 1,
    authorId: doc.author,
    title: doc.title,
    body: doc.body,
    category: doc.category,
    topics: doc.topics,
    region: doc.region,
    regionKey: doc.regionKey,
    submittedAt: null,
    submissionId: null,
    legacySourceUpdatedAt: doc.updatedAt,
    createdAt: new Date(),
  });
  await Knowledge.collection.insertOne({
    ...doc,
    revisionSequence: 1,
    publishedRevisionId: revisionId,
    workingRevision: {
      revisionNumber: 2,
      editVersion: 0,
      title: "Unexpected working copy",
      body: doc.body,
    },
  });

  const result = await migrateKnowledgeRevisions();
  assert.equal(result.blocked, true);
  assert.equal(result.summary.conflicted, 1);
});

test("unknown legacy status fails closed", async () => {
  const doc = legacyKnowledge("unrecognized");
  await Knowledge.collection.insertOne(doc);
  const result = await migrateKnowledgeRevisions();
  assert.equal(result.blocked, true);
  assert.equal(result.summary.conflicted, 1);
  const unchanged = await Knowledge.collection.findOne({ _id: doc._id });
  assert.equal(unchanged.status, "unrecognized");
  assert.equal(unchanged.revisionSequence ?? 0, 0);
});

test("rerunning after a completed migration is idempotent", async () => {
  const doc = legacyKnowledge("approved");
  await Knowledge.collection.insertOne(doc);
  const first = await migrateKnowledgeRevisions({
    apply: true,
    backupDir: path.join(backupRoot, "idempotent-first"),
    reportFile: path.join(backupRoot, "idempotent-first.jsonl"),
    confirmPause: true,
  });
  assert.equal(first.blocked, false);
  const migrated = await Knowledge.collection.findOne({ _id: doc._id });
  const pointer = migrated.publishedRevisionId.toString();

  const second = await migrateKnowledgeRevisions();
  assert.equal(second.blocked, false);
  assert.equal(second.summary.eligible, 0);
  assert.equal(second.summary.alreadyMigrated, 1);
  assert.equal(await KnowledgeRevision.countDocuments({ knowledgeId: doc._id }), 1);
  const after = await Knowledge.collection.findOne({ _id: doc._id });
  assert.equal(after.publishedRevisionId.toString(), pointer);
});

test("apply detects parent changes after preflight and before backup/index/writes", async () => {
  const doc = legacyKnowledge("approved");
  await Knowledge.collection.insertOne(doc);

  const backupDir = path.join(backupRoot, "mid-preflight-change");
  const reportFile = path.join(backupRoot, "mid-preflight-change.jsonl");
  const result = await migrateKnowledgeRevisions({
    apply: true,
    backupDir,
    reportFile,
    confirmPause: true,
    hooks: {
      afterPreflight: async () => {
        await Knowledge.collection.updateOne(
          { _id: doc._id },
          { $set: { body: "concurrent writer changed body" } },
        );
      },
    },
  });

  assert.equal(result.blocked, true);
  assert.equal(result.summary.conflicted, 1);
  assert.equal(result.backup, null);
  assert.equal(await KnowledgeRevision.countDocuments({ knowledgeId: doc._id }), 0);
  const current = await Knowledge.collection.findOne({ _id: doc._id });
  assert.equal(current.body, "concurrent writer changed body");
  assert.equal(current.publishedRevisionId ?? null, null);
  assert.equal(current.status, doc.status);
});

test("rejected and pending history are preserved without fabricated revision references", async () => {
  const reviewer = new mongoose.Types.ObjectId();
  const rejected = legacyKnowledge("rejected", {
    reviewHistory: [
      {
        decision: "rejected",
        reviewer,
        feedback: "Please add source details.",
        timestamp: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  });
  await Knowledge.collection.insertOne(rejected);
  const result = await migrateKnowledgeRevisions({
    apply: true,
    backupDir: path.join(backupRoot, "history"),
    reportFile: path.join(backupRoot, "history.jsonl"),
    confirmPause: true,
  });
  assert.equal(result.blocked, false);
  const updated = await Knowledge.collection.findOne({ _id: rejected._id });
  assert.equal(updated.reviewHistory.length, 1);
  assert.equal(updated.reviewHistory[0].decision, "rejected");
  assert.equal(updated.reviewHistory[0].feedback, "Please add source details.");
  assert.equal(updated.reviewHistory[0].revisionId ?? null, null);
  assert.equal(updated.reviewHistory[0].revisionNumber ?? null, null);
});
