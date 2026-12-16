import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { projectPublicActivityLog, projectWorkflowView } from "../src/domain/issue-activity.js";
import { toWorkflowDTO } from "../src/services/issue.dto.js";

const RESOLVER = "r000000000000000000000001";
const USER_A = "a000000000000000000000001";
const USER_B = "b000000000000000000000001";
const EXPERT = "e000000000000000000000001";
const ADMIN = "d000000000000000000000001";
const T = (n) => new Date(Date.UTC(2026, 11, 1, 0, n));

const actors = new Map([
  [RESOLVER, { name: "Resolver", role: "EXPERT" }],
  [USER_A, { name: "Disputant A", role: "USER" }],
  [USER_B, { name: "Disputant B", role: "USER" }],
  [EXPERT, { name: "Review Expert", role: "EXPERT" }],
  [ADMIN, { name: "Governance Admin", role: "ADMIN" }],
]);

function issue() {
  return {
    status: "resolved",
    statusHistory: [
      { fromStatus: null, toStatus: "open", actor: USER_A, timestamp: T(0) },
      { fromStatus: "open", toStatus: "acknowledged", actor: EXPERT, timestamp: T(1) },
      { fromStatus: "acknowledged", toStatus: "in_progress", actor: USER_B, timestamp: T(2) },
      { fromStatus: "in_progress", toStatus: "resolved", actor: RESOLVER, timestamp: T(3), note: "Resolved." },
    ],
    disputeHistory: [
      { type: "raised", disputeId: "d00000000000000000000001", resolutionRef: 3, actor: USER_A, timestamp: T(4), note: "The leak is still visible." },
      { type: "dismissed", disputeId: "d00000000000000000000001", resolutionRef: 3, actor: EXPERT, timestamp: T(5), note: "Evidence does not support the claim.", basis: "merit" },
      { type: "raised", disputeId: "d00000000000000000000002", resolutionRef: 3, actor: USER_B, timestamp: T(6), note: "The repair failed again." },
    ],
  };
}

describe("public dispute activity projection", () => {
  it("publishes only disputed/closed outcome facts with stable ids and no private content", () => {
    const log = projectPublicActivityLog(issue(), actors);
    const disputeEntries = log.filter((entry) => entry.id.startsWith("d:"));
    assert.deepEqual(disputeEntries.map((entry) => [entry.id, entry.type, entry.outcome]), [
      ["d:0", "resolution_disputed", undefined],
      ["d:1", "dispute_closed", "dismissed"],
      ["d:2", "resolution_disputed", undefined],
    ]);
    for (const entry of disputeEntries) {
      assert.equal(entry.actor, null);
      assert.equal(entry.note, null);
    }
    const serialized = JSON.stringify(disputeEntries);
    for (const secret of ["d00000000000000000000001", "d00000000000000000000002", USER_A, USER_B, "The leak is still visible.", "Evidence does not support"]) {
      assert.ok(!serialized.includes(secret), `public activity must not contain ${secret}`);
    }
  });
});

describe("viewer-specific dispute projection", () => {
  it("resolver sees reasons and dismissal notes but never disputant identity, even as EXPERT", () => {
    const view = projectWorkflowView(issue(), { id: RESOLVER, role: "EXPERT" }, actors);
    assert.equal(view.disputes.length, 2);
    assert.equal(view.disputes[0].reason, "The leak is still visible.");
    assert.equal(view.disputes[0].dismissalNote, "Evidence does not support the claim.");
    for (const dispute of view.disputes) assert.ok(!("raisedBy" in dispute));
  });

  it("a disputant sees only their own dispute", () => {
    const view = projectWorkflowView(issue(), { id: USER_A, role: "USER" }, actors);
    assert.equal(view.disputes.length, 1);
    assert.equal(view.disputes[0].reason, "The leak is still visible.");
    assert.equal(view.disputes[0].outcome, "dismissed");
    assert.ok(!("raisedBy" in view.disputes[0]));
  });

  it("an unrelated USER sees no private dispute records", () => {
    assert.deepEqual(projectWorkflowView(issue(), { id: "z000000000000000000000001", role: "USER" }, actors).disputes, []);
    assert.deepEqual(projectWorkflowView(issue(), null, actors).disputes, []);
  });

  it("current EXPERT/ADMIN sees all disputes and the disputant identity, unless they are that cycle's resolver", () => {
    const expert = projectWorkflowView(issue(), { id: EXPERT, role: "EXPERT" }, actors);
    const admin = projectWorkflowView(issue(), { id: ADMIN, role: "ADMIN" }, actors);
    assert.equal(expert.disputes.length, 2);
    assert.equal(expert.disputes[0].raisedBy._id, USER_A);
    assert.equal(expert.disputes[0].disputeId, "d00000000000000000000001");
    assert.equal(admin.disputes.length, 2);
    assert.equal(admin.disputes[1].raisedBy._id, USER_B);
    assert.equal(admin.disputes[1].disputeId, "d00000000000000000000002");
  });

  it("workflow DTO is an allowlisted projection and never emits disputeId or raw history", () => {
    const dto = toWorkflowDTO(projectWorkflowView(issue(), { id: RESOLVER, role: "EXPERT" }, actors));
    assert.ok(Array.isArray(dto.disputes));
    const serialized = JSON.stringify(dto);
    for (const secret of ["disputeId", "disputeHistory", "d00000000000000000000001", USER_A, USER_B]) {
      assert.ok(!serialized.includes(secret), `resolver DTO must not contain ${secret}`);
    }
  });
});
