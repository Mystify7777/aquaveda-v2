import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { Issue } from "../src/models/Issue.js";
import { acceptRemediation, grantRemediation, recordRemediationProgress, withdrawRemediation } from "../src/services/remediation.service.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import {
  asActor,
  expectCode,
  inProgressIssue,
  issueWithPendingGrant,
  makeWorld,
  raw,
  withInterleave,
} from "./helpers/lifecycleFixtures.js";
import { assertNoPrivateKeys, makeHttpWorld, startIssueHttpApp } from "./helpers/issueHttp.js";

let app;
let w;

before(async () => {
  await setupTestDb();
  app = await startIssueHttpApp();
});
after(async () => {
  await app.close();
  await teardownTestDb();
});
beforeEach(async () => {
  await clearCollections();
  w = await makeWorld();
});

describe("remediation progress domain contract (ADR-0008 §4)", () => {
  it("only the accepted grantee can append a normalized progress note while in_progress", async () => {
    const issue = await inProgressIssue(w);
    const before = await raw(issue._id);
    const originalGrant = JSON.stringify(before.remediation);
    const updated = await recordRemediationProgress(asActor(w.grantee), issue._id, {
      note: "  Checked   the pump.\r\n\r\n Flow is stable.  ",
    });
    const stored = await raw(issue._id);
    assert.equal(updated.status, "in_progress");
    assert.equal(stored.status, "in_progress");
    assert.equal(stored.statusHistory.length, 3);
    assert.equal(JSON.stringify(stored.remediation), originalGrant, "progress must not mutate the current grant");
    assert.equal(stored.remediationHistory.at(-1).type, "progress");
    assert.equal(stored.remediationHistory.at(-1).note, "Checked the pump.\n\nFlow is stable.");
    assert.equal(String(stored.remediationHistory.at(-1).actor), w.grantee.id);
    assert.equal(String(stored.remediationHistory.at(-1).grantee), w.grantee.id);
  });

  it("rejects unrelated users and admins, and rejects a pending grantee", async () => {
    const issue = await inProgressIssue(w);
    await expectCode(recordRemediationProgress(asActor(w.other), issue._id, { note: "Update" }), "FORBIDDEN");
    await expectCode(recordRemediationProgress(asActor(w.admin), issue._id, { note: "Update" }), "FORBIDDEN");

    const pending = await issueWithPendingGrant(w, { status: "in_progress" });
    await expectCode(recordRemediationProgress(asActor(w.grantee), pending._id, { note: "Update" }), "INVALID_STATE");
  });

  it("requires a non-empty normalized note and enforces the 2000-character bound", async () => {
    const issue = await inProgressIssue(w);
    await expectCode(recordRemediationProgress(asActor(w.grantee), issue._id, { note: "  \n " }), "VALIDATION_FAILED");
    await expectCode(recordRemediationProgress(asActor(w.grantee), issue._id, { note: "x".repeat(2001) }), "VALIDATION_FAILED");
    assert.equal((await raw(issue._id)).remediationHistory.filter((e) => e.type === "progress").length, 0);
  });

  it("cannot append against a replacement grant after a stale pre-read", async () => {
    const issue = await inProgressIssue(w);
    const originalGrant = String((await raw(issue._id)).remediation.grantId);
    await withInterleave(
      async () => {
        await withdrawRemediation(asActor(w.expert1), issue._id, { note: "Reassigning the work." });
        await grantRemediation(asActor(w.expert1), issue._id, w.grantee.id);
        await acceptRemediation(asActor(w.grantee), issue._id);
      },
      () => expectCode(recordRemediationProgress(asActor(w.grantee), issue._id, { note: "Stale update" }), "STATE_RACE"),
    );
    const stored = await raw(issue._id);
    assert.notEqual(String(stored.remediation.grantId), originalGrant);
    assert.equal(stored.remediationHistory.filter((entry) => entry.type === "progress").length, 0);
  });

  it("enforces 50 events per grant atomically, including concurrent writers", async () => {
    const issue = await inProgressIssue(w);
    const grantId = (await raw(issue._id)).remediation.grantId;
    const seed = Array.from({ length: 49 }, (_, index) => ({
      type: "progress",
      grantId,
      actor: w.grantee.id,
      grantee: w.grantee.id,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
      note: `seed ${index}`,
    }));
    await Issue.updateOne({ _id: issue._id }, { $push: { remediationHistory: { $each: seed } } });

    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => recordRemediationProgress(asActor(w.grantee), issue._id, { note: "Final update" })),
    );
    assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
    for (const result of attempts.filter((r) => r.status === "rejected")) {
      assert.equal(result.reason.code, "INVALID_STATE");
      assert.equal(result.reason.details?.reason, "PROGRESS_CAP_REACHED");
    }
    const stored = await raw(issue._id);
    assert.equal(stored.remediationHistory.filter((e) => e.type === "progress" && String(e.grantId) === String(grantId)).length, 50);
  });

  it("counts progress independently for each grant and preserves history after grant removal", async () => {
    const issue = await inProgressIssue(w);
    const firstGrant = (await raw(issue._id)).remediation.grantId;
    await recordRemediationProgress(asActor(w.grantee), issue._id, { note: "First grant update" });
    await withdrawRemediation(asActor(w.expert1), issue._id, { note: "Reassigning the work." });
    await grantRemediation(asActor(w.expert1), issue._id, w.grantee.id);
    await acceptRemediation(asActor(w.grantee), issue._id);
    const replacement = await raw(issue._id);
    assert.notEqual(String(replacement.remediation.grantId), String(firstGrant));
    assert.equal(replacement.remediationHistory.filter((e) => e.type === "progress" && String(e.grantId) === String(firstGrant)).length, 1);
    assert.equal(replacement.remediationHistory.filter((e) => e.type === "progress" && String(e.grantId) === String(replacement.remediation.grantId)).length, 0);
    await recordRemediationProgress(asActor(w.grantee), issue._id, { note: "Replacement grant update" });
    assert.equal((await raw(issue._id)).remediationHistory.filter((e) => e.type === "progress" && String(e.grantId) === String(replacement.remediation.grantId)).length, 1);
  });
});

describe("remediation progress HTTP and public projection", () => {
  beforeEach(async () => {
    await clearCollections();
    w = await makeHttpWorld();
  });

  it("exposes the progress capability only to the accepted grantee", async () => {
    const issue = await inProgressIssue(w);
    const grantee = await app.request("GET", `/api/v1/issues/${issue._id}/workflow`, { token: w.grantee.token });
    const expert = await app.request("GET", `/api/v1/issues/${issue._id}/workflow`, { token: w.expert1.token });
    assert.ok(grantee.json.data.actions.includes("remediation.progress"));
    assert.ok(!expert.json.data.actions.includes("remediation.progress"));
  });

  it("posts progress and publishes only the approved activity projection", async () => {
    const issue = await inProgressIssue(w);
    const posted = await app.request("POST", `/api/v1/issues/${issue._id}/remediation/progress`, {
      token: w.grantee.token,
      body: { note: "Inspected the filter and restored normal flow." },
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.json));
    assert.ok(!("activity" in posted.json.data.issue), "mutation DTO remains without activity");

    const detail = await app.request("GET", `/api/v1/issues/${issue._id}`);
    const progress = detail.json.data.activity.find((entry) => entry.type === "progress_noted");
    assert.ok(progress);
    assert.equal(progress.note, "Inspected the filter and restored normal flow.");
    assert.equal(progress.actor._id, w.grantee.id);
    assert.equal(progress.actor.name, w.grantee.name);
    assertNoPrivateKeys(assert, detail.json);

    const list = await app.request("GET", "/api/v1/issues");
    const item = list.json.data.items.find((entry) => entry._id === String(issue._id));
    assert.ok(item);
    assert.ok(!("activity" in item), "progress stays absent from list payloads");
  });

  it("rejects anonymous and unrelated callers without appending history", async () => {
    const issue = await inProgressIssue(w);
    const anonymous = await app.request("POST", `/api/v1/issues/${issue._id}/remediation/progress`, { body: { note: "Update" } });
    const unrelated = await app.request("POST", `/api/v1/issues/${issue._id}/remediation/progress`, {
      token: w.other.token,
      body: { note: "Update" },
    });
    assert.equal(anonymous.status, 401);
    assert.equal(unrelated.status, 403);
    assert.equal((await raw(issue._id)).remediationHistory.filter((e) => e.type === "progress").length, 0);
  });
});
