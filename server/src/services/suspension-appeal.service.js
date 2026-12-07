import mongoose from "mongoose";
import { User } from "../models/User.js";
import { ACCOUNT_STATES } from "../domain/account-state.js";
import { ACTOR_TYPES, GOVERNANCE_ACTIONS } from "../domain/governance-event.js";
import { NOT_ADMIN_FILTER } from "../domain/admin-targeting.js";
import { requireActor, requireRole } from "./authorization.js";
import { verifyAccountCredentials } from "./auth.service.js";
import {
  APPEAL_REF,
  appealText,
  effectiveSuspensionFilter,
  governanceTestHooks,
  isSuspensionEffective,
  requireActiveAdmin,
  resolveEndedSuspension,
} from "./account-governance.service.js";
import { settleTransitionEvent, stageTransitionEvent } from "./governance-audit.js";
import { DomainError, DomainErrorCode, forbidden, invalidState, notFound, serviceUnavailable, stateRace } from "./errors.js";

/**
 * Suspension appeals: submit, owner status, Admin review reads (ADR-0015). The decision operations (accept, reject)
 * and the withdrawal on lift/expiry live in `account-governance.service.js` because they share its restoration core.
 *
 * Appellant operations authenticate INDEPENDENTLY with email + password on every call (no session exists for a
 * suspended account; ADR-0010 §4 / GOV-L4) and never read an actor context.
 */

/** Policy P1 (ADR-0015): bounded by the array cap enforced in the atomic filter below. */
export const MAX_APPEALS_PER_SUSPENSION = 2;

const OBJECT_ID = /^[a-f\d]{24}$/i;
const SELECT_WITH_APPEALS = "role accountState accountStateVersion accountRestriction +suspensionAppeals";

async function appealHook(ctx) {
  const hook = governanceTestHooks.afterAppealRead;
  if (typeof hook === "function") await hook(ctx);
}

/** Owner projection (allowlist; never `decidedBy`, never a raw document). */
export function toOwnerAppeal(a) {
  return {
    id: String(a._id),
    status: a.status,
    statement: a.statement,
    submittedAt: a.submittedAt.toISOString(),
    decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
    decisionNote: a.decisionNote ?? null,
    remediation: a.remediation
      ? { requested: a.remediation.requested, instructions: a.remediation.instructions ?? null }
      : null,
  };
}

/** Admin projection: the owner view plus the deciding Admin's id (accountability). */
export function toAdminAppeal(a) {
  return { ...toOwnerAppeal(a), decidedBy: a.decidedBy ? String(a.decidedBy) : null };
}

/** Can this suspended, non-Admin account submit now? Pure; the atomic filter enforces the same rules. */
export function appealAvailability(user, now) {
  const appeals = user.suspensionAppeals ?? [];
  if (user.role === "ADMIN") return { available: false, reason: "ADMIN_APPEAL_NOT_APPLICABLE" };
  if ((user.accountState ?? ACCOUNT_STATES.ACTIVE) !== ACCOUNT_STATES.HARD_SUSPENDED) {
    return { available: false, reason: "NOT_SUSPENDED" };
  }
  if (!isSuspensionEffective(user.accountRestriction, now)) return { available: false, reason: "SUSPENSION_ENDED" };
  if (appeals.some((a) => a.status === "OPEN")) return { available: false, reason: "APPEAL_ALREADY_OPEN" };
  if (appeals.length >= MAX_APPEALS_PER_SUSPENSION) return { available: false, reason: "APPEAL_LIMIT_REACHED" };
  return { available: true };
}

// --- appellant -----------------------------------------------------------------------------------------------

/**
 * Submit an appeal for the caller's OWN suspension. One conditional write appends the appeal and its audit intent; the
 * filter pins state, version, "effective", no open appeal, the cap, and that any earlier appeal was REJECTED.
 */
export async function submitSuspensionAppeal(payload, { now = new Date() } = {}) {
  const credentialed = await verifyAccountCredentials(payload);
  const errors = [];
  const statement = appealText(payload.statement, "statement", { required: true }, errors);
  if (errors.length > 0) {
    throw new DomainError(DomainErrorCode.VALIDATION_FAILED, "Invalid suspension appeal", { errors });
  }

  const targetId = String(credentialed._id);
  const user = await User.findById(targetId).select(SELECT_WITH_APPEALS);
  if (!user) throw notFound("Account not found");
  if (user.role === "ADMIN") {
    throw forbidden("Administrator accounts cannot appeal through this operation", {
      reason: "ADMIN_APPEAL_NOT_APPLICABLE",
    });
  }
  if ((user.accountState ?? ACCOUNT_STATES.ACTIVE) !== ACCOUNT_STATES.HARD_SUSPENDED) {
    throw invalidState("Only a suspended account can submit an appeal", { reason: "NOT_SUSPENDED" });
  }
  if (!isSuspensionEffective(user.accountRestriction, now)) {
    await resolveEndedSuspension(targetId, now);
    throw invalidState("The suspension has ended; there is nothing to appeal", { reason: "SUSPENSION_ENDED" });
  }
  const availability = appealAvailability(user, now);
  if (!availability.available) {
    throw invalidState("An appeal cannot be submitted now", { reason: availability.reason });
  }
  const version = user.accountStateVersion ?? 0;
  await appealHook({ operation: "submit", targetId });

  const appealId = new mongoose.Types.ObjectId();
  const staged = stageTransitionEvent({
    idempotencyKey: `${GOVERNANCE_ACTIONS.APPEAL_SUBMITTED}:${targetId}:${appealId}`,
    action: GOVERNANCE_ACTIONS.APPEAL_SUBMITTED,
    actorType: ACTOR_TYPES.USER,
    actor: targetId,
    target: targetId,
    previousState: ACCOUNT_STATES.HARD_SUSPENDED,
    resultingState: ACCOUNT_STATES.HARD_SUSPENDED,
    reason: statement,
    references: [{ type: APPEAL_REF, id: appealId }],
    occurredAt: now,
  });
  const entry = { _id: appealId, status: "OPEN", statement, submittedAt: now };
  const updated = await User.findOneAndUpdate(
    {
      _id: targetId,
      ...NOT_ADMIN_FILTER,
      accountState: ACCOUNT_STATES.HARD_SUSPENDED,
      accountStateVersion: version,
      $and: [
        effectiveSuspensionFilter(now),
        // every earlier appeal (at most one) was REJECTED => none open, none accepted/withdrawn
        { suspensionAppeals: { $not: { $elemMatch: { status: { $ne: "REJECTED" } } } } },
        // cap: fewer than MAX_APPEALS_PER_SUSPENSION (2) entries
        { [`suspensionAppeals.${MAX_APPEALS_PER_SUSPENSION - 1}`]: { $exists: false } },
      ],
    },
    { $push: { suspensionAppeals: entry, ...staged.update.$push } },
    { new: true },
  ).select("_id");
  if (!updated) {
    // never FORBIDDEN on a zero-match (ADR-0007): the world changed since the pre-read
    // ONE authoritative read decides everything: a separate existence probe followed by a read would let a concurrent
    // deletion slip between them and turn a legitimate NOT_FOUND into a TypeError (500).
    const fresh = await User.findById(targetId).select("accountState accountRestriction");
    if (!fresh) throw notFound("Account not found");
    if (
      (fresh.accountState ?? ACCOUNT_STATES.ACTIVE) === ACCOUNT_STATES.HARD_SUSPENDED &&
      !isSuspensionEffective(fresh.accountRestriction, now)
    ) {
      await resolveEndedSuspension(targetId, now);
      throw invalidState("The suspension has ended; there is nothing to appeal", { reason: "SUSPENSION_ENDED" });
    }
    throw stateRace("The account changed before the appeal was recorded; reload and retry");
  }
  const { event } = await settleTransitionEvent(staged);
  return { appeal: toOwnerAppeal(entry), eventId: event ? String(event._id) : null };
}

/**
 * Owner status read (ADR-0015 §6, finding 1): readable in any state in which the owner exists, so an accepted or
 * withdrawn appeal stays readable after restoration. An ended temporary suspension is resolved first and the read then
 * RETURNS the restored state and the closed appeal; it never fails because the suspension ended.
 */
export async function getSuspensionAppealStatus(payload, { now = new Date() } = {}) {
  const credentialed = await verifyAccountCredentials(payload);
  const id = String(credentialed._id);
  let user = await User.findById(id).select(SELECT_WITH_APPEALS);
  if (!user) throw notFound("Account not found");
  let state = user.accountState ?? ACCOUNT_STATES.ACTIVE;
  if (state === ACCOUNT_STATES.HARD_SUSPENDED && !isSuspensionEffective(user.accountRestriction, now)) {
    // Throws SERVICE_UNAVAILABLE when expiry could not be confirmed: never a 200 with a stale suspended state.
    await resolveEndedSuspension(id, now);
    user = await User.findById(id).select(SELECT_WITH_APPEALS);
    if (!user) throw notFound("Account not found");
    state = user.accountState ?? ACCOUNT_STATES.ACTIVE;
    if (state === ACCOUNT_STATES.HARD_SUSPENDED && !isSuspensionEffective(user.accountRestriction, now)) {
      // Defense in depth: resolution was reported but the authoritative state still shows an ended suspension.
      throw serviceUnavailable("The suspension status could not be confirmed. Please retry.", { phase: "verify" });
    }
  }
  if (state === ACCOUNT_STATES.DELETION_PENDING || state === ACCOUNT_STATES.PERMANENTLY_DELETED) {
    throw invalidState("Appeal status is not available for this account state", { reason: "ACCOUNT_STATE_NOT_SUPPORTED" });
  }
  const availability = appealAvailability(user, now);
  return {
    accountState: state,
    suspension:
      state === ACCOUNT_STATES.HARD_SUSPENDED
        ? {
            kind: user.accountRestriction.kind,
            expiresAt: user.accountRestriction.expiresAt ?? null,
            safeReason: user.accountRestriction.safeReason ?? null,
            appealAvailable: availability.available,
            ...(availability.available ? {} : { appealUnavailableReason: availability.reason }),
          }
        : null,
    appeals: (user.suspensionAppeals ?? []).map(toOwnerAppeal),
  };
}

// --- Admin reads ---------------------------------------------------------------------------------------------

async function adminGuard(actorContext) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  await requireActiveAdmin(actorContext);
}

/**
 * Candidate accounts: hold an OPEN appeal, are not Admins, and their suspension is still effective (ADR-0015 §6).
 *
 * `accountState = HARD_SUSPENDED` is deliberately NOT a predicate: an OPEN appeal exists only while the account is
 * HARD_SUSPENDED (every write that ends the suspension closes the open appeal in the SAME atomic update; pinned by
 * tests), and adding it lets the planner choose the broader `account_state_changed` index over the partial
 * `user_open_appeal_queue` index (observed in the explain test).
 */
export const appealQueueMatch = (now) => ({
  "suspensionAppeals.status": "OPEN", // implies the partial index filter, so the planner can use it
  role: { $ne: "ADMIN" },
  ...effectiveSuspensionFilter(now),
});

/**
 * Review queue: oldest OPEN appeal first. `submittedAt` lives in an array that may also hold a REJECTED entry, so the
 * OPEN entry is EXTRACTED ($unwind + $match) before sorting; ties break on the appeal `_id`. The partial index only
 * LOCATES candidates; the sort runs over that small set (ADR-0015 §6).
 */
export async function listAppealQueue(actorContext, { page = 1, limit = 20 } = {}, { now = new Date() } = {}) {
  await adminGuard(actorContext);
  const pipeline = [
    { $match: appealQueueMatch(now) },
    { $unwind: "$suspensionAppeals" },
    { $match: { "suspensionAppeals.status": "OPEN" } },
  ];
  const [rows, [count]] = await Promise.all([
    User.aggregate([
      ...pipeline,
      { $sort: { "suspensionAppeals.submittedAt": 1, "suspensionAppeals._id": 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $project: {
          _id: 0,
          appealId: "$suspensionAppeals._id",
          userId: "$_id",
          name: 1,
          statement: "$suspensionAppeals.statement",
          submittedAt: "$suspensionAppeals.submittedAt",
          kind: "$accountRestriction.kind",
          expiresAt: "$accountRestriction.expiresAt",
          safeReason: "$accountRestriction.safeReason",
        },
      },
    ]),
    User.aggregate([...pipeline, { $count: "total" }]),
  ]);
  const total = count?.total ?? 0;
  return {
    items: rows.map((r) => ({
      appealId: String(r.appealId),
      userId: String(r.userId),
      name: r.name ?? null,
      statement: r.statement,
      submittedAt: r.submittedAt.toISOString(),
      suspension: { kind: r.kind, expiresAt: r.expiresAt ?? null, safeReason: r.safeReason ?? null },
    })),
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

/** Admin read of one account's current-cycle appeals (suspension context + appeals with decidedBy). */
export async function getAccountAppeals(actorContext, userId, { now = new Date() } = {}) {
  await adminGuard(actorContext);
  if (!OBJECT_ID.test(String(userId ?? ""))) {
    throw new DomainError(DomainErrorCode.VALIDATION_FAILED, "Invalid account id", { errors: ["target id is invalid"] });
  }
  const user = await User.findById(userId).select(SELECT_WITH_APPEALS);
  if (!user) throw notFound("Account not found");
  const state = user.accountState ?? ACCOUNT_STATES.ACTIVE;
  return {
    accountId: String(user._id),
    accountState: state,
    suspension:
      state === ACCOUNT_STATES.HARD_SUSPENDED
        ? {
            kind: user.accountRestriction.kind,
            expiresAt: user.accountRestriction.expiresAt ?? null,
            safeReason: user.accountRestriction.safeReason ?? null,
            effective: isSuspensionEffective(user.accountRestriction, now),
          }
        : null,
    appeals: (user.suspensionAppeals ?? []).map(toAdminAppeal),
  };
}
