#!/usr/bin/env node
/**
 * Issue #297 / ADR-0017 gate: does THIS Cloudinary Free account serve private (authenticated) images only via signed URLs,
 * with signed eager derivatives, and deny everything else, WITHOUT any paid add-on?
 *
 * NOT part of the application. Zero dependencies (Node >= 20). Run it ONCE, from OUTSIDE the repository, with the credentials of the
 * exact account that production would use:
 *
 *   CLOUDINARY_CLOUD_NAME=... CLOUDINARY_API_KEY=... CLOUDINARY_API_SECRET=... node cloudinary-free-proof.mjs
 *
 * Every outcome is classified explicitly. A denial counts as PASS only for 401 / 403 / 404. A served asset (2xx) is a FAIL. Anything else
 * (5xx, 429, 408, 3xx, 400, a network error or timeout) is INCONCLUSIVE: it never counts as proof of protection. Every upload ATTEMPT is
 * recorded BEFORE it is sent and cleaned up afterwards under every delivery type, whatever the response said, so a test image can not
 * be left behind (a failed cleanup downgrades the verdict and lists the ids to delete by hand).
 *
 * Output is redacted evidence: no credentials, no signed URLs, no signatures. Exit code 0 only for a full PASS.
 * Optional: CROSSCHECK_SDK=1 (after `npm i --no-save cloudinary` next to the script) compares the URL signature with the official SDK's.
 */
import crypto from "node:crypto";
import zlib from "node:zlib";

const need = (k) => {
  const v = process.env[k];
  if (!v) {
    console.error(`Missing ${k}`);
    process.exit(2);
  }
  return v;
};
const CLOUD = need("CLOUDINARY_CLOUD_NAME");
const KEY = need("CLOUDINARY_API_KEY");
const SECRET = need("CLOUDINARY_API_SECRET");
const API = process.env.PROOF_API_BASE ?? "https://api.cloudinary.com"; // overridable ONLY so the script itself can be self-tested against the bundled mock
const RES = process.env.PROOF_DELIVERY_BASE ?? "https://res.cloudinary.com";
const TIMEOUT_MS = Number(process.env.PROOF_TIMEOUT_MS ?? 20_000);
const DELIVERY_TYPES = ["authenticated", "upload", "private"];

// ---------------------------------------------------------------- signing (Cloudinary's documented algorithms)
const sha1 = (s) => crypto.createHash("sha1").update(s).digest();
/** Upload/Admin API: sort params, "k=v" joined by "&", append the secret, SHA-1 hex. `file`, `cloud_name`, `resource_type`, `api_key` are not signed. */
function signParams(params) {
  const text = Object.keys(params)
    .filter((k) => !["file", "cloud_name", "resource_type", "api_key"].includes(k) && params[k] !== undefined && params[k] !== "")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return sha1(text + SECRET).toString("hex");
}
/** Delivery URL: `s--<first 8 chars of urlsafe-base64(SHA-1(<transformation>/<public_id>.<ext> + secret))>--` */
const urlSignature = (toSign) => sha1(toSign + SECRET).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").slice(0, 8);
function deliveryUrl({ type = "authenticated", transformation, version, publicId, ext, sign = false, signature }) {
  const tail = `${transformation ? `${transformation}/` : ""}${publicId}.${ext}`;
  const sig = signature ?? (sign ? urlSignature(tail) : null);
  return `${RES}/${CLOUD}/image/${type}/${sig ? `s--${sig}--/` : ""}${transformation ? `${transformation}/` : ""}v${version}/${publicId}.${ext}`;
}
const redact = (url) => url.replace(/s--[^/]+--/, "s--REDACTED--").replace(CLOUD, "<cloud>");

// ---------------------------------------------------------------- a tiny valid PNG (generated, no files)
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function makePng(size) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0x7a)]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const pngWidth = (buf) => (buf.length > 24 && buf.subarray(1, 4).toString() === "PNG" ? buf.readUInt32BE(16) : null);

// ---------------------------------------------------------------- HTTP helpers (status 0 = the request itself failed)
const failure = (e) => ({ status: 0, networkError: String(e?.name ?? "Error").slice(0, 40), json: null, error: null, body: Buffer.alloc(0), contentType: null, cldError: "" });

/** Every upload attempt id is registered BEFORE the request is sent: even a timeout, a 5xx or an odd 200 cannot escape cleanup. */
const attempted = new Set();
async function postForm(path, fields, file) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  if (file) form.append("file", new Blob([file.data], { type: file.contentType }), file.name);
  try {
    const res = await fetch(`${API}/v1_1/${CLOUD}${path}`, { method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON body: handled by the caller */ }
    return { status: res.status, json, error: json?.error?.message ?? null };
  } catch (e) {
    return failure(e);
  }
}
async function upload(extra, file) {
  const params = { timestamp: Math.floor(Date.now() / 1000), ...extra };
  if (params.public_id) attempted.add(params.public_id);
  const res = await postForm("/image/upload", { ...params, api_key: KEY, signature: signParams(params) }, file);
  if (res.json?.public_id) attempted.add(res.json.public_id);
  return res;
}
/** Re-send an already SIGNED authorization with one parameter changed/added after signing (what a malicious browser would do). */
async function uploadTampered(signedParams, tamper, file) {
  const id = tamper.public_id ?? signedParams.public_id;
  if (id) attempted.add(id);
  const res = await postForm("/image/upload", { ...signedParams, ...tamper, api_key: KEY, signature: signParams(signedParams) }, file);
  if (res.json?.public_id) attempted.add(res.json.public_id);
  return res;
}
async function probe(url, { retries = 0 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let out;
    try {
      const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = Buffer.from(await res.arrayBuffer());
      out = { status: res.status, contentType: res.headers.get("content-type"), cldError: (res.headers.get("x-cld-error") ?? "").slice(0, 120), location: res.headers.get("location") ? "present" : null, body };
    } catch (e) {
      out = failure(e);
    }
    if (out.status === 200 || attempt >= retries) return out;
    await new Promise((r) => setTimeout(r, 1500)); // CDN propagation right after upload; only used for the "must succeed" probes
  }
}
async function adminGet(path) {
  try {
    const res = await fetch(`${API}/v1_1/${CLOUD}${path}`, { headers: { Authorization: `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString("base64")}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: res.status, json: await res.json().catch(() => null) };
  } catch (e) {
    return failure(e);
  }
}
/** Delete one id under ONE delivery type. `ok` = deleted, `not found` = absent under that type, anything else = could not be established. */
async function destroyOne(publicId, type) {
  const params = { public_id: publicId, type, invalidate: "true", timestamp: Math.floor(Date.now() / 1000) };
  const res = await postForm("/image/destroy", { ...params, api_key: KEY, signature: signParams(params) });
  return res.json?.result ?? (res.status === 0 ? `network:${res.networkError}` : `http ${res.status}`);
}

// ---------------------------------------------------------------- classification (the heart of the review fixes)
/** A request for something that must be PROTECTED: only 401/403/404 prove it was not served. 2xx = served = FAIL. Everything else proves nothing. */
const DENIED = new Set([401, 403, 404]);
function classifyDenial(r) {
  if (DENIED.has(r.status)) return "PASS";
  if (r.status >= 200 && r.status < 300) return "FAIL";
  return "INCONCLUSIVE"; // 5xx, 429, 408, 3xx, 400, network error/timeout: no evidence either way
}
/** A tampered upload proves signature enforcement only when Cloudinary reaches signature validation and rejects the invalid signature. */
function classifyTamper(r) {
  if ((r.status === 401 || r.status === 403) && /signature/i.test(r.error ?? "")) return "PASS";
  if (r.status >= 200 && r.status < 300) return "FAIL";
  return "INCONCLUSIVE";
}
/** Other forbidden uploads (for example SVG) may be rejected by format validation. */
const REFUSED = new Set([400, 401, 403]);
function classifyRefusal(r) {
  if (REFUSED.has(r.status)) return "PASS";
  if (r.status >= 200 && r.status < 300) return "FAIL";
  return "INCONCLUSIVE";
}
/** Order-insensitive comparison of the components of ONE transformation ("w_32,c_limit" equals "c_limit,w_32"): Cloudinary reports them normalized. */
const normalizeTransformation = (t) => String(t ?? "").split(",").map((c) => c.trim()).filter(Boolean).sort().join(",");
const transient = (r) => r.status === 0 || r.status === 429 || r.status === 408 || r.status >= 500;

// ---------------------------------------------------------------- evidence
const evidence = [];
const record = (id, condition, result, detail, { informational = false } = {}) => {
  evidence.push({ id, condition, result, informational, detail });
};
const asResult = (pass) => (pass === null ? "INCONCLUSIVE" : pass ? "PASS" : "FAIL");

const publicId = `aquaveda-proof-297-${crypto.randomUUID()}`;
const ERROR_HINT = /plan|upgrade|not enabled|feature|premium|enterprise|add-?on/i;

async function run() {
  // C0: which plan is this? (evidence for "Free", and the credit baseline)
  const usage = await adminGet("/usage");
  const plan = usage.json?.plan ?? null;
  record("C0", "account is on the Free plan", usage.status === 200 ? asResult(/free/i.test(String(plan))) : "INCONCLUSIVE",
    usage.status === 200 ? { plan, credits: usage.json?.credits ?? null, transformations: usage.json?.transformations ?? null } : { httpStatus: usage.status, networkError: usage.networkError ?? null });

  // C1: authenticated upload accepted, eager derivative generated synchronously
  const ORIGINAL = makePng(64);
  const file = { data: ORIGINAL, name: "proof.png", contentType: "image/png" };
  const eager = "c_limit,w_32";
  const signedUpload = { timestamp: Math.floor(Date.now() / 1000), allowed_formats: "png,jpg,webp", eager, public_id: publicId, type: "authenticated", overwrite: false };
  const up = await upload(signedUpload, file);
  let c1;
  if (up.status === 200 && up.json?.type === "authenticated") c1 = "PASS";
  else if (up.status === 200) c1 = "FAIL"; // accepted, but NOT stored as authenticated: it may be public. Cleanup below removes it.
  else if (transient(up) || (up.status === 401 && /signature/i.test(up.error ?? ""))) c1 = "INCONCLUSIVE"; // outage, or OUR signing was refused (see the SHA-256 note)
  else c1 = "FAIL";
  record("C1", "signed upload with type=authenticated and an eager derivative is accepted", c1,
    { httpStatus: up.status, type: up.json?.type ?? null, format: up.json?.format ?? null, eagerCount: up.json?.eager?.length ?? 0, error: up.error, networkError: up.networkError ?? null });
  if (c1 !== "PASS") return; // nothing below is meaningful; cleanup still runs (finally)

  // C1b: EAGER GENERATION is proven ONLY by the provider's own report in the UPLOAD response, read before any delivery request exists. A signed
  // request for the transformed URL (C2b) cannot prove it: that request could make Cloudinary generate the derivative on demand.
  const reported = Array.isArray(up.json?.eager) ? up.json.eager : [];
  const entry = reported.find((e) => normalizeTransformation(e?.transformation) === normalizeTransformation(eager));
  const generated = Boolean(entry) && entry.width === 32 && Number(entry.bytes) > 0 && !entry.error;
  record("C1b", "the UPLOAD response reports the requested eager derivative as GENERATED (transformation, width 32, bytes > 0): proves eager generation, which a later delivery request alone cannot", generated ? "PASS" : "FAIL",
    { requested: eager, reported: reported.map((e) => ({ transformation: e?.transformation ?? null, width: e?.width ?? null, height: e?.height ?? null, bytes: typeof e?.bytes === "number" ? e.bytes : null, error: e?.error ? String(e.error).slice(0, 80) : null })) });

  const version = up.json.version;
  const ext = up.json.format ?? "png";
  // Deliver the derivative under EXACTLY the transformation string the provider reported, so C2b tests the eager derivative and not a differently-spelled on-demand one.
  const derivedTransformation = entry?.transformation ?? eager;
  const orig = (o = {}) => deliveryUrl({ version, publicId, ext, ...o });
  const derived = (o = {}) => deliveryUrl({ version, publicId, ext, transformation: derivedTransformation, ...o });

  // C2: SIGNED access works (probed FIRST, so the asset provably exists before any denial is trusted)
  const mustServe = (r, width) => {
    if (r.status === 200) return /^image\//.test(r.contentType ?? "") && pngWidth(r.body) === width ? "PASS" : "FAIL";
    return transient(r) ? "INCONCLUSIVE" : "FAIL"; // 401/403/404 for a SIGNED request: refused (or our signing is wrong: run the SDK cross-check)
  };
  const sOrig = await probe(orig({ sign: true }), { retries: 3 });
  record("C2a", "signed ORIGINAL is served as an image", mustServe(sOrig, 64),
    { url: redact(orig({ sign: true })), status: sOrig.status, contentType: sOrig.contentType, width: pngWidth(sOrig.body), cldError: sOrig.cldError, networkError: sOrig.networkError ?? null });
  const sDer = await probe(derived({ sign: true }), { retries: 3 });
  record("C2b", "signed EAGER DERIVATIVE is served and is the transformed image (width 32)", mustServe(sDer, 32),
    { url: redact(derived({ sign: true })), status: sDer.status, contentType: sDer.contentType, width: pngWidth(sDer.body), cldError: sDer.cldError, networkError: sDer.networkError ?? null });
  if (evidence.some((e) => ["C2a", "C2b"].includes(e.id) && e.result !== "PASS")) {
    record("C3", "denial checks skipped: the asset was not proven to exist, so a denial would prove nothing", "INCONCLUSIVE", {});
  } else {
    // C3: everything else is DENIED (only 401/403/404; 2xx fails; anything else proves nothing)
    const denials = [
      ["C3a", "UNSIGNED original is not served", orig()],
      ["C3b", "UNSIGNED derived is not served", derived()],
      ["C3c", "ORIGINAL with a WRONG signature is not served", orig({ signature: "AAAAAAAA" })],
      ["C3d", "DERIVED with a WRONG signature is not served", derived({ signature: "AAAAAAAA" })],
      ["C3e", "derived signature does NOT unlock the original (signature is bound to the path)", orig({ signature: urlSignature(`${derivedTransformation}/${publicId}.${ext}`) })],
      ["C3f", "the same asset is NOT reachable as a public `upload` URL", deliveryUrl({ type: "upload", version, publicId, ext })],
      ["C3g", "the same asset is NOT reachable as a `private` URL", deliveryUrl({ type: "private", version, publicId, ext })],
      ["C3h", "an UNSIGNED on-the-fly transformation is not served", deliveryUrl({ version, publicId, ext, transformation: "c_limit,w_16" })],
    ];
    for (const [id, condition, url] of denials) {
      const r = await probe(url);
      record(id, condition, classifyDenial(r), { url: redact(url), status: r.status, location: r.location ?? null, cldError: r.cldError, networkError: r.networkError ?? null });
    }
    const onTheFly = await probe(deliveryUrl({ version, publicId, ext, transformation: "c_limit,w_16", sign: true }));
    record("I1", "INFO: a validly SIGNED on-the-fly transformation (not eager) is " + (onTheFly.status === 200 ? "SERVED (credits are spent per new derivative)" : `not served (status ${onTheFly.status})`),
      "INFO", { status: onTheFly.status, note: "Informational. Settles ADR-0017's statement about on-the-fly transformations of authenticated assets." }, { informational: true });
  }

  // C4: the browser cannot widen a signed upload authorization
  const tampers = [
    ["C4a", "changing `type` after signing is refused", { type: "upload" }],
    ["C4b", "changing `public_id` after signing is refused", { public_id: `${publicId}-other` }],
    ["C4c", "adding an UNSIGNED parameter after signing is refused", { overwrite: "true" }],
  ];
  for (const [id, condition, tamper] of tampers) {
    const r = await uploadTampered(signedUpload, tamper, file);
    record(id, condition, classifyTamper(r), { httpStatus: r.status, error: r.error, networkError: r.networkError ?? null });
  }

  // C5: the signed `allowed_formats` is enforced by Cloudinary
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
  const svgUp = await upload({ allowed_formats: "png,jpg,webp", public_id: `${publicId}-svg`, type: "authenticated" }, { data: svg, name: "x.svg", contentType: "image/svg+xml" });
  record("C5", "an SVG is refused when allowed_formats=png,jpg,webp", classifyRefusal(svgUp), { httpStatus: svgUp.status, error: svgUp.error, networkError: svgUp.networkError ?? null });

  // C6: nothing in the run needed a paid add-on. Only calls that are SUPPOSED to succeed can reveal a missing entitlement.
  const gating = evidence.filter((e) => ["C0", "C1", "C1b", "C2a", "C2b"].includes(e.id));
  const hints = evidence
    .filter((e) => ["C0", "C1", "C1b", "C2a", "C2b"].includes(e.id))
    .flatMap((e) => [e.detail?.error, e.detail?.cldError])
    .filter((m) => typeof m === "string" && ERROR_HINT.test(m));
  const c6 = hints.length > 0 || gating.some((e) => e.result === "FAIL") ? "FAIL" : gating.every((e) => e.result === "PASS") ? "PASS" : "INCONCLUSIVE";
  record("C6", "no paid add-on / plan upgrade was required (all gating calls succeeded on this plan, no plan-related error text)", c6, { planErrorHints: hints });

  if (process.env.CROSSCHECK_SDK) {
    try {
      const { v2 } = await import("cloudinary");
      v2.config({ cloud_name: CLOUD, api_key: KEY, api_secret: SECRET });
      const sdk = v2.url(publicId, { type: "authenticated", sign_url: true, secure: true, version, format: ext, transformation: [{ width: 32, crop: "limit" }] });
      record("X1", "INFO: this script's signed derived URL equals the official SDK's", "INFO", { equal: sdk === derived({ sign: true }) }, { informational: true });
    } catch (e) {
      record("X1", "INFO: SDK cross-check could not run", "INFO", { error: String(e?.message ?? e).slice(0, 120) }, { informational: true });
    }
  }
}

let cleanupFailed = [];
try {
  await run();
} catch (e) {
  record("ABORT", "run aborted by an unexpected error", "INCONCLUSIVE", { error: String(e?.message ?? e).slice(0, 200) });
} finally {
  // Guaranteed cleanup: EVERY id an upload was attempted for, under EVERY delivery type, regardless of what the response claimed.
  const cleanup = {};
  for (const id of attempted) {
    const results = {};
    for (const type of DELIVERY_TYPES) results[type] = await destroyOne(id, type).catch((e) => `error:${String(e?.name ?? "Error").slice(0, 30)}`);
    const values = Object.values(results);
    const outcome = values.some((v) => v === "ok") ? "deleted" : values.every((v) => v === "not found") ? "absent" : "UNVERIFIED";
    cleanup[id] = { outcome, results };
    if (outcome === "UNVERIFIED") cleanupFailed.push(id);
  }
  evidence.push({ id: "CLEANUP", condition: "every uploaded test asset was deleted", result: cleanupFailed.length ? "FAIL" : "INFO", informational: true, detail: { attempted: [...attempted], cleanup, manualCleanupRequired: cleanupFailed } });
}

const gating = evidence.filter((e) => !e.informational);
let verdict = gating.some((e) => e.result === "FAIL") ? "FAIL" : gating.some((e) => e.result === "INCONCLUSIVE") ? "INCONCLUSIVE" : "PASS";
// A test asset that could not be proven deleted may still be reachable: the run can never be a clean PASS.
if (cleanupFailed.length && verdict === "PASS") verdict = "INCONCLUSIVE";
console.log(JSON.stringify({ issue: 297, adr: "ADR-0017", ranAt: new Date().toISOString(), node: process.version, verdict, evidence }, null, 2));
if (cleanupFailed.length) console.error(`\nMANUAL CLEANUP REQUIRED (delete these public_ids in the Cloudinary console): ${cleanupFailed.join(", ")}`);
console.error(`\nGATE VERDICT: ${verdict}${verdict === "PASS" ? " (the authenticated-delivery gate is satisfied)" : " (do NOT start the implementation; see the failing/inconclusive conditions above)"}`);
process.exit(verdict === "PASS" ? 0 : 1);
