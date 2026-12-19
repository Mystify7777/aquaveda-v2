import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DISPUTE_LIMITS,
  canDismissDispute,
  canRaiseDispute,
  currentResolution,
  deriveOpenDisputes,
  openDisputesForResolution,
} from "../src/domain/issue-dispute.js";

const RESOLVER = "r000000000000000000000001";
const USER_A = "a000000000000000000000001";
const USER_B = "b000000000000000000000001";
const EXPERT = { id: "e000000000000000000000001", role: "EXPERT" };
const ADMIN = { id: "d000000000000000000000001", role: "ADMIN" };
const T = new Date("2026-12-01T00:00:00Z");

function resolvedIssue(over = {}) {
  return {
    status: "resolved",
    statusHistory: [
      { fromStatus: null, toStatus: "open", actor: USER_A, timestamp: T },
      { fromStatus: "open", toStatus: "acknowledged", actor: EXPERT.id, timestamp: T },
      { fromStatus: "acknowledged", toStatus: "in_progress", actor: USER_B, timestamp: T },
      { fromStatus: "in_progress", toStatus: "resolved", actor: RESOLVER, timestamp: T },
    ],
    disputeHistory: [],
    ...over,
  };
}

const raised = (disputeId, actor, resolutionRef = 3) => ({
  type: "raised", disputeId, resolutionRef, actor, timestamp: T, note: "reason",
});
const closed = (type, disputeId, actor = EXPERT.id) => ({
  type, disputeId, resolutionRef: 3, actor, timestamp: T,
});

describe("currentResolution", () => {
  it("returns the current resolution-history index and resolver", () => {
    assert.deepEqual(currentResolution(resolvedIssue()), { resolutionRef: 3, resolverId: RESOLVER });
  });

  it("rejects non-resolved, incomplete, and malformed resolution history", () => {
    assert.equal(currentResolution(resolvedIssue({ status: "in_progress" })), null);
    assert.equal(currentResolution(resolvedIssue({ statusHistory: [] })), null);
    assert.equal(currentResolution(resolvedIssue({
      statusHistory: [{ fromStatus: "resolved", toStatus: "in_progress", actor: RESOLVER }],
    })), null);
    assert.equal(currentResolution(resolvedIssue({
      statusHistory: [{ fromStatus: "in_progress", toStatus: "resolved", actor: null }],
    })), null);
  });
});

describe("deriveOpenDisputes", () => {
  it("derives open disputes from raises without a later closing event", () => {
    const issue = resolvedIssue({
      disputeHistory: [
        raised("d1", USER_A),
        raised("d2", USER_B),
        closed("dismissed", "d1"),
      ],
    });
    assert.deepEqual(deriveOpenDisputes(issue).map((d) => d.disputeId), ["d2"]);
    assert.deepEqual(openDisputesForResolution(issue, 3).map((d) => d.disputeId), ["d2"]);
  });

  it("does not confuse disputes from an earlier resolution cycle", () => {
    const issue = resolvedIssue({
      disputeHistory: [
        raised("old", USER_A, 3),
        closed("upheld", "old"),
        raised("new", USER_B, 6),
      ],
    });
    assert.deepEqual(openDisputesForResolution(issue, 3), []);
    assert.deepEqual(openDisputesForResolution(issue, 6).map((d) => d.disputeId), ["new"]);
  });

  it("ignores malformed events without a dispute id", () => {
    assert.deepEqual(deriveOpenDisputes({ disputeHistory: [{ type: "raised" }] }), []);
  });
});

describe("canRaiseDispute", () => {
  it("allows a signed-in non-resolver and rejects anonymous/resolver actors", () => {
    const issue = resolvedIssue();
    assert.equal(canRaiseDispute(issue, { id: USER_A, role: "USER" }), true);
    assert.equal(canRaiseDispute(issue, null), false);
    assert.equal(canRaiseDispute(issue, { id: RESOLVER, role: "ADMIN" }), false);
  });

  it("enforces one open dispute per user per cycle, but permits another user", () => {
    const issue = resolvedIssue({ disputeHistory: [raised("d1", USER_A)] });
    assert.equal(canRaiseDispute(issue, { id: USER_A, role: "USER" }), false);
    assert.equal(canRaiseDispute(issue, { id: USER_B, role: "USER" }), true);
  });

  it("enforces the five-open-per-cycle and twenty-raised-per-Issue caps", () => {
    const fiveOpen = resolvedIssue({
      disputeHistory: Array.from({ length: 5 }, (_, i) => raised(`d${i}`, `u${i}`)),
    });
    assert.equal(canRaiseDispute(fiveOpen, { id: "another-user", role: "USER" }), false);

    const lifetimeCap = resolvedIssue({
      disputeHistory: Array.from({ length: DISPUTE_LIMITS.MAX_RAISED_PER_ISSUE }, (_, i) =>
        raised(`d${i}`, `u${i}`, i < 5 ? 3 : 0)),
    });
    assert.equal(canRaiseDispute(lifetimeCap, { id: "another-user", role: "USER" }), false);
  });

  it("allows a new cycle after the previous cycle's disputes have been closed", () => {
    const issue = resolvedIssue({
      statusHistory: [
        ...resolvedIssue().statusHistory,
        { fromStatus: "resolved", toStatus: "in_progress", actor: EXPERT.id, timestamp: T },
        { fromStatus: "in_progress", toStatus: "resolved", actor: USER_B, timestamp: T },
      ],
      disputeHistory: [raised("old", USER_A), closed("upheld", "old")],
    });
    assert.equal(currentResolution(issue).resolutionRef, 5);
    assert.equal(canRaiseDispute(issue, { id: USER_A, role: "USER" }), true);
  });
});

describe("canDismissDispute", () => {
  it("allows a non-resolver EXPERT or ADMIN only while a current-cycle dispute is open", () => {
    const issue = resolvedIssue({ disputeHistory: [raised("d1", USER_A)] });
    assert.equal(canDismissDispute(issue, EXPERT), true);
    assert.equal(canDismissDispute(issue, ADMIN), true);
    assert.equal(canDismissDispute(issue, { id: USER_A, role: "USER" }), false);
    assert.equal(canDismissDispute(issue, { id: RESOLVER, role: "EXPERT" }), false);
    assert.equal(canDismissDispute(resolvedIssue(), EXPERT), false);
  });
});
