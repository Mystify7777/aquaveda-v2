import http from "node:http";
import mongoose from "mongoose";
import { ACCESS_TOKEN_COOKIE_NAME } from "../../src/middleware/auth.js";
import { User } from "../../src/models/User.js";
import { GovernanceEvent } from "../../src/models/GovernanceEvent.js";
import { register } from "../../src/services/auth.service.js";
import { suspendAccount } from "../../src/services/account-governance.service.js";

/** Shared fixtures for the #176 appeal tests (real MongoDB, real services). */
export const HOUR = 3_600_000;
export const PASSWORD = "correcthorsebatterystaple";
export const ORIGIN = "http://allowed.example.com";
export const oid = (id) => new mongoose.Types.ObjectId(String(id));
export const future = (h = 2) => new Date(Date.now() + h * HOUR);
export const past = (h = 1) => new Date(Date.now() - h * HOUR);
let n = 0;

export async function makeUser(role = "USER") {
  const email = `app-${Date.now()}-${n++}@example.test`;
  const { accessToken } = await register({ name: `Appeal User ${n}`, email, password: PASSWORD });
  const user = await User.findOne({ email });
  if (role !== "USER") await User.updateOne({ _id: user._id }, { $set: { role } });
  return { id: String(user._id), actor: { id: user._id, role }, accessToken, email, password: PASSWORD, creds: { email, password: PASSWORD } };
}

/** An ADMIN, and a USER suspended by that admin (INDEFINITE unless `expiresAt` is given). */
export async function suspended({ expiresAt, reason = "PRIVATE-SUSPEND-REASON" } = {}) {
  const admin = await makeUser("ADMIN");
  const target = await makeUser();
  await suspendAccount(
    admin.actor,
    target.id,
    expiresAt ? { kind: "TEMPORARY", expiresAt, reason, safeReason: "Policy" } : { kind: "INDEFINITE", reason, safeReason: "Policy" },
  );
  return { admin, target };
}

export const raw = (id) => User.collection.findOne({ _id: oid(id) });
export const appealsOf = async (id) => (await raw(id))?.suspensionAppeals ?? [];
export const outboxOf = async (id) => (await raw(id))?.governanceOutbox ?? [];
export const eventsFor = (id, filter = {}) => GovernanceEvent.find({ target: oid(id), ...filter }).sort({ _id: 1 }).lean();

/** Make the next `times` event inserts fail like a database outage. */
export function failInserts(times = Infinity) {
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
export function quiet() {
  const calls = [];
  const orig = console.error;
  console.error = (...a) => calls.push(a);
  return { calls, restore: () => (console.error = orig) };
}

/** Minimal HTTP client against a listening test server. */
export function makeClient(getBaseUrl) {
  return function call(method, path, { body, token, cookies, headers } = {}) {
    return new Promise((resolve, reject) => {
      const h = { Origin: ORIGIN, ...(headers ?? {}) };
      const cookie = cookies ?? (token ? `${ACCESS_TOKEN_COOKIE_NAME}=${token}` : undefined);
      if (cookie) h.Cookie = cookie;
      let payload;
      if (body !== undefined) {
        payload = JSON.stringify(body);
        h["Content-Type"] = "application/json";
        h["Content-Length"] = Buffer.byteLength(payload);
      }
      const req = http.request(`${getBaseUrl()}${path}`, { method, headers: h }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
          resolve({ status: res.statusCode, text, json });
        });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  };
}
