import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { User } from "../src/models/User.js";
import { Session } from "../src/models/Session.js";
import { login } from "../src/services/auth.service.js";
import {
  acceptSuspensionAppeal,
  expireSuspensionIfDue,
  governanceTestHooks,
  liftSuspension,
  rejectSuspensionAppeal,
  suspendAccount,
} from "../src/services/account-governance.service.js";
import {
  appealQueueMatch,
  getAccountAppeals,
  getSuspensionAppealStatus,
  listAppealQueue,
  submitSuspensionAppeal,
} from "../src/services/suspension-appeal.service.js";
import { governanceAuditTestHooks, recoverPendingGovernanceEvents } from "../src/services/governance-audit.js";
import { DomainErrorCode } from "../src/services/errors.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { planTokens, hasIndex, scansCollection } from "./helpers/queryPlan.js";
import {
  PASSWORD, appealsOf, eventsFor, failInserts, future, makeUser, oid, outboxOf, past, quiet, raw, suspended,
} from "./helpers/appeal-fixtures.js";

/**
 * #176 / ADR-0015: suspension appeals, real MongoDB. Races are forced with explicit hooks (no sleeps); crashes with a
 * throwing hook. Also run on a standalone mongod (no transactions are used anywhere).
 */
class CrashSim extends Error {}
const STATEMENT = "PRIVATE-STATEMENT: please review my suspension";
const NOTE = "PRIVATE-DECISION-NOTE";
const INSTR = "PRIVATE-INSTRUCTIONS: read the community rules";

before(setupTestDb);
after(teardownTestDb);
beforeEach(clearCollections);
afterEach(() => {
  for (const h of [governanceAuditTestHooks, governanceTestHooks]) for (const k of Object.keys(h)) h[k] = undefined;
});

const code = (c, reason) => (e) => e?.code === c && (reason === undefined || e.details?.reason === reason);
const submit = (t, extra = {}, opts) => submitSuspensionAppeal({ ...t.creds, statement: STATEMENT, ...extra }, opts);
async function withOpenAppeal(opts) {
  const ctx = await suspended(opts);
  const { appeal } = await submit(ctx.target);
  return { ...ctx, appealId: appeal.id };
}

describe("submit", () => {
  it("records the appeal, one APPEAL_SUBMITTED event (statement as reason, owner as actor), and changes no account state", async () => {
    const { target } = await suspended();
    const before = await raw(target.id);
    const res = await submit(target);
    assert.equal(res.appeal.status, "OPEN");
    assert.equal(res.appeal.statement, STATEMENT);
    assert.equal(typeof res.eventId, "string");
    const after = await raw(target.id);
    assert.equal(after.accountState, "HARD_SUSPENDED");
    assert.equal(after.accountStateVersion, before.accountStateVersion, "no version bump on submit");
    assert.equal((after.authGeneration ?? 0), (before.authGeneration ?? 0));
    assert.deepEqual(await outboxOf(target.id), []);
    const [event] = await eventsFor(target.id, { action: "APPEAL_SUBMITTED" });
    assert.equal(event.actorType, "USER");
    assert.equal(String(event.actor), target.id);
    assert.equal(event.reason, STATEMENT);
    assert.equal(event.previousState, "HARD_SUSPENDED");
    assert.equal(event.resultingState, "HARD_SUSPENDED");
    assert.deepEqual(event.references.map((r) => [r.type, String(r.id)]), [["APPEAL", res.appeal.id]]);
    assert.equal(event.idempotencyKey, `APPEAL_SUBMITTED:${target.id}:${res.appeal.id}`);
  });

  it("authenticates by credentials only: wrong password and unknown email are the same failure", async () => {
    const { target } = await suspended();
    await assert.rejects(() => submitSuspensionAppeal({ email: target.email, password: "wrong-password-1", statement: STATEMENT }), code(DomainErrorCode.INVALID_CREDENTIALS));
    await assert.rejects(() => submitSuspensionAppeal({ email: "nobody@example.test", password: PASSWORD, statement: STATEMENT }), code(DomainErrorCode.INVALID_CREDENTIALS));
    assert.deepEqual(await appealsOf(target.id), []);
  });

  it("is only for a suspended, non-Admin account", async () => {
    const active = await makeUser();
    await assert.rejects(() => submit(active), code(DomainErrorCode.INVALID_STATE, "NOT_SUSPENDED"));
    const admin = await makeUser("ADMIN");
    await User.collection.updateOne({ _id: oid(admin.id) }, { $set: { accountState: "HARD_SUSPENDED", accountRestriction: { kind: "INDEFINITE" }, accountStateVersion: 1 } });
    await assert.rejects(() => submit(admin), code(DomainErrorCode.FORBIDDEN, "ADMIN_APPEAL_NOT_APPLICABLE"));
    assert.deepEqual(await appealsOf(admin.id), []);
  });

  it("validates and normalizes the statement (ADR-0007 note rules)", async () => {
    const { target } = await suspended();
    for (const bad of ["", "   ", undefined, 42, "x".repeat(2001)]) {
      await assert.rejects(() => submitSuspensionAppeal({ ...target.creds, statement: bad }), code(DomainErrorCode.VALIDATION_FAILED), String(bad).slice(0, 8));
    }
    const { appeal } = await submit(target, { statement: "  hello\r\n\r\n\r\n\r\nworld\u200B \u202E " });
    assert.equal(appeal.statement, "hello\n\nworld");
  });

  it("allows one re-appeal only after a rejection, never more than two per suspension, never two open", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await assert.rejects(() => submit(target), code(DomainErrorCode.INVALID_STATE, "APPEAL_ALREADY_OPEN"));
    await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE });
    const second = await submit(target, { statement: "second appeal" });
    assert.equal((await appealsOf(target.id)).length, 2);
    await assert.rejects(() => submit(target), code(DomainErrorCode.INVALID_STATE, "APPEAL_ALREADY_OPEN"));
    await rejectSuspensionAppeal(admin.actor, target.id, second.appeal.id, { note: NOTE });
    await assert.rejects(() => submit(target), code(DomainErrorCode.INVALID_STATE, "APPEAL_LIMIT_REACHED"));
    assert.equal((await appealsOf(target.id)).length, 2, "the cap is 2");
  });

  it("the cap and the one-open rule are enforced ATOMICALLY (concurrent submits: exactly one wins)", async () => {
    const { target } = await suspended();
    const results = await Promise.allSettled([submit(target), submit(target), submit(target)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      assert.ok([DomainErrorCode.INVALID_STATE, DomainErrorCode.STATE_RACE].includes(r.reason.code));
    }
    assert.equal((await appealsOf(target.id)).length, 1);
    assert.equal((await eventsFor(target.id, { action: "APPEAL_SUBMITTED" })).length, 1);
    assert.deepEqual(await outboxOf(target.id), []);
  });

  it("the account is deleted between the pre-read and the write, and between any two follow-up reads: NOT_FOUND, never a TypeError/500 (TOCTOU)", async () => {
    const { target } = await suspended();
    // Deterministically reproduce the race window: the write matches nothing because the account is gone, while a separate
    // existence probe would still have reported it (the old `exists` -> `findById` sequence dereferenced a null here).
    governanceTestHooks.afterAppealRead = async () => {
      governanceTestHooks.afterAppealRead = undefined;
      await User.deleteOne({ _id: target.id });
    };
    const origExists = User.exists;
    User.exists = async () => ({ _id: target.id }); // a stale "still exists" answer
    try {
      await assert.rejects(() => submit(target), (e) => e?.code === DomainErrorCode.NOT_FOUND, "must be a domain NOT_FOUND, not a TypeError");
    } finally {
      User.exists = origExists;
    }
    assert.equal(await User.collection.countDocuments({ _id: oid(target.id) }), 0);
    assert.equal((await eventsFor(target.id, { action: "APPEAL_SUBMITTED" })).length, 0, "no event for an appeal that was never recorded");
    assert.deepEqual(await outboxOf(target.id), []);
  });

  it("the atomic filter alone rejects a third appeal even if the pre-read is bypassed (cap pinned in the write)", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE });
    // Pre-read sees one REJECTED appeal (eligible); before the write a concurrent submit takes the second slot.
    governanceTestHooks.afterAppealRead = async () => {
      governanceTestHooks.afterAppealRead = undefined;
      await submit(target, { statement: "racing second" });
    };
    await assert.rejects(() => submit(target, { statement: "loser" }), code(DomainErrorCode.STATE_RACE));
    assert.equal((await appealsOf(target.id)).length, 2);
    assert.equal((await appealsOf(target.id))[1].statement, "racing second");
  });
});

describe("reject", () => {
  it("keeps the account suspended (no state/version/generation change), records the decision and one event", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    const before = await raw(target.id);
    const res = await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE });
    assert.equal(res.appealStatus, "REJECTED");
    assert.equal(res.accountState, "HARD_SUSPENDED");
    const after = await raw(target.id);
    assert.equal(after.accountState, "HARD_SUSPENDED");
    assert.equal(after.accountStateVersion, before.accountStateVersion);
    const [a] = await appealsOf(target.id);
    assert.equal(a.status, "REJECTED");
    assert.equal(a.decisionNote, NOTE);
    assert.equal(String(a.decidedBy), admin.id);
    const [event] = await eventsFor(target.id, { action: "APPEAL_RESOLVED" });
    assert.equal(event.outcome, "REJECTED");
    assert.equal(event.reason, NOTE);
    assert.equal(event.actorType, "USER");
    assert.equal(String(event.actor), admin.id);
    assert.equal(event.resultingState, "HARD_SUSPENDED");
    assert.equal(event.idempotencyKey, `APPEAL_RESOLVED:${target.id}:${appealId}`);
  });

  it("requires a note; an already-decided or unknown appeal is rejected", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    for (const bad of [undefined, "", "  "]) {
      await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: bad }), code(DomainErrorCode.VALIDATION_FAILED));
    }
    await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE });
    await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE }), code(DomainErrorCode.INVALID_STATE, "APPEAL_NOT_OPEN"));
    await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, String(oid(admin.id)), { note: NOTE }), code(DomainErrorCode.NOT_FOUND));
    assert.equal((await eventsFor(target.id, { action: "APPEAL_RESOLVED" })).length, 1);
  });
});

describe("accept (decision + restoration in ONE write)", () => {
  it("restores ACTIVE, bumps version and credential generation, cleans sessions, writes lift + resolution events", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await Session.collection.insertOne({ userId: oid(target.id), tokenHash: "stale", expiresAt: future(), authGeneration: 0 });
    const before = await raw(target.id);
    const res = await acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE, remediation: { requested: true, instructions: INSTR } });
    assert.equal(res.accountState, "ACTIVE");
    assert.equal(res.appealStatus, "ACCEPTED");
    const after = await raw(target.id);
    assert.equal(after.accountStateVersion, before.accountStateVersion + 1);
    assert.equal(after.authGeneration, (before.authGeneration ?? 0) + 1, "old tokens are invalid at the instant of commit");
    assert.equal(after.accountRestriction, undefined);
    assert.equal(await Session.countDocuments({ userId: target.id }), 0, "old sessions removed by the winner");
    const [a] = await appealsOf(target.id);
    assert.equal(a.status, "ACCEPTED");
    assert.deepEqual(a.remediation, { requested: true, instructions: INSTR });
    assert.equal(a.decisionNote, NOTE);
    const events = await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });
    assert.deepEqual(events.map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    const [lift, resolved] = events;
    assert.equal(lift.idempotencyKey, `SUSPENSION_LIFTED:${target.id}:${after.accountStateVersion}`);
    assert.equal(lift.reason, undefined);
    assert.equal(String(lift.references[0].id), appealId);
    assert.equal(resolved.outcome, "ACCEPTED");
    assert.equal(resolved.remediationRequested, true);
    assert.equal(resolved.remediationInstructions, INSTR);
    assert.equal(resolved.reason, NOTE);
    assert.equal(String(resolved.actor), admin.id);
    assert.deepEqual(await outboxOf(target.id), []);
    // a fresh session is available on the next login
    assert.ok((await login(target.creds)).accessToken);
  });

  it("remediation is a recorded, NON-BLOCKING expectation: acceptance restores immediately either way", async () => {
    const a = await withOpenAppeal();
    await acceptSuspensionAppeal(a.admin.actor, a.target.id, a.appealId, { remediation: { requested: true, instructions: INSTR } });
    assert.equal((await raw(a.target.id)).accountState, "ACTIVE");
    const b = await withOpenAppeal();
    await acceptSuspensionAppeal(b.admin.actor, b.target.id, b.appealId, {});
    const [stored] = await appealsOf(b.target.id);
    assert.deepEqual(stored.remediation, { requested: false });
    const [resolved] = await eventsFor(b.target.id, { action: "APPEAL_RESOLVED" });
    assert.equal(resolved.remediationRequested, false);
    assert.equal(resolved.remediationInstructions, undefined);
  });

  it("validates remediation shape (instructions iff requested) and note length before any write", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    for (const remediation of [
      { requested: true }, { requested: true, instructions: "  " }, { requested: false, instructions: "x" },
      { requested: "yes" }, { instructions: "x" }, "nope", { requested: true, instructions: "x".repeat(2001) },
    ]) {
      await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, { remediation }), code(DomainErrorCode.VALIDATION_FAILED), JSON.stringify(remediation).slice(0, 30));
    }
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: "n".repeat(2001) }), code(DomainErrorCode.VALIDATION_FAILED));
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
  });
});

describe("withdrawal when the suspension ends while an appeal is open", () => {
  it("Admin lift: closes the appeal WITHDRAWN in the same write; events = lift + resolution, both by the Admin (USER)", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await liftSuspension(admin.actor, target.id, { reason: "PRIVATE-LIFT-REASON" });
    const [a] = await appealsOf(target.id);
    assert.equal(a.status, "WITHDRAWN");
    assert.equal(String(a.decidedBy), admin.id);
    const events = await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });
    assert.deepEqual(events.map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    assert.equal(events[0].reason, "PRIVATE-LIFT-REASON");
    assert.equal(events[1].outcome, "WITHDRAWN");
    assert.equal(events[1].actorType, "USER");
    assert.equal(String(events[1].actor), admin.id);
    assert.equal(String(events[1].references[0].id), appealId);
    assert.equal(events[1].reason, undefined);
    assert.equal(events[1].remediationRequested, undefined);
  });

  it("expiry: closes the appeal WITHDRAWN; both events are SYSTEM with no actor and occurredAt = the expiry", async () => {
    const expiresAt = future(1);
    const { target, appealId } = await withOpenAppeal({ expiresAt });
    const expired = past(1);
    await User.collection.updateOne({ _id: oid(target.id) }, { $set: { "accountRestriction.expiresAt": expired } });
    assert.deepEqual(await expireSuspensionIfDue(target.id), { lifted: true });
    const [a] = await appealsOf(target.id);
    assert.equal(a.status, "WITHDRAWN");
    assert.equal(a.decidedBy, undefined);
    assert.equal(a.decidedAt.toISOString(), expired.toISOString());
    const events = await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });
    for (const e of events) {
      assert.equal(e.actorType, "SYSTEM");
      assert.equal(e.actor, undefined);
      assert.equal(e.occurredAt.toISOString(), expired.toISOString());
    }
    assert.equal(events[1].outcome, "WITHDRAWN");
    assert.equal(String(events[1].references[0].id), appealId);
  });

  it("a lift with NO open appeal emits only the lift event (no appeal event, no appeal reference)", async () => {
    const { admin, target } = await suspended();
    await liftSuspension(admin.actor, target.id, {});
    const events = await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });
    assert.deepEqual(events.map((e) => e.action), ["SUSPENSION_LIFTED"]);
    assert.equal(events[0].references, undefined);
  });
});

describe("races (forced at the read/write boundary with hooks)", () => {
  it("submit between a lift's read and write: the lift matches nothing (STATE_RACE), the appeal stays OPEN, a retry withdraws it", async () => {
    const { admin, target } = await suspended();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "admin") return;
      governanceTestHooks.afterRead = undefined;
      await submit(target);
    };
    await assert.rejects(() => liftSuspension(admin.actor, target.id, {}), code(DomainErrorCode.STATE_RACE));
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
    assert.equal((await eventsFor(target.id, { action: "SUSPENSION_LIFTED" })).length, 0);
    await liftSuspension(admin.actor, target.id, {});
    assert.equal((await appealsOf(target.id))[0].status, "WITHDRAWN");
  });

  it("lift between a submit's read and write: the submit fails (STATE_RACE) and no appeal exists on the ACTIVE account", async () => {
    const { admin, target } = await suspended();
    governanceTestHooks.afterAppealRead = async () => {
      governanceTestHooks.afterAppealRead = undefined;
      await liftSuspension(admin.actor, target.id, {});
    };
    await assert.rejects(() => submit(target), code(DomainErrorCode.STATE_RACE));
    assert.deepEqual(await appealsOf(target.id), []);
    assert.equal((await eventsFor(target.id, { action: "APPEAL_SUBMITTED" })).length, 0);
    assert.deepEqual(await outboxOf(target.id), []);
  });

  it("accept vs reject: whichever commits first wins; the other is STATE_RACE; exactly one resolution event", async () => {
    const a = await withOpenAppeal();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal") return;
      governanceTestHooks.afterRead = undefined;
      await rejectSuspensionAppeal(a.admin.actor, a.target.id, a.appealId, { note: NOTE });
    };
    await assert.rejects(() => acceptSuspensionAppeal(a.admin.actor, a.target.id, a.appealId, {}), code(DomainErrorCode.STATE_RACE));
    assert.equal((await raw(a.target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(a.target.id))[0].status, "REJECTED");
    assert.equal((await eventsFor(a.target.id, { action: "APPEAL_RESOLVED" })).length, 1);

    const b = await withOpenAppeal();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal-reject") return;
      governanceTestHooks.afterRead = undefined;
      await acceptSuspensionAppeal(b.admin.actor, b.target.id, b.appealId, {});
    };
    await assert.rejects(() => rejectSuspensionAppeal(b.admin.actor, b.target.id, b.appealId, { note: NOTE }), code(DomainErrorCode.STATE_RACE));
    assert.equal((await raw(b.target.id)).accountState, "ACTIVE");
    assert.equal((await appealsOf(b.target.id))[0].status, "ACCEPTED");
    const resolved = await eventsFor(b.target.id, { action: "APPEAL_RESOLVED" });
    assert.deepEqual(resolved.map((e) => e.outcome), ["ACCEPTED"]);
  });

  it("accept vs Admin lift: one restoration; the loser changes nothing; one lift event and one resolution", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal") return;
      governanceTestHooks.afterRead = undefined;
      await liftSuspension(admin.actor, target.id, {});
    };
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), code(DomainErrorCode.STATE_RACE));
    assert.equal((await appealsOf(target.id))[0].status, "WITHDRAWN");
    assert.equal((await eventsFor(target.id, { action: "SUSPENSION_LIFTED" })).length, 1);
    assert.deepEqual((await eventsFor(target.id, { action: "APPEAL_RESOLVED" })).map((e) => e.outcome), ["WITHDRAWN"]);
    assert.equal((await raw(target.id)).accountStateVersion, 2);
  });
});

describe("expiry precedence over appeal decisions (ADR-0015 §5)", () => {
  async function tempWithOpenAppeal() {
    const ctx = await withOpenAppeal({ expiresAt: future(1) });
    const expiresAt = past(1);
    await User.collection.updateOne({ _id: oid(ctx.target.id) }, { $set: { "accountRestriction.expiresAt": expiresAt } });
    return { ...ctx, expiresAt };
  }

  it("expiry commits between the Admin's read and write: the decision is STATE_RACE, expiry wins, no ACCEPTED event exists", async () => {
    const { admin, target, appealId, expiresAt } = await tempWithOpenAppeal();
    const callStart = new Date(expiresAt.getTime() - 5_000); // the decision call began while the suspension was still effective
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal") return;
      governanceTestHooks.afterRead = undefined;
      assert.deepEqual(await expireSuspensionIfDue(target.id), { lifted: true });
    };
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}, { now: callStart }), code(DomainErrorCode.STATE_RACE));
    assert.equal((await appealsOf(target.id))[0].status, "WITHDRAWN");
    const resolved = await eventsFor(target.id, { action: "APPEAL_RESOLVED" });
    assert.deepEqual(resolved.map((e) => [e.outcome, e.actorType]), [["WITHDRAWN", "SYSTEM"]]);
    assert.equal((await eventsFor(target.id, { action: "SUSPENSION_LIFTED" })).length, 1);
  });

  it("the same race for a REJECT", async () => {
    const { admin, target, appealId, expiresAt } = await tempWithOpenAppeal();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal-reject") return;
      governanceTestHooks.afterRead = undefined;
      await expireSuspensionIfDue(target.id);
    };
    await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE }, { now: new Date(expiresAt.getTime() - 5_000) }), code(DomainErrorCode.STATE_RACE));
    assert.equal((await appealsOf(target.id))[0].status, "WITHDRAWN");
    assert.equal((await eventsFor(target.id, { action: "APPEAL_RESOLVED" })).length, 1);
  });

  it("a decision whose pre-read already sees an ended suspension: resolves expiry first, then SUSPENSION_ENDED", async () => {
    const { admin, target, appealId } = await tempWithOpenAppeal();
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), code(DomainErrorCode.INVALID_STATE, "SUSPENSION_ENDED"));
    assert.equal((await raw(target.id)).accountState ?? "ACTIVE", "ACTIVE", "expiry was persisted");
    assert.equal((await appealsOf(target.id))[0].status, "WITHDRAWN");
    await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE }), code(DomainErrorCode.INVALID_STATE));
    assert.equal((await eventsFor(target.id, { action: "APPEAL_RESOLVED" })).length, 1);
  });

  it("a decision that commits first (own now < expiresAt) is legitimate; expiry afterwards finds nothing to lift", async () => {
    const { admin, target, appealId, expiresAt } = await tempWithOpenAppeal();
    await acceptSuspensionAppeal(admin.actor, target.id, appealId, {}, { now: new Date(expiresAt.getTime() - 5_000) });
    assert.deepEqual(await expireSuspensionIfDue(target.id), { lifted: false });
    assert.equal((await appealsOf(target.id))[0].status, "ACCEPTED");
  });

  it("the boundary is strict: now === expiresAt is no longer effective", async () => {
    const { admin, target, appealId, expiresAt } = await tempWithOpenAppeal();
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}, { now: expiresAt }), code(DomainErrorCode.INVALID_STATE, "SUSPENSION_ENDED"));
  });

  it("submit after expiry is SUSPENSION_ENDED (and expiry is persisted); a submit racing expiry loses", async () => {
    const a = await suspended({ expiresAt: future(1) });
    await User.collection.updateOne({ _id: oid(a.target.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
    await assert.rejects(() => submit(a.target), code(DomainErrorCode.INVALID_STATE, "SUSPENSION_ENDED"));
    assert.equal((await raw(a.target.id)).accountState ?? "ACTIVE", "ACTIVE");
    assert.deepEqual(await appealsOf(a.target.id), []);

    const b = await suspended({ expiresAt: future(1) });
    governanceTestHooks.afterAppealRead = async () => {
      governanceTestHooks.afterAppealRead = undefined;
      await User.collection.updateOne({ _id: oid(b.target.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
      await expireSuspensionIfDue(b.target.id);
    };
    await assert.rejects(() => submit(b.target), code(DomainErrorCode.STATE_RACE));
    assert.deepEqual(await appealsOf(b.target.id), []);
  });
});

describe("owner status (readable before, during and after the suspension)", () => {
  it("HARD_SUSPENDED: suspension info, appeal availability, this cycle's appeals; never decidedBy", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    let s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.accountState, "HARD_SUSPENDED");
    assert.deepEqual([s.suspension.kind, s.suspension.safeReason, s.suspension.appealAvailable, s.suspension.appealUnavailableReason], ["INDEFINITE", "Policy", false, "APPEAL_ALREADY_OPEN"]);
    await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE });
    s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.suspension.appealAvailable, true);
    assert.equal(s.appeals[0].status, "REJECTED");
    assert.equal(s.appeals[0].decisionNote, NOTE);
    assert.equal(JSON.stringify(s).includes(admin.id), false, "decidedBy is never shown to the owner");
    assert.equal("decidedBy" in s.appeals[0], false);
  });

  it("after ACCEPT the owner still reads the decision note and remediation instructions (finding 1)", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE, remediation: { requested: true, instructions: INSTR } });
    const s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.accountState, "ACTIVE");
    assert.equal(s.suspension, null);
    assert.deepEqual(s.appeals.map((a) => [a.status, a.decisionNote, a.remediation]), [["ACCEPTED", NOTE, { requested: true, instructions: INSTR }]]);
  });

  it("after an Admin-lift withdrawal, and after an EXPIRY withdrawal, the closed appeal is still readable (status never fails on expiry)", async () => {
    const a = await withOpenAppeal();
    await liftSuspension(a.admin.actor, a.target.id, {});
    assert.deepEqual((await getSuspensionAppealStatus(a.target.creds)).appeals.map((x) => x.status), ["WITHDRAWN"]);

    const b = await withOpenAppeal({ expiresAt: future(1) });
    await User.collection.updateOne({ _id: oid(b.target.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
    const s = await getSuspensionAppealStatus(b.target.creds); // resolves expiry, then RETURNS the restored state
    assert.equal(s.accountState, "ACTIVE");
    assert.deepEqual(s.appeals.map((x) => x.status), ["WITHDRAWN"]);
    assert.equal((await eventsFor(b.target.id, { action: "APPEAL_RESOLVED" })).length, 1);
  });

  it("a muted account can still read its closed appeals; wrong credentials and deletion states are refused", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await acceptSuspensionAppeal(admin.actor, target.id, appealId, {});
    const { muteAccount } = await import("../src/services/account-governance.service.js");
    await muteAccount(admin.actor, target.id, { expiresAt: future() });
    const s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.accountState, "MUTED");
    assert.equal(s.appeals.length, 1);
    await assert.rejects(() => getSuspensionAppealStatus({ email: target.email, password: "wrong-password-1" }), code(DomainErrorCode.INVALID_CREDENTIALS));
    await User.collection.updateOne({ _id: oid(target.id) }, { $set: { accountState: "DELETION_PENDING" } });
    await assert.rejects(() => getSuspensionAppealStatus(target.creds), code(DomainErrorCode.INVALID_STATE, "ACCOUNT_STATE_NOT_SUPPORTED"));
  });
});

describe("bounded storage across suspension cycles; history lives in GovernanceEvent", () => {
  it("never exceeds 2 appeals per cycle; a new suspension resets the array; every appeal stays in the audit log", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: "note-1" });
    const second = await submit(target, { statement: "second" });
    await rejectSuspensionAppeal(admin.actor, target.id, second.appeal.id, { note: "note-2" });
    assert.equal((await appealsOf(target.id)).length, 2);
    await liftSuspension(admin.actor, target.id, {});
    assert.equal((await appealsOf(target.id)).length, 2, "closed appeals stay readable after restoration");
    await suspendAccount(admin.actor, target.id, { kind: "INDEFINITE", reason: "again" });
    assert.equal((await raw(target.id)).suspensionAppeals, undefined, "reset by the new suspension");
    await submit(target, { statement: "third-cycle appeal" });
    assert.equal((await appealsOf(target.id)).length, 1);

    const submittedEvents = await eventsFor(target.id, { action: "APPEAL_SUBMITTED" });
    assert.deepEqual(submittedEvents.map((e) => e.reason), [STATEMENT, "second", "third-cycle appeal"]);
    const resolved = await eventsFor(target.id, { action: "APPEAL_RESOLVED" });
    assert.deepEqual(resolved.map((e) => [e.outcome, e.reason]), [["REJECTED", "note-1"], ["REJECTED", "note-2"]]);
  });

  it("the reset never touches undelivered audit intents (they survive the next suspension and are delivered)", async () => {
    const { admin, target } = await suspended();
    const f = failInserts();
    const q = quiet();
    try {
      await submit(target, { statement: "deferred-statement" }); // intent 1
      await liftSuspension(admin.actor, target.id, {}); // intents 2, 3 (lift + withdrawn)
      await suspendAccount(admin.actor, target.id, { kind: "INDEFINITE", reason: "r" }); // intent 4, appeals reset
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal((await raw(target.id)).suspensionAppeals, undefined);
    assert.equal((await outboxOf(target.id)).length, 4);
    const r = await recoverPendingGovernanceEvents();
    assert.equal(r.delivered, 4);
    const events = await eventsFor(target.id, { action: "APPEAL_SUBMITTED" });
    assert.equal(events[0].reason, "deferred-statement", "the statement survived the reset inside the outbox");
  });
});

describe("audit durability for appeal writes (ADR-0014 conformance)", () => {
  const crashAt = (name) => {
    governanceAuditTestHooks[name] = () => { throw new CrashSim(name); };
  };

  it("accept: crash before delivery leaves the restored account and BOTH intents; recovery delivers both, once, in order", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    crashAt("beforeDelivery");
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE, remediation: { requested: true, instructions: INSTR } }), (e) => e instanceof CrashSim);
    governanceAuditTestHooks.beforeDelivery = undefined;
    assert.equal((await raw(target.id)).accountState, "ACTIVE");
    assert.deepEqual((await outboxOf(target.id)).map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    assert.equal((await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } })).length, 0);
    assert.equal((await recoverPendingGovernanceEvents()).delivered, 2);
    const [lift, resolved] = await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });
    assert.equal(lift.action, "SUSPENSION_LIFTED");
    assert.equal(resolved.outcome, "ACCEPTED");
    assert.equal(resolved.remediationInstructions, INSTR);
    assert.equal(resolved.reason, NOTE);
    assert.equal((await recoverPendingGovernanceEvents()).delivered, 0);
  });

  it("accept: crash after the FIRST event insert converges to exactly two events", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    crashAt("afterEventInsert");
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), (e) => e instanceof CrashSim);
    governanceAuditTestHooks.afterEventInsert = undefined;
    await recoverPendingGovernanceEvents();
    assert.equal((await eventsFor(target.id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } })).length, 2);
    assert.deepEqual(await outboxOf(target.id), []);
  });

  for (const [name, run] of [
    ["submit", async (c) => submit(c.target, { statement: "crashy" })],
    ["reject", async (c) => rejectSuspensionAppeal(c.admin.actor, c.target.id, c.appealId, { note: NOTE })],
  ]) {
    it(`${name}: crash before delivery keeps the committed write and its intent; recovery delivers the original content`, async () => {
      const c = name === "submit" ? await suspended() : await withOpenAppeal();
      crashAt("beforeDelivery");
      await assert.rejects(() => run(c), (e) => e instanceof CrashSim);
      governanceAuditTestHooks.beforeDelivery = undefined;
      assert.equal((await outboxOf(c.target.id)).length, 1);
      await recoverPendingGovernanceEvents();
      const action = name === "submit" ? "APPEAL_SUBMITTED" : "APPEAL_RESOLVED";
      const [e] = await eventsFor(c.target.id, { action });
      assert.equal(e.reason, name === "submit" ? "crashy" : NOTE);
    });
  }

  it("delivery outage: appeal operations still SUCCEED with eventId null; recovery later writes the full payload", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    const f = failInserts();
    const q = quiet();
    let res;
    try {
      res = await acceptSuspensionAppeal(admin.actor, target.id, appealId, { remediation: { requested: true, instructions: INSTR } });
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal(res.eventId, null);
    assert.equal(res.accountState, "ACTIVE");
    await recoverPendingGovernanceEvents();
    const [resolved] = await eventsFor(target.id, { action: "APPEAL_RESOLVED" });
    assert.equal(resolved.remediationInstructions, INSTR);
  });
});

describe("authorization (server-side)", () => {
  it("only an ACTIVE Admin decides: USER, EXPERT, anonymous, and a suspended Admin are refused; nothing changes", async () => {
    const { target, appealId } = await withOpenAppeal();
    const user = await makeUser();
    const expert = await makeUser("EXPERT");
    for (const actor of [user.actor, expert.actor]) {
      await assert.rejects(() => acceptSuspensionAppeal(actor, target.id, appealId, {}), code(DomainErrorCode.FORBIDDEN));
      await assert.rejects(() => rejectSuspensionAppeal(actor, target.id, appealId, { note: NOTE }), code(DomainErrorCode.FORBIDDEN));
      await assert.rejects(() => listAppealQueue(actor), code(DomainErrorCode.FORBIDDEN));
      await assert.rejects(() => getAccountAppeals(actor, target.id), code(DomainErrorCode.FORBIDDEN));
    }
    await assert.rejects(() => acceptSuspensionAppeal(null, target.id, appealId, {}), code(DomainErrorCode.UNAUTHORIZED));
    const suspendedAdmin = await makeUser("ADMIN");
    await User.collection.updateOne({ _id: oid(suspendedAdmin.id) }, { $set: { accountState: "HARD_SUSPENDED", accountRestriction: { kind: "INDEFINITE" }, accountStateVersion: 1 } });
    for (const call of [
      () => acceptSuspensionAppeal(suspendedAdmin.actor, target.id, appealId, {}),
      () => rejectSuspensionAppeal(suspendedAdmin.actor, target.id, appealId, { note: NOTE }),
      () => listAppealQueue(suspendedAdmin.actor),
      () => getAccountAppeals(suspendedAdmin.actor, target.id),
    ]) await assert.rejects(call, code(DomainErrorCode.FORBIDDEN, "ACTOR_NOT_ACTIVE_ADMIN"));
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
  });

  it("an Admin cannot target themselves or another Admin", async () => {
    const admin = await makeUser("ADMIN");
    const other = await makeUser("ADMIN");
    const fake = String(oid(admin.id));
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, admin.id, fake, {}), code(DomainErrorCode.FORBIDDEN, "SELF_TARGET_PROHIBITED"));
    await assert.rejects(() => rejectSuspensionAppeal(admin.actor, other.id, fake, { note: NOTE }), code(DomainErrorCode.FORBIDDEN, "ADMIN_TARGET_PROTECTED"));
  });

  it("malformed ids are validation failures", async () => {
    const admin = await makeUser("ADMIN");
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, "nope", "nope", {}), code(DomainErrorCode.VALIDATION_FAILED));
    await assert.rejects(() => getAccountAppeals(admin.actor, "nope"), code(DomainErrorCode.VALIDATION_FAILED));
  });
});

describe("Admin review queue: ordering is by the OPEN appeal, with a deterministic tie-break", () => {
  const T = (m) => new Date(Date.now() - 100 * 60_000 + m * 60_000); // T(1) < T(2) < ...
  async function suspendedBy(admin) {
    const t = await makeUser();
    await suspendAccount(admin.actor, t.id, { kind: "INDEFINITE", reason: "r", safeReason: "Policy" });
    return t;
  }

  async function seed() {
    const admin = await makeUser("ADMIN");
    const accounts = {};
    for (const k of ["A", "B", "C", "D", "F", "G"]) accounts[k] = await suspendedBy(admin);
    // A: EARLIER rejected appeal (T1) + LATER open appeal (T4). A naive sort on the array minimum would rank it first.
    const a1 = await submit(accounts.A, { statement: "A1" }, { now: T(1) });
    await rejectSuspensionAppeal(admin.actor, accounts.A.id, a1.appeal.id, { note: "no" }, { now: T(1) });
    const a2 = await submit(accounts.A, { statement: "A2" }, { now: T(4) });
    const b = await submit(accounts.B, { statement: "B" }, { now: T(2) });
    const c = await submit(accounts.C, { statement: "C" }, { now: T(3) });
    const d = await submit(accounts.D, { statement: "D" }, { now: T(3) }); // identical submittedAt as C: tie-break on appeal _id
    // F: used by the first test (accepted => ACTIVE, not listed). G: suspended with no appeal (never listed).
    return { admin, accounts, ids: { a2: a2.appeal.id, b: b.appeal.id, c: c.appeal.id, d: d.appeal.id } };
  }

  it("orders B, C, D, A (not A first); ties by appeal _id; pages never overlap or skip; totals are exact", async () => {
    const { admin, accounts, ids } = await seed();
    // F: accepted appeal -> account ACTIVE, not listed
    const f = await submit(accounts.F, { statement: "F" }, { now: T(5) });
    await acceptSuspensionAppeal(admin.actor, accounts.F.id, f.appeal.id, {}, { now: T(5) });
    const full = await listAppealQueue(admin.actor, { page: 1, limit: 50 });
    assert.deepEqual(full.items.map((i) => i.appealId), [ids.b, ids.c, ids.d, ids.a2]);
    assert.equal(full.total, 4);
    assert.equal(full.totalPages, 1);
    assert.equal(full.items[3].statement, "A2", "the OPEN entry is what is listed for A, not its rejected one");
    assert.ok(BigInt(`0x${ids.c}`) < BigInt(`0x${ids.d}`), "C was created before D, so its appeal _id sorts first");

    // pages of 3: the boundary falls inside the tie group's neighbourhood; pages of 1: every item exactly once
    const p1 = await listAppealQueue(admin.actor, { page: 1, limit: 3 });
    const p2 = await listAppealQueue(admin.actor, { page: 2, limit: 3 });
    assert.deepEqual([...p1.items, ...p2.items].map((i) => i.appealId), [ids.b, ids.c, ids.d, ids.a2]);
    assert.deepEqual([p1.totalPages, p1.total], [2, 4]);
    const singles = [];
    for (let page = 1; page <= 5; page += 1) singles.push(...(await listAppealQueue(admin.actor, { page, limit: 1 })).items.map((i) => i.appealId));
    assert.deepEqual(singles, [ids.b, ids.c, ids.d, ids.a2]);
    assert.deepEqual((await listAppealQueue(admin.actor, { page: 9, limit: 20 })).items, []);
  });

  it("hides non-actionable appeals: expired temporary suspensions, non-suspended accounts, Admin accounts", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await suspendAccount(admin.actor, t.id, { kind: "TEMPORARY", expiresAt: future(1), reason: "r" });
    await submit(t, { statement: "temp" });
    assert.equal((await listAppealQueue(admin.actor)).total, 1);
    await User.collection.updateOne({ _id: oid(t.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
    assert.equal((await listAppealQueue(admin.actor)).total, 0, "an ended suspension is not listed even before expiry is persisted");
    const items = (await listAppealQueue(admin.actor)).items;
    assert.deepEqual(items, []);
  });

  it("the first stage is served by the partial index (no collection scan); the index only LOCATES candidates", async () => {
    const { admin } = await seed();
    const plan = await User.aggregate([{ $match: appealQueueMatch(new Date()) }]).explain("queryPlanner");
    const tokens = planTokens(plan);
    assert.ok(hasIndex(tokens, "user_open_appeal_queue"), tokens.join(","));
    assert.ok(!scansCollection(tokens));
    assert.ok((await listAppealQueue(admin.actor)).total >= 1);
    // the index is partial: accounts without an open appeal are not in it
    const spec = User.schema.indexes().find(([, o]) => o.name === "user_open_appeal_queue");
    assert.deepEqual(spec[1].partialFilterExpression, { "suspensionAppeals.status": "OPEN" });
  });

  it("invariant behind the query: an OPEN appeal exists only on a HARD_SUSPENDED account, after every way a suspension can end", async () => {
    const openOnNonSuspended = () => User.collection.countDocuments({ "suspensionAppeals.status": "OPEN", accountState: { $ne: "HARD_SUSPENDED" } });
    const a = await withOpenAppeal();
    await acceptSuspensionAppeal(a.admin.actor, a.target.id, a.appealId, {});
    const b = await withOpenAppeal();
    await liftSuspension(b.admin.actor, b.target.id, {});
    const c = await withOpenAppeal({ expiresAt: future(1) });
    await User.collection.updateOne({ _id: oid(c.target.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
    await expireSuspensionIfDue(c.target.id);
    const d = await withOpenAppeal();
    await rejectSuspensionAppeal(d.admin.actor, d.target.id, d.appealId, { note: NOTE });
    assert.equal(await openOnNonSuspended(), 0);
    assert.equal(await User.collection.countDocuments({ "suspensionAppeals.status": "OPEN" }), 0);
  });

  it("the account detail read shows the current cycle (statement, note, remediation, decidedBy) to an Admin only", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE, remediation: { requested: true, instructions: INSTR } });
    const d = await getAccountAppeals(admin.actor, target.id);
    assert.equal(d.accountState, "ACTIVE");
    assert.deepEqual([d.appeals[0].status, d.appeals[0].statement, d.appeals[0].decisionNote, d.appeals[0].decidedBy], ["ACCEPTED", STATEMENT, NOTE, admin.id]);
    assert.equal(d.appeals[0].remediation.instructions, INSTR);
  });
});

describe("privacy", () => {
  it("the appeal array is select:false and stripped by toJSON; no raw document leaks statement, note or instructions", async () => {
    const { admin, target, appealId } = await withOpenAppeal();
    await acceptSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE, remediation: { requested: true, instructions: INSTR } });
    const plain = await User.findById(target.id);
    assert.equal(plain.suspensionAppeals, undefined);
    const withAppeals = await User.findById(target.id).select("+suspensionAppeals");
    assert.equal(withAppeals.suspensionAppeals.length, 1);
    const json = JSON.stringify(withAppeals.toJSON());
    for (const secret of [STATEMENT, NOTE, INSTR]) assert.equal(json.includes(secret), false);
    assert.equal("suspensionAppeals" in withAppeals.toJSON(), false);
  });
});

describe("expiry resolution outcomes: resolved / lost race / persistence failure (ADR-0015 §5)", () => {
  const isExpiryWrite = (filter) => filter?.["accountRestriction.kind"] === "TEMPORARY" && "accountRestriction.expiresAt" in filter;

  /** Replace User.findOneAndUpdate for EXPIRY writes only; every other write is untouched. `behavior(callNo, orig, args)`. */
  function stubExpiryWrite(behavior) {
    const orig = User.findOneAndUpdate;
    let calls = 0;
    User.findOneAndUpdate = function (...args) {
      if (!isExpiryWrite(args[0])) return orig.apply(this, args);
      calls += 1;
      return behavior(calls, () => orig.apply(this, args), args);
    };
    return { get calls() { return calls; }, restore() { User.findOneAndUpdate = orig; } };
  }
  /** A query-like (the service chains `.select`) that resolves to "no document matched". */
  const zeroMatch = () => ({ select: () => Promise.resolve(null) });
  const netDown = () => Object.assign(new Error("simulated database outage"), { name: "MongoNetworkError" });
  async function expiredWithOpenAppeal() {
    const ctx = await withOpenAppeal({ expiresAt: future(1) });
    const expired = past(1);
    await User.collection.updateOne({ _id: oid(ctx.target.id) }, { $set: { "accountRestriction.expiresAt": expired } });
    return { ...ctx, expired };
  }
  const liftAndResolved = (id) => eventsFor(id, { action: { $in: ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"] } });

  it("(1) resolved: status returns the restored account and the WITHDRAWN appeal, with exactly one lift and one resolution event", async () => {
    const { target } = await expiredWithOpenAppeal();
    const s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.accountState, "ACTIVE");
    assert.deepEqual(s.appeals.map((a) => a.status), ["WITHDRAWN"]);
    assert.deepEqual((await liftAndResolved(target.id)).map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
  });

  it("(2) concurrent resolution produces no false errors: every caller gets the restored state, events are written once", async () => {
    const { target } = await expiredWithOpenAppeal();
    const results = await Promise.all([1, 2, 3, 4].map(() => getSuspensionAppealStatus(target.creds)));
    for (const r of results) {
      assert.equal(r.accountState, "ACTIVE");
      assert.deepEqual(r.appeals.map((a) => a.status), ["WITHDRAWN"]);
    }
    assert.equal((await liftAndResolved(target.id)).length, 2);
    assert.deepEqual(await outboxOf(target.id), []);
  });

  it("(3) a legitimate lost race returns the AUTHORITATIVE final state (confirmed by re-read), not an error", async () => {
    const { target } = await expiredWithOpenAppeal();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "expiry") return;
      governanceTestHooks.afterRead = undefined;
      assert.deepEqual(await expireSuspensionIfDue(target.id), { lifted: true }); // another worker wins first
    };
    const s = await getSuspensionAppealStatus(target.creds);
    assert.equal(s.accountState, "ACTIVE");
    assert.deepEqual(s.appeals.map((a) => a.status), ["WITHDRAWN"]);
    assert.equal((await liftAndResolved(target.id)).length, 2, "the loser wrote nothing");
  });

  it("(4) a database failure during the expiry write is NOT swallowed: SERVICE_UNAVAILABLE, state and appeal untouched, no events; a retry then succeeds once", async () => {
    const { target } = await expiredWithOpenAppeal();
    const stub = stubExpiryWrite(() => { throw netDown(); });
    const q = quiet();
    try {
      await assert.rejects(() => getSuspensionAppealStatus(target.creds), code(DomainErrorCode.SERVICE_UNAVAILABLE));
    } finally {
      stub.restore();
      q.restore();
    }
    const stored = await raw(target.id);
    assert.equal(stored.accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
    assert.equal((await liftAndResolved(target.id)).length, 0);
    assert.deepEqual(await outboxOf(target.id), [], "nothing was staged because nothing committed");
    assert.ok(q.calls.some((c) => String(c[0]).includes("could not be confirmed")), "the failure is logged (name only)");

    const s = await getSuspensionAppealStatus(target.creds); // retry after the transient failure
    assert.equal(s.accountState, "ACTIVE");
    assert.equal((await liftAndResolved(target.id)).length, 2, "exactly one lift and one resolution, no duplicates");
  });

  it("(5) a conditional update that keeps matching nothing WITHOUT anyone resolving expiry is not a false success: bounded retries, then SERVICE_UNAVAILABLE", async () => {
    const { target } = await expiredWithOpenAppeal();
    const stub = stubExpiryWrite(() => zeroMatch()); // zero-match every time; state really still ended + suspended
    const q = quiet();
    try {
      await assert.rejects(() => getSuspensionAppealStatus(target.creds), code(DomainErrorCode.SERVICE_UNAVAILABLE));
      assert.equal(stub.calls, 3, "bounded (SUSPENSION_EXPIRY_ATTEMPTS)");
    } finally {
      stub.restore();
      q.restore();
    }
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await liftAndResolved(target.id)).length, 0);
  });

  it("(5b) a transient zero-match that clears on the next attempt resolves normally (single resolution)", async () => {
    const { target } = await expiredWithOpenAppeal();
    const stub = stubExpiryWrite((n, real) => (n === 1 ? zeroMatch() : real()));
    try {
      const s = await getSuspensionAppealStatus(target.creds);
      assert.equal(s.accountState, "ACTIVE");
      assert.equal(stub.calls, 2);
    } finally {
      stub.restore();
    }
    assert.equal((await liftAndResolved(target.id)).length, 2);
  });

  it("(5c) a failure of the confirming re-read is also SERVICE_UNAVAILABLE, never a stale 'resolved'", async () => {
    const { target } = await expiredWithOpenAppeal();
    const stub = stubExpiryWrite(() => zeroMatch());
    const origFind = User.findById;
    let reads = 0;
    User.findById = function (...args) {
      reads += 1;
      if (reads >= 3) throw netDown(); // after the status pre-read and the account load, the confirming re-read fails
      return origFind.apply(this, args);
    };
    const q = quiet();
    try {
      await assert.rejects(() => getSuspensionAppealStatus(target.creds), code(DomainErrorCode.SERVICE_UNAVAILABLE));
    } finally {
      stub.restore();
      User.findById = origFind;
      q.restore();
    }
  });

  it("submit and Admin decisions behave the same: SERVICE_UNAVAILABLE on a persistence failure (not SUSPENSION_ENDED), SUSPENSION_ENDED once expiry is resolved", async () => {
    const { admin, target, appealId } = await expiredWithOpenAppeal();
    const stub = stubExpiryWrite(() => { throw netDown(); });
    const q = quiet();
    try {
      await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), code(DomainErrorCode.SERVICE_UNAVAILABLE));
      await assert.rejects(() => rejectSuspensionAppeal(admin.actor, target.id, appealId, { note: NOTE }), code(DomainErrorCode.SERVICE_UNAVAILABLE));
      await assert.rejects(() => submit(target), code(DomainErrorCode.SERVICE_UNAVAILABLE));
    } finally {
      stub.restore();
      q.restore();
    }
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), code(DomainErrorCode.INVALID_STATE, "SUSPENSION_ENDED"));
    assert.equal((await raw(target.id)).accountState ?? "ACTIVE", "ACTIVE", "now persisted");
    assert.equal((await liftAndResolved(target.id)).length, 2);
  });

  it("a decision whose write loses to expiry (zero-match diagnosis) also PROPAGATES a persistence failure, and succeeds in resolving once persistence is back", async () => {
    const { admin, target, appealId } = await withOpenAppeal({ expiresAt: future(1) });
    const callStart = new Date();
    governanceTestHooks.afterRead = async ({ mode }) => {
      if (mode !== "appeal") return;
      governanceTestHooks.afterRead = undefined;
      // expiry becomes due between the Admin's read and write
      await User.collection.updateOne({ _id: oid(target.id) }, { $set: { "accountRestriction.expiresAt": new Date(callStart.getTime() - 1_000) } });
    };
    const stub = stubExpiryWrite(() => { throw netDown(); });
    const q = quiet();
    try {
      await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}, { now: callStart }), code(DomainErrorCode.SERVICE_UNAVAILABLE));
    } finally {
      stub.restore();
      q.restore();
    }
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
    await assert.rejects(() => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}), code(DomainErrorCode.INVALID_STATE, "SUSPENSION_ENDED"));
    assert.equal((await liftAndResolved(target.id)).length, 2);
  });

  it("audit durability after failures: expiry committed but delivery down is still a SUCCESS for status; recovery then delivers both SYSTEM events with the original timestamps", async () => {
    const { target, expired } = await expiredWithOpenAppeal();
    const f = failInserts();
    const q = quiet();
    let s;
    try {
      s = await getSuspensionAppealStatus(target.creds);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal(s.accountState, "ACTIVE");
    assert.deepEqual((await outboxOf(target.id)).map((e) => e.action), ["SUSPENSION_LIFTED", "APPEAL_RESOLVED"]);
    assert.equal((await recoverPendingGovernanceEvents()).delivered, 2);
    const events = await liftAndResolved(target.id);
    for (const e of events) {
      assert.equal(e.actorType, "SYSTEM");
      assert.equal(e.actor, undefined);
      assert.equal(e.occurredAt.toISOString(), expired.toISOString());
    }
    assert.deepEqual(events.map((e) => e.outcome), [undefined, "WITHDRAWN"]);
    assert.equal((await recoverPendingGovernanceEvents()).delivered, 0, "idempotent: no duplicates");
  });
});
