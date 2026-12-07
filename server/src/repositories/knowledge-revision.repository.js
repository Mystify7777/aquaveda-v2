import { KnowledgeRevision } from "../models/KnowledgeRevision.js";

/**
 * Insert/read-only persistence boundary for submitted Knowledge snapshots.
 * There intentionally are no update, replace, upsert or delete methods here.
 * The guarded orphan collector will receive the sole deletion capability in
 * its later dedicated implementation milestone.
 */
export async function insertKnowledgeRevision(snapshot) {
  const revision = new KnowledgeRevision(snapshot);
  return revision.save();
}

export async function findKnowledgeRevisionById(revisionId) {
  return KnowledgeRevision.findById(revisionId).lean();
}

export async function findKnowledgeRevisionByNumber(knowledgeId, revisionNumber) {
  return KnowledgeRevision.findOne({ knowledgeId, revisionNumber }).lean();
}

export async function listKnowledgeRevisions(knowledgeId) {
  return KnowledgeRevision.find({ knowledgeId })
    .sort({ revisionNumber: 1 })
    .lean();
}