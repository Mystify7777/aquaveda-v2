import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Immutable snapshot of the exact Knowledge content submitted for review.
 * This model exposes no update/replace/upsert/delete API. Repository writes
 * are insert-only; parent pointers live on Knowledge. Mongoose immutable
 * fields are defense-in-depth, not a substitute for service boundaries.
 */
const knowledgeRevisionSchema = new Schema(
  {
    knowledgeId: { type: Schema.Types.ObjectId, ref: "Knowledge", required: true, immutable: true },
    revisionNumber: { type: Number, required: true, min: 1, immutable: true },
    authorId: { type: Schema.Types.ObjectId, ref: "User", required: true, immutable: true },
    title: { type: String, required: true, immutable: true },
    // Exact body string is source of truth, including asset:<opaque-id> refs.
    body: { type: String, required: true, immutable: true },
    category: { type: String, default: undefined, immutable: true },
    topics: { type: [String], default: undefined, immutable: true },
    region: { type: String, default: undefined, immutable: true },
    regionKey: { type: String, default: undefined, immutable: true },
    submittedAt: { type: Date, default: null, immutable: true },
    // UUID for new client submissions; migrated legacy snapshots retain null.
    submissionId: { type: String, default: null, immutable: true },
    legacySourceUpdatedAt: { type: Date, default: null, immutable: true },
    createdAt: { type: Date, required: true, default: Date.now, immutable: true },
  },
  { versionKey: false, timestamps: false, strict: "throw" },
);

knowledgeRevisionSchema.index({ knowledgeId: 1, revisionNumber: 1 }, { unique: true, name: "knowledge_revision_knowledge_number_unique" });
knowledgeRevisionSchema.index({ knowledgeId: 1, revisionNumber: -1 }, { name: "knowledge_revision_parent_number" });

export const KnowledgeRevision = mongoose.model("KnowledgeRevision", knowledgeRevisionSchema);
export default KnowledgeRevision;