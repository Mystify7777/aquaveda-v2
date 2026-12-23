/**
 * Phase B model verification script.
 *
 * Verifies the five Phase B/D persistence models (User, Issue,
 * Knowledge, Comment, Project) against the locked architectural
 * decisions (persistence-design.md, ADR-0003 through ADR-0006), plus
 * the Session model added for the Authentication milestone
 * (decision-register.md's "Locked — Authentication" section, L8/L9/
 * L12/L13) — all at the schema level. Deliberately does NOT require a
 * MongoDB connection — every check here is schema introspection or
 * `validateSync()` on an unsaved document, both of which Mongoose
 * supports offline.
 *
 * This is a manual diagnostic script, not part of the formal test suite
 * (that's Phase F, per the implementation plan §21). Run with:
 *
 *   npm run verify:models
 *
 * or directly:
 *
 *   node scripts/verify-models.js
 */

import assert from "node:assert/strict";
import mongoose from "mongoose";

import { User } from "../src/models/User.js";
import { Issue } from "../src/models/Issue.js";
import { Knowledge } from "../src/models/Knowledge.js";
import { KnowledgeRevision } from "../src/models/KnowledgeRevision.js";
import { Comment } from "../src/models/Comment.js";
import { Project } from "../src/models/Project.js";
import { Session } from "../src/models/Session.js";
import { PasswordResetCredential } from "../src/models/PasswordResetCredential.js";
import { GovernanceEvent } from "../src/models/GovernanceEvent.js";

const results = [];
let failures = 0;

function check(label, fn) {
  try {
    fn();
    results.push({ label, ok: true });
  } catch (err) {
    failures += 1;
    results.push({ label, ok: false, error: err.message });
  }
}

const fakeId = () => new mongoose.Types.ObjectId();

// ---------------------------------------------------------------------
// 1. All five models compile
// ---------------------------------------------------------------------
check("1a. User model compiles", () => {
  assert.equal(User.modelName, "User");
});
check("1b. Issue model compiles", () => {
  assert.equal(Issue.modelName, "Issue");
});
check("1c. Knowledge model compiles", () => {
  assert.equal(Knowledge.modelName, "Knowledge");
});
check("1d. Comment model compiles", () => {
  assert.equal(Comment.modelName, "Comment");
});
check("1e. Project model compiles", () => {
  assert.equal(Project.modelName, "Project");
});
check("1f. Session model compiles (Authentication milestone)", () => {
  assert.equal(Session.modelName, "Session");
});
check("1g. Password reset credential model compiles", () => {
  assert.equal(PasswordResetCredential.modelName, "PasswordResetCredential");
});

// ---------------------------------------------------------------------
// 2. Expected indexes are registered (and only those — see #8)
// ---------------------------------------------------------------------

check("2a. User has unique email index", () => {
  const emailPath = User.schema.path("email");
  assert.equal(emailPath.options.unique, true, "email should be unique: true");
});

check("2b. Issue has 2dsphere/status/reportedBy indexes", () => {
  const idx = Issue.schema.indexes();
  const has2dsphere = idx.some(
    ([fields]) => fields.location === "2dsphere"
  );
  const hasStatus = idx.some(([fields]) => fields.status === 1);
  const hasReportedBy = idx.some(([fields]) => fields.reportedBy === 1);
  assert.ok(has2dsphere, "missing 2dsphere index on location");
  assert.ok(hasStatus, "missing index on status");
  assert.ok(hasReportedBy, "missing index on reportedBy");
});

check("2c. Knowledge has status/author indexes plus Learn discovery indexes", () => {
  const idx = Knowledge.schema.indexes();
  assert.ok(idx.some(([f]) => f.status === 1), "missing index on status");
  assert.ok(idx.some(([f]) => f.author === 1), "missing index on author");
  assert.ok(
    idx.some(([f]) => f.title === "text" && f.body === "text"),
    "missing title/body text index for Learn search",
  );
  assert.ok(
    idx.some(
      ([f]) =>
        f.status === 1 &&
        f.category === 1 &&
        f.regionKey === 1 &&
        f.updatedAt === -1 &&
        f._id === 1,
    ),
    "missing approved Category/Region pagination index",
  );
  assert.ok(
    idx.some(
      ([f]) =>
        f.status === 1 &&
        f.topics === 1 &&
        f.updatedAt === -1 &&
        f._id === 1,
    ),
    "missing approved Topic pagination index",
  );
});

check("2d. Comment has compound (refType, refId) index", () => {
  const idx = Comment.schema.indexes();
  assert.ok(
    idx.some(([f]) => f.refType === 1 && f.refId === 1),
    "missing compound index on (refType, refId)"
  );
});

check("2e. Project has originIssue/contributors indexes", () => {
  const idx = Project.schema.indexes();
  assert.ok(
    idx.some(([f]) => f.originIssue === 1),
    "missing index on originIssue"
  );
  assert.ok(
    idx.some(([f]) => f.contributors === 1),
    "missing index on contributors"
  );
});

check("2f. Session has userId index", () => {
  const idx = Session.schema.indexes();
  assert.ok(
    idx.some(([f]) => f.userId === 1),
    "missing index on userId"
  );
});

check("2g. Session has a real MongoDB TTL index on expiresAt (expireAfterSeconds: 0), not merely an ordinary index", () => {
  const idx = Session.schema.indexes();
  const expiresEntry = idx.find(([f]) => f.expiresAt === 1);
  assert.ok(expiresEntry, "missing index on expiresAt");
  const [, options] = expiresEntry;
  assert.equal(
    options.expireAfterSeconds,
    0,
    "expiresAt index must be a TTL index with expireAfterSeconds: 0 " +
      "(deletes at the stored absolute timestamp itself), not just a " +
      "regular lookup index"
  );
});

check("2g-alt. Session rotation recovery records have a TTL index on rotationRecoveryExpiresAt", () => {
  const entry = Session.schema.indexes().find(([fields]) => fields.rotationRecoveryExpiresAt === 1);
  assert.ok(entry, "missing rotation recovery expiry index");
  assert.equal(entry[1].expireAfterSeconds, 0, "recovery predecessor must be deleted at its bounded expiry");
});

check("2h. Password reset credentials have a real TTL index on expiresAt", () => {
  const expiresEntry = PasswordResetCredential.schema.indexes().find(([f]) => f.expiresAt === 1);
  assert.ok(expiresEntry, "missing password reset expiresAt index");
  assert.equal(expiresEntry[1].expireAfterSeconds, 0);
});
check("2i. Password reset token hashes are excluded by default and no raw token field exists", () => {
  assert.equal(PasswordResetCredential.schema.path("tokenHash").options.select, false);
  assert.equal(PasswordResetCredential.schema.path("token"), undefined);
});

// ---------------------------------------------------------------------
// 3. Issue coordinates: reject structural invalidity, accept valid pair
// ---------------------------------------------------------------------
function issueDoc(overrides = {}) {
  return new Issue({
    title: "Test issue",
    description: "Test description",
    location: { type: "Point", coordinates: [77.5, 12.9] },
    reportedBy: fakeId(),
    ...overrides,
  });
}

check("3a. Issue rejects coordinates with wrong length", () => {
  const doc = issueDoc({
    location: { type: "Point", coordinates: [77.5] },
  });
  const err = doc.validateSync();
  assert.ok(err, "expected validation error for 1-element coordinates");
  assert.ok(err.errors["location.coordinates"], "error should target coordinates");
});

check("3b. Issue rejects genuinely non-numeric coordinates", () => {
  // NOTE: an earlier version of this check used ["77.5", 12.9] and
  // incorrectly expected it to fail. It doesn't: Mongoose's [Number]
  // array type casts each element via Number(value) BEFORE the custom
  // structural validator runs. Number("77.5") succeeds (-> 77.5), so a
  // numeric-looking string is not actually a non-numeric input by the
  // time validation happens — see 3b-alt below, which documents this
  // explicitly instead of leaving it as a silent surprise.
  //
  // "abc" is genuinely non-castable: Number("abc") is NaN, which
  // Mongoose's Number caster treats as a cast failure.
  const doc = issueDoc({
    location: { type: "Point", coordinates: ["abc", 12.9] },
  });
  const err = doc.validateSync();
  assert.ok(err, "expected validation error for a non-castable coordinate value");
});

check("3b-alt. Numeric-looking strings ARE cast to numbers by Mongoose (documented, not a gap)", () => {
  // This is NOT a validation failure to fix — it's confirming and
  // recording actual Mongoose behavior so it isn't mistaken for a schema
  // defect again. "77.5" casts successfully to 77.5, so this Issue is
  // valid, even though the raw input contained a string.
  const doc = issueDoc({
    location: { type: "Point", coordinates: ["77.5", 12.9] },
  });
  const err = doc.validateSync();
  assert.equal(
    err,
    undefined,
    "numeric string coordinates should be cast successfully, not rejected"
  );
});

check("3c. Issue accepts a structurally valid coordinate pair", () => {
  const doc = issueDoc();
  const err = doc.validateSync();
  // Mongoose's documented contract: validateSync() returns `undefined`
  // on success, an Error (ValidationError) on failure. It does NOT
  // return `null`. Comparing to `null` here was a verifier bug, not a
  // schema defect — fixed after Phase B review confirmed the actual
  // return value.
  assert.equal(err, undefined, "structurally valid Issue should have no validation error");
});

check("3d. Issue does NOT reject out-of-range-but-structurally-valid coordinates", () => {
  // Confirms geographic range checking was deliberately left OUT of the
  // schema, per the Phase B review — this is a structural check only.
  const doc = issueDoc({
    location: { type: "Point", coordinates: [500, 500] },
  });
  const err = doc.validateSync();
  assert.equal(
    err,
    undefined,
    "out-of-range coordinates should NOT be rejected at schema level"
  );
});

check("3z. Issue locationLabel is optional, trimmed, length-bounded (#134)", () => {
  assert.equal(issueDoc().validateSync(), undefined, "valid without a label");
  const labelled = issueDoc({ locationLabel: "  Patna, Bihar  " });
  assert.equal(labelled.validateSync(), undefined);
  assert.equal(labelled.locationLabel, "Patna, Bihar");
  const err = issueDoc({ locationLabel: "x".repeat(201) }).validateSync();
  assert.ok(err?.errors?.locationLabel, "201 chars must be rejected");
  assert.equal(
    Issue.schema.indexes().some(([f]) => "locationLabel" in f),
    false,
    "label must not be indexed (display text, never a query key)",
  );
});

// ---------------------------------------------------------------------
// 4. Knowledge rejection requires non-empty feedback
// ---------------------------------------------------------------------
function knowledgeDoc(overrides = {}) {
  return new Knowledge({
    title: "Test article",
    body: "Test body",
    author: fakeId(),
    ...overrides,
  });
}

check("4a. Rejected reviewHistory entry with empty feedback fails validation", () => {
  const doc = knowledgeDoc({
    reviewHistory: [{ decision: "rejected", reviewer: fakeId(), feedback: "" }],
  });
  const err = doc.validateSync();
  assert.ok(err, "expected validation error for empty rejection feedback");
});

check("4b. Rejected reviewHistory entry with whitespace-only feedback fails validation", () => {
  const doc = knowledgeDoc({
    reviewHistory: [{ decision: "rejected", reviewer: fakeId(), feedback: "   " }],
  });
  const err = doc.validateSync();
  assert.ok(err, "expected validation error for whitespace-only rejection feedback");
});

check("4c. Rejected reviewHistory entry with real feedback passes validation", () => {
  const doc = knowledgeDoc({
    reviewHistory: [
      { decision: "rejected", reviewer: fakeId(), feedback: "needs more sourcing" },
    ],
  });
  const err = doc.validateSync();
  assert.equal(err, undefined, "non-empty rejection feedback should pass");
});

check("4d. Approved reviewHistory entry does not require feedback", () => {
  const doc = knowledgeDoc({
    reviewHistory: [{ decision: "approved", reviewer: fakeId() }],
  });
  const err = doc.validateSync();
  assert.equal(err, undefined, "approval should not require feedback");
});

// ---------------------------------------------------------------------
// 5. passwordHash excluded from default queries/serialization
// ---------------------------------------------------------------------
check("5a. passwordHash path has select: false", () => {
  const path = User.schema.path("passwordHash");
  assert.equal(path.options.select, false);
});

check("5b. passwordHash stripped from toJSON output even when present in memory", () => {
  const doc = new User({
    name: "Test User",
    email: "test@example.com",
    passwordHash: "some-hash-value",
  });
  const json = doc.toJSON();
  assert.equal(
    Object.prototype.hasOwnProperty.call(json, "passwordHash"),
    false,
    "toJSON output should not contain passwordHash"
  );
});

check("5c. Session.tokenHash path has select: false (Authentication milestone, L12)", () => {
  const path = Session.schema.path("tokenHash");
  assert.equal(path.options.select, false);
});

check("5c-alt. Session recovery ciphertext and expiry are excluded from default projections", () => {
  assert.equal(Session.schema.path("rotationRecovery").options.select, false);
  assert.equal(Session.schema.path("rotationRecoveryExpiresAt").options.select, false);
});

check("5d. Session has no plaintext refresh-token field anywhere (only a hash is ever stored)", () => {
  // Guards against a future edit accidentally adding a raw `token` /
  // `refreshToken` field alongside `tokenHash` — the locked architecture
  // (decision-register.md L12) requires ONLY the hash to be persisted,
  // never the raw credential.
  const forbiddenNames = ["token", "refreshToken", "rawToken", "secret"];
  const actualFields = Object.keys(Session.schema.paths);
  for (const forbidden of forbiddenNames) {
    assert.ok(
      !actualFields.includes(forbidden),
      `Session must not have a plaintext-token-shaped field named "${forbidden}"`
    );
  }
});

// ---------------------------------------------------------------------
// 6. Immutable reference configuration is present
// ---------------------------------------------------------------------
check("6a. Issue.reportedBy is immutable: true", () => {
  assert.equal(Issue.schema.path("reportedBy").options.immutable, true);
});
check("6b. Knowledge.author is immutable: true", () => {
  assert.equal(Knowledge.schema.path("author").options.immutable, true);
});
check("6c. Project.originIssue is immutable: true", () => {
  assert.equal(Project.schema.path("originIssue").options.immutable, true);
});

// ---------------------------------------------------------------------
// 7. Embedded history schemas have the expected fields
// ---------------------------------------------------------------------
check("7a. Issue.statusHistory subdocument has exactly the expected fields", () => {
  const subSchema = Issue.schema.path("statusHistory").schema;
  const expected = ["_id", "fromStatus", "toStatus", "actor", "timestamp", "note"].sort(); // note: ADR-0007 §6
  const actual = Object.keys(subSchema.paths).sort();
  assert.deepEqual(actual, expected, `got fields: ${actual.join(", ")}`);
});

check("7b. Knowledge.reviewHistory subdocument has exactly the expected fields", () => {
  const subSchema = Knowledge.schema.path("reviewHistory").schema;
  const expected = ["_id", "decision", "reviewer", "feedback", "timestamp", "revisionId", "revisionNumber"].sort();
  const actual = Object.keys(subSchema.paths).sort();
  assert.deepEqual(actual, expected, `got fields: ${actual.join(", ")}`);
});

check("7c. Issue.statusHistory has NO resolvedBy/verifiedBy fields anywhere", () => {
  const subSchema = Issue.schema.path("statusHistory").schema;
  assert.equal(subSchema.path("resolvedBy"), undefined);
  assert.equal(subSchema.path("verifiedBy"), undefined);
});

check("7d. Knowledge schema has NO top-level reviewer field", () => {
  assert.equal(Knowledge.schema.path("reviewer"), undefined);
});

// ---------------------------------------------------------------------
// 8. No unexpected indexes or fields
// ---------------------------------------------------------------------
const IGNORED_TOP_LEVEL_FIELDS = new Set(["_id", "__v", "createdAt", "updatedAt"]);

function topLevelFields(schema) {
  return Object.keys(schema.paths)
    .filter((p) => !IGNORED_TOP_LEVEL_FIELDS.has(p))
    .sort();
}

check("8a. User has exactly the expected top-level fields", () => {
  const expected = [
    "name",
    "email",
    "passwordHash",
    "role",
    "accountState",
    "accountStateVersion",
    "accountStateChangedAt",
    "accountRestriction",
    "governanceOutbox", // ADR-0014 (#204): pending audit intents, select:false
    "suspensionAppeals", // ADR-0015 (#176): current-cycle appeals, select:false
    "authGeneration",
    "bio",
    "expertApplication",
  ].sort();
  assert.deepEqual(topLevelFields(User.schema), expected);
});

check("8a-1. User.accountState is required, defaults to ACTIVE, and is constrained to the lifecycle enum", () => {
  const path = User.schema.path("accountState");
  assert.equal(path.instance, "String", "accountState must be a string");
  assert.equal(path.isRequired, true, "accountState must be required");
  assert.equal(path.options.default, "ACTIVE", "accountState must default to ACTIVE");
  assert.deepEqual(
    [...path.enumValues].sort(),
    ["ACTIVE", "MUTED", "HARD_SUSPENDED", "DELETION_PENDING", "PERMANENTLY_DELETED"].sort(),
    "accountState must contain exactly the locked account lifecycle states",
  );
});

check("8a-3. User.accountRestriction is optional, explicit about temporary vs indefinite, and holds no history", () => {
  const sub = User.schema.path("accountRestriction").schema;
  assert.deepEqual(Object.keys(sub.paths).filter((k) => k !== "_id").sort(), ["expiresAt", "kind", "safeReason"]);
  assert.equal(sub.path("kind").isRequired, true);
  assert.deepEqual([...sub.path("kind").enumValues].sort(), ["INDEFINITE", "TEMPORARY"]);
  assert.equal(User.schema.path("accountRestriction").options.default, undefined, "absent on ACTIVE users");
  assert.equal(User.schema.path("accountStateChangedAt").options.default, undefined);
});

check("8a-2. User.accountStateVersion is a required non-negative number defaulting to zero", () => {
  const path = User.schema.path("accountStateVersion");
  assert.equal(path.instance, "Number", "accountStateVersion must be numeric");
  assert.equal(path.isRequired, true, "accountStateVersion must be required");
  assert.equal(path.options.default, 0, "accountStateVersion must default to zero");
  assert.equal(path.options.min, 0, "accountStateVersion must reject negative values");
  const invalid = new User({
    name: "A",
    email: "version-negative@example.test",
    passwordHash: "x",
    accountStateVersion: -1,
  });
  assert.ok(
    invalid.validateSync()?.errors?.accountStateVersion,
    "negative accountStateVersion must fail validation",
  );
});

check("8a-3. expert application history entries may carry an OPTIONAL submission (legacy entries have none); acknowledgement facts are server-shaped", () => {
  const entryPaths = User.schema.path("expertApplication.history").schema.paths;
  assert.ok(entryPaths.submission, "history entry has a submission subdocument");
  assert.equal(entryPaths.submission.isRequired, undefined, "submission must not be required (legacy entries)");
  const subPaths = entryPaths.submission.schema.paths;
  for (const f of ["expertiseAreas", "experience", "affiliation", "references", "acknowledgement"]) {
    assert.ok(subPaths[f], `submission.${f}`);
  }
  const ackPaths = subPaths.acknowledgement.schema.paths;
  for (const f of ["version", "textSha256", "acceptedAt"]) assert.ok(ackPaths[f], `acknowledgement.${f}`);
});

check("8a-2. User.expertApplication: absent by default; status enum; history entry shape", () => {
  const u = new User({ name: "A", email: "a@example.test", passwordHash: "x" });
  assert.equal(u.expertApplication, undefined, "absence === never applied");
  const bad = new User({
    name: "A",
    email: "a@example.test",
    passwordHash: "x",
    expertApplication: { status: "verified", history: [] },
  });
  assert.ok(bad.validateSync()?.errors["expertApplication.status"], "unknown status rejected");
  const ok = new User({
    name: "A",
    email: "a@example.test",
    passwordHash: "x",
    expertApplication: {
      status: "pending",
      history: [{ fromStatus: null, toStatus: "pending", actor: "507f1f77bcf86cd799439011" }],
    },
  });
  assert.equal(ok.validateSync(), undefined);
  assert.equal(ok.expertApplication.history[0].fromStatus, null);
  const flat = ["reviewer", "verifiedBy", "approvedBy", "resolvedBy"];
  for (const f of flat) assert.equal(User.schema.path(f), undefined, `no flat ${f}`);
});

check("8b. Issue has exactly the expected top-level fields", () => {
  const expected = [
    "title",
    "description",
    "location",
    "locationLabel", // #134: optional reporter-supplied display text
    "severity",
    "category",
    "domain",
    "status",
    "reportedBy",
    "statusHistory",
    "remediation", // ADR-0007: current grant (private workflow state)
    "remediationHistory", // ADR-0007: append-only responsibility events (private)
    "disputeHistory", // ADR-0008: append-only resolution-dispute events (private)
    "disposition", // ADR-0013: terminal triage outcome
    "dispositionHistory", // ADR-0013: append-only disposition audit history
    "dispositionGuard", // internal transaction write-lock token; never public
  ].sort();
  assert.deepEqual(topLevelFields(Issue.schema), expected);
});

check("8b-0a. Issue.dispositionGuard is an internal schema-backed write-lock token", () => {
  const path = Issue.schema.path("dispositionGuard");
  assert.equal(path.instance, "ObjectId");
  assert.equal(path.options.select, false);
  assert.equal(path.options.default, undefined);
});

check("8b-0. Issue disposition shape (ADR-0013): exact fields and terminal enum", () => {
  const disposition = Issue.schema.path("disposition").schema;
  assert.deepEqual(
    Object.keys(disposition.paths).sort(),
    ["actor", "canonicalIssueId", "note", "timestamp", "type"],
  );
  assert.deepEqual(disposition.path("type").enumValues, ["invalid", "duplicate", "withdrawn"]);
  assert.equal(disposition.path("note").options.maxlength, 2000);
  assert.equal(Issue.schema.path("disposition").options.default, undefined);
  const history = Issue.schema.path("dispositionHistory").schema;
  assert.deepEqual(
    Object.keys(history.paths).sort(),
    ["actor", "canonicalIssueId", "note", "timestamp", "type"],
  );
});

check("8b-1. Issue.remediation grant shape (ADR-0007 §1): exact fields, required identity, acceptedAt defaults to null", () => {
  const sub = Issue.schema.path("remediation").schema;
  assert.deepEqual(Object.keys(sub.paths).sort(), ["acceptedAt", "actor", "grantId", "grantedAt", "grantedBy"]);
  for (const f of ["grantId", "actor", "grantedBy", "grantedAt"]) {
    assert.equal(sub.path(f).isRequired, true, `${f} must be required`);
  }
  assert.ok(!sub.path("acceptedAt").isRequired);
  assert.equal(sub.path("acceptedAt").options.default, null);
});

check("8b-2. Issue.remediation is absent by default (existing Issues stay valid, no migration)", () => {
  const doc = new Issue({
    title: "t",
    description: "d",
    location: { type: "Point", coordinates: [77.5, 12.9] },
    reportedBy: new mongoose.Types.ObjectId(),
  });
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.remediation, undefined);
  assert.equal("remediation" in doc.toObject(), false);
  assert.deepEqual(doc.remediationHistory.toObject(), []);
});

check("8b-3. Issue.remediationHistory events: exact fields, six types, note bounded", () => {
  const sub = Issue.schema.path("remediationHistory").schema;
  assert.deepEqual(
    Object.keys(sub.paths).sort(),
    ["actor", "expertCount", "grantId", "grantee", "note", "selfGrant", "threshold", "timestamp", "type"],
  );
  assert.deepEqual(sub.path("type").enumValues, ["granted", "accepted", "declined", "released", "withdrawn", "revoked"]);
  assert.equal(sub.path("note").options.maxlength, 2000);
  assert.equal(Issue.schema.path("statusHistory").schema.path("note").options.maxlength, 2000);
});

check("8b-4. No flat resolvedBy/verifiedBy/reviewer/assignee-style fields on Issue (ADR-0005/0007)", () => {
  const banned = /^(resolvedBy|verifiedBy|reviewer|assignedTo|assignee|remediator)$/i;
  const bad = Object.keys(Issue.schema.paths).filter((p) => banned.test(p));
  assert.deepEqual(bad, []);
});

check("8b-5. Issue JSON serialization strips private remediation state but keeps public status notes (#140 M1)", () => {
  const id = new mongoose.Types.ObjectId();
  const doc = new Issue({
    title: "t",
    description: "d",
    location: { type: "Point", coordinates: [77.5, 12.9] },
    reportedBy: id,
    statusHistory: [{ fromStatus: null, toStatus: "open", actor: id, timestamp: new Date(), note: "public note" }],
    remediation: { grantId: id, actor: id, grantedBy: id, grantedAt: new Date() },
    remediationHistory: [{ type: "granted", grantId: id, actor: id, grantee: id, timestamp: new Date(), note: "private" }],
    disputeHistory: [{ type: "raised", disputeId: id, resolutionRef: 0, actor: id, timestamp: new Date(), note: "private dispute" }],
  });
  const json = JSON.parse(JSON.stringify(doc));
  assert.equal("remediation" in json, false);
  assert.equal("remediationHistory" in json, false);
  assert.equal("disputeHistory" in json, false);
  assert.equal(json.statusHistory[0].note, "public note");
  // Internal access and toObject() are unaffected.
  assert.ok(doc.remediation && doc.remediationHistory.length === 1 && doc.disputeHistory.length === 1);
  assert.ok("remediation" in doc.toObject() && "disputeHistory" in doc.toObject());
});

check("8c. Knowledge includes the ADR-0016 publication and working-revision fields", () => {
  const expected = [
    "title", "body", "region", "regionKey", "category", "topics", "status",
    "author", "reviewHistory", "publishedRevisionId", "workingRevision",
    "pendingRevisionId", "latestRejectedRevisionId", "revisionSequence",
    "submissionLease",
  ].sort();
  assert.deepEqual(topLevelFields(Knowledge.schema), expected);
  assert.equal(Knowledge.schema.path("workingRevision").schema.path("revisionNumber").isRequired, true);
  assert.equal(Knowledge.schema.path("workingRevision").schema.path("editVersion").options.default, 0);
  assert.equal(Knowledge.schema.path("submissionLease").schema.path("submissionId").isRequired, true);
  assert.equal(Knowledge.schema.path("reviewHistory").schema.path("revisionId").options.immutable, true);
  assert.equal(Knowledge.schema.path("reviewHistory").schema.path("revisionNumber").isRequired, undefined);
});

check("8c-revision. KnowledgeRevision has the immutable submitted snapshot fields and unique parent/revision index", () => {
  assert.equal(KnowledgeRevision.modelName, "KnowledgeRevision");
  const fields = [
    "knowledgeId", "revisionNumber", "authorId", "title", "body", "category",
    "topics", "region", "regionKey", "submittedAt", "submissionId",
    "legacySourceUpdatedAt",
  ].sort();
  assert.deepEqual(topLevelFields(KnowledgeRevision.schema), fields);
  for (const field of fields) {
    assert.equal(KnowledgeRevision.schema.path(field).options.immutable, true, field);
  }
  assert.ok(
    KnowledgeRevision.schema.indexes().some(([keys, options]) =>
      keys.knowledgeId === 1 && keys.revisionNumber === 1 && options.unique === true
    ),
    "missing unique (knowledgeId, revisionNumber) index",
  );
  assert.equal(KnowledgeRevision.schema.options.timestamps, false);
  assert.equal(KnowledgeRevision.schema.options.versionKey, false);
});

check("8c-1. Knowledge.category remains an optional trimmed string", () => {
  const path = Knowledge.schema.path("category");
  assert.equal(path.instance, "String");
  assert.equal(path.isRequired, undefined);
  assert.equal(path.options.required, undefined);
  assert.equal(path.options.trim, true);
});

check("8c-2. Knowledge.topics is an array of strings defaulting to an empty array", () => {
  const path = Knowledge.schema.path("topics");
  assert.equal(path.instance, "Array");
  assert.equal(path.caster.instance, "String");
  assert.deepEqual(path.options.default, []);
  const doc = knowledgeDoc();
  assert.deepEqual(doc.topics, []);
});

check("8c-3. Knowledge declares only the approved persistence and Learn discovery indexes", () => {
  const indexes = Knowledge.schema.indexes();
  const indexKeys = indexes.map(([fields]) => fields);

  const expected = [
    { author: 1 },
    { status: 1 },
    { title: "text", body: "text" },
    { status: 1, category: 1, regionKey: 1, updatedAt: -1, _id: 1 },
    { status: 1, topics: 1, updatedAt: -1, _id: 1 },
  ];

  assert.deepEqual(
    indexKeys.map((fields) => JSON.stringify(fields)).sort(),
    expected.map((fields) => JSON.stringify(fields)).sort(),
  );
});

check("8d. Comment has exactly the expected top-level fields", () => {
  const expected = ["refType", "refId", "author", "body", "parentComment"].sort();
  assert.deepEqual(topLevelFields(Comment.schema), expected);
});

check("8e. Project has exactly the expected top-level fields", () => {
  const expected = [
    "title",
    "description",
    "originIssue",
    "creator",
    "contributors",
    "progress",
  ].sort();
  assert.deepEqual(topLevelFields(Project.schema), expected);
});

check("8f. Comment has no parentComment index (not proposed)", () => {
  const idx = Comment.schema.indexes();
  const hasParentCommentIndex = idx.some(
    ([fields]) => Object.keys(fields).length === 1 && "parentComment" in fields
  );
  assert.equal(hasParentCommentIndex, false, "parentComment should not be indexed");
});

check("8g. Project has no creator index (not proposed)", () => {
  const idx = Project.schema.indexes();
  const hasCreatorIndex = idx.some(
    ([fields]) => Object.keys(fields).length === 1 && "creator" in fields
  );
  assert.equal(hasCreatorIndex, false, "creator should not be indexed");
});

check("8h. Project has no status field (deferred per decision register)", () => {
  assert.equal(Project.schema.path("status"), undefined);
});

check("8i. Issue has no resolvedBy/verifiedBy top-level fields", () => {
  assert.equal(Issue.schema.path("resolvedBy"), undefined);
  assert.equal(Issue.schema.path("verifiedBy"), undefined);
});

check("8j. Exactly the expected models are registered (five domain models, Session, PasswordResetCredential, and GovernanceEvent audit model per ADR-0010 amendment #172; Recommendation is never persisted)", () => {
  const names = mongoose.modelNames();
  assert.ok(
    !names.includes("Recommendation"),
    "Recommendation should never be a persisted model"
  );
  assert.deepEqual(
    [...names].sort(),
    ["Comment", "GovernanceEvent", "Issue", "Knowledge", "KnowledgeRevision", "PasswordResetCredential", "Project", "Session", "User"].sort()
  );
});

check("8k. Session has exactly the expected top-level fields (Authentication milestone; authGeneration added by #219, absoluteExpiresAt by #291, rotation recovery by #291)", () => {
  const expected = [
    "userId",
    "tokenHash",
    "expiresAt",
    "authGeneration",
    "absoluteExpiresAt",
    "rotationRecovery",
    "rotationRecoveryExpiresAt",
  ].sort();

  assert.deepEqual(topLevelFields(Session.schema), expected);
  assert.equal(
    Session.schema.path("authGeneration").options.default,
    undefined,
    "absent on legacy and generation-0 sessions",
  );
});

check("8m. GovernanceEvent (#172): exact fields, all event-domain fields immutable (createdAt is generated metadata), no updatedAt, unique idempotency index", () => {
  const expected = [
    "idempotencyKey", "action", "actorType", "actor", "target", "previousState",
    "resultingState", "reason", "safeReason", "references", "occurredAt",
    "outcome", "remediationRequested", "remediationInstructions", // ADR-0015 (#176)
  ].sort();
  assert.deepEqual(topLevelFields(GovernanceEvent.schema), expected);
  for (const field of expected) {
    assert.equal(GovernanceEvent.schema.path(field).options.immutable, true, `${field} must be immutable`);
  }
  assert.equal(GovernanceEvent.schema.options.timestamps.updatedAt, false, "events are never updated");
  const idx = GovernanceEvent.schema.indexes();
  assert.ok(idx.some(([k, o]) => k.idempotencyKey === 1 && o.unique === true), "unique idempotencyKey index");
  assert.equal(GovernanceEvent.schema.path("reason").options.select, undefined);
});

// ---------------------------------------------------------------------
// Governance audit outbox (ADR-0014, #204)
// ---------------------------------------------------------------------
check("9a. User.governanceOutbox is select:false and never serialized (carries the private reason)", () => {
  assert.equal(User.schema.path("governanceOutbox").options.select, false, "outbox must be select:false");
  const doc = new User({
    name: "N",
    email: "outbox@example.test",
    passwordHash: "x",
    governanceOutbox: [
      {
        key: "MUTE:abc:1",
        action: "MUTE",
        actorType: "USER",
        previousState: "ACTIVE",
        resultingState: "MUTED",
        reason: "PRIVATE-REASON",
        occurredAt: new Date(),
        enqueuedAt: new Date(),
      },
    ],
  });
  assert.equal("governanceOutbox" in doc.toJSON(), false, "toJSON must strip the outbox");
  assert.equal(JSON.stringify(doc.toJSON()).includes("PRIVATE-REASON"), false);
});

check("9b. User has the partial outbox index used by audit recovery (and it is partial)", () => {
  const entry = User.schema.indexes().find(([, o]) => o.name === "user_governance_outbox_pending");
  assert.ok(entry, "missing user_governance_outbox_pending");
  assert.deepEqual(entry[0], { "governanceOutbox.key": 1 });
  assert.deepEqual(entry[1].partialFilterExpression, { "governanceOutbox.key": { $exists: true } });
});

check("9c. outbox entries require the complete event input needed for faithful delivery", () => {
  const entry = User.schema.path("governanceOutbox").schema;
  for (const field of ["key", "action", "actorType", "previousState", "resultingState", "occurredAt", "enqueuedAt"]) {
    assert.equal(entry.path(field).isRequired, true, `${field} must be required`);
  }
  for (const field of ["reason", "safeReason", "poison", "attempts", "lastError"]) {
    assert.ok(entry.path(field), `${field} must exist`);
  }
});

// ---------------------------------------------------------------------
// Suspension appeals (ADR-0015, #176)
// ---------------------------------------------------------------------
check("10a. User.suspensionAppeals is select:false, bounded by design, and never serialized (statement/note/instructions are private)", () => {
  assert.equal(User.schema.path("suspensionAppeals").options.select, false);
  const doc = new User({
    name: "N", email: "appeal@example.test", passwordHash: "x",
    suspensionAppeals: [{ status: "ACCEPTED", statement: "PRIVATE-STATEMENT", submittedAt: new Date(), decisionNote: "PRIVATE-NOTE", remediation: { requested: true, instructions: "PRIVATE-INSTR" } }],
  });
  assert.equal("suspensionAppeals" in doc.toJSON(), false);
  const json = JSON.stringify(doc.toJSON());
  for (const secret of ["PRIVATE-STATEMENT", "PRIVATE-NOTE", "PRIVATE-INSTR"]) assert.equal(json.includes(secret), false);
});

check("10b. appeal entry: required fields and closed status vocabulary; remediation is { requested, instructions? }", () => {
  const entry = User.schema.path("suspensionAppeals").schema;
  for (const f of ["status", "statement", "submittedAt"]) assert.equal(entry.path(f).isRequired, true, f);
  assert.deepEqual(entry.path("status").enumValues, ["OPEN", "ACCEPTED", "REJECTED", "WITHDRAWN"]);
  assert.equal(entry.path("remediation").schema.path("requested").isRequired, true);
  for (const f of ["decidedAt", "decidedBy", "decisionNote"]) assert.ok(entry.path(f), f);
});

check("10c. the review-queue index is partial on OPEN and has status in its KEY (a submittedAt-only partial index is not chosen by the planner)", () => {
  const entry = User.schema.indexes().find(([, o]) => o.name === "user_open_appeal_queue");
  assert.ok(entry, "missing user_open_appeal_queue");
  assert.deepEqual(entry[0], { "suspensionAppeals.status": 1, "suspensionAppeals.submittedAt": 1 });
  assert.deepEqual(entry[1].partialFilterExpression, { "suspensionAppeals.status": "OPEN" });
});

check("10d. outbox entries carry the appeal outcome/remediation fields (they must survive deferred delivery)", () => {
  const entry = User.schema.path("governanceOutbox").schema;
  for (const f of ["outcome", "remediationRequested", "remediationInstructions"]) assert.ok(entry.path(f), f);
});

check("10e. GovernanceEvent: outcome is a closed enum, remediationInstructions bounded and never serialized", () => {
  assert.deepEqual(GovernanceEvent.schema.path("outcome").enumValues, ["ACCEPTED", "REJECTED", "WITHDRAWN"]);
  assert.equal(GovernanceEvent.schema.path("remediationInstructions").options.maxlength, 2000);
  const doc = new GovernanceEvent({
    idempotencyKey: "k", action: "APPEAL_RESOLVED", actorType: "SYSTEM", target: new mongoose.Types.ObjectId(),
    previousState: "HARD_SUSPENDED", resultingState: "ACTIVE", outcome: "ACCEPTED",
    remediationRequested: true, remediationInstructions: "PRIVATE-INSTR",
  });
  assert.equal(JSON.stringify(doc.toJSON()).includes("PRIVATE-INSTR"), false);
});

// ---------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------
console.log("\nPhase B model verification\n" + "=".repeat(40));
for (const r of results) {
  console.log(`${r.ok ? "✔" : "✘"} ${r.label}${r.ok ? "" : `\n    ${r.error}`}`);
}
console.log("=".repeat(40));
console.log(`${results.length - failures}/${results.length} checks passed`);

if (failures > 0) {
  process.exitCode = 1;
}
