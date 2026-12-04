/**
 * Child process for REAL crash tests of the governance audit protocol (ADR-0014).
 * Runs one governance operation and SIGKILLs itself at the requested protocol
 * boundary, so the parent can inspect exactly what a dead process left behind and
 * then run recovery as a "restarted" process. Not a test file (no `.test.js`).
 *
 *   OP         mute | suspend | liftMute | expireMute
 *   CRASH_AT   beforeDelivery | afterEventInsert | afterPull   (a governanceAuditTestHooks name)
 *   ACTOR_ID, TARGET_ID, TEST_MONGO_URI
 */
import mongoose from "mongoose";

import { governanceAuditTestHooks } from "../../src/services/governance-audit.js";
import { expireMuteIfDue, liftMute, muteAccount, suspendAccount } from "../../src/services/account-governance.service.js";

const { OP, CRASH_AT, ACTOR_ID, TARGET_ID, TEST_MONGO_URI } = process.env;

await mongoose.connect(TEST_MONGO_URI);
if (CRASH_AT) {
  governanceAuditTestHooks[CRASH_AT] = () => {
    process.kill(process.pid, "SIGKILL");
    return new Promise(() => {}); // never resumes
  };
}

const actor = { id: ACTOR_ID, role: "ADMIN" };
const future = new Date(Date.now() + 2 * 3_600_000);
const REASON = "CHILD-PRIVATE-REASON";

switch (OP) {
  case "mute":
    await muteAccount(actor, TARGET_ID, { expiresAt: future, reason: REASON, safeReason: "Be civil" });
    break;
  case "suspend":
    await suspendAccount(actor, TARGET_ID, { kind: "INDEFINITE", reason: REASON, safeReason: "Policy" });
    break;
  case "liftMute":
    await liftMute(actor, TARGET_ID, { reason: REASON });
    break;
  case "expireMute":
    await expireMuteIfDue(TARGET_ID);
    break;
  default:
    throw new Error(`unknown OP ${OP}`);
}

await mongoose.disconnect(); // reached only if no crash was requested
