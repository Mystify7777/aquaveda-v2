# Knowledge inline images: Cloudinary delivery proof (the #297 / ADR-0017 gate)

**Status: the gate has NOT been passed.** ADR-0017 forbids any upload or rendering implementation until the owner's actual Cloudinary **Free**
account proves the five conditions below. This page is the reproducible procedure and the tool for it. Nothing here is wired into the
application, adds a dependency or touches production code.

## What must be proven (from issue #297)

| # | Condition | Checks in the script |
| --- | --- | --- |
| 1 | The Free account accepts signed uploads with `type=authenticated` | `C1` (and `C0` records the plan) |
| 2 | Signed **eager derivatives** can be generated and delivered | `C1` (eager set), `C2b` (served, and really the transformed image) |
| 3 | An anonymous request is denied for the original **and** every derived URL | `C3a` to `C3h` (unsigned, wrong signature, signature bound to the wrong path, `upload` and `private` type, unsigned on-the-fly) |
| 4 | A correctly signed request succeeds | `C2a`, `C2b` |
| 5 | None of this needs a paid add-on | `C0`, `C6` (gating calls succeeded on this plan; no plan-related error text) |

It also proves the upload authorization cannot be widened by the browser (`C4a` to `C4c`: changing `type`, changing `public_id` or adding an
unsigned parameter after signing is refused) and that the signed `allowed_formats` is enforced (`C5`: an SVG is refused).
`I1` is informational: it reports whether a validly **signed on-the-fly** transformation is served, which settles the ADR-0017 statement that
authenticated assets "cannot use on-the-fly transformations".

## How to run (once, by the account owner)

1. Use the **exact account** production would use (Free plan). Create no extra add-ons.
2. Save the script below as `cloudinary-free-proof.mjs` **outside the repository** (Node 20 or newer; it has no dependencies).
3. Run it with the account credentials in the environment (never commit them, never paste them into the issue):

```
CLOUDINARY_CLOUD_NAME=... CLOUDINARY_API_KEY=... CLOUDINARY_API_SECRET=... node cloudinary-free-proof.mjs > evidence.json
```

   Optional signing cross-check, to rule out a bug in the script as the reason a signed URL is refused:
   `npm i --no-save cloudinary` next to the script, then run with `CROSSCHECK_SDK=1` (condition `X1`).
4. The script uploads one generated 64 px PNG, probes the URLs, attempts three tampered uploads and one SVG upload (all must be refused) and
   **deletes everything it created** (`CLEANUP` in the output). The output is redacted: no credentials, no signatures, no signed URLs.
5. Post `evidence.json` (it is safe to share) on #297. The exit code is `0` only for a full pass.

## Reading the verdict

| Verdict | Meaning | Next step |
| --- | --- | --- |
| `PASS` | All gating conditions passed on this account. | Record it as an ADR-0017 update with the date and the script version; only then may implementation planning start. |
| `FAIL` | At least one gating condition failed (for example `C3*` means an asset was reachable without a valid signature). | **Stop.** Do not implement the Cloudinary design. Reopen ADR-0017 and evaluate its fallbacks (an application delivery proxy that never exposes an underlying public URL, or deferring images). |
| `INCONCLUSIVE` | A condition could not be evaluated (for example the usage endpoint refused the credentials). | Fix the cause and run again. Do not treat it as a pass. |

A `FAIL` on `C3*` or `C6` is a result about the account or plan, not a script problem, **unless** signed requests also fail (`C2*`): then run the SDK
cross-check first.

## Verified facts and known limits

- Cloudinary documents the `authenticated` delivery type as requiring a signed URL for both the original and derived assets. Time-limited access
  (token-based) and cookie-based access are separate, paid capabilities. A plain signed URL (`s--...--`) carries **no expiry**: see ADR-0017 update.
- The upload signature in the script (SHA-1 over the alphabetically sorted, `&`-joined parameters plus the secret) reproduces Cloudinary's documented
  example digest. If an account is configured for SHA-256 signatures, uploads will be refused with an invalid-signature error; that is a script
  setting, not an entitlement result.
- Cloudinary's CDN can take a moment to serve a fresh upload: signed "must succeed" probes retry; denial probes are made only **after** the asset has
  been proven to exist, so a 404 caused by propagation can never be mistaken for a denial.
- The proof is a point-in-time observation of one account. Re-run it if the plan, the account settings (for example strict transformations) or the
  delivery configuration change, and before relying on it for a production cutover.
- The script was exercised only against a local mock (an enforcing server passes, a server that serves unsigned URLs fails, a non-Free plan fails). That
  validates its own logic; it says nothing about Cloudinary itself.

## The script

```js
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
 * It uploads one tiny generated PNG (and attempts two tampered/forbidden uploads that MUST be refused), probes the delivery URLs
 * with and without signatures, then deletes what it created. Output is redacted evidence: no credentials, no signed URLs, no
 * signatures. Exit code 0 only if every gate condition passed.
 *
 * Optional: CROSSCHECK_SDK=1 (after `npm i --no-save cloudinary` next to the script) compares this script's URL signature with the
 * official SDK's, to rule out a signing bug as the reason a signed URL is rejected.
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
const API = process.env.PROOF_API_BASE ?? "https://api.cloudinary.com"; // overridable ONLY so the script itself can be tested against a mock
const RES = process.env.PROOF_DELIVERY_BASE ?? "https://res.cloudinary.com";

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

// ---------------------------------------------------------------- HTTP helpers
async function upload(extra, file, filename, contentType) {
  const params = { timestamp: Math.floor(Date.now() / 1000), ...extra };
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...params, api_key: KEY, signature: signParams(params) })) form.append(k, String(v));
  form.append("file", new Blob([file], { type: contentType }), filename);
  const res = await fetch(`${API}/v1_1/${CLOUD}/image/upload`, { method: "POST", body: form });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, error: json?.error?.message ?? null };
}
/** Re-send an already SIGNED authorization with one parameter changed/added after signing (what a malicious browser would do). */
async function uploadTampered(signedParams, tamper, file) {
  const signature = signParams(signedParams);
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...signedParams, ...tamper, api_key: KEY, signature })) form.append(k, String(v));
  form.append("file", new Blob([file], { type: "image/png" }), "x.png");
  const res = await fetch(`${API}/v1_1/${CLOUD}/image/upload`, { method: "POST", body: form });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, error: json?.error?.message ?? null };
}
async function probe(url, { retries = 0 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(url, { redirect: "manual" });
    const body = Buffer.from(await res.arrayBuffer());
    const out = { status: res.status, contentType: res.headers.get("content-type"), cldError: (res.headers.get("x-cld-error") ?? "").slice(0, 120), body };
    if (res.status === 200 || attempt >= retries) return out;
    await new Promise((r) => setTimeout(r, 1500)); // CDN propagation right after upload; only used for the "must succeed" probes
  }
}
async function adminGet(path) {
  const res = await fetch(`${API}/v1_1/${CLOUD}${path}`, { headers: { Authorization: `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString("base64")}` } });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function destroy(publicId) {
  const params = { public_id: publicId, type: "authenticated", invalidate: "true", timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...params, api_key: KEY, signature: signParams(params) })) form.append(k, String(v));
  const res = await fetch(`${API}/v1_1/${CLOUD}/image/destroy`, { method: "POST", body: form });
  return (await res.json().catch(() => null))?.result ?? `http ${res.status}`;
}

// ---------------------------------------------------------------- evidence
const evidence = [];
const record = (id, condition, pass, detail, { informational = false } = {}) => {
  evidence.push({ id, condition, result: pass === null ? "INCONCLUSIVE" : pass ? "PASS" : "FAIL", informational, detail });
};
const notServed = (r) => r.status !== 200; // any non-200 (401/403/404/...) means the asset was not served

const publicId = `aquaveda-proof-297-${crypto.randomBytes(4).toString("hex")}`;
const ERROR_HINT = /plan|upgrade|not enabled|feature|premium|enterprise|add-?on|not allowed/i;
const created = [];

try {
  // C0: which plan is this? (informational evidence for "Free", and for credit monitoring)
  const usage = await adminGet("/usage");
  const plan = usage.json?.plan ?? null;
  record("C0", "account is on the Free plan", usage.status === 200 ? /free/i.test(String(plan)) : null,
    usage.status === 200 ? { plan, credits: usage.json?.credits ?? null, transformations: usage.json?.transformations ?? null } : { httpStatus: usage.status });

  // C1: authenticated upload accepted, eager derivative generated synchronously
  const ORIGINAL = makePng(64);
  const eager = "c_limit,w_32";
  const signedUpload = { allowed_formats: "png,jpg,webp", eager, public_id: publicId, type: "authenticated" };
  const up = await upload(signedUpload, ORIGINAL, "proof.png", "image/png");
  const ok = up.status === 200 && up.json?.type === "authenticated";
  if (ok) created.push(publicId);
  record("C1", "signed upload with type=authenticated and an eager derivative is accepted", ok,
    { httpStatus: up.status, type: up.json?.type ?? null, format: up.json?.format ?? null, eagerCount: up.json?.eager?.length ?? 0, error: up.error });
  if (!ok) throw new Error("upload failed; later checks are meaningless");
  const version = up.json.version;
  const ext = up.json.format ?? "png";
  const orig = (o = {}) => deliveryUrl({ version, publicId, ext, ...o });
  const derived = (o = {}) => deliveryUrl({ version, publicId, ext, transformation: eager, ...o });

  // C2: SIGNED access works (probed FIRST, so the asset provably exists before any denial is trusted)
  const sOrig = await probe(orig({ sign: true }), { retries: 3 });
  record("C2a", "signed ORIGINAL is served as an image", sOrig.status === 200 && /^image\//.test(sOrig.contentType ?? "") && pngWidth(sOrig.body) === 64,
    { url: redact(orig({ sign: true })), status: sOrig.status, contentType: sOrig.contentType, width: pngWidth(sOrig.body), cldError: sOrig.cldError });
  const sDer = await probe(derived({ sign: true }), { retries: 3 });
  record("C2b", "signed EAGER DERIVATIVE is served and is the transformed image (width 32)", sDer.status === 200 && pngWidth(sDer.body) === 32,
    { url: redact(derived({ sign: true })), status: sDer.status, contentType: sDer.contentType, width: pngWidth(sDer.body), cldError: sDer.cldError });

  // C3: everything else is DENIED
  const denials = [
    ["C3a", "UNSIGNED original is not served", orig()],
    ["C3b", "UNSIGNED derived is not served", derived()],
    ["C3c", "ORIGINAL with a WRONG signature is not served", orig({ signature: "AAAAAAAA" })],
    ["C3d", "DERIVED with a WRONG signature is not served", derived({ signature: "AAAAAAAA" })],
    ["C3e", "derived signature does NOT unlock the original (signature is bound to the path)", orig({ signature: urlSignature(`c_limit,w_32/${publicId}.${ext}`) })],
    ["C3f", "the same asset is NOT reachable as a public `upload` URL", deliveryUrl({ type: "upload", version, publicId, ext })],
    ["C3g", "the same asset is NOT reachable as a `private` URL", deliveryUrl({ type: "private", version, publicId, ext })],
    ["C3h", "an UNSIGNED on-the-fly transformation is not served", deliveryUrl({ version, publicId, ext, transformation: "c_limit,w_16" })],
  ];
  for (const [id, condition, url] of denials) {
    const r = await probe(url);
    record(id, condition, notServed(r), { url: redact(url), status: r.status, cldError: r.cldError });
  }
  const onTheFly = await probe(deliveryUrl({ version, publicId, ext, transformation: "c_limit,w_16", sign: true }));
  record("I1", "INFO: a validly SIGNED on-the-fly transformation (not eager) is " + (onTheFly.status === 200 ? "SERVED (credits are spent per new derivative)" : "refused"),
    true, { status: onTheFly.status, note: "Informational. If served, a leaked signed URL for one asset cannot be re-signed for other sizes without the secret, but the eager set should still be the only set the app hands out." }, { informational: true });

  // C4: the browser cannot widen a signed upload authorization
  const tamperedType = await uploadTampered(signedUpload, { type: "upload" }, ORIGINAL);
  record("C4a", "changing `type` after signing is refused", tamperedType.status === 401 || tamperedType.status === 400, { httpStatus: tamperedType.status, error: tamperedType.error });
  if (tamperedType.status === 200) created.push(tamperedType.json?.public_id);
  const tamperedId = await uploadTampered(signedUpload, { public_id: `${publicId}-other` }, ORIGINAL);
  record("C4b", "changing `public_id` after signing is refused", tamperedId.status === 401 || tamperedId.status === 400, { httpStatus: tamperedId.status, error: tamperedId.error });
  if (tamperedId.status === 200) created.push(tamperedId.json?.public_id);
  const addedParam = await uploadTampered(signedUpload, { overwrite: "true" }, ORIGINAL);
  record("C4c", "adding an UNSIGNED parameter after signing is refused", addedParam.status === 401 || addedParam.status === 400, { httpStatus: addedParam.status, error: addedParam.error });
  if (addedParam.status === 200) created.push(addedParam.json?.public_id);

  // C5: the signed `allowed_formats` is enforced by Cloudinary
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
  const svgId = `${publicId}-svg`;
  const svgUp = await upload({ allowed_formats: "png,jpg,webp", public_id: svgId, type: "authenticated" }, svg, "x.svg", "image/svg+xml");
  if (svgUp.status === 200) created.push(svgId);
  record("C5", "an SVG is refused when allowed_formats=png,jpg,webp", svgUp.status !== 200, { httpStatus: svgUp.status, error: svgUp.error });

  // C6: nothing in the whole run needed a paid add-on
  const gating = evidence.filter((e) => !e.informational && ["C1", "C2a", "C2b"].includes(e.id));
  // Only calls that are SUPPOSED to succeed can reveal a missing entitlement. The expected refusals (C3-C5) legitimately carry
  // error text such as "format not allowed" and must not be read as a plan problem.
  const hints = evidence
    .filter((e) => ["C0", "C1", "C2a", "C2b"].includes(e.id))
    .flatMap((e) => [e.detail?.error, e.detail?.cldError])
    .filter((m) => typeof m === "string" && ERROR_HINT.test(m));
  record("C6", "no paid add-on / plan upgrade was required (all gating calls succeeded on this plan, no plan-related error text)", gating.every((e) => e.result === "PASS") && hints.length === 0,
    { planErrorHints: hints });

  if (process.env.CROSSCHECK_SDK) {
    try {
      const { v2 } = await import("cloudinary");
      v2.config({ cloud_name: CLOUD, api_key: KEY, api_secret: SECRET });
      const sdk = v2.url(publicId, { type: "authenticated", sign_url: true, secure: true, version, format: ext, transformation: [{ width: 32, crop: "limit" }] });
      const mine = derived({ sign: true });
      record("X1", "INFO: this script's signed derived URL equals the official SDK's", sdk === mine, { equal: sdk === mine }, { informational: true });
    } catch (e) {
      record("X1", "INFO: SDK cross-check could not run", null, { error: String(e?.message ?? e).slice(0, 120) }, { informational: true });
    }
  }
} catch (e) {
  record("ABORT", "run aborted", false, { error: String(e?.message ?? e).slice(0, 200) });
} finally {
  const cleanup = {};
  for (const id of created.filter(Boolean)) cleanup[id.replace(/^aquaveda-proof-297-/, "…")] = await destroy(id).catch((e) => `error: ${String(e?.message ?? e).slice(0, 60)}`);
  evidence.push({ id: "CLEANUP", condition: "test assets deleted", result: "INFO", informational: true, detail: cleanup });
}

const gating = evidence.filter((e) => !e.informational && e.result !== "INFO");
const verdict = gating.some((e) => e.result === "FAIL") ? "FAIL" : gating.some((e) => e.result === "INCONCLUSIVE") ? "INCONCLUSIVE" : "PASS";
console.log(JSON.stringify({ issue: 297, adr: "ADR-0017", ranAt: new Date().toISOString(), node: process.version, verdict, evidence }, null, 2));
console.error(`\nGATE VERDICT: ${verdict}${verdict === "PASS" ? " (the authenticated-delivery gate is satisfied)" : " (do NOT start the implementation; see the failing conditions above)"}`);
process.exit(verdict === "PASS" ? 0 : 1);
```
