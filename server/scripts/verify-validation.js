/**
 * Validation-layer verification script.
 *
 * Verifies the repository's Zod request-shape schemas in isolation —
 * pure input/output checks via `.safeParse()`, no Mongoose, no MongoDB,
 * no network. Mirrors the style/discipline of scripts/verify-models.js.
 *
 * This is a manual diagnostic script, not part of the formal test suite
 * (that's the node:test files under server/tests/). Run with:
 *
 *   npm run verify:validation
 *
 * or directly:
 *
 *   node scripts/verify-validation.js
 */

import assert from "node:assert/strict";

import {
  createIssueSchema,
  changeIssueStatusSchema,
  listIssuesQuerySchema,
} from "../src/validation/issue.validation.js";
import {
  ISSUE_CATEGORIES,
  ISSUE_SEVERITIES,
  ISSUE_CATEGORY_VALUES,
  ISSUE_SEVERITY_VALUES,
} from "../src/domain/issue-classification.js";
import {
  createKnowledgeSchema,
  reviewKnowledgeSchema,
  rejectKnowledgeSchema,
  reviseKnowledgeSchema,
  listApprovedKnowledgeQuerySchema,
  myKnowledgeQuerySchema,
  reviewQueueQuerySchema,
} from "../src/validation/knowledge.validation.js";
import { createCommentSchema } from "../src/validation/comment.validation.js";
import { createProjectSchema } from "../src/validation/project.validation.js";
import { objectIdString } from "../src/validation/shared/objectId.js";
import {
  applicantIdParamSchema,
  applyExpertApplicationSchema,
  approveExpertApplicationSchema,
  rejectExpertApplicationSchema,
} from "../src/validation/expert-application.validation.js";
import { registerSchema, loginSchema, passwordResetRequestSchema, passwordResetSchema } from "../src/validation/auth.validation.js";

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

const VALID_OID = "507f1f77bcf86cd799439011";
const validPoint = (coords) => ({ type: "Point", coordinates: coords });

// ---------------------------------------------------------------------
// 1. Valid / invalid Issue payloads
// ---------------------------------------------------------------------
check("1a. Valid Issue payload passes", () => {
  const result = createIssueSchema.safeParse({
    title: "Broken pipeline",
    description: "Water leaking near the main road",
    location: validPoint([77.5, 12.9]),
  });
  assert.equal(result.success, true);
});

check("1b. Issue payload missing title fails", () => {
  const result = createIssueSchema.safeParse({
    description: "Water leaking near the main road",
    location: validPoint([77.5, 12.9]),
  });
  assert.equal(result.success, false);
});

check("1c. Issue payload with empty title fails", () => {
  const result = createIssueSchema.safeParse({
    title: "   ",
    description: "Water leaking near the main road",
    location: validPoint([77.5, 12.9]),
  });
  assert.equal(result.success, false);
});

check("1d. Issue payload missing location fails", () => {
  const result = createIssueSchema.safeParse({
    title: "Broken pipeline",
    description: "Water leaking near the main road",
  });
  assert.equal(result.success, false);
});

check("1e. Issue payload accepts omitted category/severity", () => {
  const result = createIssueSchema.safeParse({
    title: "Broken pipeline",
    description: "Water leaking near the main road",
    location: validPoint([77.5, 12.9]),
  });
  assert.equal(result.success, true);
});

check("1f. Every canonical category and severity is accepted", () => {
  const base = {
    title: "t",
    description: "d",
    location: validPoint([77.5, 12.9]),
  };
  for (const category of ISSUE_CATEGORY_VALUES) {
    assert.equal(createIssueSchema.safeParse({ ...base, category }).success, true, category);
  }
  for (const severity of ISSUE_SEVERITY_VALUES) {
    assert.equal(createIssueSchema.safeParse({ ...base, severity }).success, true, severity);
  }
});

check("1g. Non-canonical category/severity are rejected (incl. legacy, case, blank)", () => {
  const base = {
    title: "t",
    description: "d",
    location: validPoint([77.5, 12.9]),
  };
  for (const category of ["infrastructure", "Leakage_Wastage", "", " other "]) {
    assert.equal(createIssueSchema.safeParse({ ...base, category }).success, false, `category ${JSON.stringify(category)}`);
  }
  for (const severity of ["HIGH", "urgent", "", " low"]) {
    assert.equal(createIssueSchema.safeParse({ ...base, severity }).success, false, `severity ${JSON.stringify(severity)}`);
  }
});

check("1h. Classification contract is well-formed (unique values, labels, descriptions)", () => {
  for (const list of [ISSUE_CATEGORIES, ISSUE_SEVERITIES]) {
    assert.equal(new Set(list.map((e) => e.value)).size, list.length);
    for (const e of list) {
      assert.match(e.value, /^[a-z]+(_[a-z]+)*$/);
      assert.ok(e.label.length > 0 && e.description.length > 0);
    }
  }
});

// ---------------------------------------------------------------------
// 2. Longitude / latitude boundaries
// ---------------------------------------------------------------------
function issueWithCoords(coords) {
  return createIssueSchema.safeParse({
    title: "t",
    description: "d",
    location: validPoint(coords),
  });
}

check("2a. Longitude exactly -180 is valid (inclusive boundary)", () => {
  assert.equal(issueWithCoords([-180, 0]).success, true);
});
check("2b. Longitude exactly 180 is valid (inclusive boundary)", () => {
  assert.equal(issueWithCoords([180, 0]).success, true);
});
check("2c. Latitude exactly -90 is valid (inclusive boundary)", () => {
  assert.equal(issueWithCoords([0, -90]).success, true);
});
check("2d. Latitude exactly 90 is valid (inclusive boundary)", () => {
  assert.equal(issueWithCoords([0, 90]).success, true);
});
check("2e. Longitude -180.0001 is invalid (just outside boundary)", () => {
  assert.equal(issueWithCoords([-180.0001, 0]).success, false);
});
check("2f. Longitude 180.0001 is invalid (just outside boundary)", () => {
  assert.equal(issueWithCoords([180.0001, 0]).success, false);
});
check("2g. Latitude -90.0001 is invalid (just outside boundary)", () => {
  assert.equal(issueWithCoords([0, -90.0001]).success, false);
});
check("2h. Latitude 90.0001 is invalid (just outside boundary)", () => {
  assert.equal(issueWithCoords([0, 90.0001]).success, false);
});
check("2i. Coordinate tuple with wrong length is invalid (Zod tuple arity)", () => {
  assert.equal(issueWithCoords([77.5]).success, false);
});

// ---------------------------------------------------------------------
// 3. Invalid ObjectIds
// ---------------------------------------------------------------------
check("3a. Valid 24-hex-char ObjectId string passes", () => {
  assert.equal(objectIdString.safeParse(VALID_OID).success, true);
});
check("3b. Too-short ObjectId string fails", () => {
  assert.equal(objectIdString.safeParse("507f1f77bcf86cd79943901").success, false);
});
check("3c. Too-long ObjectId string fails", () => {
  assert.equal(objectIdString.safeParse(VALID_OID + "a").success, false);
});
check("3d. Non-hex ObjectId string fails", () => {
  assert.equal(objectIdString.safeParse("not-an-objectid-string!!").success, false);
});
check("3e. Empty string fails", () => {
  assert.equal(objectIdString.safeParse("").success, false);
});

// ---------------------------------------------------------------------
// 4. Valid / invalid Knowledge review decisions, and 5. rejected requires feedback
// ---------------------------------------------------------------------
check("4a. Valid Knowledge creation payload passes", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    body: "How to set up a low-cost drip irrigation system.",
    category: "agriculture_irrigation",
    topics: ["efficient_irrigation"],
    region: "Bihar",
  });
  assert.equal(result.success, true);
});

check("4b. Knowledge creation payload missing body fails", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    category: "agriculture_irrigation",
  });
  assert.equal(result.success, false);
});

check("4c. Knowledge creation payload missing Category fails", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    body: "How to set up a low-cost drip irrigation system.",
  });
  assert.equal(result.success, false);
});

check("4d. Knowledge creation payload missing Topics fails", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    body: "How to set up a low-cost drip irrigation system.",
    category: "agriculture_irrigation",
    region: "Bihar",
  });
  assert.equal(result.success, false);
});

check("4e. Knowledge creation payload missing Region fails", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    body: "How to set up a low-cost drip irrigation system.",
    category: "agriculture_irrigation",
    topics: ["efficient_irrigation"],
  });
  assert.equal(result.success, false);
});

check("4f. Knowledge creation rejects an empty Category", () => {
  const result = createKnowledgeSchema.safeParse({
    title: "Drip irrigation basics",
    body: "How to set up a low-cost drip irrigation system.",
    category: "",
  });
  assert.equal(result.success, false);
});

check("4g. Knowledge creation rejects empty or malformed Topic entries", () => {
  for (const topics of [[""], "efficient_irrigation"]) {
    const result = createKnowledgeSchema.safeParse({
      title: "Drip irrigation basics",
      body: "How to set up a low-cost drip irrigation system.",
      category: "agriculture_irrigation",
      topics,
      region: "Bihar",
    });
    assert.equal(result.success, false);
  }
});

check("4h. Review decision 'approved' without feedback passes", () => {
  const result = reviewKnowledgeSchema.safeParse({ decision: "approved" });
  assert.equal(result.success, true);
});

check("4i. Review decision 'approved' WITH feedback also passes (feedback is optional, not forbidden)", () => {
  const result = reviewKnowledgeSchema.safeParse({
    decision: "approved",
    feedback: "great article, minor style notes",
  });
  assert.equal(result.success, true);
});

check("4j. Review decision with invalid enum value fails", () => {
  const result = reviewKnowledgeSchema.safeParse({ decision: "maybe" });
  assert.equal(result.success, false);
});

// --- 5. rejected review requiring feedback ---
check("5a. Review decision 'rejected' WITH non-empty feedback passes", () => {
  const result = reviewKnowledgeSchema.safeParse({
    decision: "rejected",
    feedback: "needs more sourcing",
  });
  assert.equal(result.success, true);
});

check("5b. Review decision 'rejected' WITHOUT feedback fails", () => {
  const result = reviewKnowledgeSchema.safeParse({ decision: "rejected" });
  assert.equal(result.success, false);
  const feedbackIssue = result.error.issues.find((i) => i.path.includes("feedback"));
  assert.ok(feedbackIssue, "error should be attributed to the feedback field");
});

check("5c. Review decision 'rejected' with empty-string feedback fails", () => {
  const result = reviewKnowledgeSchema.safeParse({ decision: "rejected", feedback: "" });
  assert.equal(result.success, false);
});

check("5d. Review decision 'rejected' with whitespace-only feedback fails", () => {
  // trim() happens inside the schema's own .trim() call on the field
  // before the superRefine check runs, so whitespace-only input is
  // reduced to an empty string by the time the conditional check sees it.
  const result = reviewKnowledgeSchema.safeParse({ decision: "rejected", feedback: "   " });
  assert.equal(result.success, false);
});

// ---------------------------------------------------------------------
// 6. Comment ISSUE / WIKI
// ---------------------------------------------------------------------
check("6a. Comment with refType 'ISSUE' passes", () => {
  const result = createCommentSchema.safeParse({
    refType: "ISSUE",
    refId: VALID_OID,
    body: "This is affecting my street too.",
  });
  assert.equal(result.success, true);
});

check("6b. Comment with refType 'WIKI' passes", () => {
  const result = createCommentSchema.safeParse({
    refType: "WIKI",
    refId: VALID_OID,
    body: "Great explanation, thanks!",
  });
  assert.equal(result.success, true);
});

check("6c. Comment with an unrecognized refType fails (e.g. 'KNOWLEDGE')", () => {
  // Confirms the discriminator stays "WIKI" per the locked terminology —
  // "KNOWLEDGE" is NOT a valid refType even though the collection is
  // named Knowledge (see comment.validation.js / persistence-design.md §3).
  const result = createCommentSchema.safeParse({
    refType: "KNOWLEDGE",
    refId: VALID_OID,
    body: "test",
  });
  assert.equal(result.success, false);
});

check("6d. Comment with optional parentComment (valid ObjectId) passes", () => {
  const result = createCommentSchema.safeParse({
    refType: "ISSUE",
    refId: VALID_OID,
    body: "Replying to the above.",
    parentComment: VALID_OID,
  });
  assert.equal(result.success, true);
});

check("6e. Comment with invalid parentComment shape fails", () => {
  const result = createCommentSchema.safeParse({
    refType: "ISSUE",
    refId: VALID_OID,
    body: "Replying to the above.",
    parentComment: "not-a-valid-id",
  });
  assert.equal(result.success, false);
});

check("6f. Comment without parentComment (top-level comment) passes", () => {
  const result = createCommentSchema.safeParse({
    refType: "ISSUE",
    refId: VALID_OID,
    body: "A fresh top-level comment.",
  });
  assert.equal(result.success, true);
});

// ---------------------------------------------------------------------
// 7. Project ObjectId shape
// ---------------------------------------------------------------------
check("7a. Valid Project payload with well-shaped originIssue passes", () => {
  const result = createProjectSchema.safeParse({
    title: "Community pipe repair",
    description: "Organizing volunteers to fix the reported leak.",
    originIssue: VALID_OID,
  });
  assert.equal(result.success, true);
});

check("7b. Project payload with malformed originIssue fails", () => {
  const result = createProjectSchema.safeParse({
    title: "Community pipe repair",
    description: "Organizing volunteers to fix the reported leak.",
    originIssue: "12345",
  });
  assert.equal(result.success, false);
});

check("7c. Project payload missing originIssue fails", () => {
  const result = createProjectSchema.safeParse({
    title: "Community pipe repair",
    description: "Organizing volunteers to fix the reported leak.",
  });
  assert.equal(result.success, false);
});

// ---------------------------------------------------------------------
// 8. Transition schema: accepts all known status values, enforces no legality
// ---------------------------------------------------------------------
const ALL_ISSUE_STATUSES = ["open", "acknowledged", "in_progress", "resolved", "verified"];

for (const status of ALL_ISSUE_STATUSES) {
  check(`8. changeIssueStatusSchema accepts targetStatus="${status}" (shape only, not legality)`, () => {
    const result = changeIssueStatusSchema.safeParse({ targetStatus: status });
    assert.equal(result.success, true);
  });
}

check("8f. changeIssueStatusSchema rejects an unrecognized status string", () => {
  const result = changeIssueStatusSchema.safeParse({ targetStatus: "closed" });
  assert.equal(result.success, false);
});

check("8g. changeIssueStatusSchema accepting 'open' as a target is deliberate, not an oversight", () => {
  // "open" can never legally be a transition TARGET under ADR-0003's
  // graph (it's a source-only state). This schema does NOT know that —
  // and is not supposed to. Transition legality is the service layer's
  // job (changeStatus()), not Zod's. This check exists so that fact
  // stays documented and testable, not just asserted in a comment.
  const result = changeIssueStatusSchema.safeParse({ targetStatus: "open" });
  assert.equal(
    result.success,
    true,
    "schema should accept 'open' as shape-valid even though it's never a legal transition target"
  );
});

// ---------------------------------------------------------------------
// 9. Auth: registerSchema
// ---------------------------------------------------------------------
const VALID_REGISTER = {
  name: "Test User",
  email: "test@example.com",
  password: "correcthorsebatterystaple",
};

check("9a. Valid register payload passes", () => {
  assert.equal(registerSchema.safeParse(VALID_REGISTER).success, true);
});

check("9b. Empty-string name fails", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, name: "" }).success, false);
});

check("9c. Whitespace-only name fails", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, name: "   " }).success, false);
});

check("9d. Name exactly 100 characters passes (inclusive boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, name: "a".repeat(100) }).success, true);
});

check("9e. Name of 101 characters fails (just outside boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, name: "a".repeat(101) }).success, false);
});

check("9f. Malformed email fails", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, email: "not-an-email" }).success, false);
});

check("9g. Email is trimmed and lowercased in the parsed result", () => {
  const result = registerSchema.safeParse({ ...VALID_REGISTER, email: "  Test@Example.COM  " });
  assert.equal(result.success, true);
  assert.equal(result.data.email, "test@example.com");
});

check("9h. Name is trimmed in the parsed result", () => {
  const result = registerSchema.safeParse({ ...VALID_REGISTER, name: "  Trimmed  " });
  assert.equal(result.success, true);
  assert.equal(result.data.name, "Trimmed");
});

check("9i. Password exactly 8 characters passes (inclusive boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, password: "12345678" }).success, true);
});

check("9j. Password of 7 characters fails (just outside boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, password: "1234567" }).success, false);
});

check("9k. Password exactly 128 characters passes (inclusive boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, password: "a".repeat(128) }).success, true);
});

check("9l. Password of 129 characters fails (just outside boundary)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, password: "a".repeat(129) }).success, false);
});

check("9m. A password with no uppercase/digit/symbol still passes — no composition rules are enforced (locked decision, not an oversight)", () => {
  assert.equal(registerSchema.safeParse({ ...VALID_REGISTER, password: "alllowercaseletters" }).success, true);
});

// ---------------------------------------------------------------------
// 10. Auth: loginSchema
// ---------------------------------------------------------------------
check("10a. Valid login payload passes", () => {
  assert.equal(loginSchema.safeParse({ email: "test@example.com", password: "correcthorsebatterystaple" }).success, true);
});

check("10b. Login email is trimmed and lowercased in the parsed result", () => {
  const result = loginSchema.safeParse({ email: "  Test@Example.COM  ", password: "x" });
  assert.equal(result.success, true);
  assert.equal(result.data.email, "test@example.com");
});

check("10c. Malformed login email fails", () => {
  assert.equal(loginSchema.safeParse({ email: "not-an-email", password: "x" }).success, false);
});

check("10d. loginSchema does NOT enforce registration password-length rules — a 1-character password passes shape validation (must still reach credential verification)", () => {
  const result = loginSchema.safeParse({ email: "test@example.com", password: "x" });
  assert.equal(
    result.success,
    true,
    "a short password must pass shape validation at login — rejecting it here would leak information instead of the generic INVALID_CREDENTIALS the service layer produces"
  );
});

check("10e. loginSchema does NOT enforce the 128-character maximum either — a very long (wrong) password still passes shape validation", () => {
  const result = loginSchema.safeParse({ email: "test@example.com", password: "a".repeat(500) });
  assert.equal(result.success, true);
});

check("10f. Missing password fails (still requires the field to be present and a string)", () => {
  assert.equal(loginSchema.safeParse({ email: "test@example.com" }).success, false);
});

check("10g. Password reset request normalizes a valid email", () => {
  assert.deepEqual(passwordResetRequestSchema.parse({ email: " Reset@Example.Test " }), { email: "reset@example.test" });
});
check("10h. Password reset request rejects malformed email", () => {
  assert.equal(passwordResetRequestSchema.safeParse({ email: "bad" }).success, false);
});
check("10i. Reset password enforces the existing 8–128 character policy", () => {
  assert.equal(passwordResetSchema.safeParse({ token: "token", password: "12345678" }).success, true);
  assert.equal(passwordResetSchema.safeParse({ token: "token", password: "short" }).success, false);
  assert.equal(passwordResetSchema.safeParse({ token: "token", password: "x".repeat(129) }).success, false);
});

// ---------------------------------------------------------------------
// 11. Knowledge reject / revise (Routes milestone — separate-route schemas)
// ---------------------------------------------------------------------
check("11a. Reject with non-empty feedback passes", () => {
  const result = rejectKnowledgeSchema.safeParse({ feedback: "needs more sourcing" });
  assert.equal(result.success, true);
});

check("11b. Reject with missing feedback fails", () => {
  assert.equal(rejectKnowledgeSchema.safeParse({}).success, false);
});

check("11c. Reject with empty-string feedback fails", () => {
  assert.equal(rejectKnowledgeSchema.safeParse({ feedback: "" }).success, false);
});

check("11d. Reject with whitespace-only feedback fails", () => {
  assert.equal(rejectKnowledgeSchema.safeParse({ feedback: "   " }).success, false);
});

check("11e. Revise with all three fields passes", () => {
  const result = reviseKnowledgeSchema.safeParse({
    title: "Updated title",
    body: "Updated body",
    category: "agriculture_irrigation",
    topics: ["efficient_irrigation"],
    region: "Bihar",
  });
  assert.equal(result.success, true);
});

check("11f. Revise with an empty object passes (service tolerates a no-op revision)", () => {
  assert.equal(reviseKnowledgeSchema.safeParse({}).success, true);
});

check("11g. Revise with only title passes (all fields independently optional)", () => {
  assert.equal(reviseKnowledgeSchema.safeParse({ title: "Updated title" }).success, true);
});

check("11h. Revise with an empty-string title fails (not empty, just absent, is what's allowed)", () => {
  assert.equal(reviseKnowledgeSchema.safeParse({ title: "" }).success, false);
});

// ---------------------------------------------------------------------
// 11b. Public Learn discovery query (Issue #232)
// ---------------------------------------------------------------------
check("11i. Learn query accepts canonical single Category and repeated Topic/Region values", () => {
  const result = listApprovedKnowledgeQuerySchema.safeParse({
    q: "  rainwater  ",
    category: "water_conservation",
    topic: ["rainwater_harvesting", "water_reuse"],
    region: ["bihar", "jharkhand"],
    page: "2",
    limit: "10",
  });
  assert.equal(result.success, true);
  assert.deepEqual(result.data, {
    q: "rainwater",
    category: "water_conservation",
    topic: ["rainwater_harvesting", "water_reuse"],
    region: ["bihar", "jharkhand"],
    page: 2,
    limit: 10,
  });
});

check("11j. Learn query rejects unknown or alias Category/Topic values", () => {
  assert.equal(
    listApprovedKnowledgeQuerySchema.safeParse({ category: "water conservation" }).success,
    false,
  );
  assert.equal(
    listApprovedKnowledgeQuerySchema.safeParse({ topic: ["rain water harvesting"] }).success,
    false,
  );
});

check("11k. Learn query accepts unknown Region keys as exact filters", () => {
  assert.equal(
    listApprovedKnowledgeQuerySchema.safeParse({ region: ["never-seen-region"] }).success,
    true,
  );
});

// ---------------------------------------------------------------------
// 12. Knowledge workflow read queries (Issue #74)
// ---------------------------------------------------------------------
check("12a. My Knowledge query defaults to page 1 / limit 20 with no status", () => {
  const r = myKnowledgeQuerySchema.safeParse({});
  assert.equal(r.success, true);
  assert.deepEqual(r.data, { page: 1, limit: 20 });
});

check("12b. My Knowledge accepts each of the four existing lifecycle statuses", () => {
  for (const status of ["draft", "pending_review", "approved", "rejected"]) {
    assert.equal(myKnowledgeQuerySchema.safeParse({ status }).success, true, status);
  }
});

check("12c. My Knowledge rejects an unknown status", () => {
  assert.equal(myKnowledgeQuerySchema.safeParse({ status: "published" }).success, false);
});

check("12d. My Knowledge and Review queue reject out-of-range pagination", () => {
  for (const schema of [myKnowledgeQuerySchema, reviewQueueQuerySchema]) {
    assert.equal(schema.safeParse({ page: "0" }).success, false);
    assert.equal(schema.safeParse({ limit: "51" }).success, false);
    assert.equal(schema.safeParse({ limit: "abc" }).success, false);
  }
});

check("12e. Review queue takes no status parameter (it is fixed to pending_review at the service)", () => {
  const r = reviewQueueQuerySchema.safeParse({ status: "draft" });
  assert.equal(r.success, true);
  assert.equal("status" in r.data, false);
});

// ---------------------------------------------------------------------
// 13. Public Issue discovery query (Issue #41)
// ---------------------------------------------------------------------
check("13a. Discovery query with no parameters keeps the pre-#41 defaults", () => {
  const r = listIssuesQuerySchema.safeParse({});
  assert.equal(r.success, true);
  assert.deepEqual(r.data, { page: 1, limit: 20 });
});

check("13b. Discovery query parses every filter; bbox becomes [west,south,east,north]; q is trimmed", () => {
  const r = listIssuesQuerySchema.safeParse({
    status: "open",
    category: "water_quality",
    severity: "high",
    q: "  burst pipe ",
    bbox: "77, 12, 78, 13",
    page: "2",
    limit: "10",
  });
  assert.equal(r.success, true);
  assert.deepEqual(r.data, {
    status: "open",
    category: "water_quality",
    severity: "high",
    q: "burst pipe",
    bbox: [77, 12, 78, 13],
    page: 2,
    limit: 10,
  });
});

check("13c. Discovery query rejects unknown category/severity and malformed or out-of-bounds q/bbox", () => {
  for (const bad of [
    { category: "nope" },
    { severity: "nope" },
    { q: "a" },
    { q: '""' },
    { q: "a".repeat(101) },
    { q: ["ab", "cd"] },
    { bbox: "1,2,3" },
    { bbox: "a,b,c,d" },
    { bbox: "78,12,77,13" },
    { bbox: "0,0,10.01,1" },
    { bbox: "-180,-85,180,85" },
    { bbox: ["0,0,1,1", "0,0,2,2"] },
  ]) {
    assert.equal(listIssuesQuerySchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

check("EA-1. applicant id param must be an ObjectId", () => {
  assert.equal(applicantIdParamSchema.safeParse({ userId: VALID_OID }).success, true);
  assert.equal(applicantIdParamSchema.safeParse({ userId: "nope" }).success, false);
});

const EA_SUBMISSION = {
  expertiseAreas: ["groundwater_wells"],
  experience: "x".repeat(80),
  acknowledgement: { version: 1 },
};

check("EA-2. apply body is a strict submission: empty body, smuggled role/status/applicant and client-set ack facts rejected", () => {
  assert.equal(applyExpertApplicationSchema.safeParse(EA_SUBMISSION).success, true);
  assert.equal(applyExpertApplicationSchema.safeParse({}).success, false, "empty body no longer valid (EXP-L9+)");
  for (const k of ["role", "status", "applicant", "reviewer", "expertApplication"]) {
    assert.equal(applyExpertApplicationSchema.safeParse({ ...EA_SUBMISSION, [k]: "EXPERT" }).success, false, k);
    assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1, note: "long enough note", [k]: "EXPERT" }).success, false, k);
    assert.equal(approveExpertApplicationSchema.safeParse({ revision: 1, [k]: "EXPERT" }).success, false, k);
  }
  for (const k of ["acceptedAt", "textSha256", "text"]) {
    assert.equal(
      applyExpertApplicationSchema.safeParse({ ...EA_SUBMISSION, acknowledgement: { version: 1, [k]: "x" } }).success,
      false,
      k,
    );
  }
});

check("EA-3. reject: revision required, note REQUIRED, trimmed, 10..500; approve: note optional, trimmed, 1..500", () => {
  assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1 }).success, false);
  assert.equal(rejectExpertApplicationSchema.safeParse({ note: "needs detail" }).success, false, "revision required");
  assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1, note: "needs detail" }).success, true);
  assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1, note: "   " }).success, false);
  assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1, note: "123456789" }).success, false);
  assert.equal(rejectExpertApplicationSchema.safeParse({ revision: 1, note: "x".repeat(501) }).success, false);
  assert.equal(rejectExpertApplicationSchema.parse({ revision: 1, note: "  0123456789  " }).note, "0123456789");
  assert.equal(approveExpertApplicationSchema.safeParse({ revision: 1 }).success, true);
  assert.equal(approveExpertApplicationSchema.safeParse({}).success, false);
  assert.equal(approveExpertApplicationSchema.safeParse({ revision: 1, note: "   " }).success, false);
  for (const revision of [0, -1, 1.5, "1", 10_001, null]) {
    assert.equal(approveExpertApplicationSchema.safeParse({ revision }).success, false, String(revision));
  }
});

check("locationLabel: optional, normalized, rejects markup/over-length (#134)", () => {
  const base = {
    title: "t",
    description: "d",
    location: { type: "Point", coordinates: [77.5, 12.9] },
  };
  assert.equal(createIssueSchema.safeParse(base).success, true);
  const ok = createIssueSchema.safeParse({ ...base, locationLabel: "  A,\n B " });
  assert.equal(ok.success, true);
  assert.equal(ok.data.locationLabel, "A, B");
  assert.equal(createIssueSchema.safeParse({ ...base, locationLabel: "<b>x</b>" }).success, false);
  assert.equal(createIssueSchema.safeParse({ ...base, locationLabel: "x".repeat(201) }).success, false);
  assert.equal(createIssueSchema.safeParse({ ...base, locationLabel: 5 }).success, false);
});

// ---------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------
console.log("\nValidation-layer verification\n" + "=".repeat(40));
for (const r of results) {
  console.log(`${r.ok ? "✔" : "✘"} ${r.label}${r.ok ? "" : `\n    ${r.error}`}`);
}
console.log("=".repeat(40));
console.log(`${results.length - failures}/${results.length} checks passed`);

if (failures > 0) {
  process.exitCode = 1;
}
