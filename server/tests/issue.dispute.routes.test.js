import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { makeHttpWorld, startIssueHttpApp } from "./helpers/issueHttp.js";
import { openIssue, resolvedIssue } from "./helpers/lifecycleFixtures.js";
import { raiseResolutionDispute } from "../src/services/issue.service.js";

let app;
let w;
let previousTrustedProxyHops;

before(async () => {
  previousTrustedProxyHops = process.env.TRUSTED_PROXY_HOPS;
  process.env.TRUSTED_PROXY_HOPS = "1";
  await setupTestDb();
  app = await startIssueHttpApp();
});
after(async () => {
  await app.close();
  await teardownTestDb();
  if (previousTrustedProxyHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
  else process.env.TRUSTED_PROXY_HOPS = previousTrustedProxyHops;
});
beforeEach(async () => {
  await clearCollections();
  w = await makeHttpWorld();
});

const post = (id, suffix, user, body = {}, clientIp = "198.51.100.10") =>
  app.request("POST", `/api/v1/issues/${id}${suffix}`, { token: user?.token, body, headers: { "x-forwarded-for": clientIp } });
const getWorkflow = (id, user) =>
  app.request("GET", `/api/v1/issues/${id}/workflow`, { token: user?.token });

describe("POST /:issueId/disputes", () => {
  it("raises a dispute and returns the performer's allowlisted workflow view", async () => {
    const issue = await resolvedIssue(w);
    const response = await post(issue._id, "/disputes", w.other, { note: "The leak is still visible." }, "198.51.100.10");
    assert.equal(response.status, 201, JSON.stringify(response.json));
    assert.equal(response.json.success, true);
    assert.equal(response.json.data.issue.status, "resolved");
    assert.equal(response.json.data.issue.resolutionDisputed, true);
    assert.deepEqual(response.json.data.workflow.actions, []);
    assert.equal(response.json.data.workflow.disputes.length, 1);
    assert.equal(response.json.data.workflow.disputes[0].reason, "The leak is still visible.");
    assert.ok(!response.text.includes("disputeId"));
    assert.ok(!response.text.includes(w.other.id));

    const resolverView = await getWorkflow(issue._id, w.grantee);
    assert.equal(resolverView.status, 200);
    assert.equal(resolverView.json.data.disputes[0].reason, "The leak is still visible.");
    assert.ok(!resolverView.text.includes(w.other.id), "resolver must not learn disputant identity");

    const reviewerView = await getWorkflow(issue._id, w.expert1);
    assert.equal(reviewerView.status, 200);
    assert.equal(reviewerView.json.data.actions.includes("resolution.dispute.dismiss"), true);
    assert.equal(reviewerView.json.data.disputes[0].raisedBy._id, w.other.id);
    assert.equal(typeof reviewerView.json.data.disputes[0].disputeId, "string");
  });

  it("requires authentication and a valid reason", async () => {
    const issue = await resolvedIssue(w);
    const anonymous = await app.request("POST", `/api/v1/issues/${issue._id}/disputes`, { body: { note: "reason" } });
    assert.equal(anonymous.status, 401);

    const missing = await post(issue._id, "/disputes", w.other, {}, "198.51.100.11");
    assert.equal(missing.status, 422);
    assert.equal(missing.json.code, "VALIDATION_FAILED");
  });

  it("returns the safe resolver exclusion reason", async () => {
    const issue = await resolvedIssue(w);
    const response = await post(issue._id, "/disputes", w.grantee, { note: "self dispute" }, "198.51.100.12");
    assert.equal(response.status, 403);
    assert.equal(response.json.reason, "DISPUTE_RESOLVER_CANNOT_RAISE");
  });

  it("rejects disputes outside the resolved state", async () => {
    const issue = await openIssue(w);
    const response = await post(issue._id, "/disputes", w.other, { note: "too early" }, "198.51.100.13");
    assert.equal(response.status, 409);
    assert.equal(response.json.code, "INVALID_STATE");
  });
});

describe("POST /:issueId/disputes/:disputeId/dismiss", () => {
  it("dismisses a dispute as EXPERT and returns the new outcome", async () => {
    const issue = await resolvedIssue(w);
    await raiseResolutionDispute({ id: w.other.id, role: "USER" }, issue._id, { note: "The repair failed." });
    const reviewer = await getWorkflow(issue._id, w.expert1);
    const disputeId = reviewer.json.data.disputes[0].disputeId;
    const response = await post(issue._id, `/disputes/${disputeId}/dismiss`, w.expert1, { note: "The repair is verified by evidence." });
    assert.equal(response.status, 200, JSON.stringify(response.json));
    assert.equal(response.json.data.workflow.disputes[0].outcome, "dismissed");
    assert.equal(response.json.data.workflow.disputes[0].dismissalNote, "The repair is verified by evidence.");
    assert.equal(response.json.data.issue.resolutionDisputed, false);
  });

  it("rejects malformed ids, USER callers, and missing dismissal notes", async () => {
    const issue = await resolvedIssue(w);
    await raiseResolutionDispute({ id: w.other.id, role: "USER" }, issue._id, { note: "The repair failed." });
    const reviewer = await getWorkflow(issue._id, w.expert1);
    const disputeId = reviewer.json.data.disputes[0].disputeId;

    const malformed = await post(issue._id, "/disputes/not-an-id/dismiss", w.expert1, { note: "note" });
    assert.equal(malformed.status, 422);
    const user = await post(issue._id, `/disputes/${disputeId}/dismiss`, w.other, { note: "no" });
    assert.equal(user.status, 403);
    const missing = await post(issue._id, `/disputes/${disputeId}/dismiss`, w.expert1, {});
    assert.equal(missing.status, 422);
  });
});

describe("dispute raise rate limit", () => {
  it("limits repeated requests by trusted client IP", async () => {
    const issue = await openIssue(w);
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      results.push(await post(issue._id, "/disputes", w.other, { note: "not resolved yet" }, "198.51.100.99"));
    }
    assert.deepEqual(results.slice(0, 5).map((r) => r.status), [409, 409, 409, 409, 409]);
    assert.equal(results[5].status, 429);
    assert.equal(results[5].json.code, "TOO_MANY_REQUESTS");
    assert.ok(results[5].headers["retry-after"]);
  });
});
