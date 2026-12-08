import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { User } from "../src/models/User.js";
import { createIdentityRouter } from "../src/routes/identity.routes.js";
import { createRateLimiter, createInMemoryStore } from "../src/middleware/rate-limiter.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";

const ACTOR_ID = "507f1f77bcf86cd799439011";
let userSequence = 0;

function build({ maxRequests = 100 } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    const role = req.get("x-test-role");
    req.actorContext = role ? { id: ACTOR_ID, role } : null;
    next();
  });
  app.use("/api/v1/identity", createIdentityRouter({
    limiter: createRateLimiter({ windowMs: 60_000, maxRequests, store: createInMemoryStore(), keyPrefix: "test-identity:" }),
  }));
  return app;
}

async function serve(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function get(base, path, role = "EXPERT") {
  const headers = role ? { "x-test-role": role } : {};
  const response = await fetch(`${base}${path}`, { headers });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function makeUser(name, role = "USER", extra = {}) {
  userSequence += 1;
  return User.create({
    name,
    email: `${name.toLowerCase().replace(/[^a-z0-9]/g, "")}-${userSequence}@example.test`,
    passwordHash: "never-return-this",
    role,
    bio: "private bio",
    ...extra,
  });
}

describe("GET /api/v1/identity/users", () => {
  let ctx;
  before(setupTestDb);
  after(teardownTestDb);
  beforeEach(async () => {
    await clearCollections();
    ctx = await serve(build());
  });
  afterEach(async () => {
    if (ctx?.server) await new Promise((resolve) => ctx.server.close(resolve));
  });

  it("requires an authenticated EXPERT before validating query details", async () => {
    const anonymous = await get(ctx.base, "/api/v1/identity/users", null);
    assert.equal(anonymous.status, 401);
    const user = await get(ctx.base, "/api/v1/identity/users?q=a", "USER");
    assert.equal(user.status, 403);
    assert.equal(user.body.code, "FORBIDDEN");
  });

  it("does not charge anonymous or non-EXPERT requests against the EXPERT IP quota", async () => {
    const limited = await serve(build({ maxRequests: 1 }));
    try {
      const anonymous = await get(limited.base, "/api/v1/identity/users?q=valid", null);
      assert.equal(anonymous.status, 401);
      const nonExpert = await get(limited.base, "/api/v1/identity/users?q=valid", "USER");
      assert.equal(nonExpert.status, 403);
      const expert = await get(limited.base, "/api/v1/identity/users?q=valid", "EXPERT");
      assert.equal(expert.status, 200);
      assert.equal(expert.headers.get("x-ratelimit-remaining"), "0");
    } finally {
      await new Promise((resolve) => limited.server.close(resolve));
    }
  });

  it("validates normalized query, bounds, pagination and rejects unknown parameters", async () => {
    for (const path of [
      "/api/v1/identity/users",
      "/api/v1/identity/users?q=a",
      `/api/v1/identity/users?q=${"x".repeat(81)}`,
      "/api/v1/identity/users?q=valid&page=0",
      "/api/v1/identity/users?q=valid&limit=21",
      "/api/v1/identity/users?q=valid&unexpected=1",
    ]) {
      const response = await get(ctx.base, path);
      assert.equal(response.status, 400, path);
      assert.equal(response.body.code, "VALIDATION_FAILED");
    }
  });

  it("returns only the allowlisted identity fields, with case-insensitive prefix matching", async () => {
    await makeUser("Asha Kumar", "USER");
    await makeUser("ASHA Kumari", "ADMIN");
    await makeUser("Basha Kumar", "EXPERT");

    const response = await get(ctx.base, "/api/v1/identity/users?q=%20asHa%20");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(response.body.data.items.map((item) => item.name), ["Asha Kumar", "ASHA Kumari"]);
    for (const item of response.body.data.items) {
      assert.deepEqual(Object.keys(item).sort(), ["id", "name", "role"]);
      assert.match(item.id, /^[a-f0-9]{24}$/i);
      assert.ok(["USER", "ADMIN"].includes(item.role));
    }
    assert.doesNotMatch(JSON.stringify(response.body), /email|passwordHash|private bio|accountState|expertApplication/i);
  });

  it("keeps existing Users discoverable across account states without exposing restriction metadata", async () => {
    await makeUser("Suspended Recipient", "USER", {
      accountState: "HARD_SUSPENDED",
      accountStateChangedAt: new Date(),
      accountRestriction: { kind: "INDEFINITE" },
    });
    const response = await get(ctx.base, "/api/v1/identity/users?q=Suspended");
    assert.equal(response.status, 200);
    assert.equal(response.body.data.items.length, 1);
    assert.equal(response.body.data.items[0].name, "Suspended Recipient");
    assert.deepEqual(Object.keys(response.body.data.items[0]).sort(), ["id", "name", "role"]);
  });

  it("orders duplicate names by stable id and paginates within the bounded result set", async () => {
    const created = [];
    for (let i = 0; i < 3; i += 1) created.push(await makeUser("Same Name", i === 0 ? "USER" : "EXPERT"));
    const response = await get(ctx.base, "/api/v1/identity/users?q=Same&page=2&limit=2");
    assert.equal(response.status, 200);
    assert.equal(response.body.data.total, 3);
    assert.equal(response.body.data.totalPages, 2);
    assert.equal(response.body.data.items.length, 1);
    const all = await get(ctx.base, "/api/v1/identity/users?q=Same&page=1&limit=2");
    const ids = [...all.body.data.items, ...response.body.data.items].map((item) => item.id);
    assert.deepEqual(ids, [...ids].sort());
  });

  it("rate limits by IP and returns Retry-After", async () => {
    await makeUser("Rate Limit");
    const limited = await serve(build({ maxRequests: 2 }));
    try {
      assert.equal((await get(limited.base, "/api/v1/identity/users?q=Rate")).status, 200);
      assert.equal((await get(limited.base, "/api/v1/identity/users?q=Rate")).status, 200);
      const response = await get(limited.base, "/api/v1/identity/users?q=Rate");
      assert.equal(response.status, 429);
      assert.ok(response.headers.get("retry-after"));
    } finally {
      await new Promise((resolve) => limited.server.close(resolve));
    }
  });
  it("uses the compound collation index for prefix filtering and stable ordering", async () => {
    await User.init();
    const fixtures = Array.from({ length: 1000 }, (_, index) => {
      const name = index < 12
        ? `Lookup Prefix ${String(index).padStart(3, "0")}`
        : `Unrelated User ${String(index).padStart(4, "0")}`;
      return {
        name,
        email: `explain-user-${index}@example.test`,
        passwordHash: "not-returned",
        role: index % 3 === 0 ? "EXPERT" : "USER",
      };
    });
    await User.insertMany(fixtures);
    const explain = await User.find({ name: { $gte: "Lookup Prefix", $lt: "Lookup Prefix\\uffff" } })
      .select("_id name role")
      .collation({ locale: "en", strength: 2 })
      .sort({ name: 1, _id: 1 })
      .limit(10)
      .explain("executionStats");

    const stages = [];
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.stage) stages.push({ stage: node.stage, indexName: node.indexName });
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(explain.queryPlanner.winningPlan);
    assert.ok(stages.some((stage) => stage.stage === "IXSCAN" && stage.indexName === "expert_user_lookup_name"),
      JSON.stringify(explain.queryPlanner.winningPlan));
    assert.ok(!stages.some((stage) => stage.stage === "SORT"), JSON.stringify(explain.queryPlanner.winningPlan));
    console.log("[#304 explain]", JSON.stringify({
      winningPlan: explain.queryPlanner.winningPlan,
      nReturned: explain.executionStats.nReturned,
      totalKeysExamined: explain.executionStats.totalKeysExamined,
      totalDocsExamined: explain.executionStats.totalDocsExamined,
    }));
  });

});
