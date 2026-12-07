import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import jsonwebtoken from "jsonwebtoken";

import { createApp } from "../src/app.js";
import { User } from "../src/models/User.js";
import { login, refresh, register } from "../src/services/auth.service.js";
import { verifyAccessToken } from "../src/services/auth-tokens.js";
import {
  acceptSuspensionAppeal, expireSuspensionIfDue, liftSuspension,
} from "../src/services/account-governance.service.js";
import { submitSuspensionAppeal } from "../src/services/suspension-appeal.service.js";
import { defaultStore } from "../src/middleware/rate-limiter.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { ORIGIN, PASSWORD, future, makeClient, makeUser, oid, past, suspended } from "./helpers/appeal-fixtures.js";

/**
 * Access-token credential generation (#207 mechanism, exercised end to end for #176). An access token is honored only if the
 * signed `gen` claim equals the user's CURRENT `authGeneration`; absent means 0. Everything below asserts the AUTHORITATIVE
 * outcome (the actor resolved by authMiddleware and a protected route), not a status code alone: `/auth/me` is deliberately a
 * 200 with `user: null` for an anonymous caller (Product Invariant 5).
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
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

const forge = (claims) => jsonwebtoken.sign(claims, process.env.JWT_ACCESS_SECRET, { algorithm: "HS256", expiresIn: "5m" });
const setGeneration = (id, gen) => User.collection.updateOne({ _id: oid(id) }, gen === undefined ? { $unset: { authGeneration: "" } } : { $set: { authGeneration: gen } });
/** The actor authMiddleware resolved for this token (null = rejected) and whether a protected route accepts it. */
async function probe(token) {
  const me = await call("GET", "/api/v1/auth/me", { token });
  const protectedRoute = await call("GET", "/api/v1/dashboard", { token });
  return { actor: me.json.data.user, protectedStatus: protectedRoute.status };
}
const accepted = (p, id) => p.actor && String(p.actor.id) === String(id) && p.protectedStatus === 200;
const rejected = (p) => p.actor === null && p.protectedStatus === 401;

describe("generation claim validation in authMiddleware", () => {
  it("a token whose generation MATCHES the user's current generation is honored (generation 0 and non-zero)", async () => {
    const u = await makeUser();
    assert.ok(accepted(await probe(u.accessToken), u.id), "generation 0, claim absent");
    await setGeneration(u.id, 2);
    assert.ok(accepted(await probe(forge({ sub: u.id, gen: 2 })), u.id));
  });

  it("an OLDER generation is rejected", async () => {
    const u = await makeUser();
    await setGeneration(u.id, 2);
    for (const gen of [1, 0]) assert.ok(rejected(await probe(forge({ sub: u.id, gen }))), `gen ${gen}`);
  });

  it("a FUTURE or otherwise mismatched generation is rejected", async () => {
    const u = await makeUser();
    await setGeneration(u.id, 2);
    for (const gen of [3, 99]) assert.ok(rejected(await probe(forge({ sub: u.id, gen }))), `gen ${gen}`);
    await setGeneration(u.id, undefined); // user at generation 0: a token claiming a higher one is still rejected
    assert.ok(rejected(await probe(forge({ sub: u.id, gen: 1 }))));
  });

  it("MISSING claim policy: absent means generation 0, so it is honored ONLY while the user's generation is 0 and rejected afterwards", async () => {
    const u = await makeUser();
    const legacy = forge({ sub: u.id }); // exactly the shape of every pre-#207 token
    assert.ok(accepted(await probe(legacy), u.id), "generation 0 account: a claim-less token is a generation-0 token");
    await setGeneration(u.id, 1);
    assert.ok(rejected(await probe(legacy)), "once the generation was ever bumped, claim-less tokens are dead");
  });

  it("MALFORMED claims can never bypass validation (string, negative, fractional, null, boolean, object, array)", async () => {
    const u = await makeUser();
    for (const gen of ["0", "1", "", -1, 1.5, null, true, {}, [], NaN]) {
      const token = forge({ sub: u.id, gen });
      assert.throws(() => verifyAccessToken(token), `verify must refuse gen=${JSON.stringify(gen)}`);
      assert.ok(rejected(await probe(token)), `gen=${JSON.stringify(gen)}`);
    }
    await setGeneration(u.id, 1);
    for (const gen of ["1", true, [1]]) assert.ok(rejected(await probe(forge({ sub: u.id, gen }))), `gen=${JSON.stringify(gen)} vs generation 1`);
  });

  it("a tampered payload (generation raised/lowered without the secret) fails the signature", async () => {
    const u = await makeUser();
    await setGeneration(u.id, 1);
    const [h, , sig] = forge({ sub: u.id, gen: 1 }).split(".");
    const body = Buffer.from(JSON.stringify({ sub: u.id, gen: 0, exp: Math.floor(Date.now() / 1000) + 300 })).toString("base64url");
    assert.ok(rejected(await probe(`${h}.${body}.${sig}`)));
  });
});

describe("a token issued before a suspension is dead after EVERY restoration path; a fresh login works", () => {
  const paths = {
    "accepted appeal": async ({ admin, target, appealId }) => acceptSuspensionAppeal(admin.actor, target.id, appealId, {}),
    "Admin lift": async ({ admin, target }) => liftSuspension(admin.actor, target.id, {}),
    "expiry": async ({ target }) => {
      await User.collection.updateOne({ _id: oid(target.id) }, { $set: { "accountRestriction.expiresAt": past(1) } });
      return expireSuspensionIfDue(target.id);
    },
  };
  for (const [name, restore] of Object.entries(paths)) {
    it(name, async () => {
      const temporary = name === "expiry";
      const { admin, target } = await suspended(temporary ? { expiresAt: future(1) } : {});
      const { appeal } = await submitSuspensionAppeal({ ...target.creds, statement: "please" });
      const oldToken = target.accessToken; // issued by register() before the suspension
      await restore({ admin, target, appealId: appeal.id });
      assert.equal((await User.collection.findOne({ _id: oid(target.id) })).authGeneration, 1);
      assert.ok(rejected(await probe(oldToken)), "the pre-suspension token must not come back to life");
      const fresh = await login(target.creds);
      assert.equal(verifyAccessToken(fresh.accessToken).gen, 1, "the new token carries the new generation");
      assert.ok(accepted(await probe(fresh.accessToken), target.id));
    });
  }

  it("repeated suspend/restore cycles: every earlier generation stays dead", async () => {
    const { admin, target } = await suspended();
    const tokens = [target.accessToken];
    for (let i = 0; i < 2; i += 1) {
      await liftSuspension(admin.actor, target.id, {});
      tokens.push((await login(target.creds)).accessToken);
      const { suspendAccount } = await import("../src/services/account-governance.service.js");
      await suspendAccount(admin.actor, target.id, { kind: "INDEFINITE", reason: "again" });
    }
    await liftSuspension(admin.actor, target.id, {});
    const current = (await login(target.creds)).accessToken;
    for (const t of tokens) assert.ok(rejected(await probe(t)));
    assert.ok(accepted(await probe(current), target.id));
  });
});

describe("every access-token issuer carries the user's current generation", () => {
  it("register (generation 0: claim-less), login and refresh (current generation)", async () => {
    const email = `gen-${Date.now()}@example.test`;
    const reg = await register({ name: "G", email, password: PASSWORD });
    assert.deepEqual(Object.keys(verifyAccessToken(reg.accessToken)).sort(), ["sub"], "generation 0 keeps the legacy shape");
    const user = await User.findOne({ email });
    await setGeneration(String(user._id), 2);
    const l = await login({ email, password: PASSWORD });
    assert.equal(verifyAccessToken(l.accessToken).gen, 2);
    const r = await refresh(l.refreshToken);
    assert.equal(verifyAccessToken(r.accessToken).gen, 2, "refresh issues under the session's (== current) generation");
    assert.ok(accepted(await probe(r.accessToken), String(user._id)));
  });

  it("refresh-session invalidation is unchanged: a session stamped with an older generation cannot refresh", async () => {
    const email = `gen2-${Date.now()}@example.test`;
    await register({ name: "G", email, password: PASSWORD });
    const l = await login({ email, password: PASSWORD }); // session stamped with generation 0
    const user = await User.findOne({ email });
    await setGeneration(String(user._id), 1); // a restoration happened after this session was issued
    await assert.rejects(() => refresh(l.refreshToken), (e) => e?.code === "REFRESH_FAILED");
  });
});

describe("no alternate path honors an access token without the generation check", () => {
  it("verifyAccessToken is called by authMiddleware only (outside its own module); the access cookie is read only there", async () => {
    const files = [];
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (full.endsWith(".js")) files.push(full);
      }
    };
    await walk(path.join(HERE, "..", "src"));
    const callers = [];
    const cookieReaders = [];
    for (const f of files) {
      const src = await readFile(f, "utf8");
      const rel = path.relative(path.join(HERE, ".."), f).split(path.sep).join("/");
      if (rel !== "src/services/auth-tokens.js" && /verifyAccessToken\(/.test(src)) callers.push(rel);
      if (/req\.cookies\??\.\[ACCESS_TOKEN_COOKIE_NAME\]/.test(src)) cookieReaders.push(rel);
    }
    assert.deepEqual(callers, ["src/middleware/auth.js"]);
    assert.deepEqual(cookieReaders, ["src/middleware/auth.js"]);
    const mw = await readFile(path.join(HERE, "..", "src", "middleware", "auth.js"), "utf8");
    assert.match(mw, /\(decoded\.gen \?\? 0\) !== \(user\.authGeneration \?\? 0\)/, "the strict comparison is still in place");
  });

  it("the suspended-appellant routes never consult an access cookie or actor context", async () => {
    const src = await readFile(path.join(HERE, "..", "src", "routes", "suspension-appeal.routes.js"), "utf8");
    assert.equal(/req\.cookies|actorContext|authMiddleware/.test(src.replace(/\/\*[\s\S]*?\*\//g, "")), false);
  });
});
