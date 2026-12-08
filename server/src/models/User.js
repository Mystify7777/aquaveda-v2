import mongoose from "mongoose";
import {
  AFFILIATION_MAX_LENGTH,
  EXPERIENCE_MAX_LENGTH,
  EXPERTISE_VALUES,
  REFERENCE_MAX_LENGTH,
} from "../domain/expert-application-submission.js";
import { ACCOUNT_STATES } from "../domain/account-state.js";
import {
  RESTRICTION_KINDS,
  SAFE_REASON_MAX_LENGTH,
  validateAccountRecord,
} from "../domain/account-restriction.js";

const { Schema } = mongoose;

/**
 * User
 *
 * Identity and role anchor for every other collection. This milestone
 * persists the shape only — registration, login, password hashing, and
 * role-assignment mechanisms belong to the Authentication/Governance
 * milestone (out of scope here; see docs/architecture/decision-register.md D-2).
 *
 * Schema-enforceable constraints (this file):
 * - required fields, type correctness
 * - `email` uniqueness (via index)
 * - `role` enum membership
 * - `accountState` lifecycle enum, defaulting to ACTIVE
 * - `accountRestriction` / `accountStateChangedAt`: current restriction
 *   metadata and the valid (state, restriction) combinations
 *   (`domain/account-restriction.js`). Governance HISTORY is not stored here
 * - `bio` max length
 * - `passwordHash` excluded from default query projection and from JSON
 *   serialization
 *
 * NOT enforced here (service-layer / Authentication milestone):
 * - how a password is hashed, verified, or rotated
 * - how a user is granted ADMIN (#89). EXPERT is granted only through
 *   an approved `expertApplication` (#91, expert-application.service.js)
 * - governance mutation semantics and audit history, which belong to the
 *   focused follow-up issues after #168
 */

const BIO_MAX_LENGTH = 500; // No approved document specifies this number.
// A V2-level implementation placeholder only — not a locked domain
// decision. Reasonable to keep for now (prevents unbounded free text),
// but should not be treated as authoritative; revisit if any future
// milestone needs a different bound.

/**
 * User.expertApplication (#91)
 *
 * Embedded on User (not a new collection) so that approval can flip
 * `role` and `expertApplication.status` in ONE conditional atomic
 * write — the two can never diverge and no transaction is needed
 * (ADR-0005/0006). Absence of the subdocument = never applied.
 *
 * Lifecycle (enforced in expert-application.service.js, not here):
 *   none -> pending, pending -> approved | rejected, rejected -> pending.
 *   `approved` is terminal.
 *
 * `history` is append-only and holds EVERY transition including the
 * initial `null -> pending`. Actor identity lives only in history
 * entries — no flat reviewer/verifiedBy field (ADR-0005 §3).
 */
const EXPERT_APPLICATION_STATUSES = ["pending", "approved", "rejected"];
const EXPERT_NOTE_MAX_LENGTH = 500;

/**
 * Application submission (EXP-L9+, design doc). Embedded on the `-> pending`
 * history entry only, so each attempt keeps what was actually submitted.
 * Deliberately NOT `required` anywhere: legacy entries have none, and the
 * apply service (via validateSubmission) guarantees it for every new write.
 * `acknowledgement.textSha256` is computed server-side from the retained
 * immutable text for `version`; the client only ever supplies `version`.
 */
const expertSubmissionSchema = new Schema(
  {
    expertiseAreas: { type: [{ type: String, enum: EXPERTISE_VALUES }], default: [] },
    experience: { type: String, maxlength: EXPERIENCE_MAX_LENGTH },
    affiliation: { type: String, maxlength: AFFILIATION_MAX_LENGTH },
    references: { type: [{ type: String, maxlength: REFERENCE_MAX_LENGTH }], default: [] },
    acknowledgement: {
      type: new Schema(
        {
          version: { type: Number, required: true },
          textSha256: { type: String, required: true },
          acceptedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
  },
  { _id: false },
);

const expertApplicationHistoryEntrySchema = new Schema(
  {
    fromStatus: {
      type: String,
      enum: [null, ...EXPERT_APPLICATION_STATUSES],
      default: null,
    },
    toStatus: {
      type: String,
      enum: EXPERT_APPLICATION_STATUSES,
      required: true,
    },
    actor: { type: Schema.Types.ObjectId, ref: "User", required: true },
    note: { type: String, trim: true, maxlength: EXPERT_NOTE_MAX_LENGTH },
    submission: { type: expertSubmissionSchema, default: undefined },
    timestamp: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const expertApplicationSchema = new Schema(
  {
    status: {
      type: String,
      enum: EXPERT_APPLICATION_STATUSES,
      required: true,
    },
    history: { type: [expertApplicationHistoryEntrySchema], default: [] },
  },
  { _id: false },
);

// Current restriction only (MUTED / HARD_SUSPENDED). History is #172.
const accountRestrictionSchema = new Schema(
  {
    kind: {
      type: String,
      enum: Object.values(RESTRICTION_KINDS),
      required: true,
    },
    // TEMPORARY: required. INDEFINITE: must be absent. Never `null` ==
    // "indefinite": indefinite is the explicit `kind`, so a missing expiry on a
    // TEMPORARY restriction is rejected instead of silently never expiring.
    expiresAt: { type: Date, default: undefined },
    // The user-visible reason only. Private moderation notes never live here.
    safeReason: { type: String, trim: true, maxlength: SAFE_REASON_MAX_LENGTH },
  },
  { _id: false },
);

/**
 * Pending governance audit intents (ADR-0014, #204): the "outbox" of the audit
 * protocol. Written by the SAME conditional atomic update that changes account
 * state, so it exists if and only if that transition committed (single-document
 * atomicity holds on every MongoDB topology). It holds the complete event input
 * (including the private `reason`, which is not derivable from state) until the
 * event is durably inserted, then it is `$pull`ed. Never exposed: `select:
 * false`, stripped by `toJSON`, and in no DTO. `attempts`/`lastError`/`poison`
 * are delivery bookkeeping (error NAME only, never a message).
 */
const governanceOutboxReferenceSchema = new Schema(
  { type: { type: String, required: true }, id: { type: Schema.Types.ObjectId, required: true } },
  { _id: false },
);
const governanceOutboxEntrySchema = new Schema(
  {
    key: { type: String, required: true },
    action: { type: String, required: true },
    actorType: { type: String, required: true },
    actor: { type: Schema.Types.ObjectId, default: undefined },
    previousState: { type: String, required: true },
    resultingState: { type: String, required: true },
    reason: { type: String, default: undefined },
    safeReason: { type: String, default: undefined },
    references: { type: [governanceOutboxReferenceSchema], default: undefined },
    // ADR-0015: appeal resolution fields must survive deferred delivery (the outbox copies a fixed field list).
    outcome: { type: String, default: undefined },
    remediationRequested: { type: Boolean, default: undefined },
    remediationInstructions: { type: String, default: undefined },
    occurredAt: { type: Date, required: true },
    enqueuedAt: { type: Date, required: true },
    attempts: { type: Number, min: 0, default: undefined },
    lastAttemptAt: { type: Date, default: undefined },
    lastError: { type: String, default: undefined },
    poison: { type: Boolean, default: undefined },
  },
  { _id: false },
);

/**
 * Suspension appeals of the CURRENT suspension cycle (ADR-0015). Bounded (at most
 * MAX_APPEALS_PER_SUSPENSION, enforced by the atomic filter), reset by the next
 * HARD_SUSPEND write, readable by the owner through the credential-authenticated
 * status endpoint and by Admins. Never serialized raw (`select: false`, stripped by
 * `toJSON`). The unbounded, immutable history is GovernanceEvent.
 */
const appealRemediationSchema = new Schema(
  {
    requested: { type: Boolean, required: true },
    instructions: { type: String, default: undefined },
  },
  { _id: false },
);
const suspensionAppealSchema = new Schema(
  {
    status: { type: String, enum: ["OPEN", "ACCEPTED", "REJECTED", "WITHDRAWN"], required: true },
    statement: { type: String, required: true },
    submittedAt: { type: Date, required: true },
    decidedAt: { type: Date, default: undefined },
    decidedBy: { type: Schema.Types.ObjectId, default: undefined },
    decisionNote: { type: String, default: undefined },
    remediation: { type: appealRemediationSchema, default: undefined },
  },
  {},
);

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true, // creates the approved unique index
      trim: true,
      lowercase: true,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false, // excluded from query results unless explicitly requested
    },
    role: {
      type: String,
      enum: ["USER", "EXPERT", "ADMIN"],
      required: true,
      default: "USER",
    },
    accountState: {
      type: String,
      enum: Object.values(ACCOUNT_STATES),
      required: true,
      default: ACCOUNT_STATES.ACTIVE,
    },
    accountStateVersion: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    // When the CURRENT accountState was entered. Absent on ACTIVE users that
    // have never been restricted (all legacy users).
    accountStateChangedAt: { type: Date, default: undefined },
    // Credential generation (#207). Access tokens carry the generation they were
    // issued under; the server accepts a token only if it equals the user's
    // current value. It is incremented, in the SAME atomic write that restores
    // eligibility, when a HARD_SUSPENDED account returns to ACTIVE (admin lift
    // or expiry), so every access token issued before the restoration is
    // permanently invalid and a fresh login is required (ADR-0010 §4). Absent
    // means 0 (no backfill needed); never exposed.
    authGeneration: { type: Number, min: 0, default: undefined },
    accountRestriction: { type: accountRestrictionSchema, default: undefined },
    // Pending governance audit intents (ADR-0014): see governanceOutboxEntrySchema.
    governanceOutbox: { type: [governanceOutboxEntrySchema], default: undefined, select: false },
    // Current-cycle suspension appeals (ADR-0015): see suspensionAppealSchema.
    suspensionAppeals: { type: [suspensionAppealSchema], default: undefined, select: false },
    bio: {
      type: String,
      maxlength: BIO_MAX_LENGTH,
      default: "",
    },
    expertApplication: {
      type: expertApplicationSchema,
      default: undefined, // absent === never applied
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        // Defense-in-depth alongside `select: false` — belt-and-suspenders
        // against passwordHash ever reaching a serialized response, even
        // if a future query explicitly re-selects it.
        delete ret.passwordHash;
        // Same defense-in-depth for governance enforcement data: a user-visible
        // projection of the restriction is an explicit DTO decision (#175).
        delete ret.accountRestriction;
        delete ret.authGeneration;
        // Pending audit intents carry the private governance reason (ADR-0014).
        delete ret.governanceOutbox;
        // Appeal statement, decision note and remediation instructions are private (ADR-0015 §7).
        delete ret.suspensionAppeals;
        return ret;
      },
    },
  },
);

// Enforce valid (state, restriction) combinations on save/validate. Only when
// a governance path changed (or a new document), so unrelated saves are never
// blocked by a legacy/raw record. Partial selections (fields not loaded) are
// skipped. NOTE: Mongoose does not run validators for raw update operators
// (updateOne/findOneAndUpdate); mutation services (#174-#180) must call
// `validateAccountRecord` on the resulting record and use conditional atomic
// updates that also increment `accountStateVersion` (ADR-0006; #173).
userSchema.pre("validate", function validateAccountGovernance() {
  const governancePaths = ["accountState", "accountRestriction", "accountStateChangedAt"];
  if (!governancePaths.every((p) => this.isSelected(p))) return;
  if (!this.isNew && !governancePaths.some((p) => this.isModified(p))) return;
  const errors = validateAccountRecord(this);
  if (errors.length > 0) this.invalidate("accountState", errors.join("; "));
});

// Reviewer queue (#91): partial index over pending applications only.
userSchema.index(
  { "expertApplication.status": 1, updatedAt: 1 },
  { partialFilterExpression: { "expertApplication.status": "pending" } },
);

// Account governance access paths (ADR-0010 §2/§3 server-side expiry, §10
// asynchronous deletion worker, Admin directory by state). PARTIAL so the
// ACTIVE majority carries no index entries and ACTIVE-user writes are
// unaffected. PERMANENTLY_DELETED is intentionally NOT indexed: it is terminal
// and no access path is specified (the purge worker selects DELETION_PENDING;
// ADR-0010 does not call for listing purged accounts). Add it only when a
// concrete query needs it.
userSchema.index(
  { accountState: 1, accountStateChangedAt: 1 },
  {
    name: "account_state_changed",
    partialFilterExpression: {
      accountState: {
        $in: [
          ACCOUNT_STATES.MUTED,
          ACCOUNT_STATES.HARD_SUSPENDED,
          ACCOUNT_STATES.DELETION_PENDING,
        ],
      },
    },
  },
);
userSchema.index(
  { "accountRestriction.expiresAt": 1 },
  {
    name: "account_restriction_expiry",
    partialFilterExpression: { "accountRestriction.expiresAt": { $exists: true } },
  },
);

// Admin directory ordering (#181): `createdAt DESC, _id DESC` for the unfiltered
// and role/state-filtered lists. Name-prefix search has no supporting index
// (docs/architecture/admin-directory.md).
userSchema.index({ createdAt: -1, _id: -1 }, { name: "user_directory_order" });

// Audit recovery (ADR-0014, #204): finds accounts with pending governance audit
// intents. Partial, so it indexes only the (normally empty) set of users with a
// non-empty outbox and costs nothing for everyone else.
userSchema.index(
  { "governanceOutbox.key": 1 },
  { name: "user_governance_outbox_pending", partialFilterExpression: { "governanceOutbox.key": { $exists: true } } },
);

// Admin appeal review queue (ADR-0015 §6): LOCATES accounts that currently hold an OPEN appeal. It does not provide the
// queue order (submittedAt is an array field; the queue extracts the OPEN entry and sorts in the pipeline).
// `status` is part of the KEY on purpose: measured on MongoDB 7, a partial index whose only key is `submittedAt` is NOT
// chosen for `{ "suspensionAppeals.status": "OPEN" }` (the planner cannot prove an equality on an array path implies the
// partial filter, so it scans the collection); with `status` in the key it is used without a hint.
userSchema.index(
  { "suspensionAppeals.status": 1, "suspensionAppeals.submittedAt": 1 },
  { name: "user_open_appeal_queue", partialFilterExpression: { "suspensionAppeals.status": "OPEN" } },
);

// Expert grantee lookup (#304): case-insensitive name-prefix range and stable tie-break ordering.
userSchema.index({ name: 1, _id: 1 }, { name: "expert_user_lookup_name", collation: { locale: "en", strength: 2 } });

// Approved index: unique email (uniqueness comes from `unique: true` above;
// no separate index() call needed for this one).

export const User = mongoose.model("User", userSchema);
export default User;
