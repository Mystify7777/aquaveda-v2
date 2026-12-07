import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import { User } from "../src/models/User.js";
import { GovernanceEvent } from "../src/models/GovernanceEvent.js";
import { validateGovernanceEventInput, canonicalEventContent, ACTOR_TYPES } from "../src/domain/governance-event.js";
import { recordGovernanceEvent } from "../src/services/governance-event.service.js";
import { toAffectedUserGovernanceEvent, toAdminGovernanceEvent } from "../src/services/governance-event.dto.js";
import {
  governanceAuditTestHooks,
  recoverPendingGovernanceEvents,
  stageTransitionEvents,
} from "../src/services/governance-audit.js";
import { DomainErrorCode } from "../src/services/errors.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { eventsFor, makeUser, oid, outboxOf, quiet } from "./helpers/appeal-fixtures.js";

/** #176 / ADR-0015 §4: the appeal event contract end to end (validation, canonical content, outbox, DTOs). */

const HS = "HARD_SUSPENDED";
const ACTIVE = "ACTIVE";
const id = () => new mongoose.Types.ObjectId();
let k = 0;
const base = (extra = {}) => ({
  idempotencyKey: `T:${Date.now()}:${k++}`,
  actorType: ACTOR_TYPES.USER,
  actor: id(),
  target: id(),
  ...extra,
});
const submitted = (x = {}) => base({ action: "APPEAL_SUBMITTED", previousState: HS, resultingState: HS, reason: "my statement", ...x });
const resolved = (outcome, x = {}) =>
  base({
    action: "APPEAL_RESOLVED",
    outcome,
    previousState: HS,
    resultingState: outcome === "REJECTED" ? HS : ACTIVE,
    ...(outcome === "REJECTED" ? { reason: "decision note" } : {}),
    ...x,
  });

before(setupTestDb);
after(teardownTestDb);
beforeEach(clearCollections);
afterEach(() => {
  for (const key of Object.keys(governanceAuditTestHooks)) governanceAuditTestHooks[key] = undefined;
});

describe("validation (pure)", () => {
  it("APPEAL_SUBMITTED: reason (the statement) is required and the state pair is fixed", () => {
    assert.deepEqual(validateGovernanceEventInput(submitted()), []);
    assert.ok(validateGovernanceEventInput(submitted({ reason: undefined })).some((e) => /requires a reason/.test(e)));
    assert.ok(validateGovernanceEventInput(submitted({ resultingState: ACTIVE })).length > 0);
    assert.ok(validateGovernanceEventInput(submitted({ previousState: ACTIVE })).length > 0);
  });

  it("APPEAL_RESOLVED requires an outcome and its state pair", () => {
    assert.ok(validateGovernanceEventInput(resolved(undefined)).some((e) => /outcome must be one of/.test(e)));
    for (const outcome of ["ACCEPTED", "WITHDRAWN"]) {
      assert.deepEqual(validateGovernanceEventInput(resolved(outcome)), [], outcome);
      assert.ok(validateGovernanceEventInput(resolved(outcome, { resultingState: HS })).length > 0, outcome);
    }
    assert.deepEqual(validateGovernanceEventInput(resolved("REJECTED")), []);
    assert.ok(validateGovernanceEventInput(resolved("REJECTED", { resultingState: ACTIVE })).length > 0);
    assert.ok(validateGovernanceEventInput(resolved("MAYBE")).length > 0);
  });

  it("REJECTED requires the decision note as its reason", () => {
    assert.ok(validateGovernanceEventInput(resolved("REJECTED", { reason: undefined })).some((e) => /requires a reason/.test(e)));
  });

  it("outcome is only valid on APPEAL_RESOLVED", () => {
    assert.ok(validateGovernanceEventInput(submitted({ outcome: "ACCEPTED" })).some((e) => /only valid on APPEAL_RESOLVED/.test(e)));
    assert.ok(validateGovernanceEventInput(base({ action: "MUTE", previousState: ACTIVE, resultingState: "MUTED", outcome: "ACCEPTED" })).length > 0);
  });

  it("remediation fields: only on ACCEPTED; instructions iff requested; bounded", () => {
    const ok = resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: "Read the rules" });
    assert.deepEqual(validateGovernanceEventInput(ok), []);
    assert.deepEqual(validateGovernanceEventInput(resolved("ACCEPTED", { remediationRequested: false })), []);
    assert.ok(validateGovernanceEventInput(resolved("ACCEPTED", { remediationRequested: true })).length > 0, "requested needs instructions");
    assert.ok(validateGovernanceEventInput(resolved("ACCEPTED", { remediationRequested: false, remediationInstructions: "x" })).length > 0);
    assert.ok(validateGovernanceEventInput(resolved("ACCEPTED", { remediationInstructions: "x" })).length > 0);
    assert.ok(validateGovernanceEventInput(resolved("REJECTED", { remediationRequested: true, remediationInstructions: "x" })).length > 0);
    assert.ok(validateGovernanceEventInput(resolved("WITHDRAWN", { remediationRequested: false })).length > 0);
    assert.ok(validateGovernanceEventInput(resolved("ACCEPTED", { remediationRequested: "yes" })).length > 0);
    assert.ok(
      validateGovernanceEventInput(resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: "x".repeat(2001) })).length > 0,
    );
  });
});

describe("canonical content and idempotency (same key, different content is a conflict)", () => {
  const conflict = (err) => err?.code === DomainErrorCode.INVALID_STATE && err.details?.reason === "IDEMPOTENCY_KEY_CONFLICT";

  it("identical retry returns the original event; legacy-shaped inputs (no appeal fields) still compare equal", async () => {
    const legacy = base({ action: "MUTE", previousState: ACTIVE, resultingState: "MUTED" });
    const first = await recordGovernanceEvent(legacy);
    assert.equal((await recordGovernanceEvent(legacy)).created, false);
    assert.equal(String((await recordGovernanceEvent(legacy)).event._id), String(first.event._id));
    const r = resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: "Do X", reason: "ok" });
    const a = await recordGovernanceEvent(r);
    assert.equal((await recordGovernanceEvent(r)).created, false);
    assert.equal(String((await recordGovernanceEvent(r)).event._id), String(a.event._id));
  });

  for (const [label, mutate] of [
    ["outcome", (e) => ({ ...e, outcome: "WITHDRAWN", remediationRequested: undefined, remediationInstructions: undefined })],
    ["remediationRequested", (e) => ({ ...e, remediationRequested: false, remediationInstructions: undefined })],
    ["remediationInstructions", (e) => ({ ...e, remediationInstructions: "Do Y" })],
  ]) {
    it(`a same-key event that differs in ${label} is a poison conflict and the stored event is untouched`, async () => {
      const original = resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: "Do X" });
      const stored = await recordGovernanceEvent(original);
      await assert.rejects(() => recordGovernanceEvent(mutate(original)), conflict);
      const doc = await GovernanceEvent.collection.findOne({ _id: stored.event._id });
      assert.equal(doc.outcome, "ACCEPTED");
      assert.equal(doc.remediationInstructions, "Do X");
      assert.equal(await GovernanceEvent.countDocuments({ idempotencyKey: original.idempotencyKey }), 1);
    });
  }

  it("canonical form carries the three fields; absent normalizes to null", () => {
    const c = JSON.parse(canonicalEventContent(resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: " Do X " })));
    assert.equal(c.outcome, "ACCEPTED");
    assert.equal(c.remediationRequested, true);
    assert.equal(c.remediationInstructions, "Do X");
    const n = JSON.parse(canonicalEventContent(base({ action: "MUTE", previousState: ACTIVE, resultingState: "MUTED" })));
    assert.deepEqual([n.outcome, n.remediationRequested, n.remediationInstructions], [null, null, null]);
  });

  it("the event persists the fields and keeps the instructions out of toJSON", async () => {
    const { event } = await recordGovernanceEvent(resolved("ACCEPTED", { remediationRequested: true, remediationInstructions: "Do X", reason: "note" }));
    const stored = await GovernanceEvent.collection.findOne({ _id: event._id });
    assert.equal(stored.outcome, "ACCEPTED");
    assert.equal(stored.remediationRequested, true);
    assert.equal(stored.remediationInstructions, "Do X");
    const json = JSON.stringify(event.toJSON());
    assert.equal(json.includes("Do X"), false);
    assert.equal(json.includes("note"), false);
  });
});

describe("stageTransitionEvents (one write, several intents)", () => {
  const pair = () => {
    const target = id();
    const actor = id();
    const common = { actorType: ACTOR_TYPES.USER, actor, target };
    return [
      { ...common, idempotencyKey: `SUSPENSION_LIFTED:${target}:2`, action: "SUSPENSION_LIFTED", previousState: HS, resultingState: ACTIVE },
      { ...common, idempotencyKey: `APPEAL_RESOLVED:${target}:${id()}`, action: "APPEAL_RESOLVED", previousState: HS, resultingState: ACTIVE, outcome: "ACCEPTED", remediationRequested: true, remediationInstructions: "Do X", reason: "note" },
    ];
  };

  it("builds ONE $push with $each, in order, with a shared enqueuedAt; a single intent keeps the plain shape", () => {
    const { staged, update } = stageTransitionEvents(pair());
    assert.deepEqual(Object.keys(update), ["$push"]);
    const each = update.$push.governanceOutbox.$each;
    assert.deepEqual(each.map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    assert.equal(each[0].enqueuedAt, each[1].enqueuedAt);
    assert.equal(staged.length, 2);
    assert.equal(each[1].remediationInstructions, "Do X");
    const single = stageTransitionEvents([pair()[0]]);
    assert.equal(single.update.$push.governanceOutbox.$each, undefined);
    assert.equal(single.update.$push.governanceOutbox.action, "SUSPENSION_LIFTED");
  });

  it("validates ALL inputs before returning: one invalid input throws and nothing is staged", () => {
    const [a, b] = pair();
    assert.throws(() => stageTransitionEvents([a, { ...b, outcome: "NOPE" }]), (e) => e.code === DomainErrorCode.VALIDATION_FAILED);
    assert.throws(() => stageTransitionEvents([]), (e) => e.code === DomainErrorCode.VALIDATION_FAILED);
    assert.throws(() => stageTransitionEvents([a, a]), (e) => e.code === DomainErrorCode.VALIDATION_FAILED, "duplicate keys");
    assert.throws(() => stageTransitionEvents([a, { ...b, target: id() }]), (e) => e.code === DomainErrorCode.VALIDATION_FAILED, "mixed targets");
  });

  it("deferred delivery preserves every appeal field and recovers both events, in order, independently", async () => {
    const u = await makeUser();
    const [a, b] = pair().map((e) => ({ ...e, target: oid(u.id) }));
    b.idempotencyKey = `APPEAL_RESOLVED:${u.id}:${id()}`;
    a.idempotencyKey = `SUSPENSION_LIFTED:${u.id}:2`;
    const { update } = stageTransitionEvents([a, b]);
    await User.updateOne({ _id: u.id }, update);
    assert.equal((await outboxOf(u.id)).length, 2);
    assert.equal((await outboxOf(u.id))[1].remediationInstructions, "Do X", "the outbox schema carries the new fields");
    const r = await recoverPendingGovernanceEvents();
    assert.equal(r.delivered, 2);
    const events = await eventsFor(u.id);
    assert.deepEqual(events.map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    assert.equal(events[1].outcome, "ACCEPTED");
    assert.equal(events[1].remediationRequested, true);
    assert.equal(events[1].remediationInstructions, "Do X");
    assert.equal(events[1].reason, "note");
    assert.deepEqual(await outboxOf(u.id), []);
  });

  it("a poisoned event does not block its sibling (each is settled independently)", async () => {
    const u = await makeUser();
    const [a, b] = pair().map((e) => ({ ...e, target: oid(u.id) }));
    a.idempotencyKey = `SUSPENSION_LIFTED:${u.id}:2`;
    b.idempotencyKey = `APPEAL_RESOLVED:${u.id}:${id()}`;
    await GovernanceEvent.create({ ...b, outcome: "REJECTED", resultingState: HS, remediationRequested: undefined, remediationInstructions: undefined, reason: "different" });
    await User.updateOne({ _id: u.id }, stageTransitionEvents([a, b]).update);
    const q = quiet();
    let r;
    try {
      r = await recoverPendingGovernanceEvents();
    } finally {
      q.restore();
    }
    assert.equal(r.delivered, 1);
    assert.equal(r.poison, 1);
    const left = await outboxOf(u.id);
    assert.equal(left.length, 1);
    assert.equal(left[0].action, "APPEAL_RESOLVED");
    assert.equal(left[0].poison, true);
    assert.equal((await eventsFor(u.id, { action: "SUSPENSION_LIFTED" })).length, 1);
  });
});

describe("DTO projections (allowlists)", () => {
  const event = (extra) => ({
    _id: id(), action: "APPEAL_RESOLVED", actorType: "USER", actor: id(), previousState: HS, resultingState: ACTIVE,
    safeReason: null, occurredAt: new Date(), reason: "PRIVATE-NOTE", remediationInstructions: "PRIVATE-INSTRUCTIONS",
    outcome: "ACCEPTED", remediationRequested: true, ...extra,
  });

  it("affected-user and Admin projections expose outcome and remediationRequested only, never reason or instructions", () => {
    for (const dto of [toAffectedUserGovernanceEvent(event()), toAdminGovernanceEvent(event())]) {
      assert.equal(dto.outcome, "ACCEPTED");
      assert.equal(dto.remediationRequested, true);
      const json = JSON.stringify(dto);
      assert.equal(json.includes("PRIVATE-NOTE"), false);
      assert.equal(json.includes("PRIVATE-INSTRUCTIONS"), false);
    }
  });

  it("non-appeal events are unchanged (no new keys)", () => {
    const dto = toAffectedUserGovernanceEvent(event({ action: "MUTE", outcome: undefined, remediationRequested: undefined }));
    assert.deepEqual(Object.keys(dto).sort(), ["action", "id", "occurredAt", "safeReason"]);
    assert.equal("outcome" in toAdminGovernanceEvent(event({ action: "MUTE" })), false);
  });
});
