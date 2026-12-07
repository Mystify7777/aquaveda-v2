import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import { createApp } from "../src/app.js";
import { ACCESS_TOKEN_COOKIE_NAME } from "../src/middleware/auth.js";
import { User } from "../src/models/User.js";
import { Session } from "../src/models/Session.js";
import { GovernanceEvent } from "../src/models/GovernanceEvent.js";
import { register, login } from "../src/services/auth.service.js";
import {
  muteAccount,
  suspendAccount,
  liftMute,
  liftSuspension,
  expireMuteIfDue,
  expireSuspensionIfDue,
  liftExpiredMutes,
  liftExpiredSuspensions,
  governanceTestHooks,
} from "../src/services/account-governance.service.js";
import {
  EVENT_WRITE_ATTEMPTS,
  RECOVERABLE_FILTER,
  getGovernanceOutboxStats,
  governanceAuditTestHooks,
  recoverPendingGovernanceEvents,
  stageTransitionEvent,
  startGovernanceAuditRecovery,
} from "../src/services/governance-audit.js";
import { DomainErrorCode } from "../src/services/errors.js";
import { defaultStore } from "../src/middleware/rate-limiter.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { planTokens, hasIndex, scansCollection } from "./helpers/queryPlan.js";

/**
 * #204 / ADR-0014: durable consistency between account-state transitions and
 * governance audit events. Real service, real Express app, real MongoDB. Crashes
 * are simulated deterministically (a throwing hook) AND for real (SIGKILL of a
 * child process). Concurrency uses explicit barriers, never sleeps.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "helpers", "audit-crash-child.mjs");
const ORIGIN = "http://allowed.example.com";
const PASSWORD = "correcthorsebatterystaple";
const HOUR = 3_600_000;
const R = "SECRET-PRIVATE-REASON-204";
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const future = () => new Date(Date.now() + 2 * HOUR);
const past = () => new Date(Date.now() - HOUR);
let server;
let baseUrl;
let n = 0;

class CrashSim extends Error {}

before(async () => {
  process.env.ALLOWED_ORIGINS = ORIGIN;
  await setupTestDb();
  await GovernanceEvent.init();
  await User.init();
  server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await teardownTestDb();
});
beforeEach(async () => {
  defaultStore.reset();
  await clearCollections();
});
afterEach(() => {
  for (const h of [governanceAuditTestHooks, governanceTestHooks]) for (const k of Object.keys(h)) h[k] = undefined;
});

async function makeUser(role = "USER") {
  const email = `aud-${Date.now()}-${n++}@example.test`;
  const { accessToken } = await register({ name: `U${n}`, email, password: PASSWORD });
  const user = await User.findOne({ email });
  if (role !== "USER") await User.updateOne({ _id: user._id }, { $set: { role } });
  return { id: String(user._id), actor: { id: user._id, role }, accessToken, email };
}

const raw = (id) => User.collection.findOne({ _id: oid(id) });
const outbox = async (id) => (await raw(id))?.governanceOutbox ?? [];
const eventsFor = (id) => GovernanceEvent.find({ target: oid(id) }).sort({ _id: 1 }).lean();
const eventsForKey = (key) => GovernanceEvent.find({ idempotencyKey: key }).lean();

/** Make the next `times` event inserts fail like a database outage. */
function failInserts(times = Infinity) {
  const orig = GovernanceEvent.create;
  let calls = 0;
  GovernanceEvent.create = async function (...args) {
    calls += 1;
    if (calls <= times) {
      const e = new Error("simulated database outage");
      e.name = "MongoNetworkError";
      throw e;
    }
    return orig.apply(this, args);
  };
  return { get calls() { return calls; }, restore() { GovernanceEvent.create = orig; } };
}
function quiet() {
  const calls = [];
  const orig = console.error;
  console.error = (...a) => calls.push(a);
  return { calls, restore: () => (console.error = orig) };
}
const crashAt = (name) => {
  governanceAuditTestHooks[name] = () => {
    throw new CrashSim(name);
  };
};

function get(p, token) {
  return new Promise((resolve, reject) => {
    const headers = { Origin: ORIGIN };
    if (token) headers.Cookie = `${ACCESS_TOKEN_COOKIE_NAME}=${token}`;
    const req = http.request(`${baseUrl}${p}`, { method: "GET", headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode, text, json: text ? JSON.parse(text) : null });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

/** The write paths, each with its expected event key and actor type. */
const OPS = {
  mute: {
    prep: async () => {},
    run: (a, t) => muteAccount(a.actor, t, { expiresAt: future(), reason: R, safeReason: "Be civil" }),
    key: (t) => `MUTE:${t}:1`,
    action: "MUTE",
    actorType: "USER",
  },
  suspend: {
    prep: async () => {},
    run: (a, t) => suspendAccount(a.actor, t, { kind: "INDEFINITE", reason: R, safeReason: "Policy" }),
    key: (t) => `HARD_SUSPEND:${t}:1`,
    action: "HARD_SUSPEND",
    actorType: "USER",
  },
  liftMute: {
    prep: async (a, t) => muteAccount(a.actor, t, { expiresAt: future() }),
    run: (a, t) => liftMute(a.actor, t, { reason: R }),
    key: (t) => `MUTE_LIFTED:${t}:2`,
    action: "MUTE_LIFTED",
    actorType: "USER",
  },
  liftSuspension: {
    prep: async (a, t) => suspendAccount(a.actor, t, { kind: "INDEFINITE", reason: "x" }),
    run: (a, t) => liftSuspension(a.actor, t, { reason: R }),
    key: (t) => `SUSPENSION_LIFTED:${t}:2`,
    action: "SUSPENSION_LIFTED",
    actorType: "USER",
  },
  expireMute: {
    prep: async (a, t) => {
      await muteAccount(a.actor, t, { expiresAt: future() });
      await User.collection.updateOne({ _id: oid(t) }, { $set: { "accountRestriction.expiresAt": past() } });
    },
    run: (_a, t) => expireMuteIfDue(t),
    key: (t) => `MUTE_LIFTED:${t}:2`,
    action: "MUTE_LIFTED",
    actorType: "SYSTEM",
  },
};

async function setup(op) {
  const admin = await makeUser("ADMIN");
  const target = await makeUser();
  await OPS[op].prep(admin, target.id);
  return { admin, target };
}

describe("staging (ADR-0014 step 1)", () => {
  it("validates the whole event input BEFORE any state write", () => {
    assert.throws(
      () => stageTransitionEvent({ idempotencyKey: "k", action: "NOT_AN_ACTION", actorType: "USER", target: new mongoose.Types.ObjectId(), previousState: "ACTIVE", resultingState: "MUTED" }),
      (e) => e.code === DomainErrorCode.VALIDATION_FAILED,
    );
  });

  it("builds a single $push carrying the complete event input, including the private reason", () => {
    const actor = new mongoose.Types.ObjectId();
    const target = new mongoose.Types.ObjectId();
    const at = new Date("2026-11-26T10:00:00.000Z");
    const staged = stageTransitionEvent(
      { idempotencyKey: `MUTE:${target}:1`, action: "MUTE", actorType: "USER", actor, target, previousState: "ACTIVE", resultingState: "MUTED", reason: R, safeReason: "s", occurredAt: at },
      { now: new Date("2026-11-26T10:00:05.000Z") },
    );
    assert.deepEqual(Object.keys(staged.update), ["$push"]);
    assert.deepEqual(Object.keys(staged.update.$push), ["governanceOutbox"]);
    const e = staged.update.$push.governanceOutbox;
    assert.equal(e.key, `MUTE:${target}:1`);
    assert.equal(e.reason, R);
    assert.equal(e.safeReason, "s");
    assert.equal(e.occurredAt, at);
    assert.equal(String(e.actor), String(actor));
    assert.equal(e.enqueuedAt.toISOString(), "2026-11-26T10:00:05.000Z");
    assert.equal(staged.key, e.key);
  });
});

describe("atomicity: the intent commits in the SAME write as the state change", () => {
  it("every transition is exactly one User.findOneAndUpdate that sets state AND pushes the intent, keyed by the new version", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const updates = [];
    const orig = User.findOneAndUpdate;
    User.findOneAndUpdate = function (filter, update, ...rest) {
      updates.push({ filter, update });
      return orig.call(this, filter, update, ...rest);
    };
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future() });
      await liftMute(admin.actor, t.id, {});
      await suspendAccount(admin.actor, t.id, { kind: "INDEFINITE", reason: "r" });
      await liftSuspension(admin.actor, t.id, {});
    } finally {
      User.findOneAndUpdate = orig;
    }
    const gov = updates.filter((u) => u.update.$push?.governanceOutbox);
    assert.equal(gov.length, 4);
    const expected = ["MUTE", "MUTE_LIFTED", "HARD_SUSPEND", "SUSPENSION_LIFTED"];
    gov.forEach(({ update }, i) => {
      assert.ok(update.$set.accountState !== undefined);
      assert.equal(update.$push.governanceOutbox.key, `${expected[i]}:${t.id}:${i + 1}`);
      assert.equal(update.$push.governanceOutbox.action, expected[i]);
    });
  });

  it("the key equals action:target:resulting-version, and the resulting version is exactly pinned+1", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await muteAccount(admin.actor, t.id, { expiresAt: future() });
    assert.equal((await raw(t.id)).accountStateVersion, 1);
    await liftMute(admin.actor, t.id, {});
    assert.equal((await raw(t.id)).accountStateVersion, 2);
    assert.deepEqual((await eventsFor(t.id)).map((e) => e.idempotencyKey), [`MUTE:${t.id}:1`, `MUTE_LIFTED:${t.id}:2`]);
  });

  it("a normal transition leaves an empty outbox, exactly one event, and a real eventId", async () => {
    const { admin, target } = await setup("mute");
    const res = await OPS.mute.run(admin, target.id);
    assert.equal((await eventsFor(target.id)).length, 1);
    assert.deepEqual(await outbox(target.id), []);
    assert.equal(typeof res.eventId, "string");
  });

  it("a lost race stages nothing: exactly one winner, one intent/event, the loser leaves no trace", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const results = await Promise.allSettled([
      muteAccount(admin.actor, t.id, { expiresAt: future() }),
      suspendAccount(admin.actor, t.id, { kind: "INDEFINITE", reason: "r" }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.deepEqual(await outbox(t.id), []);
    assert.equal((await eventsFor(t.id)).length, 1);
  });

  it("no multi-document transaction is used anywhere in the protocol (works without replica-set support)", async () => {
    const orig = mongoose.Connection.prototype.startSession;
    mongoose.Connection.prototype.startSession = () => {
      throw new Error("transactions must not be used by the governance audit protocol");
    };
    try {
      const { admin, target } = await setup("liftMute");
      await liftMute(admin.actor, target.id, {});
      const f = failInserts();
      const q = quiet();
      try {
        await muteAccount(admin.actor, target.id, { expiresAt: future() });
      } finally {
        f.restore();
        q.restore();
      }
      assert.ok((await recoverPendingGovernanceEvents()).delivered >= 1);
    } finally {
      mongoose.Connection.prototype.startSession = orig;
    }
  });
});

describe("state write succeeds but event persistence fails", () => {
  for (const op of ["mute", "suspend", "liftMute", "liftSuspension", "expireMute"]) {
    it(`${op}: the operation still succeeds, the intent is durable, and recovery creates exactly the right event once`, async () => {
      const { admin, target } = await setup(op);
      const f = failInserts();
      const q = quiet();
      let res;
      try {
        res = await OPS[op].run(admin, target.id);
      } finally {
        f.restore();
        q.restore();
      }
      const key = OPS[op].key(target.id);
      assert.equal(f.calls, EVENT_WRITE_ATTEMPTS, "bounded in-process retries");
      if (op !== "expireMute") assert.equal(res.eventId, null, "committed, audit pending");
      assert.equal((await eventsForKey(key)).length, 0, "no event was invented");
      const pending = await outbox(target.id);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].key, key);
      assert.equal(pending[0].attempts, EVENT_WRITE_ATTEMPTS);
      assert.equal(pending[0].lastError, "MongoNetworkError");
      assert.ok(q.calls.some((c) => String(c[0]).includes("delivery deferred")), "deferral is logged");

      const FINAL = { mute: "MUTED", suspend: "HARD_SUSPENDED", liftMute: "ACTIVE", liftSuspension: "ACTIVE", expireMute: "ACTIVE" };
      assert.equal((await raw(target.id)).accountState ?? "ACTIVE", FINAL[op], "the state change is committed regardless of the audit failure");

      const r1 = await recoverPendingGovernanceEvents();
      assert.deepEqual(r1, { accounts: 1, delivered: 1, deferred: 0, poison: 0 });
      const [event] = await eventsForKey(key);
      assert.equal(event.action, OPS[op].action);
      assert.equal(event.actorType, OPS[op].actorType);
      assert.equal(String(event.target), target.id);
      if (OPS[op].actorType === "USER") {
        assert.equal(String(event.actor), admin.id);
        assert.equal(event.reason, R, "the private reason survived the outage inside the intent");
      } else {
        assert.equal(event.actor, undefined);
      }
      assert.deepEqual(await outbox(target.id), []);

      const r2 = await recoverPendingGovernanceEvents();
      assert.deepEqual(r2, { accounts: 0, delivered: 0, deferred: 0, poison: 0 });
      assert.equal((await eventsForKey(key)).length, 1, "repeated recovery never duplicates");
    });
  }

  it("the recovered event carries the ORIGINAL content: private reason, safeReason, and the original occurredAt (not the recovery time)", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const at = new Date(Date.now() - 3 * HOUR);
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future(), reason: R, safeReason: "Be civil" }, { now: at });
    } finally {
      f.restore();
      q.restore();
    }
    await recoverPendingGovernanceEvents();
    const [e] = await eventsFor(t.id);
    assert.equal(e.reason, R);
    assert.equal(e.safeReason, "Be civil");
    assert.equal(e.occurredAt.toISOString(), at.toISOString());
  });

  it("a transient failure that heals within the retry budget delivers inline: no deferral, empty outbox", async () => {
    const { admin, target } = await setup("mute");
    const f = failInserts(1);
    try {
      const res = await OPS.mute.run(admin, target.id);
      assert.equal(typeof res.eventId, "string");
    } finally {
      f.restore();
    }
    assert.deepEqual(await outbox(target.id), []);
    assert.equal((await eventsFor(target.id)).length, 1);
  });

  it("suspension: session revocation still happens when the audit event is deferred", async () => {
    const { admin, target } = await setup("suspend");
    assert.ok((await Session.countDocuments({ userId: target.id })) >= 1);
    const f = failInserts();
    const q = quiet();
    try {
      await OPS.suspend.run(admin, target.id);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal(await Session.countDocuments({ userId: target.id }), 0);
  });

  it("suspension LIFT: the credential-generation bump still happens when the audit event is deferred", async () => {
    const { admin, target } = await setup("liftSuspension");
    const before = (await raw(target.id)).authGeneration ?? 0;
    const f = failInserts();
    const q = quiet();
    try {
      await OPS.liftSuspension.run(admin, target.id);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal((await raw(target.id)).authGeneration, before + 1);
    assert.equal((await outbox(target.id)).length, 1);
  });
});

describe("process interruption at each protocol boundary (deterministic) and recovery after restart", () => {
  const BOUNDARIES = {
    beforeDelivery: { outbox: 1, events: 0 }, // state + intent durable, nothing delivered
    afterEventInsert: { outbox: 1, events: 1 }, // event durable, intent not yet removed
    afterPull: { outbox: 0, events: 1 }, // protocol complete
  };
  for (const op of Object.keys(OPS)) {
    for (const [boundary, expected] of Object.entries(BOUNDARIES)) {
      it(`${op}: crash at ${boundary} leaves outbox=${expected.outbox}/events=${expected.events}; restart recovery converges to exactly one event`, async () => {
        const { admin, target } = await setup(op);
        const key = OPS[op].key(target.id);
        crashAt(boundary);
        await assert.rejects(() => OPS[op].run(admin, target.id), (e) => e instanceof CrashSim);
        governanceAuditTestHooks[boundary] = undefined; // "restart": a fresh process has no crash

        assert.equal((await outbox(target.id)).length, expected.outbox);
        assert.equal((await eventsForKey(key)).length, expected.events);
        assert.notEqual((await raw(target.id)).accountStateVersion, 0, "the state change itself is committed");

        await recoverPendingGovernanceEvents();
        const events = await eventsForKey(key);
        assert.equal(events.length, 1);
        assert.equal(events[0].action, OPS[op].action);
        assert.deepEqual(await outbox(target.id), []);

        await recoverPendingGovernanceEvents();
        assert.equal((await eventsForKey(key)).length, 1);
      });
    }
  }

  it("crash BEFORE the state write changes nothing and needs no recovery", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    governanceTestHooks.afterTargetRead = () => {
      throw new CrashSim("afterTargetRead");
    };
    await assert.rejects(() => muteAccount(admin.actor, t.id, { expiresAt: future() }), (e) => e instanceof CrashSim);
    assert.deepEqual(await outbox(t.id), []);
    assert.equal((await raw(t.id)).accountState ?? "ACTIVE", "ACTIVE");
    assert.equal((await eventsFor(t.id)).length, 0);
    assert.deepEqual(await recoverPendingGovernanceEvents(), { accounts: 0, delivered: 0, deferred: 0, poison: 0 });
  });
});

describe("REAL process crashes (SIGKILL) and recovery by a restarted process", () => {
  function runChild(env) {
    return spawnSync(process.execPath, [CHILD], {
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: 90_000,
    });
  }

  for (const [op, boundary, expected] of [
    ["mute", "beforeDelivery", { outbox: 1, events: 0 }],
    ["mute", "afterEventInsert", { outbox: 1, events: 1 }],
    ["suspend", "beforeDelivery", { outbox: 1, events: 0 }],
    ["liftMute", "afterEventInsert", { outbox: 1, events: 1 }],
    ["expireMute", "beforeDelivery", { outbox: 1, events: 0 }],
  ]) {
    it(`${op}: SIGKILL at ${boundary} -> state committed, outbox=${expected.outbox}, events=${expected.events}; a restarted process recovers exactly one event`, async () => {
      const { admin, target } = await setup(op);
      const child = runChild({ OP: op, CRASH_AT: boundary, ACTOR_ID: admin.id, TARGET_ID: target.id });
      // Node reports the terminating signal on POSIX. On Windows, SIGKILL is
      // implemented as a forced process termination and ChildProcess.signal is
      // null; the process instead reports a non-zero exit status. The database
      // assertions below verify that termination happened at the intended
      // protocol boundary, so preserve that stronger behavioral check on both.
      assert.ifError(child.error);
      if (process.platform === "win32") {
        assert.notEqual(
          child.status,
          0,
          `child must be forcibly terminated (exit status: ${child.status}, stderr: ${child.stderr})`,
        );
      } else {
        assert.equal(child.signal, "SIGKILL", `child must die by SIGKILL (stderr: ${child.stderr})`);
      }

      const key = OPS[op].key(target.id);
      assert.equal((await outbox(target.id)).length, expected.outbox);
      assert.equal((await eventsForKey(key)).length, expected.events);

      // the "restarted" server's startup recovery
      const handle = startGovernanceAuditRecovery({ runImmediately: false, intervalMs: 3_600_000, logger: { info() {}, warn() {}, error() {} } });
      const tick = await handle.tick();
      await handle.stop();
      assert.equal(tick.stats.pending, 0);
      const events = await eventsForKey(key);
      assert.equal(events.length, 1);
      assert.equal(events[0].action, OPS[op].action);
      if (op === "mute") {
        assert.equal(events[0].reason, "CHILD-PRIVATE-REASON");
        assert.equal(events[0].safeReason, "Be civil");
      }
      assert.deepEqual(await outbox(target.id), []);
    });
  }
});

describe("duplicate delivery and idempotency-key handling", () => {
  it("many concurrent recoveries deliver exactly once and leave an empty outbox", async () => {
    const { admin, target } = await setup("mute");
    const f = failInserts();
    const q = quiet();
    try {
      await OPS.mute.run(admin, target.id);
    } finally {
      f.restore();
      q.restore();
    }
    const results = await Promise.all([recoverPendingGovernanceEvents(), recoverPendingGovernanceEvents(), recoverPendingGovernanceEvents(), recoverPendingGovernanceEvents()]);
    assert.ok(results.every((r) => r.poison === 0 && r.deferred === 0));
    assert.equal((await eventsForKey(OPS.mute.key(target.id))).length, 1);
    assert.deepEqual(await outbox(target.id), []);
  });

  it("an event that already exists (identical content) is a duplicate delivery: the intent is removed, nothing is duplicated, nothing is poisoned", async () => {
    const { admin, target } = await setup("mute");
    crashAt("afterEventInsert");
    await assert.rejects(() => OPS.mute.run(admin, target.id), (e) => e instanceof CrashSim);
    governanceAuditTestHooks.afterEventInsert = undefined;
    const before = await eventsForKey(OPS.mute.key(target.id));
    const r = await recoverPendingGovernanceEvents();
    assert.deepEqual(r, { accounts: 1, delivered: 1, deferred: 0, poison: 0 });
    const after = await eventsForKey(OPS.mute.key(target.id));
    assert.equal(after.length, 1);
    assert.equal(String(after[0]._id), String(before[0]._id), "the original event is untouched");
    assert.deepEqual(await outbox(target.id), []);
  });

  it("recovery running CONCURRENTLY with the inline delivery still yields exactly one event (deterministic barrier, no sleeps)", async () => {
    const { admin, target } = await setup("mute");
    let release;
    const gate = new Promise((r) => (release = r));
    let markParked;
    const parked = new Promise((r) => (markParked = r));
    let recovering = false;
    governanceAuditTestHooks.beforeDelivery = async () => {
      if (recovering) return; // the recovery pass is never held
      markParked(); // the inline attempt has reached the boundary: state + intent committed, nothing delivered
      await gate;
    };
    const inline = OPS.mute.run(admin, target.id);
    await parked; // deterministic: no polling, so recovery can never reach the hook before the inline attempt
    assert.equal((await outbox(target.id)).length, 1);
    recovering = true;
    await recoverPendingGovernanceEvents();
    assert.equal((await eventsForKey(OPS.mute.key(target.id))).length, 1);
    release();
    const res = await inline;
    assert.equal(typeof res.eventId, "string", "the inline attempt resolves to the already-inserted event");
    assert.equal((await eventsForKey(OPS.mute.key(target.id))).length, 1);
    assert.deepEqual(await outbox(target.id), []);
  });

  it("idempotency-key CONFLICT (same key, different content) is POISON: committed state, success with eventId null, nothing overwritten, flagged, not retried", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const other = await makeUser("ADMIN");
    const planted = await GovernanceEvent.create({
      idempotencyKey: `MUTE:${t.id}:1`,
      action: "MUTE",
      actorType: "USER",
      actor: other.actor.id,
      target: new mongoose.Types.ObjectId(),
      previousState: "ACTIVE",
      resultingState: "MUTED",
    });
    const q = quiet();
    let res;
    try {
      res = await muteAccount(admin.actor, t.id, { expiresAt: future(), reason: R });
    } finally {
      q.restore();
    }
    assert.equal(res.eventId, null);
    assert.equal((await raw(t.id)).accountState, "MUTED");
    assert.ok(q.calls.some((c) => String(c[0]).includes("POISON")));
    const [entry] = await outbox(t.id);
    assert.equal(entry.poison, true);
    assert.equal(entry.attempts, 1, "a deterministic failure is not retried in-process");
    const stored = await eventsForKey(`MUTE:${t.id}:1`);
    assert.equal(stored.length, 1);
    assert.equal(String(stored[0]._id), String(planted._id), "the existing event is never overwritten");
    assert.equal(String(stored[0].actor), other.id);

    assert.deepEqual(await recoverPendingGovernanceEvents(), { accounts: 0, delivered: 0, deferred: 0, poison: 0 });
    assert.equal((await outbox(t.id))[0].attempts, 1, "recovery does not retry poison");
    const stats = await getGovernanceOutboxStats();
    assert.equal(stats.pending, 1);
    assert.equal(stats.poison, 1);
  });

  it("a poisoned entry on an account that ALSO has a deliverable entry is skipped, never retried, while the deliverable one is delivered", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await GovernanceEvent.create({
      idempotencyKey: `MUTE:${t.id}:1`, action: "MUTE", actorType: "USER", actor: admin.actor.id,
      target: new mongoose.Types.ObjectId(), previousState: "ACTIVE", resultingState: "MUTED",
    });
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future() }); // poison (conflicting key)
    } finally {
      q.restore();
    }
    const down = failInserts();
    const q2 = quiet();
    try {
      await liftMute(admin.actor, t.id, {}); // a second, ordinary intent that stays pending
    } finally {
      down.restore();
      q2.restore();
    }
    assert.deepEqual((await outbox(t.id)).map((e) => [e.key, e.poison === true]), [[`MUTE:${t.id}:1`, true], [`MUTE_LIFTED:${t.id}:2`, false]]);

    const r = await recoverPendingGovernanceEvents();
    assert.deepEqual(r, { accounts: 1, delivered: 1, deferred: 0, poison: 0 });
    const left = await outbox(t.id);
    assert.equal(left.length, 1);
    assert.equal(left[0].poison, true);
    assert.equal(left[0].attempts, 1, "the poisoned entry was NOT retried by recovery");
    assert.equal((await eventsForKey(`MUTE_LIFTED:${t.id}:2`)).length, 1);
    assert.deepEqual(await recoverPendingGovernanceEvents(), { accounts: 0, delivered: 0, deferred: 0, poison: 0 });
  });

  it("a poisoned account does not starve other accounts' recovery (limit applies to deliverable work)", async () => {
    const admin = await makeUser("ADMIN");
    const a = await makeUser();
    const b = await makeUser();
    await GovernanceEvent.create({ idempotencyKey: `MUTE:${a.id}:1`, action: "MUTE", actorType: "USER", actor: admin.actor.id, target: new mongoose.Types.ObjectId(), previousState: "ACTIVE", resultingState: "MUTED" });
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, b.id, { expiresAt: future() }); // pending
    } finally {
      f.restore();
    }
    try {
      await muteAccount(admin.actor, a.id, { expiresAt: future() }); // poison
    } finally {
      q.restore();
    }
    const r = await recoverPendingGovernanceEvents({ limit: 1 });
    assert.equal(r.delivered, 1);
    assert.deepEqual(await outbox(b.id), []);
    assert.equal((await outbox(a.id))[0].poison, true);
  });
});

describe("concurrent transitions", () => {
  it("two concurrent mutes of the same account: one winner, one intent, one event", async () => {
    const admin = await makeUser("ADMIN");
    const admin2 = await makeUser("ADMIN");
    const t = await makeUser();
    const results = await Promise.allSettled([
      muteAccount(admin.actor, t.id, { expiresAt: future(), reason: "a" }),
      muteAccount(admin2.actor, t.id, { expiresAt: future(), reason: "b" }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await eventsFor(t.id)).length, 1);
    assert.deepEqual(await outbox(t.id), []);
  });

  it("successive transitions while delivery is failing queue distinct intents; recovery delivers both, in order of occurrence", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future() });
      await liftMute(admin.actor, t.id, {});
    } finally {
      f.restore();
      q.restore();
    }
    const pending = await outbox(t.id);
    assert.deepEqual(pending.map((e) => e.key), [`MUTE:${t.id}:1`, `MUTE_LIFTED:${t.id}:2`]);
    const r = await recoverPendingGovernanceEvents();
    assert.equal(r.delivered, 2);
    const events = await eventsFor(t.id);
    assert.deepEqual(events.map((e) => e.action), ["MUTE", "MUTE_LIFTED"]);
    assert.ok(events[0].occurredAt <= events[1].occurredAt);
  });

  it("expiry racing an admin lift: exactly one lift, exactly one intent/event (the expiry loser stages nothing)", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await muteAccount(admin.actor, t.id, { expiresAt: future() });
    await User.collection.updateOne({ _id: oid(t.id) }, { $set: { "accountRestriction.expiresAt": past() } });
    governanceTestHooks.afterRead = async ({ mode, targetId }) => {
      if (mode === "expiry" && targetId === t.id) {
        governanceTestHooks.afterRead = undefined;
        await liftMute(admin.actor, t.id, { reason: "admin got there first" });
      }
    };
    const res = await expireMuteIfDue(t.id);
    assert.deepEqual(res, { lifted: false });
    assert.deepEqual(await outbox(t.id), []);
    const lifts = (await eventsFor(t.id)).filter((e) => e.action === "MUTE_LIFTED");
    assert.equal(lifts.length, 1);
    assert.equal(lifts[0].actorType, "USER");
  });

  it("expiry racing an admin lift with deferred delivery: still exactly one lift event after recovery", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await muteAccount(admin.actor, t.id, { expiresAt: future() });
    await User.collection.updateOne({ _id: oid(t.id) }, { $set: { "accountRestriction.expiresAt": past() } });
    const f = failInserts();
    const q = quiet();
    governanceTestHooks.afterRead = async ({ mode, targetId }) => {
      if (mode === "expiry" && targetId === t.id) {
        governanceTestHooks.afterRead = undefined;
        await liftMute(admin.actor, t.id, {});
      }
    };
    try {
      await expireMuteIfDue(t.id);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal((await outbox(t.id)).length, 1);
    await recoverPendingGovernanceEvents();
    assert.equal((await eventsFor(t.id)).filter((e) => e.action === "MUTE_LIFTED").length, 1);
  });
});

describe("request-path, login-path and sweep expiry", () => {
  it("request path: an authenticated request lazily lifts an expired mute; with the event store down the request still succeeds and the SYSTEM event is recovered with its original occurredAt", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await muteAccount(admin.actor, t.id, { expiresAt: future() });
    const expiredAt = past();
    await User.collection.updateOne({ _id: oid(t.id) }, { $set: { "accountRestriction.expiresAt": expiredAt } });
    const f = failInserts();
    const q = quiet();
    let res;
    try {
      res = await get("/api/v1/auth/me", t.accessToken);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal(res.status, 200);
    assert.equal((await raw(t.id)).accountState, "ACTIVE");
    assert.equal((await outbox(t.id)).length, 1);
    await recoverPendingGovernanceEvents();
    const lift = (await eventsFor(t.id)).find((e) => e.action === "MUTE_LIFTED");
    assert.equal(lift.actorType, "SYSTEM");
    assert.equal(lift.occurredAt.toISOString(), expiredAt.toISOString());
    assert.deepEqual(await outbox(t.id), []);
  });

  it("login path: signing in after a TEMPORARY suspension expired lifts it; the event is deferred then recovered", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await suspendAccount(admin.actor, t.id, { kind: "TEMPORARY", expiresAt: future(), reason: "r" });
    const expiredAt = past();
    await User.collection.updateOne({ _id: oid(t.id) }, { $set: { "accountRestriction.expiresAt": expiredAt } });
    const f = failInserts();
    const q = quiet();
    try {
      const session = await login({ email: t.email, password: PASSWORD });
      assert.ok(session.accessToken);
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal((await raw(t.id)).accountState, "ACTIVE");
    assert.equal((await outbox(t.id)).length, 1);
    await recoverPendingGovernanceEvents();
    const lift = (await eventsFor(t.id)).find((e) => e.action === "SUSPENSION_LIFTED");
    assert.equal(lift.actorType, "SYSTEM");
    assert.equal(lift.occurredAt.toISOString(), expiredAt.toISOString());
  });

  it("sweeps: expired mutes and suspensions across accounts are lifted; every event is recovered exactly once", async () => {
    const admin = await makeUser("ADMIN");
    const m = await makeUser();
    const s = await makeUser();
    await muteAccount(admin.actor, m.id, { expiresAt: future() });
    await suspendAccount(admin.actor, s.id, { kind: "TEMPORARY", expiresAt: future(), reason: "r" });
    for (const id of [m.id, s.id]) await User.collection.updateOne({ _id: oid(id) }, { $set: { "accountRestriction.expiresAt": past() } });
    const f = failInserts();
    const q = quiet();
    let mutes;
    let suspensions;
    try {
      mutes = await liftExpiredMutes();
      suspensions = await liftExpiredSuspensions();
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal(mutes.lifted, 1);
    assert.equal(suspensions.lifted, 1);
    assert.equal((await outbox(m.id)).length + (await outbox(s.id)).length, 2);
    const r = await recoverPendingGovernanceEvents();
    assert.equal(r.delivered, 2);
    assert.equal((await eventsFor(m.id)).filter((e) => e.action === "MUTE_LIFTED").length, 1);
    assert.equal((await eventsFor(s.id)).filter((e) => e.action === "SUSPENSION_LIFTED").length, 1);
    await recoverPendingGovernanceEvents();
    assert.equal(await GovernanceEvent.countDocuments({ action: { $in: ["MUTE_LIFTED", "SUSPENSION_LIFTED"] } }), 2);
  });

  it("expiry that loses (not yet due) stages nothing", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    await muteAccount(admin.actor, t.id, { expiresAt: future() });
    assert.deepEqual(await expireMuteIfDue(t.id), { lifted: false });
    assert.deepEqual(await expireSuspensionIfDue(t.id), { lifted: false });
    assert.deepEqual(await outbox(t.id), []);
  });
});

describe("privacy: the pending intent carries the private reason and never leaves the server", () => {
  it("the outbox is select:false and stripped from toJSON; the raw document proves the reason is there while pending", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future(), reason: R, safeReason: "Be civil" });
    } finally {
      f.restore();
      q.restore();
    }
    assert.equal((await outbox(t.id))[0].reason, R);
    const plain = await User.findById(t.id);
    assert.equal(plain.governanceOutbox, undefined, "excluded from default reads");
    const selected = await User.findById(t.id).select("+governanceOutbox");
    assert.equal(selected.governanceOutbox.length, 1);
    assert.equal("governanceOutbox" in selected.toJSON(), false);
    assert.equal(JSON.stringify(selected).includes(R), false);
  });

  it("no HTTP surface returns the pending private reason: /auth/me, account detail, directory, history", async () => {
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future(), reason: R, safeReason: "Be civil" });
    } finally {
      f.restore();
      q.restore();
    }
    for (const [p, token] of [
      ["/api/v1/auth/me", t.accessToken],
      [`/api/v1/accounts/${t.id}`, admin.accessToken],
      ["/api/v1/accounts?limit=50", admin.accessToken],
      [`/api/v1/accounts/${t.id}/history`, admin.accessToken],
    ]) {
      const res = await get(p, token);
      assert.equal(res.status, 200, p);
      assert.equal(res.text.includes(R), false, `${p} must not expose the reason`);
      assert.equal(res.text.includes("governanceOutbox"), false, `${p} must not expose the outbox`);
    }
    await recoverPendingGovernanceEvents();
    const history = await get(`/api/v1/accounts/${t.id}/history`, admin.accessToken);
    assert.equal(history.text.includes(R), false, "delivered events keep the existing private-reason policy");
    assert.equal(history.json.data.items[0].action, "MUTE");
  });

  it("delivery removes the reason from the User document", async () => {
    const { admin, target } = await setup("mute");
    const f = failInserts();
    const q = quiet();
    try {
      await OPS.mute.run(admin, target.id);
    } finally {
      f.restore();
      q.restore();
    }
    await recoverPendingGovernanceEvents();
    assert.equal(JSON.stringify(await raw(target.id)).includes(R), false);
  });
});

describe("server wiring (src/server.js is an entry point and cannot be imported, so its wiring is pinned at the source)", () => {
  it("starts the recovery loop after the server is listening, and stops it (waiting for an in-flight tick) before the database goes away", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(path.join(HERE, "..", "src", "server.js"), "utf8");
    assert.match(src, /import \{ startGovernanceAuditRecovery \} from "\.\/services\/governance-audit\.js"/);
    const listen = src.indexOf("app.listen(");
    const start = src.indexOf("startGovernanceAuditRecovery()");
    assert.ok(listen !== -1 && start > listen, "recovery must start after listen");
    const stop = src.indexOf("await auditRecovery.stop()");
    const disconnect = src.indexOf("disconnectDB()", stop);
    assert.ok(stop !== -1 && disconnect > stop, "recovery must stop before the DB disconnects");
  });
});

describe("monitoring, recovery loop and indexing", () => {
  it("stats: empty, pending with age, and poison", async () => {
    assert.deepEqual(await getGovernanceOutboxStats(), { pending: 0, poison: 0, oldestEnqueuedAt: null, oldestAgeMs: 0 });
    const admin = await makeUser("ADMIN");
    const t = await makeUser();
    const f = failInserts();
    const q = quiet();
    try {
      await muteAccount(admin.actor, t.id, { expiresAt: future() }, { now: new Date(Date.now() - 10 * 60_000) });
    } finally {
      f.restore();
      q.restore();
    }
    const stats = await getGovernanceOutboxStats();
    assert.equal(stats.pending, 1);
    assert.equal(stats.poison, 0);
    assert.ok(stats.oldestAgeMs >= 0);
    const later = await getGovernanceOutboxStats({ now: new Date(stats.oldestEnqueuedAt.getTime() + 15 * 60_000) });
    assert.equal(later.oldestAgeMs, 15 * 60_000);
  });

  it("the loop: startup tick delivers, ticks never overlap, stop() waits, and the backlog is logged as a warning", async () => {
    const { admin, target } = await setup("mute");
    const f = failInserts();
    const q = quiet();
    try {
      await OPS.mute.run(admin, target.id);
    } finally {
      f.restore();
      q.restore();
    }
    const logs = { info: [], warn: [], error: [] };
    const logger = { info: (...a) => logs.info.push(a), warn: (...a) => logs.warn.push(a), error: (...a) => logs.error.push(a) };

    // backlog still present while the store is down: warns
    const down = failInserts();
    const h1 = startGovernanceAuditRecovery({ runImmediately: false, intervalMs: 3_600_000, logger });
    try {
      await h1.tick();
    } finally {
      down.restore();
      await h1.stop();
    }
    assert.ok(logs.warn.some((c) => String(c[0]).includes("still pending")));
    assert.equal((await outbox(target.id)).length, 1);

    const h2 = startGovernanceAuditRecovery({ runImmediately: true, intervalMs: 3_600_000, logger });
    const a = h2.tick();
    const b = h2.tick();
    assert.equal(a, b, "a tick in flight is shared, never overlapped");
    await h2.stop();
    assert.deepEqual(await outbox(target.id), []);
    assert.ok(logs.info.some((c) => String(c[0]).includes("recovered")));
    assert.equal((await eventsForKey(OPS.mute.key(target.id))).length, 1);
  });

  it("a failing recovery tick is logged and never throws", async () => {
    const logs = [];
    const orig = User.find;
    User.find = () => {
      throw new Error("db unavailable");
    };
    const h = startGovernanceAuditRecovery({ runImmediately: false, intervalMs: 3_600_000, logger: { error: (...a) => logs.push(a) } });
    try {
      assert.equal(await h.tick(), null);
    } finally {
      User.find = orig;
      await h.stop();
    }
    assert.ok(logs.some((c) => String(c[0]).includes("recovery tick failed")));
  });

  it("recovery and stats are served by the partial index, not a collection scan", async () => {
    const plan = await User.find(RECOVERABLE_FILTER) // the production filter itself, not a copy
      .select("+governanceOutbox")
      .limit(100)
      .explain("queryPlanner");
    const tokens = planTokens(plan);
    assert.ok(hasIndex(tokens, "user_governance_outbox_pending"), tokens.join(","));
    assert.ok(!scansCollection(tokens));
    const agg = await User.aggregate([{ $match: { "governanceOutbox.key": { $exists: true } } }]).explain("queryPlanner");
    assert.ok(hasIndex(planTokens(agg), "user_governance_outbox_pending"));
  });
});
