import mongoose from "mongoose";
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { Issue } from "../src/models/Issue.js";
import { User } from "../src/models/User.js";
import {
  changeStatus,
  dismissResolutionDispute,
  raiseResolutionDispute,
} from "../src/services/issue.service.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import {
  asActor,
  expectCode,
  makeUser,
  makeWorld,
  openIssue,
  raw,
  resolvedIssue,
  withInterleave,
} from "./helpers/lifecycleFixtures.js";

/** Real MongoDB tests for ADR-0008 dispute mutations and conditional writes. */

let w;
before(setupTestDb);
after(teardownTestDb);
beforeEach(async () => {
  await clearCollections();
  w = await makeWorld();
});

const openEvents = (stored) => {
  const open = new Set();
  for (const event of stored.disputeHistory ?? []) {
    const id = String(event.disputeId);
    if (event.type === "raised") open.add(id);
    else open.delete(id);
  }
  return open;
};

describe("raiseResolutionDispute", () => {
  it("appends a reason to the current resolution cycle without changing lifecycle or remediation", async () => {
    const issue = await resolvedIssue(w);
    const before = await raw(issue._id);
    const updated = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "The leak is still active." });
    const stored = await raw(issue._id);

    assert.equal(updated.status, "resolved");
    assert.equal(stored.status, before.status);
    assert.deepEqual(stored.statusHistory, before.statusHistory);
    assert.deepEqual(stored.remediation, before.remediation);
    assert.equal(stored.disputeHistory.length, 1);
    assert.equal(stored.disputeHistory[0].type, "raised");
    assert.equal(stored.disputeHistory[0].resolutionRef, before.statusHistory.length - 1);
    assert.equal(String(stored.disputeHistory[0].actor), w.other.id);
    assert.equal(stored.disputeHistory[0].note, "The leak is still active.");
    assert.equal(openEvents(stored).size, 1);
    assert.ok(!("disputeHistory" in updated.toJSON()), "Mongoose JSON serialization must strip raw dispute history");
  });

  it("requires a non-empty bounded note and does not append on validation failure", async () => {
    const issue = await resolvedIssue(w);
    for (const note of [undefined, null, "", "   ", 42, "x".repeat(2001)]) {
      await expectCode(raiseResolutionDispute(asActor(w.other), issue._id, { note }), "VALIDATION_FAILED");
    }
    assert.equal((await raw(issue._id)).disputeHistory?.length ?? 0, 0);
  });

  it("rejects the resolver even if the resolver is now ADMIN, with the safe reason", async () => {
    const issue = await resolvedIssue(w);
    await User.updateOne({ _id: w.grantee.id }, { $set: { role: "ADMIN" } });
    await expectCode(
      raiseResolutionDispute({ id: w.grantee.id, role: "ADMIN" }, issue._id, { note: "I disagree." }),
      "FORBIDDEN",
      { reason: "DISPUTE_RESOLVER_CANNOT_RAISE" },
    );
    assert.equal((await raw(issue._id)).disputeHistory?.length ?? 0, 0);
  });

  it("rejects a non-resolved Issue and a verified Issue", async () => {
    const issue = await resolvedIssue(w);
    await changeStatus(asActor(w.expert2), issue._id, "verified", { note: "checked" });
    await expectCode(raiseResolutionDispute(asActor(w.other), issue._id, { note: "too late" }), "INVALID_STATE");
    const active = await openIssue(w);
    await expectCode(raiseResolutionDispute(asActor(w.other), active._id, { note: "too early" }), "INVALID_STATE");
  });

  it("enforces one open dispute per user per cycle but permits a new one after dismissal", async () => {
    const issue = await resolvedIssue(w);
    const raised = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "First concern." });
    await expectCode(
      raiseResolutionDispute(asActor(w.other), issue._id, { note: "Second concern." }),
      "INVALID_STATE",
      { reason: "DISPUTE_ALREADY_OPEN" },
    );
    await dismissResolutionDispute(asActor(w.expert2), issue._id, String(raised.disputeHistory.at(-1).disputeId), { note: "Evidence checked." });
    const again = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "New evidence." });
    assert.equal(again.disputeHistory.filter((event) => event.type === "raised").length, 2);
    assert.equal(openEvents(await raw(issue._id)).size, 1);
  });

  it("enforces five open disputes per cycle and twenty raises per Issue lifetime", async () => {
    const issue = await resolvedIssue(w);
    const users = [w.other, w.reporter, await makeUser("USER"), await makeUser("USER"), await makeUser("USER")];
    for (let i = 0; i < 5; i += 1) {
      await raiseResolutionDispute(asActor(users[i]), issue._id, { note: `Reason ${i}` });
    }
    const sixth = await makeUser("USER");
    await expectCode(
      raiseResolutionDispute(asActor(sixth), issue._id, { note: "Too many." }),
      "INVALID_STATE",
      { reason: "DISPUTE_CAP_REACHED" },
    );

    const rawIssue = await raw(issue._id);
    const seeded = Array.from({ length: 20 }, (_, i) => ({
      type: "raised",
      disputeId: new mongoose.Types.ObjectId(),
      resolutionRef: rawIssue.statusHistory.length - 1,
      actor: users[0].id,
      timestamp: new Date(),
      note: `historical ${i}`,
    }));
    await Issue.updateOne({ _id: issue._id }, { $push: { disputeHistory: { $each: seeded } } });
    await expectCode(
      raiseResolutionDispute(asActor(sixth), issue._id, { note: "Lifetime cap." }),
      "INVALID_STATE",
      { reason: "DISPUTE_CAP_REACHED" },
    );
  });
});

describe("dismissResolutionDispute", () => {
  it("EXPERT dismissal records merit; ADMIN dismissal records abuse; both require a note", async () => {
    const issue = await resolvedIssue(w);
    const a = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "Claim A." });
    const idA = String(a.disputeHistory.at(-1).disputeId);
    await expectCode(dismissResolutionDispute(asActor(w.expert2), issue._id, idA), "VALIDATION_FAILED", { field: "note" });
    await dismissResolutionDispute(asActor(w.expert2), issue._id, idA, { note: "Not supported." });

    const b = await raiseResolutionDispute(asActor(w.reporter), issue._id, { note: "Claim B." });
    const idB = String(b.disputeHistory.at(-1).disputeId);
    await dismissResolutionDispute(asActor(w.admin), issue._id, idB, { note: "Abusive repetition." });

    const stored = await raw(issue._id);
    const dismissals = stored.disputeHistory.filter((event) => event.type === "dismissed");
    assert.deepEqual(dismissals.map((event) => event.basis), ["merit", "abuse"]);
    assert.deepEqual(dismissals.map((event) => String(event.actor)), [w.expert2.id, w.admin.id]);
    assert.equal(stored.status, "resolved");
  });

  it("rejects USER, resolver, and non-open disputes without appending", async () => {
    const issue = await resolvedIssue(w);
    const raised = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "Claim." });
    const disputeId = String(raised.disputeHistory.at(-1).disputeId);
    await expectCode(dismissResolutionDispute(asActor(w.reporter), issue._id, disputeId, { note: "no" }), "FORBIDDEN");
    await expectCode(dismissResolutionDispute({ id: w.grantee.id, role: "EXPERT" }, issue._id, disputeId, { note: "self" }), "FORBIDDEN");
    await dismissResolutionDispute(asActor(w.expert2), issue._id, disputeId, { note: "dismiss" });
    await expectCode(dismissResolutionDispute(asActor(w.expert2), issue._id, disputeId, { note: "again" }), "INVALID_STATE");
    assert.equal((await raw(issue._id)).disputeHistory.filter((event) => event.type === "dismissed").length, 1);
  });
});

describe("verification atomically closes every open dispute", () => {
  it("verify appends closed_verified events in the same write as the status transition", async () => {
    const issue = await resolvedIssue(w);
    await raiseResolutionDispute(asActor(w.other), issue._id, { note: "A" });
    await raiseResolutionDispute(asActor(w.reporter), issue._id, { note: "B" });
    const before = await raw(issue._id);
    await changeStatus(asActor(w.expert2), issue._id, "verified", { note: "Checked on site." });
    const after = await raw(issue._id);
    assert.equal(after.status, "verified");
    assert.equal(after.statusHistory.length, before.statusHistory.length + 1);
    assert.equal(after.disputeHistory.length, before.disputeHistory.length + 2);
    assert.deepEqual(after.disputeHistory.slice(-2).map((event) => event.type), ["closed_verified", "closed_verified"]);
    assert.equal(openEvents(after).size, 0);
  });

  it("failed verification appends upheld events atomically and a new resolution cycle permits new disputes", async () => {
    const issue = await resolvedIssue(w);
    await raiseResolutionDispute(asActor(w.other), issue._id, { note: "A" });
    await raiseResolutionDispute(asActor(w.reporter), issue._id, { note: "B" });
    await changeStatus(asActor(w.expert2), issue._id, "in_progress", { note: "The repair failed." });
    let after = await raw(issue._id);
    assert.equal(after.status, "in_progress");
    assert.deepEqual(after.disputeHistory.slice(-2).map((event) => event.type), ["upheld", "upheld"]);
    assert.equal(openEvents(after).size, 0);

    await changeStatus(asActor(w.grantee), issue._id, "resolved", { note: "Second repair." });
    await raiseResolutionDispute(asActor(w.other), issue._id, { note: "Still not fixed." });
    after = await raw(issue._id);
    assert.equal(after.disputeHistory.filter((event) => event.type === "raised").length, 3);
    assert.equal(openEvents(after).size, 1);
  });

  it("a transition with no disputes still succeeds against legacy missing disputeHistory", async () => {
    const issue = await resolvedIssue(w);
    await Issue.updateOne({ _id: issue._id }, { $unset: { disputeHistory: "" } });
    const result = await changeStatus(asActor(w.expert2), issue._id, "verified", { note: "Checked." });
    assert.equal(result.status, "verified");
    assert.equal((await raw(issue._id)).disputeHistory, undefined);
  });
});


describe("dispute history schema invariants", () => {
  it("requires integer resolution references, notes on raise/dismiss, and dismissal basis only on dismissal", async () => {
    const issue = await resolvedIssue(w);
    const doc = await Issue.findById(issue._id);
    const common = {
      disputeId: new mongoose.Types.ObjectId(),
      resolutionRef: doc.statusHistory.length - 1,
      actor: w.other.id,
      timestamp: new Date(),
    };

    doc.disputeHistory = [{ ...common, type: "raised", note: "A reason." }];
    await doc.validate();

    doc.disputeHistory = [{ ...common, type: "raised", resolutionRef: 3.5, note: "A reason." }];
    await assert.rejects(doc.validate(), (error) => error.name === "ValidationError");

    doc.disputeHistory = [{ ...common, type: "raised" }];
    await assert.rejects(doc.validate(), (error) => error.name === "ValidationError");

    doc.disputeHistory = [{ ...common, type: "dismissed", note: "A note." }];
    await assert.rejects(doc.validate(), (error) => error.name === "ValidationError");

    doc.disputeHistory = [{ ...common, type: "upheld", note: "Should not be here." }];
    await assert.rejects(doc.validate(), (error) => error.name === "ValidationError");
  });
});

describe("stale snapshots fail atomically", () => {
  it("raise loses to a concurrent failed-verification transition", async () => {
    const issue = await resolvedIssue(w);
    await withInterleave(
      () => changeStatus(asActor(w.expert2), issue._id, "in_progress", { note: "Reject." }),
      () => expectCode(raiseResolutionDispute(asActor(w.other), issue._id, { note: "stale" }), "STATE_RACE"),
    );
    const stored = await raw(issue._id);
    assert.equal(stored.status, "in_progress");
    assert.equal(stored.disputeHistory?.length ?? 0, 0);
  });

  it("verification loses to a dispute raised after its pre-read; neither half is partially applied", async () => {
    const issue = await resolvedIssue(w);
    await withInterleave(
      () => raiseResolutionDispute(asActor(w.other), issue._id, { note: "Concurrent concern." }),
      () => expectCode(changeStatus(asActor(w.expert2), issue._id, "verified", { note: "stale verification" }), "STATE_RACE"),
    );
    const stored = await raw(issue._id);
    assert.equal(stored.status, "resolved");
    assert.equal(stored.statusHistory.length, 4);
    assert.equal(stored.disputeHistory.length, 1);
    assert.equal(stored.disputeHistory[0].type, "raised");
  });

  it("dismissal loses to a concurrent status transition without appending", async () => {
    const issue = await resolvedIssue(w);
    const raised = await raiseResolutionDispute(asActor(w.other), issue._id, { note: "Concern." });
    const disputeId = String(raised.disputeHistory.at(-1).disputeId);
    await withInterleave(
      () => changeStatus(asActor(w.expert2), issue._id, "in_progress", { note: "Reject." }),
      () => expectCode(dismissResolutionDispute(asActor(w.expert1), issue._id, disputeId, { note: "stale dismissal" }), "STATE_RACE"),
    );
    const stored = await raw(issue._id);
    assert.equal(stored.status, "in_progress");
    assert.equal(stored.disputeHistory.filter((event) => event.type === "dismissed").length, 0);
    assert.equal(stored.disputeHistory.filter((event) => event.type === "upheld").length, 1);
  });
});
