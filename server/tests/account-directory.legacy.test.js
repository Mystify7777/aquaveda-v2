import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { createApp } from "../src/app.js";
import { User } from "../src/models/User.js";
import { toAdminDirectoryEntry } from "../src/services/account-directory.dto.js";
import { setupTestDb, teardownTestDb, clearCollections } from "./helpers/testDb.js";
import { ORIGIN, makeClient, makeUser, oid } from "./helpers/appeal-fixtures.js";

/**
 * #294: a legacy persisted user (created before #173) can lack a STORED `accountState`. The directory reads with `.lean()`
 * (no schema defaults), so the DTO used to drop the key entirely: a response that violated its own contract and crashed the
 * Admin UI. The contract is now: an absent role/state is an explicit `null`, never a missing key, never a defaulted value.
 */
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
beforeEach(clearCollections);

const legacy = async () => {
  const u = await makeUser();
  await User.collection.updateOne({ _id: oid(u.id) }, { $unset: { accountState: "", accountStateVersion: "" } });
  return u;
};
const KEYS = ["accountState", "accountStateChangedAt", "deletionPending", "deletionRequestedAt", "email", "id", "name", "registeredAt", "restriction", "role"];

describe("directory contract for records without a stored state", () => {
  it("the stored document really lacks the field (the premise of the bug)", async () => {
    const u = await legacy();
    assert.equal("accountState" in (await User.collection.findOne({ _id: oid(u.id) })), false);
  });

  it("DTO: always the full, explicit key set; absent role/state are null, never undefined and never defaulted", () => {
    const base = { _id: oid("0123456789abcdef01234567"), name: "N", email: "e@example.test", createdAt: new Date("2026-01-01T00:00:00Z") };
    const entry = toAdminDirectoryEntry(base);
    assert.deepEqual(Object.keys(entry).sort(), KEYS);
    assert.equal(entry.accountState, null);
    assert.equal(entry.role, null);
    assert.equal(toAdminDirectoryEntry({ ...base, role: "USER", accountState: "MUTED" }).accountState, "MUTED");
  });

  it("list and detail over HTTP: the key is PRESENT with an explicit null (a missing key is a contract violation)", async () => {
    const admin = await makeUser("ADMIN");
    const u = await legacy();
    const list = await call("GET", "/api/v1/accounts?limit=50", { token: admin.accessToken });
    const entry = list.json.data.items.find((i) => i.id === u.id);
    assert.deepEqual(Object.keys(entry).sort(), KEYS);
    assert.equal(entry.accountState, null);
    assert.equal(entry.role, "USER", "a stored role is passed through untouched");
    const one = await call("GET", `/api/v1/accounts/${u.id}`, { token: admin.accessToken });
    assert.equal(one.json.data.accountState, null);
    assert.equal(one.text.includes('"accountState":null'), true);
  });

  it("normal records are unchanged", async () => {
    const admin = await makeUser("ADMIN");
    const u = await makeUser();
    const list = await call("GET", "/api/v1/accounts?limit=50", { token: admin.accessToken });
    assert.equal(list.json.data.items.find((i) => i.id === u.id).accountState, "ACTIVE");
  });
});
