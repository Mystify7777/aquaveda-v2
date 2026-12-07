import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Review decisions remain append-only. The revision fields are optional
 * only for legacy decisions made before immutable submitted snapshots existed.
 */
const reviewHistoryEntrySchema = new Schema(
  {
    decision: { type: String, enum: ["approved", "rejected"], required: true },
    reviewer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    feedback: {
      type: String,
      validate: {
        validator(value) {
          return this.decision !== "rejected" || (typeof value === "string" && value.trim().length > 0);
        },
        message: "feedback is required and must be non-empty when decision is 'rejected'",
      },
    },
    timestamp: { type: Date, required: true, default: Date.now },
    revisionId: { type: Schema.Types.ObjectId, ref: "KnowledgeRevision", immutable: true },
    revisionNumber: { type: Number, min: 1, immutable: true },
  },
  { _id: true },
);

const workingRevisionSchema = new Schema(
  {
    revisionNumber: { type: Number, required: true, min: 1 },
    editVersion: { type: Number, required: true, min: 0, default: 0 },
    title: { type: String, required: true },
    body: { type: String, required: true },
    category: { type: String, default: undefined },
    topics: { type: [String], default: undefined },
    region: { type: String, default: undefined },
    regionKey: { type: String, default: undefined },
  },
  { _id: false, id: false },
);

const submissionLeaseSchema = new Schema(
  {
    submissionId: { type: String, required: true },
    revisionNumber: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, required: true },
  },
  { _id: false, id: false },
);

const KNOWLEDGE_STATUSES = ["draft", "pending_review", "approved", "rejected"];

const knowledgeSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true },
    region: { type: String, default: "" },
    regionKey: { type: String, default: "" },
    category: { type: String, trim: true },
    topics: { type: [String], default: [] },
    status: { type: String, enum: KNOWLEDGE_STATUSES, required: true, default: "draft" },
    author: { type: Schema.Types.ObjectId, ref: "User", required: true, immutable: true },
    reviewHistory: { type: [reviewHistoryEntrySchema], default: [] },
    publishedRevisionId: { type: Schema.Types.ObjectId, ref: "KnowledgeRevision", default: null },
    workingRevision: { type: workingRevisionSchema, default: undefined },
    pendingRevisionId: { type: Schema.Types.ObjectId, ref: "KnowledgeRevision", default: null },
    latestRejectedRevisionId: { type: Schema.Types.ObjectId, ref: "KnowledgeRevision", default: null },
    revisionSequence: { type: Number, min: 0, default: 0 },
    submissionLease: { type: submissionLeaseSchema, default: undefined },
  },
  { timestamps: true },
);

knowledgeSchema.index({ status: 1 });
knowledgeSchema.index({ author: 1 });
knowledgeSchema.index({ title: "text", body: "text" }, { name: "knowledge_title_body_text" });
knowledgeSchema.index({ status: 1, category: 1, regionKey: 1, updatedAt: -1, _id: 1 }, { name: "knowledge_approved_category_region_page" });
knowledgeSchema.index({ status: 1, topics: 1, updatedAt: -1, _id: 1 }, { name: "knowledge_approved_topic_page" });

export const Knowledge = mongoose.model("Knowledge", knowledgeSchema);
export default Knowledge;