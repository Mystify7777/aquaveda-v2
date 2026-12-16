/**
 * Self-test of the proof script against the bundled mock: `node --test docs/architecture/knowledge-image-delivery-proof/selftest.mjs`
 * (Node >= 20, no dependencies). It validates the SCRIPT'S logic (classification of every HTTP outcome, guaranteed cleanup, redaction);
 * it says nothing about Cloudinary itself, which only a run against the real account can establish.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { MOCK, startMock } from "./mock-cloudinary.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "cloudinary-free-proof.mjs");

async function runProof(mode) {
  const mock = await startMock(mode);
  try {
    const child = spawn(process.execPath, [SCRIPT], {
      env: {
        PATH: process.env.PATH,
        CLOUDINARY_CLOUD_NAME: MOCK.cloud,
        CLOUDINARY_API_KEY: MOCK.key,
        CLOUDINARY_API_SECRET: MOCK.secret,
        PROOF_API_BASE: mock.base,
        PROOF_DELIVERY_BASE: mock.base,
        PROOF_TIMEOUT_MS: "4000",
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const code = await new Promise((r) => child.on("close", r));
    const report = JSON.parse(out);
    const by = Object.fromEntries(report.evidence.map((e) => [e.id, e.result]));
    return { code, report, by, err, leftover: [...mock.assets.keys()], out };
  } finally {
    await mock.close();
  }
}

const DENIAL_IDS = ["C3a", "C3b", "C3c", "C3d", "C3e", "C3f", "C3g", "C3h"];
const all = (ids, result) => Object.fromEntries(ids.map((id) => [id, result]));

/** mode -> expected verdict, expected per-condition results, expected exit code. EVERY scenario also asserts that no test asset is left behind. */
const SCENARIOS = {
  enforce: { verdict: "PASS", code: 0, expect: { C0: "PASS", C1: "PASS", C1b: "PASS", C2a: "PASS", C2b: "PASS", ...all(DENIAL_IDS, "PASS"), C4a: "PASS", C4b: "PASS", C4c: "PASS", C5: "PASS", C6: "PASS" } },
  leaky: { verdict: "FAIL", code: 1, expect: all(DENIAL_IDS, "FAIL") },
  nonfree: { verdict: "FAIL", code: 1, expect: { C0: "FAIL", C6: "FAIL" } },
  // The review finding: a 500 / network error / redirect / 400 is NOT proof of protection.
  "denial-500": { verdict: "INCONCLUSIVE", code: 1, expect: all(DENIAL_IDS, "INCONCLUSIVE") },
  "denial-network": { verdict: "INCONCLUSIVE", code: 1, expect: all(DENIAL_IDS, "INCONCLUSIVE") },
  "denial-redirect": { verdict: "INCONCLUSIVE", code: 1, expect: all(DENIAL_IDS, "INCONCLUSIVE") },
  "denial-400": { verdict: "INCONCLUSIVE", code: 1, expect: all(DENIAL_IDS, "INCONCLUSIVE") },
  // The review finding: an upload that "succeeds" with an unexpected delivery type must be reported AND cleaned up.
  "wrong-type": { verdict: "FAIL", code: 1, expect: { C1: "FAIL" } },
  "non-json-upload": { verdict: "FAIL", code: 1, expect: { C1: "FAIL" } },
  "upload-500-but-created": { verdict: "INCONCLUSIVE", code: 1, expect: { C1: "INCONCLUSIVE" } },
  "tamper-accepted": { verdict: "FAIL", code: 1, expect: { C4a: "FAIL", C4b: "FAIL", C4c: "FAIL" } },
  "svg-accepted": { verdict: "FAIL", code: 1, expect: { C5: "FAIL" } },
  "signed-refused": { verdict: "FAIL", code: 1, expect: { C2a: "FAIL", C2b: "FAIL", C3: "INCONCLUSIVE" } },
  // The review finding: C2b alone cannot prove EAGER generation (a signed request may generate on demand), so the upload response must report it.
  // In these modes the mock still SERVES the transformed image (C2b passes), which is exactly why C2b is not enough.
  "eager-missing": { verdict: "FAIL", code: 1, expect: { C1: "PASS", C1b: "FAIL", C2b: "PASS", C6: "FAIL" } },
  "eager-wrong-size": { verdict: "FAIL", code: 1, expect: { C1: "PASS", C1b: "FAIL", C2b: "PASS" } },
  // The provider reported SOME derivative of the right size, but not the one that was requested: the requested one is not proven.
  "eager-other-transformation": { verdict: "FAIL", code: 1, expect: { C1: "PASS", C1b: "FAIL" } },
  // Cloudinary reports transformations normalized: the same components in another order is NOT a failure, and delivery then uses the REPORTED spelling.
  "eager-reordered": { verdict: "PASS", code: 0, expect: { C1b: "PASS", C2b: "PASS", C3e: "PASS" } },
  "signed-500": { verdict: "INCONCLUSIVE", code: 1, expect: { C2a: "INCONCLUSIVE", C2b: "INCONCLUSIVE", C3: "INCONCLUSIVE" } },
};

test("tampering probes include a valid timestamp and reach signature validation", async () => {
  const r = await runProof("enforce");
  for (const id of ["C4a", "C4b", "C4c"]) {
    const item = r.report.evidence.find((e) => e.id === id);
    assert.equal(item.result, "PASS", id);
    assert.equal(item.detail.httpStatus, 401, id);
    assert.match(item.detail.error ?? "", /signature/i, id);
    assert.doesNotMatch(item.detail.error ?? "", /timestamp/i, id);
  }
});

for (const [mode, s] of Object.entries(SCENARIOS)) {
  test(`${mode}: verdict ${s.verdict}, exit ${s.code}, nothing left behind`, async () => {
    const r = await runProof(mode);
    assert.equal(r.report.verdict, s.verdict, `verdict (${JSON.stringify(r.by)})`);
    assert.equal(r.code, s.code);
    for (const [id, want] of Object.entries(s.expect)) assert.equal(r.by[id], want, `${id}`);
    assert.deepEqual(r.leftover, [], "every uploaded test asset must have been deleted from the (mock) account");
    assert.ok(!/mock-secret|mock-key/.test(r.out + r.err), "no credentials in any output");
    assert.ok(!/s--(?!REDACTED--)[A-Za-z0-9_-]{8}--/.test(r.out), "no real signature in the evidence");
  });
}

test("a FAILING cleanup can never yield PASS: the ids to delete by hand are listed and the verdict is downgraded", async () => {
  const r = await runProof("cleanup-fails");
  assert.notEqual(r.report.verdict, "PASS");
  assert.equal(r.code, 1);
  const cleanup = r.report.evidence.find((e) => e.id === "CLEANUP");
  assert.ok(cleanup.detail.manualCleanupRequired.length >= 1, "manualCleanupRequired lists the ids");
  assert.match(r.err, /MANUAL CLEANUP REQUIRED/);
  assert.ok(r.leftover.length >= 1, "(the mock refused to delete, as scripted)");
});

test("cleanup tries every delivery type: an asset stored as `upload` is removed although the script asked for `authenticated`", async () => {
  const r = await runProof("wrong-type");
  const cleanup = r.report.evidence.find((e) => e.id === "CLEANUP").detail.cleanup;
  const ids = Object.keys(cleanup);
  assert.ok(ids.some((id) => cleanup[id].outcome === "deleted" && cleanup[id].results.upload === "ok"));
  assert.deepEqual(r.leftover, []);
});
