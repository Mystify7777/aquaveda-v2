import { User } from "../models/User.js";
import { Session } from "../models/Session.js";
import { ACCOUNT_STATES } from "../domain/account-state.js";
import {
  RESTRICTION_KINDS,
  SAFE_REASON_MAX_LENGTH,
  isRestrictionExpired,
  validateAccountRecord,
} from "../domain/account-restriction.js";
import {
  ACTOR_TYPES,
  APPEAL_OUTCOMES,
  GOVERNANCE_ACTIONS,
  REASON_MAX_LENGTH,
} from "../domain/governance-event.js";
import { NOT_ADMIN_FILTER, adminTargetingViolation } from "../domain/admin-targeting.js";
import { parseNote } from "../domain/lifecycle-note.js";
import { requireActor, requireRole } from "./authorization.js";
import {
  settleTransitionEvent,
  settleTransitionEvents,
  stageTransitionEvent,
  stageTransitionEvents,
} from "./governance-audit.js";
import {
  DomainError,
  DomainErrorCode,
  forbidden,
  invalidState,
  notFound,
  serviceUnavailable,
  stateRace,
} from "./errors.js";

/**
 * Account governance — MUTE (#174) and HARD_SUSPENDED (#207)
 * (ADR-0010 §2–§4, §13, §14).
 *
 * Every state change is ONE conditional atomic update on the User document
 * (filter pins the expected state AND `accountStateVersion`; `$inc`
 * `accountStateVersion` in the same write; the resulting record is checked
 * with `validateAccountRecord`), per ADR-0006 and the #171/#173 invariant. It
 * is followed by exactly one idempotent governance event through the shared
 * stage/settle audit protocol of `governance-audit.js` (ADR-0014, #204; key `${action}:${target}:${newVersion}`).
 *
 * Legal transitions implemented here (ADR-0010 §1; others are deferred and are
 * therefore rejected with INVALID_STATE, never guessed):
 *
 *   ACTIVE         --mute------------> MUTED            (temporary only)
 *   MUTED          --lift / expiry---> ACTIVE
 *   ACTIVE         --suspend---------> HARD_SUSPENDED   (temporary | indefinite)
 *   HARD_SUSPENDED --lift / expiry---> ACTIVE
 *
 * Administrator targeting (ADR-0012 D2/D8, #255; docs/architecture/admin-targeting-enforcement.md):
 * every PRODUCT operation (mute, suspend, both lifts) is rejected with 403
 * FORBIDDEN when the target is the actor (`SELF_TARGET_PROHIBITED`) or any other
 * ADMIN in any state (`ADMIN_TARGET_PROTECTED`). Order: ADMIN actor -> target id
 * -> load target (404) -> TARGET PROTECTION -> state preconditions. The check is
 * made on the pre-read AND pinned in the atomic write (`role` not ADMIN, plus
 * state and `accountStateVersion`), so a role change between read and write is
 * a zero-match resolved to STATE_RACE/NOT_FOUND, never FORBIDDEN and never a
 * mutation. SYSTEM expiry is NOT subject to this rule (ADR-0012 D2).
 *
 * Sessions and credentials (ADR-0010 §4; protocol and guarantees in
 * docs/architecture/hard-suspension.md, "Restoration and session-cleanup
 * protocol", #217/#219): MUTE never touches sessions or the credential
 * generation. A suspension restoration bumps `User.authGeneration` in the same
 * atomic write that restores eligibility; `refresh()` rejects any session whose
 * generation is not current, so a pre-suspension credential is dead the instant
 * that write commits. Only the WINNER of the conditional update then deletes
 * stale sessions, bound to the generation it restored (`<= restoredGen`), so no
 * stale, delayed or duplicate cleanup can ever match a later session. Cleanup is
 * best-effort and never throws; security never depends on it running.
 */

/**
 * Inert test seams (never assigned in production). Tests assign async
 * functions to force exact interleavings with explicit barriers:
 *  - afterRead({ phase, mode, label, targetId }): after a restoration's read and
 *    precondition check, before its conditional update.
 *  - afterFlip({ phase, ... }): after a winning update, before cleanup.
 *  - beforeCleanup({ phase, ... }): immediately before session cleanup; may throw
 *    to simulate cleanup failure.
 * `phase` is "restore" or "suspend".
 *  - afterTargetRead({ operation, targetId }): after mute/suspend's pre-read and
 *    protection/state checks, before their conditional update (#255). Lifts use
 *    `afterRead` (mode "admin"), which already sits at the same point.
 */
export const governanceTestHooks = {
  afterRead: undefined,
  afterFlip: undefined,
  beforeCleanup: undefined,
  afterTargetRead: undefined,
  // ADR-0015: after a submit/decide pre-read and checks, before its conditional update (race tests).
  afterAppealRead: undefined,
};

async function runHook(name, ctx) {
  const hook = governanceTestHooks[name];
  if (typeof hook === "function") await hook(ctx);
}

const OBJECT_ID = /^[a-f\d]{24}$/i;
const STATE_PROJECTION = "role accountState accountStateVersion accountRestriction authGeneration";

/** Restriction families that share lift/expiry mechanics. */
const MUTE = Object.freeze({
  state: ACCOUNT_STATES.MUTED,
  liftAction: GOVERNANCE_ACTIONS.MUTE_LIFTED,
  invalidatesSessionsOnRestore: false,
  bumpsCredentialGeneration: false,
  label: "mute",
});
const SUSPENSION = Object.freeze({
  state: ACCOUNT_STATES.HARD_SUSPENDED,
  liftAction: GOVERNANCE_ACTIONS.SUSPENSION_LIFTED,
  invalidatesSessionsOnRestore: true,
  bumpsCredentialGeneration: true,
  label: "suspension",
});

function validationFailed(errors) {
  return new DomainError(DomainErrorCode.VALIDATION_FAILED, "Invalid account governance request", { errors });
}

function requireTargetId(targetId) {
  if (!OBJECT_ID.test(String(targetId ?? ""))) throw validationFailed(["target id is invalid"]);
}

function optionalText(value, field, max, errors) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${field}, when present, must be non-empty text`);
    return undefined;
  }
  if (value.trim().length > max) errors.push(`${field} must be at most ${max} characters`);
  return value.trim();
}

function requiredText(value, field, max, errors) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim().length === 0)) {
    errors.push(`${field} is required`);
    return undefined;
  }
  return optionalText(value, field, max, errors);
}

function parseExpiry(value, now, errors) {
  const expiresAt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(expiresAt.getTime())) errors.push("expiresAt must be a valid date");
  else if (expiresAt.getTime() <= now.getTime()) errors.push("expiresAt must be in the future");
  return expiresAt;
}

/** Filter fragments tolerant of pre-#173 documents that lack the stored fields. */
const stateFilter = (state) =>
  state === ACCOUNT_STATES.ACTIVE ? { accountState: { $in: [ACCOUNT_STATES.ACTIVE, null] } } : { accountState: state };
const versionFilter = (v) =>
  v === 0 ? { $or: [{ accountStateVersion: 0 }, { accountStateVersion: null }] } : { accountStateVersion: v };

/** ADR-0015 §5: a suspension is "effective" when INDEFINITE, or TEMPORARY and `expiresAt > now`. */
export function isSuspensionEffective(restriction, now) {
  if (!restriction) return false;
  if (restriction.kind === RESTRICTION_KINDS.INDEFINITE) return true;
  return restriction.kind === RESTRICTION_KINDS.TEMPORARY && restriction.expiresAt instanceof Date && restriction.expiresAt.getTime() > now.getTime();
}

/** The same predicate as a conditional-write fragment (combine under `$and`; `versionFilter` already uses top-level `$or`). */
export const effectiveSuspensionFilter = (now) => ({
  $or: [
    { "accountRestriction.kind": RESTRICTION_KINDS.INDEFINITE },
    { "accountRestriction.kind": RESTRICTION_KINDS.TEMPORARY, "accountRestriction.expiresAt": { $gt: now } },
  ],
});

export const APPEAL_REF = "APPEAL";
export const findOpenAppeal = (user) => (user?.suspensionAppeals ?? []).find((a) => a.status === "OPEN");

/**
 * Defense in depth for Admin appeal operations (ADR-0015 §6): the HTTP layer already blocks a suspended Admin
 * (`accountStateMiddleware`); the service re-reads the actor's CURRENT role and state because `requireRole` only sees
 * the opaque actor context. Not atomic with the write (documented residual race).
 */
export async function requireActiveAdmin(actorContext) {
  const actor = await User.findById(actorContext.id).select("role accountState");
  const state = actor?.accountState ?? ACCOUNT_STATES.ACTIVE;
  if (!actor || actor.role !== "ADMIN" || state !== ACCOUNT_STATES.ACTIVE) {
    throw forbidden("Only an active administrator can perform this operation", { reason: "ACTOR_NOT_ACTIVE_ADMIN" });
  }
}

async function loadTarget(targetId) {
  const target = await User.findById(targetId).select(STATE_PROJECTION);
  if (!target) throw notFound("Account not found");
  return target;
}

/**
 * ADR-0012 D2/D8: throws the exact documented 403 for a self or Admin target.
 * Evaluated on the pre-read, before every state-dependent check. A zero-match
 * on the write never reaches here (it never infers FORBIDDEN).
 */
function assertTargetNotProtected(actorContext, target) {
  const reason = adminTargetingViolation({ actorId: actorContext.id, target });
  if (!reason) return;
  throw forbidden(
    reason === "SELF_TARGET_PROHIBITED"
      ? "An administrator cannot apply governance operations to their own account"
      : "Administrator accounts cannot be restricted or restored through this operation",
    { reason },
  );
}

async function diagnoseZeroMatch(targetId) {
  const exists = await User.exists({ _id: targetId });
  if (!exists) return notFound("Account not found");
  return stateRace("The account changed before the operation completed; reload and retry");
}

/**
 * Counters bumped by the SAME atomic write that restores eligibility. For a
 * suspension this includes the credential generation, which invalidates every
 * access token issued before the restoration (ADR-0010 §4: restoration needs a
 * fresh session). It is bumped at restoration, not at suspension, so a stale
 * token still receives ACCOUNT_SUSPENDED while the account is suspended (the
 * #173 contract the client uses to reach the suspension surface), and only
 * stops being valid at all once the account is eligible again.
 */
function restoreIncrements(cfg) {
  return cfg.bumpsCredentialGeneration ? { accountStateVersion: 1, authGeneration: 1 } : { accountStateVersion: 1 };
}

/**
 * Delete the account's sessions bound to credential generations `<= maxGeneration`
 * (absent counts as 0). Generations only increase, so a session issued after
 * the restoration that produced `maxGeneration + 1` can never match.
 */
function deleteSessionsUpToGeneration(targetId, maxGeneration) {
  return Session.deleteMany({ userId: targetId, authGeneration: { $not: { $gt: maxGeneration } } });
}

/** Best-effort, never throws: security does not depend on cleanup (see header). */
async function cleanupSessions(ctx, targetId, maxGeneration) {
  try {
    await runHook("beforeCleanup", { ...ctx, targetId });
    await deleteSessionsUpToGeneration(targetId, maxGeneration);
  } catch (err) {
    console.error("[governance] session cleanup failed (credentials stay invalid by generation)", {
      target: String(targetId),
      phase: ctx.phase,
      name: err?.name,
    });
  }
}

/**
 * Reconciliation / recovery: delete sessions older than the user's CURRENT
 * credential generation. Idempotent and monotonicity-safe: a session created
 * concurrently carries a generation >= the one read here, so it cannot match.
 */
export async function purgeStaleSessions(targetId) {
  requireTargetId(targetId);
  const user = await User.findById(targetId).select("authGeneration");
  const generation = user?.authGeneration ?? 0;
  if (generation <= 0) return { deleted: 0 };
  const result = await Session.deleteMany({ userId: targetId, authGeneration: { $not: { $gte: generation } } });
  return { deleted: result.deletedCount ?? 0 };
}

function toResult(user, event) {
  return {
    id: String(user._id),
    accountState: user.accountState,
    accountStateVersion: user.accountStateVersion,
    restriction: user.accountRestriction
      ? {
          kind: user.accountRestriction.kind,
          expiresAt: user.accountRestriction.expiresAt ?? null,
          safeReason: user.accountRestriction.safeReason ?? null,
        }
      : null,
    // null while the audit event is still pending delivery (ADR-0014): the transition IS committed.
    eventId: event ? String(event._id) : null,
  };
}

// --- apply -----------------------------------------------------------------

/**
 * MUTE an ACTIVE account until `expiresAt` (ADMIN only). Mute is always
 * temporary (ADR-0010 §2). No maximum duration is imposed; the private
 * `reason` is optional.
 */
export async function muteAccount(actorContext, targetId, input = {}, { now = new Date() } = {}) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  requireTargetId(targetId);

  const errors = [];
  const expiresAt = parseExpiry(input.expiresAt, now, errors);
  const reason = optionalText(input.reason, "reason", REASON_MAX_LENGTH, errors);
  const safeReason = optionalText(input.safeReason, "safeReason", SAFE_REASON_MAX_LENGTH, errors);
  if (errors.length > 0) throw validationFailed(errors);

  const restriction = { kind: RESTRICTION_KINDS.TEMPORARY, expiresAt };
  if (safeReason) restriction.safeReason = safeReason;
  const recordErrors = validateAccountRecord({
    accountState: ACCOUNT_STATES.MUTED,
    accountStateChangedAt: now,
    accountRestriction: restriction,
  });
  if (recordErrors.length > 0) throw validationFailed(recordErrors);

  const target = await loadTarget(targetId);
  assertTargetNotProtected(actorContext, target);
  const currentState = target.accountState ?? ACCOUNT_STATES.ACTIVE;
  if (currentState !== ACCOUNT_STATES.ACTIVE) {
    throw invalidState("Only an ACTIVE account can be muted", { accountState: currentState });
  }
  const version = target.accountStateVersion ?? 0;
  await runHook("afterTargetRead", { operation: "mute", targetId });

  // ADR-0014: stage the audit intent BEFORE the write (validates the whole event input) and commit it in
  // the SAME conditional atomic update as the state change. The filter pins `accountStateVersion`, so
  // `version + 1` is exactly the version this write produces, which is what the key is derived from.
  const staged = stageTransitionEvent({
    idempotencyKey: `${GOVERNANCE_ACTIONS.MUTE}:${targetId}:${version + 1}`,
    action: GOVERNANCE_ACTIONS.MUTE,
    actorType: ACTOR_TYPES.USER,
    actor: actorContext.id,
    target: targetId,
    previousState: ACCOUNT_STATES.ACTIVE,
    resultingState: ACCOUNT_STATES.MUTED,
    reason,
    safeReason,
    occurredAt: now,
  });
  const updated = await User.findOneAndUpdate(
    { _id: targetId, ...NOT_ADMIN_FILTER, ...stateFilter(ACCOUNT_STATES.ACTIVE), ...versionFilter(version) },
    {
      $set: {
        accountState: ACCOUNT_STATES.MUTED,
        accountStateChangedAt: now,
        accountRestriction: restriction,
      },
      $inc: { accountStateVersion: 1 },
      ...staged.update,
    },
    { new: true },
  ).select(STATE_PROJECTION);
  if (!updated) throw await diagnoseZeroMatch(targetId);

  const { event } = await settleTransitionEvent(staged);
  return toResult(updated, event);
}

/**
 * HARD_SUSPEND an ACTIVE account (ADMIN only).
 *
 * Input: `{ kind: "TEMPORARY" | "INDEFINITE", expiresAt?, reason, safeReason? }`.
 * `kind` is explicit so an indefinite suspension can never result from merely
 * omitting `expiresAt`: TEMPORARY requires a future `expiresAt`, INDEFINITE
 * forbids it. No maximum duration is imposed. The private `reason` is
 * required (a suspension must be accountable); `safeReason` is the optional
 * user-visible reason.
 *
 * Only an ACTIVE account is eligible. This is a conservative
 * implementation-level safety decision, NOT an ADR-0010 prohibition: ADR-0010
 * leaves unstated restriction-state transitions (including MUTED ->
 * HARD_SUSPENDED) deferred, so none is invented here. DELETION_PENDING and
 * PERMANENTLY_DELETED are separate lifecycle states; suspension of them is
 * likewise not permitted.
 *
 * All refresh sessions are invalidated after the state change. A failure of
 * that cleanup does not undo the suspension: the account is already blocked at
 * every authenticated path and a leftover session is inert (the refresh path
 * rejects and deletes it).
 */
export async function suspendAccount(actorContext, targetId, input = {}, { now = new Date() } = {}) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  requireTargetId(targetId);

  const errors = [];
  const kind = input.kind;
  if (!Object.values(RESTRICTION_KINDS).includes(kind)) {
    errors.push(`kind must be one of ${Object.values(RESTRICTION_KINDS).join(", ")}`);
  }
  let expiresAt;
  if (kind === RESTRICTION_KINDS.TEMPORARY) {
    if (input.expiresAt === undefined || input.expiresAt === null) errors.push("a TEMPORARY suspension requires expiresAt");
    else expiresAt = parseExpiry(input.expiresAt, now, errors);
  } else if (kind === RESTRICTION_KINDS.INDEFINITE && input.expiresAt !== undefined && input.expiresAt !== null) {
    errors.push("an INDEFINITE suspension must not have expiresAt");
  }
  const reason = requiredText(input.reason, "reason", REASON_MAX_LENGTH, errors);
  const safeReason = optionalText(input.safeReason, "safeReason", SAFE_REASON_MAX_LENGTH, errors);
  if (errors.length > 0) throw validationFailed(errors);

  const restriction = { kind };
  if (kind === RESTRICTION_KINDS.TEMPORARY) restriction.expiresAt = expiresAt;
  if (safeReason) restriction.safeReason = safeReason;
  const recordErrors = validateAccountRecord({
    accountState: ACCOUNT_STATES.HARD_SUSPENDED,
    accountStateChangedAt: now,
    accountRestriction: restriction,
  });
  if (recordErrors.length > 0) throw validationFailed(recordErrors);

  const target = await loadTarget(targetId);
  assertTargetNotProtected(actorContext, target);
  const currentState = target.accountState ?? ACCOUNT_STATES.ACTIVE;
  if (currentState !== ACCOUNT_STATES.ACTIVE) {
    throw invalidState("Only an ACTIVE account can be hard-suspended", { accountState: currentState });
  }
  const version = target.accountStateVersion ?? 0;
  await runHook("afterTargetRead", { operation: "suspend", targetId });

  // ADR-0014: stage the audit intent BEFORE the write (validates the whole event input) and commit it in
  // the SAME conditional atomic update as the state change. The filter pins `accountStateVersion`, so
  // `version + 1` is exactly the version this write produces, which is what the key is derived from.
  const staged = stageTransitionEvent({
    idempotencyKey: `${GOVERNANCE_ACTIONS.HARD_SUSPEND}:${targetId}:${version + 1}`,
    action: GOVERNANCE_ACTIONS.HARD_SUSPEND,
    actorType: ACTOR_TYPES.USER,
    actor: actorContext.id,
    target: targetId,
    previousState: ACCOUNT_STATES.ACTIVE,
    resultingState: ACCOUNT_STATES.HARD_SUSPENDED,
    reason,
    safeReason,
    occurredAt: now,
  });
  const updated = await User.findOneAndUpdate(
    { _id: targetId, ...NOT_ADMIN_FILTER, ...stateFilter(ACCOUNT_STATES.ACTIVE), ...versionFilter(version) },
    {
      $set: {
        accountState: ACCOUNT_STATES.HARD_SUSPENDED,
        accountStateChangedAt: now,
        accountRestriction: restriction,
      },
      // ADR-0015 §3: a new suspension starts a new appeal cycle (history lives in GovernanceEvent; the outbox is untouched).
      $unset: { suspensionAppeals: "" },
      $inc: { accountStateVersion: 1 },
      ...staged.update,
    },
    { new: true },
  ).select(STATE_PROJECTION);
  if (!updated) throw await diagnoseZeroMatch(targetId);

  // Bound to the generation at this suspending write: a delayed cleanup here can
  // never delete a session issued after a later restoration (G2).
  const suspendCtx = { phase: "suspend", mode: "suspend", label: SUSPENSION.label };
  await runHook("afterFlip", { ...suspendCtx, targetId });
  await cleanupSessions(suspendCtx, targetId, updated.authGeneration ?? 0);

  const { event } = await settleTransitionEvent(staged);
  return toResult(updated, event);
}

// --- restoration (one protocol for Admin lift, request/login expiry, sweep) ----

/**
 * The single restoration core. read -> ONE conditional atomic update -> cleanup
 * -> event. Only the actor whose conditional update wins proceeds past it; a
 * loser deletes nothing (G1). `mode`:
 *  - "admin": ADMIN lift; preconditions reported as INVALID_STATE, a lost race
 *    as the existing state-race/not-found errors.
 *  - "expiry": SYSTEM; not-due / not-in-state / lost race all return
 *    `{ lifted: false }`.
 */
async function restoreAccount(cfg, targetId, { mode, actorContext = null, reason, now, appeal = null }) {
  // Appeals exist only for suspensions (ADR-0015): the read carries them so the write can pin the observed appeal state.
  const withAppeals = cfg === SUSPENSION;
  const target = await User.findById(targetId).select(withAppeals ? `${STATE_PROJECTION} +suspensionAppeals` : STATE_PROJECTION);
  const state = target ? (target.accountState ?? ACCOUNT_STATES.ACTIVE) : undefined;

  let expiredAt;
  let decided; // the open appeal being accepted (mode "appeal")
  if (mode === "expiry") {
    if (!target || state !== cfg.state || !isRestrictionExpired(target.accountRestriction, now)) {
      return { lifted: false };
    }
    expiredAt = target.accountRestriction.expiresAt;
  } else {
    if (!target) throw notFound("Account not found");
    assertTargetNotProtected(actorContext, target);
    if (state !== cfg.state) {
      throw invalidState(`Only a ${cfg.state} account can have its ${cfg.label} lifted`, { accountState: state });
    }
    if (mode === "appeal") {
      if (!isSuspensionEffective(target.accountRestriction, now)) {
        await resolveEndedSuspension(targetId, now);
        throw invalidState("The suspension has ended; there is nothing left to decide", { reason: "SUSPENSION_ENDED" });
      }
      decided = (target.suspensionAppeals ?? []).find((a) => String(a._id) === String(appeal.appealId));
      if (!decided) throw notFound("Appeal not found");
      if (decided.status !== "OPEN") throw invalidState("The appeal is not open", { reason: "APPEAL_NOT_OPEN" });
    }
  }
  const version = target.accountStateVersion ?? 0;
  const open = withAppeals ? findOpenAppeal(target) : undefined; // the appeal this restoration closes (or accepts)
  const ctx = { phase: "restore", mode, label: cfg.label };
  await runHook("afterRead", { ...ctx, targetId });

  const filter = { _id: targetId, ...stateFilter(cfg.state), ...versionFilter(version) };
  // Product lifts pin the role too (ADR-0012 D8); SYSTEM expiry may lift an Admin's restriction (D2).
  if (mode !== "expiry") Object.assign(filter, NOT_ADMIN_FILTER);
  if (mode === "expiry") {
    filter["accountRestriction.kind"] = RESTRICTION_KINDS.TEMPORARY;
    filter["accountRestriction.expiresAt"] = { $lte: now };
  }
  if (mode === "appeal") filter.$and = [effectiveSuspensionFilter(now)]; // expiry precedence (ADR-0015 §5)
  if (withAppeals) {
    // Pin the OBSERVED appeal state (ADR-0015 §5): the exact OPEN appeal, or "no OPEN appeal". An appeal submitted
    // or decided between the read and this write makes it match zero documents instead of leaving it inconsistent.
    filter.suspensionAppeals = open
      ? { $elemMatch: { _id: open._id, status: "OPEN" } }
      : { $not: { $elemMatch: { status: "OPEN" } } };
  }

  const occurredAt = mode === "expiry" ? expiredAt : now;
  const actorFields =
    mode === "expiry" ? { actorType: ACTOR_TYPES.SYSTEM } : { actorType: ACTOR_TYPES.USER, actor: actorContext.id };
  const appealRef = open ? [{ type: APPEAL_REF, id: open._id }] : undefined;
  // ADR-0014/0015: stage ALL audit intents BEFORE the write (validates every input) and commit them in the SAME
  // conditional atomic update as the state change. The filter pins `accountStateVersion`, so `version + 1` is exactly
  // the version this write produces, which the lift key derives from. Every restoration emits SUSPENSION_LIFTED; an
  // appeal closed or accepted by it adds one APPEAL_RESOLVED keyed by the appeal id (no version change on its own).
  const inputs = [
    {
      idempotencyKey: `${cfg.liftAction}:${targetId}:${version + 1}`,
      action: cfg.liftAction,
      ...actorFields,
      target: targetId,
      previousState: cfg.state,
      resultingState: ACCOUNT_STATES.ACTIVE,
      ...(reason && mode === "admin" ? { reason } : {}),
      ...(appealRef ? { references: appealRef } : {}),
      occurredAt,
    },
  ];
  const set = { accountState: ACCOUNT_STATES.ACTIVE, accountStateChangedAt: now };
  let arrayFilters;
  if (open) {
    const accepting = mode === "appeal";
    inputs.push({
      idempotencyKey: `${GOVERNANCE_ACTIONS.APPEAL_RESOLVED}:${targetId}:${open._id}`,
      action: GOVERNANCE_ACTIONS.APPEAL_RESOLVED,
      ...actorFields,
      target: targetId,
      previousState: ACCOUNT_STATES.HARD_SUSPENDED,
      resultingState: ACCOUNT_STATES.ACTIVE,
      outcome: accepting ? APPEAL_OUTCOMES.ACCEPTED : APPEAL_OUTCOMES.WITHDRAWN,
      ...(accepting && appeal.note ? { reason: appeal.note } : {}),
      ...(accepting
        ? {
            remediationRequested: appeal.remediation.requested,
            ...(appeal.remediation.instructions ? { remediationInstructions: appeal.remediation.instructions } : {}),
          }
        : {}),
      references: appealRef,
      occurredAt,
    });
    arrayFilters = [{ "open._id": open._id }];
    set["suspensionAppeals.$[open].status"] = accepting ? "ACCEPTED" : "WITHDRAWN";
    set["suspensionAppeals.$[open].decidedAt"] = occurredAt;
    if (mode !== "expiry") set["suspensionAppeals.$[open].decidedBy"] = actorContext.id;
    if (accepting) {
      if (appeal.note) set["suspensionAppeals.$[open].decisionNote"] = appeal.note;
      set["suspensionAppeals.$[open].remediation"] = appeal.remediation;
    }
  }
  const { staged, update: outbox } = stageTransitionEvents(inputs);

  const updated = await User.findOneAndUpdate(
    filter,
    {
      $set: set,
      $unset: { accountRestriction: "" },
      $inc: restoreIncrements(cfg),
      ...outbox,
    },
    { new: true, ...(arrayFilters ? { arrayFilters } : {}) },
  ).select(STATE_PROJECTION);

  if (!updated) {
    if (mode === "expiry") return { lifted: false }; // lost: no cleanup, no event (G1)
    if (mode === "appeal") throw await diagnoseAppealZeroMatch(targetId, now);
    throw await diagnoseZeroMatch(targetId);
  }

  await runHook("afterFlip", { ...ctx, targetId });
  if (cfg.invalidatesSessionsOnRestore) {
    // The generation being restored is the value BEFORE this write's bump.
    await cleanupSessions(ctx, targetId, (updated.authGeneration ?? 1) - 1);
  }

  const settled = await settleTransitionEvents(staged);
  if (mode === "appeal") {
    return { ...toResult(updated, settled[0].event), appealId: String(open._id), appealStatus: "ACCEPTED" };
  }
  return mode === "admin" ? toResult(updated, settled[0].event) : { lifted: true };
}

/**
 * ADR-0015 §5: a zero-match on an appeal decision never infers FORBIDDEN. If the suspension has meanwhile ended, expiry
 * wins (best-effort persistence) and the caller sees SUSPENSION_ENDED; otherwise it is a state race.
 */
async function diagnoseAppealZeroMatch(targetId, now) {
  const user = await User.findById(targetId).select("accountState accountRestriction");
  if (!user) return notFound("Account not found");
  if ((user.accountState ?? ACCOUNT_STATES.ACTIVE) === ACCOUNT_STATES.HARD_SUSPENDED && !isSuspensionEffective(user.accountRestriction, now)) {
    await resolveEndedSuspension(targetId, now);
    return invalidState("The suspension has ended; there is nothing left to decide", { reason: "SUSPENSION_ENDED" });
  }
  return stateRace("The appeal or the account changed before the operation completed; reload and retry");
}

/** Bounded re-attempts when an expiry write matches nothing but nobody has resolved the expiry yet. */
export const SUSPENSION_EXPIRY_ATTEMPTS = 3;

/**
 * Resolve an ENDED temporary suspension and CONFIRM the outcome (ADR-0015 §5). Shared by the owner status read, submit
 * and the Admin decisions so they all behave identically when they meet an expired suspension. Exactly three outcomes:
 *
 *  1. `{ outcome: "resolved" }`          this call's conditional restoration write committed.
 *  2. `{ outcome: "already_resolved" }`  a legitimate lost race (another request, login or sweep got there first) OR there
 *                                        was nothing to do: confirmed by an authoritative RE-READ, never assumed.
 *  3. throws `SERVICE_UNAVAILABLE`       persistence failed, or the outcome could not be established (the write kept
 *                                        matching nothing while the suspension was still ended and still in force).
 *
 * A zero-match write is NOT treated as a failure by itself (it is usually a lost race), and an exception is NEVER swallowed
 * into "no change": the caller must not answer from a stale read as if expiry had been handled. ADR-0014 is untouched: the
 * restoration core stages the audit intents in the same atomic write and settles them afterwards (a delivery failure there is
 * deferred and recoverable, never an error here).
 */
export async function resolveEndedSuspension(targetId, now = new Date()) {
  const unavailable = (error, phase) => {
    console.error("[governance] suspension expiry could not be confirmed", { target: String(targetId), phase, name: error?.name });
    return serviceUnavailable("The suspension status could not be confirmed. Please retry.", { phase });
  };
  for (let attempt = 1; attempt <= SUSPENSION_EXPIRY_ATTEMPTS; attempt += 1) {
    let result;
    try {
      result = await restoreAccount(SUSPENSION, targetId, { mode: "expiry", now });
    } catch (error) {
      throw unavailable(error, "write");
    }
    if (result?.lifted) return { outcome: "resolved" };

    // Lost race, or nothing to do: confirm from authoritative state before believing either.
    let fresh;
    try {
      fresh = await User.findById(targetId).select("accountState accountRestriction");
    } catch (error) {
      throw unavailable(error, "re-read");
    }
    const stillEnded =
      fresh &&
      (fresh.accountState ?? ACCOUNT_STATES.ACTIVE) === ACCOUNT_STATES.HARD_SUSPENDED &&
      isRestrictionExpired(fresh.accountRestriction, now);
    if (!stillEnded) return { outcome: "already_resolved" };
    // Still ended and still suspended although our write matched nothing (e.g. a pinned field changed): retry, bounded.
  }
  throw unavailable(new Error("expiry not confirmed"), "unconfirmed");
}

/** ADR-0015 text fields use the ADR-0007 note normalization (NFC, control/bidi stripped, <= 2000 chars). */
export function appealText(raw, field, { required = false } = {}, errors) {
  const parsed = parseNote(raw, { required });
  if (!parsed.ok) {
    errors.push(parsed.problem.replace(/^note/, field));
    return undefined;
  }
  return parsed.value;
}

/**
 * ACCEPT an open suspension appeal (ADMIN only; ADR-0015). The decision, the restoration (ACTIVE, credential generation
 * bump, session cleanup by the winner) and both audit intents commit in ONE conditional write. Remediation is a
 * non-blocking recorded expectation: acceptance never waits for it.
 */
export async function acceptSuspensionAppeal(actorContext, targetId, appealId, input = {}, { now = new Date() } = {}) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  requireTargetId(targetId);
  requireTargetId(appealId);
  await requireActiveAdmin(actorContext);
  const errors = [];
  const note = appealText(input.note, "note", {}, errors);
  const remediation = parseRemediation(input.remediation, errors);
  if (errors.length > 0) throw validationFailed(errors);
  return restoreAccount(SUSPENSION, targetId, { mode: "appeal", actorContext, now, appeal: { appealId, note, remediation } });
}

/**
 * REJECT an open suspension appeal (ADMIN only; ADR-0015). The account stays HARD_SUSPENDED: no state, version or
 * credential-generation change. The decision and its audit intent commit in ONE conditional write.
 */
export async function rejectSuspensionAppeal(actorContext, targetId, appealId, input = {}, { now = new Date() } = {}) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  requireTargetId(targetId);
  requireTargetId(appealId);
  await requireActiveAdmin(actorContext);
  const errors = [];
  const note = appealText(input.note, "note", { required: true }, errors);
  if (errors.length > 0) throw validationFailed(errors);

  const target = await User.findById(targetId).select(`${STATE_PROJECTION} +suspensionAppeals`);
  if (!target) throw notFound("Account not found");
  assertTargetNotProtected(actorContext, target);
  if ((target.accountState ?? ACCOUNT_STATES.ACTIVE) !== ACCOUNT_STATES.HARD_SUSPENDED) {
    throw invalidState("Only a HARD_SUSPENDED account has appeals to decide", { accountState: target.accountState });
  }
  if (!isSuspensionEffective(target.accountRestriction, now)) {
    await resolveEndedSuspension(targetId, now);
    throw invalidState("The suspension has ended; there is nothing left to decide", { reason: "SUSPENSION_ENDED" });
  }
  const appeal = (target.suspensionAppeals ?? []).find((a) => String(a._id) === String(appealId));
  if (!appeal) throw notFound("Appeal not found");
  if (appeal.status !== "OPEN") throw invalidState("The appeal is not open", { reason: "APPEAL_NOT_OPEN" });
  const version = target.accountStateVersion ?? 0;
  const ctx = { phase: "restore", mode: "appeal-reject", label: "suspension" };
  await runHook("afterRead", { ...ctx, targetId });

  const staged = stageTransitionEvent({
    idempotencyKey: `${GOVERNANCE_ACTIONS.APPEAL_RESOLVED}:${targetId}:${appeal._id}`,
    action: GOVERNANCE_ACTIONS.APPEAL_RESOLVED,
    actorType: ACTOR_TYPES.USER,
    actor: actorContext.id,
    target: targetId,
    previousState: ACCOUNT_STATES.HARD_SUSPENDED,
    resultingState: ACCOUNT_STATES.HARD_SUSPENDED,
    outcome: APPEAL_OUTCOMES.REJECTED,
    reason: note,
    references: [{ type: APPEAL_REF, id: appeal._id }],
    occurredAt: now,
  });
  const updated = await User.findOneAndUpdate(
    {
      _id: targetId,
      ...NOT_ADMIN_FILTER,
      ...stateFilter(ACCOUNT_STATES.HARD_SUSPENDED),
      ...versionFilter(version),
      $and: [effectiveSuspensionFilter(now)],
      suspensionAppeals: { $elemMatch: { _id: appeal._id, status: "OPEN" } },
    },
    {
      $set: {
        "suspensionAppeals.$[a].status": "REJECTED",
        "suspensionAppeals.$[a].decidedAt": now,
        "suspensionAppeals.$[a].decidedBy": actorContext.id,
        "suspensionAppeals.$[a].decisionNote": note,
      },
      ...staged.update,
    },
    { new: true, arrayFilters: [{ "a._id": appeal._id }] },
  ).select(STATE_PROJECTION);
  if (!updated) throw await diagnoseAppealZeroMatch(targetId, now);

  const { event } = await settleTransitionEvent(staged);
  return { ...toResult(updated, event), appealId: String(appeal._id), appealStatus: "REJECTED" };
}

/** `{ requested: boolean, instructions? }`; instructions required iff requested (ADR-0015 §2). Absent = not requested. */
export function parseRemediation(value, errors) {
  if (value === undefined || value === null) return { requested: false };
  if (typeof value !== "object" || Array.isArray(value) || typeof value.requested !== "boolean") {
    errors.push("remediation must be { requested: boolean, instructions?: text }");
    return { requested: false };
  }
  const instructions = appealText(value.instructions, "remediation.instructions", {}, errors);
  if (value.requested && !instructions) errors.push("remediation.instructions is required when remediation is requested");
  if (!value.requested && instructions) errors.push("remediation.instructions must be absent when remediation is not requested");
  return value.requested ? { requested: true, instructions } : { requested: false };
}

async function liftRestriction(cfg, actorContext, targetId, input, now) {
  requireActor(actorContext);
  requireRole(actorContext, "ADMIN");
  requireTargetId(targetId);

  const errors = [];
  const reason = optionalText(input.reason, "reason", REASON_MAX_LENGTH, errors);
  if (errors.length > 0) throw validationFailed(errors);

  return restoreAccount(cfg, targetId, { mode: "admin", actorContext, reason, now });
}

/** Lift a MUTE early (ADMIN only). The target must currently be MUTED. */
export function liftMute(actorContext, targetId, input = {}, { now = new Date() } = {}) {
  return liftRestriction(MUTE, actorContext, targetId, input, now);
}

/** Lift a HARD_SUSPENDED state early (ADMIN only). The target must currently be HARD_SUSPENDED. */
export function liftSuspension(actorContext, targetId, input = {}, { now = new Date() } = {}) {
  return liftRestriction(SUSPENSION, actorContext, targetId, input, now);
}

// --- expiry (server-side) -----------------------------------------------------

/**
 * Persist the lift of a restriction that has expired (SYSTEM actor), through the
 * same restoration core as an Admin lift. Idempotent and race-safe; INDEFINITE
 * restrictions never match. `occurredAt` is the restriction's `expiresAt`.
 * Returns `{ lifted: boolean }`.
 */
async function expireRestrictionIfDue(cfg, targetId, now) {
  requireTargetId(targetId);
  return restoreAccount(cfg, targetId, { mode: "expiry", now });
}

export const expireMuteIfDue = (targetId, { now = new Date() } = {}) => expireRestrictionIfDue(MUTE, targetId, now);
export const expireSuspensionIfDue = (targetId, { now = new Date() } = {}) =>
  expireRestrictionIfDue(SUSPENSION, targetId, now);

/** Expire whichever restriction the account currently carries (request-path hook). */
export async function expireAccountRestrictionIfDue(targetId, { now = new Date() } = {}) {
  const target = await User.findById(targetId).select("accountState");
  if (target?.accountState === ACCOUNT_STATES.MUTED) return expireRestrictionIfDue(MUTE, targetId, now);
  if (target?.accountState === ACCOUNT_STATES.HARD_SUSPENDED) return expireRestrictionIfDue(SUSPENSION, targetId, now);
  return { lifted: false };
}

async function sweep(cfg, { now, limit }) {
  const due = await User.find({
    accountState: cfg.state,
    "accountRestriction.expiresAt": { $lte: now },
  })
    .select("_id")
    .limit(limit)
    .lean();
  let lifted = 0;
  for (const { _id } of due) {
    if ((await expireRestrictionIfDue(cfg, _id, now)).lifted) lifted += 1;
  }
  return { examined: due.length, lifted };
}

/**
 * Housekeeping sweeps via the `account_restriction_expiry` access path.
 * Enforcement never depends on them (effective state is computed per request
 * and at login); they only tidy stored state and history for accounts that do
 * not return. Nothing schedules them yet.
 */
export const liftExpiredMutes = ({ now = new Date(), limit = 100 } = {}) => sweep(MUTE, { now, limit });
export const liftExpiredSuspensions = ({ now = new Date(), limit = 100 } = {}) => sweep(SUSPENSION, { now, limit });
