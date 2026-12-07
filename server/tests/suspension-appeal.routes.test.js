import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { createApp } from "../src/app.js";
import { User } from "../src/models/User.js";
import { acceptSuspensionAppeal } from "../src/services/account-governance.service.js";
import { submitSuspensionAppeal } from "../src/services/suspension-appeal.service.js";
import { defaultStore } from "../src/middleware/rate-limiter.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { ORIGIN, PASSWORD, appealsOf, eventsFor, makeClient, makeUser, oid, outboxOf, raw, suspended } from "./helpers/appeal-fixtures.js";

/** #176 / ADR-0015: the HTTP surface. Real Express app, real MongoDB. */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATEMENT = "PRIVATE-STATEMENT: please review my suspension";
const NOTE = "PRIVATE-DECISION-NOTE";
const INSTR = "PRIVATE-INSTRUCTIONS: read the community rules";
let server;
let baseUrl;
const call = makeClient(() => baseUrl);

before(async () => {
  process.env.ALLOWED_ORIGINS = ORIGIN;
  await setupTestDb();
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

const submit = (creds, statement = STATEMENT, extra = {}) =>
  call("POST", "/api/v1/suspension-appeals", { body: { ...creds, statement }, ...extra });
const status = (creds, extra = {}) => call("POST", "/api/v1/suspension-appeals/status", { body: creds, ...extra });

describe("mounting order (ADR-0015 §6, pinned at the source)", () => {
  it("appellant routes are before authMiddleware (they authenticate independently); Admin queue is after accountStateMiddleware", async () => {
    const src = await readFile(path.join(HERE, "..", "src", "app.js"), "utf8");
    const at = (needle) => {
      const i = src.indexOf(needle);
      assert.ok(i !== -1, `missing ${needle}`);
      return i;
    };
    assert.ok(at('"/api/v1/suspension-appeals"') < at("app.use(authMiddleware)"), "appellant router must precede authMiddleware");
    assert.ok(at('"/api/v1/suspension-appeals"') > at("app.use(csrfOriginGuard)"), "but still sits behind the CSRF origin guard");
    assert.ok(at('"/api/v1/appeals"') > at("app.use(accountStateMiddleware)"), "Admin review must sit behind active-account enforcement");
    assert.ok(at('"/api/v1/accounts"') > at("app.use(accountStateMiddleware)"));
  });

  it("the appellant routes and /auth/login import the SAME limiter instance", async () => {
    const [a, b] = await Promise.all(
      ["auth.routes.js", "suspension-appeal.routes.js"].map((f) => readFile(path.join(HERE, "..", "src", "routes", f), "utf8")),
    );
    for (const src of [a, b]) assert.match(src, /import \{ loginLimiter \} from "\.\.\/middleware\/auth-limiters\.js"/);
    assert.equal(/createRateLimiter\(/.test(b), false, "no second limiter may be created for the appeal routes");
  });
});

describe("appellant surface: independent credential authentication, cookies ignored", () => {
  it("submit: 201 envelope; the event and the stored appeal belong to the credentialed account", async () => {
    const { target } = await suspended();
    const res = await submit(target.creds);
    assert.equal(res.status, 201);
    assert.equal(res.json.success, true);
    assert.equal(res.json.data.appeal.status, "OPEN");
    assert.equal(res.json.data.appeal.statement, STATEMENT);
    assert.equal(typeof res.json.data.eventId, "string");
    assert.deepEqual(Object.keys(res.json).sort(), ["data", "message", "success"]);
    assert.equal((await appealsOf(target.id)).length, 1);
  });

  it("cookies are IGNORED: another user's valid cookie changes nothing; credentials alone decide", async () => {
    const { admin, target } = await suspended();
    const res = await submit(target.creds, STATEMENT, { token: admin.accessToken });
    assert.equal(res.status, 201);
    assert.equal((await appealsOf(target.id)).length, 1);
    assert.equal((await appealsOf(admin.id)).length, 0);
    const [event] = await eventsFor(target.id, { action: "APPEAL_SUBMITTED" });
    assert.equal(String(event.actor), target.id, "the actor is the credentialed owner, never the cookie holder");
  });

  it("a valid cookie without credentials is a validation failure; a valid cookie with WRONG credentials is 401", async () => {
    const { target } = await suspended();
    assert.equal((await call("POST", "/api/v1/suspension-appeals", { body: { statement: STATEMENT }, token: target.accessToken })).status, 400);
    assert.equal((await call("POST", "/api/v1/suspension-appeals/status", { body: {}, token: target.accessToken })).status, 400);
    const wrong = await submit({ email: target.email, password: "wrong-password-1" }, STATEMENT, { token: target.accessToken });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.code, "INVALID_CREDENTIALS");
    assert.deepEqual(await appealsOf(target.id), []);
  });

  it("wrong password and unknown email are indistinguishable (status, code, message)", async () => {
    const { target } = await suspended();
    const a = await submit({ email: target.email, password: "wrong-password-1" });
    const b = await submit({ email: "nobody@example.test", password: PASSWORD });
    assert.equal(a.status, 401);
    assert.deepEqual([a.status, a.json.code, a.json.message], [b.status, b.json.code, b.json.message]);
  });

  it("validation: missing/extra fields are 400 and write nothing", async () => {
    const { target } = await suspended();
    for (const body of [{ ...target.creds }, { ...target.creds, statement: STATEMENT, extra: 1 }, { ...target.creds, statement: 5 }, { email: "not-an-email", password: "x", statement: "s" }]) {
      const res = await call("POST", "/api/v1/suspension-appeals", { body });
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
    }
    assert.deepEqual(await appealsOf(target.id), []);
  });

  it("non-suspended account: 409 NOT_SUSPENDED; suspended Admin: 403; duplicate open appeal: 409 APPEAL_ALREADY_OPEN", async () => {
    const active = await makeUser();
    const r1 = await submit(active.creds);
    assert.deepEqual([r1.status, r1.json.code, r1.json.reason], [409, "INVALID_STATE", "NOT_SUSPENDED"]);
    const admin = await makeUser("ADMIN");
    await User.collection.updateOne({ _id: oid(admin.id) }, { $set: { accountState: "HARD_SUSPENDED", accountRestriction: { kind: "INDEFINITE" }, accountStateVersion: 1 } });
    const r2 = await submit(admin.creds);
    assert.deepEqual([r2.status, r2.json.reason], [403, "ADMIN_APPEAL_NOT_APPLICABLE"]);
    const { target } = await suspended();
    assert.equal((await submit(target.creds)).status, 201);
    const dup = await submit(target.creds);
    assert.deepEqual([dup.status, dup.json.reason], [409, "APPEAL_ALREADY_OPEN"]);
  });

  it("CSRF origin guard still applies (no allowed origin: 403)", async () => {
    const { target } = await suspended();
    const res = await call("POST", "/api/v1/suspension-appeals/status", { body: target.creds, headers: { Origin: "http://evil.example.com" } });
    assert.equal(res.status, 403);
  });
});

describe("status: readable in every supported state, including after restoration", () => {
  it("suspended: suspension info + appeals; after ACCEPT the owner reads the decision note and remediation (no 409)", async () => {
    const { admin, target } = await suspended();
    const submitted = await submit(target.creds);
    let res = await status(target.creds);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.accountState, "HARD_SUSPENDED");
    assert.equal(res.json.data.suspension.appealAvailable, false);
    await acceptSuspensionAppeal(admin.actor, target.id, submitted.json.data.appeal.id, { note: NOTE, remediation: { requested: true, instructions: INSTR } });
    res = await status(target.creds);
    assert.equal(res.status, 200, "an ACTIVE account is not an error for status");
    assert.equal(res.json.data.accountState, "ACTIVE");
    assert.equal(res.json.data.suspension, null);
    assert.deepEqual(res.json.data.appeals.map((a) => [a.status, a.decisionNote, a.remediation]), [["ACCEPTED", NOTE, { requested: true, instructions: INSTR }]]);
    assert.equal(res.text.includes(admin.id), false, "no decidedBy");
  });

  it("deleted-state accounts and wrong credentials are refused", async () => {
    const { target } = await suspended();
    assert.equal((await status({ email: target.email, password: "wrong-password-1" })).status, 401);
    await User.collection.updateOne({ _id: oid(target.id) }, { $set: { accountState: "DELETION_PENDING" } });
    const res = await status(target.creds);
    assert.deepEqual([res.status, res.json.reason], [409, "ACCOUNT_STATE_NOT_SUPPORTED"]);
  });
});

describe("rate limiting shares the LOGIN budget (same store, same auth:login:<ip> key)", () => {
  const login = (email, password) => call("POST", "/api/v1/auth/login", { body: { email, password } });

  it("logins consume the appeal endpoints' budget", async () => {
    const { target } = await suspended();
    for (let i = 0; i < 10; i += 1) assert.equal((await login(target.email, "wrong-password-1")).status, 401);
    const res = await status(target.creds);
    assert.equal(res.status, 429);
  });

  it("appeal endpoint calls consume the login budget (they cannot bypass the login limit)", async () => {
    const { target } = await suspended();
    for (let i = 0; i < 5; i += 1) assert.equal((await status({ email: target.email, password: "wrong-password-1" })).status, 401);
    for (let i = 0; i < 5; i += 1) assert.equal((await status(target.creds)).status, 200);
    assert.equal((await login(target.email, "wrong-password-1")).status, 429);
    assert.equal((await submit(target.creds)).status, 429);
  });
});

describe("Admin surface (behind active-account enforcement; role checked server-side)", () => {
  it("queue: anonymous 401, USER/EXPERT 403 (before any validation detail), Admin 200 with the documented envelope", async () => {
    const { admin, target } = await suspended();
    await submit(target.creds);
    const user = await makeUser();
    const expert = await makeUser("EXPERT");
    assert.equal((await call("GET", "/api/v1/appeals")).status, 401);
    for (const u of [user, expert]) {
      assert.equal((await call("GET", "/api/v1/appeals", { token: u.accessToken })).status, 403);
      assert.equal((await call("GET", "/api/v1/appeals?limit=0", { token: u.accessToken })).status, 403, "403 before validation detail");
    }
    const res = await call("GET", "/api/v1/appeals?status=OPEN&page=1&limit=10", { token: admin.accessToken });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json.data).sort(), ["items", "limit", "page", "total", "totalPages"]);
    assert.equal(res.json.data.total, 1);
    assert.deepEqual(Object.keys(res.json.data.items[0]).sort(), ["appealId", "name", "statement", "submittedAt", "suspension", "userId"]);
    for (const bad of ["limit=0", "limit=51", "page=0", "status=CLOSED", "foo=bar"]) {
      assert.equal((await call("GET", `/api/v1/appeals?${bad}`, { token: admin.accessToken })).status, 400, bad);
    }
  });

  it("a SUSPENDED Admin is blocked at the HTTP layer on every Admin appeal route (no suspended-Admin governance access)", async () => {
    const { target } = await suspended();
    const { appeal } = await submitSuspensionAppeal({ ...target.creds, statement: STATEMENT });
    const sa = await makeUser("ADMIN");
    await User.collection.updateOne({ _id: oid(sa.id) }, { $set: { accountState: "HARD_SUSPENDED", accountRestriction: { kind: "INDEFINITE" }, accountStateVersion: 1 } });
    const calls = [
      call("GET", "/api/v1/appeals", { token: sa.accessToken }),
      call("GET", `/api/v1/accounts/${target.id}/appeals`, { token: sa.accessToken }),
      call("POST", `/api/v1/accounts/${target.id}/appeals/${appeal.id}/accept`, { token: sa.accessToken, body: {} }),
      call("POST", `/api/v1/accounts/${target.id}/appeals/${appeal.id}/reject`, { token: sa.accessToken, body: { note: NOTE } }),
    ];
    for (const res of await Promise.all(calls)) {
      assert.equal(res.status, 403);
      assert.equal(res.json.code, "ACCOUNT_SUSPENDED");
    }
    assert.equal((await appealsOf(target.id))[0].status, "OPEN");
  });

  it("accept over HTTP restores the account, invalidates the OLD token, and the owner can log in for a fresh session", async () => {
    const { admin, target } = await suspended();
    const { json } = await submit(target.creds);
    const url = `/api/v1/accounts/${target.id}/appeals/${json.data.appeal.id}/accept`;
    assert.equal((await call("POST", url, { token: (await makeUser()).accessToken, body: {} })).status, 403);
    assert.equal((await call("POST", url, { body: {} })).status, 401);
    const res = await call("POST", url, { token: admin.accessToken, body: { note: NOTE, remediation: { requested: true, instructions: INSTR } } });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.accountState, "ACTIVE");
    assert.equal(res.json.data.appealStatus, "ACCEPTED");
    // The credential-generation bump (#207) invalidates every pre-restoration credential at the instant of commit: refresh
    // sessions AND access tokens (the signed `gen` claim is compared by authMiddleware). `/auth/me` is a 200 with
    // `user: null` for an anonymous caller (Product Invariant 5), so the old token is judged by the body and by a protected route.
    assert.equal((await raw(target.id)).authGeneration, 1);
    const me = await call("GET", "/api/v1/auth/me", { token: target.accessToken });
    assert.equal(me.json.data.user, null, "the pre-suspension access token no longer resolves to an actor");
    assert.equal((await call("GET", "/api/v1/dashboard", { token: target.accessToken })).status, 401);
    const fresh = await call("POST", "/api/v1/auth/login", { body: target.creds });
    assert.equal(fresh.status, 200);
  });

  it("reject over HTTP: note required (400), strict bodies, 404/400 for unknown/malformed ids, 409 when already decided", async () => {
    const { admin, target } = await suspended();
    const { json } = await submit(target.creds);
    const id = json.data.appeal.id;
    const url = (a, v) => `/api/v1/accounts/${target.id}/appeals/${a}/${v}`;
    const t = { token: admin.accessToken };
    assert.equal((await call("POST", url(id, "reject"), { ...t, body: {} })).status, 400);
    assert.equal((await call("POST", url(id, "reject"), { ...t, body: { note: NOTE, extra: 1 } })).status, 400);
    assert.equal((await call("POST", url(id, "accept"), { ...t, body: { extra: 1 } })).status, 400);
    assert.equal((await call("POST", url("nope", "reject"), { ...t, body: { note: NOTE } })).status, 400);
    assert.equal((await call("POST", url(String(oid(admin.id)), "reject"), { ...t, body: { note: NOTE } })).status, 404);
    const ok = await call("POST", url(id, "reject"), { ...t, body: { note: NOTE } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.accountState, "HARD_SUSPENDED");
    const again = await call("POST", url(id, "reject"), { ...t, body: { note: NOTE } });
    assert.deepEqual([again.status, again.json.reason], [409, "APPEAL_NOT_OPEN"]);
    assert.equal((await call("POST", `/api/v1/accounts/${admin.id}/appeals/${id}/reject`, { ...t, body: { note: NOTE } })).status, 403, "self target");
  });

  it("per-account appeal read: Admin only, shows the cycle with decidedBy", async () => {
    const { admin, target } = await suspended();
    const { json } = await submit(target.creds);
    await call("POST", `/api/v1/accounts/${target.id}/appeals/${json.data.appeal.id}/reject`, { token: admin.accessToken, body: { note: NOTE } });
    assert.equal((await call("GET", `/api/v1/accounts/${target.id}/appeals`, { token: target.accessToken })).status, 403);
    const res = await call("GET", `/api/v1/accounts/${target.id}/appeals`, { token: admin.accessToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.appeals[0].decidedBy, admin.id);
    assert.equal(res.json.data.appeals[0].statement, STATEMENT);
  });
});

describe("expiry persistence failure over HTTP (ADR-0015 §5)", () => {
  it("a persistence failure while resolving an ended suspension is 503 SERVICE_UNAVAILABLE, never a 200 with a stale suspended state; a retry succeeds", async () => {
    const { target } = await suspended({ expiresAt: new Date(Date.now() + 3_600_000) });
    await submit(target.creds);
    await User.collection.updateOne({ _id: oid(target.id) }, { $set: { "accountRestriction.expiresAt": new Date(Date.now() - 3_600_000) } });
    const orig = User.findOneAndUpdate;
    User.findOneAndUpdate = function (...args) {
      if (args[0]?.["accountRestriction.kind"] === "TEMPORARY" && "accountRestriction.expiresAt" in args[0]) {
        throw Object.assign(new Error("simulated database outage"), { name: "MongoNetworkError" });
      }
      return orig.apply(this, args);
    };
    const q = (() => { const o = console.error; console.error = () => {}; return () => (console.error = o); })();
    let down;
    let downSubmit;
    try {
      down = await status(target.creds);
      downSubmit = await submit(target.creds);
    } finally {
      User.findOneAndUpdate = orig;
      q();
    }
    for (const res of [down, downSubmit]) {
      assert.equal(res.status, 503);
      assert.equal(res.json.success, false);
      assert.equal(res.json.code, "SERVICE_UNAVAILABLE");
      assert.equal(res.text.includes("HARD_SUSPENDED"), false, "no stale state is reported");
    }
    assert.equal((await raw(target.id)).accountState, "HARD_SUSPENDED");
    const ok = await status(target.creds);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.accountState, "ACTIVE");
    assert.deepEqual(ok.json.data.appeals.map((a) => a.status), ["WITHDRAWN"]);
  });
});

describe("privacy over HTTP", () => {
  it("statement, decision note and remediation instructions appear ONLY on the owner's status read and the Admin appeal read", async () => {
    const { admin, target } = await suspended();
    const { json } = await submit(target.creds);
    await call("POST", `/api/v1/accounts/${target.id}/appeals/${json.data.appeal.id}/accept`, { token: admin.accessToken, body: { note: NOTE, remediation: { requested: true, instructions: INSTR } } });
    const secrets = [STATEMENT, NOTE, INSTR];
    for (const p of [`/api/v1/accounts/${target.id}`, `/api/v1/accounts/${target.id}/history`, "/api/v1/accounts?limit=50", "/api/v1/appeals"]) {
      const res = await call("GET", p, { token: admin.accessToken });
      assert.equal(res.status, 200, p);
      for (const s of secrets) assert.equal(res.text.includes(s), false, `${p} must not expose ${s.slice(0, 16)}`);
      assert.equal(res.text.includes("suspensionAppeals"), false, p);
    }
    const history = await call("GET", `/api/v1/accounts/${target.id}/history`, { token: admin.accessToken });
    const resolved = history.json.data.items.find((e) => e.action === "APPEAL_RESOLVED");
    assert.deepEqual([resolved.outcome, resolved.remediationRequested], ["ACCEPTED", true]);
    const owner = await status(target.creds);
    for (const s of secrets) assert.equal(owner.text.includes(s), true, "the owner reads their own appeal");
    assert.deepEqual(await outboxOf(target.id), []);
    assert.equal(JSON.stringify(await raw(target.id)).includes("PRIVATE-STATEMENT") , true, "stored (select:false), never serialized");
  });
});
