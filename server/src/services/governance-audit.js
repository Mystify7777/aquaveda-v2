import { User } from "../models/User.js";
import { validateGovernanceEventInput } from "../domain/governance-event.js";
import { recordGovernanceEvent } from "./governance-event.service.js";
import { DomainError, DomainErrorCode } from "./errors.js";

/**
 * Durable audit protocol for account-state transitions (ADR-0014, #204).
 *
 * THE problem: a transition is a conditional atomic write on `User` plus a row
 * in `GovernanceEvent`. Two collections, no transaction (ADR-0006; transaction
 * support is not a verified deployment prerequisite), so a crash between them
 * used to leave a committed state change with no audit event, and the event's
 * content (private reason, actor, safeReason) was not recoverable from state.
 *
 * THE protocol is deliberately TWO explicit steps plus a recovery loop; it is
 * not hidden behind one helper, because a one-call "record event" would
 * silently reintroduce the gap.
 *
 *   1. `stageTransitionEvent(input)` BEFORE the state write. Validates the whole
 *      event input (a deterministic error now fails before any state change)
 *      and returns the `$push` fragment for the outbox.
 *   2. Merge `staged.update` into the SAME conditional `findOneAndUpdate` that
 *      changes state. State, `accountStateVersion` and the audit intent commit
 *      in one single-document write, atomic on every topology. The intent
 *      exists if and only if the transition committed; a lost race matches zero
 *      documents and therefore stages nothing.
 *   3. `settleTransitionEvent(staged)` AFTER the write. Idempotent event insert,
 *      then `$pull` of the intent. It NEVER throws for a delivery failure: the
 *      transition is committed and its intent durable, so the operation
 *      succeeded and the event follows (the caller reports `eventId: null`).
 *   4. `recoverPendingGovernanceEvents` re-delivers whatever is still in an
 *      outbox: at process start and on an interval
 *      (`startGovernanceAuditRecovery`), safe to repeat and to run concurrently.
 *
 * Delivery is at-least-once into an idempotent sink: the unique
 * `idempotencyKey` (derived from the pinned `accountStateVersion`) plus
 * `recordGovernanceEvent`'s "same key and same content returns the existing
 * event" rule make a duplicate a no-op. A same-key/different-content conflict
 * (never expected) is POISON: not retried, kept and flagged, counted in the
 * stats; never overwritten, no event invented.
 *
 * Rules for every future caller (#176/#177/#178/#180, Operator tools): derive
 * the key from the pinned version, stage BEFORE the write, merge the fragment
 * into the same conditional update, settle AFTER, and never insert a
 * GovernanceEvent directly for a state change. See ADR-0014.
 */

export const EVENT_WRITE_ATTEMPTS = 3;
export const RECOVERY_INTERVAL_MS = 60_000;
export const RECOVERY_BATCH_SIZE = 100;

/**
 * Accounts that still hold deliverable (non-poison) intents. The first predicate
 * implies the partial index's filter, so the planner uses
 * `user_governance_outbox_pending` instead of scanning every account. Exported so
 * the index test exercises THIS filter, not a copy.
 */
export const RECOVERABLE_FILTER = Object.freeze({
  "governanceOutbox.key": { $exists: true },
  governanceOutbox: { $elemMatch: { poison: { $ne: true } } },
});

/**
 * Test seams (inert unless set). A hook that throws simulates the process dying
 * at that boundary: it is NOT caught by the delivery error handling.
 *  - beforeDelivery({ key })   state + intent committed, nothing delivered yet
 *  - afterEventInsert({ key }) event durable, intent not yet removed
 *  - afterPull({ key })        intent removed (protocol complete)
 */
export const governanceAuditTestHooks = {
  beforeDelivery: undefined,
  afterEventInsert: undefined,
  afterPull: undefined,
};

async function runHook(name, ctx) {
  const hook = governanceAuditTestHooks[name];
  if (hook) await hook(ctx);
}

const isPermanent = (err) =>
  err?.code === DomainErrorCode.VALIDATION_FAILED || err?.details?.reason === "IDEMPOTENCY_KEY_CONFLICT";

/** Step 1: validate and build the outbox fragment. Call BEFORE the state write. */
export function stageTransitionEvent(input, { now = new Date() } = {}) {
  const errors = validateGovernanceEventInput(input);
  if (errors.length > 0) {
    throw new DomainError(DomainErrorCode.VALIDATION_FAILED, "Invalid governance event", { errors });
  }
  const entry = {
    key: input.idempotencyKey,
    action: input.action,
    actorType: input.actorType,
    previousState: input.previousState,
    resultingState: input.resultingState,
    occurredAt: input.occurredAt ?? now,
    enqueuedAt: now,
  };
  if (input.actor !== undefined && input.actor !== null) entry.actor = input.actor;
  if (typeof input.reason === "string") entry.reason = input.reason;
  if (typeof input.safeReason === "string") entry.safeReason = input.safeReason;
  if (Array.isArray(input.references) && input.references.length > 0) {
    entry.references = input.references.map((r) => ({ type: r.type, id: r.id }));
  }
  copyAppealFields(input, entry);
  return { key: entry.key, target: input.target, entry, update: { $push: { governanceOutbox: entry } } };
}

/**
 * ADR-0015 §4: several intents for ONE account committed by ONE conditional update (e.g. SUSPENSION_LIFTED +
 * APPEAL_RESOLVED). Validates ALL inputs before returning (an invalid one throws before any state write), builds a single
 * `$push` with `$each` (shared `enqueuedAt`, array order preserved; the recovery sort is stable so order is kept) and returns
 * the per-event staged objects for `settleTransitionEvents`.
 */
export function stageTransitionEvents(inputs, { now = new Date() } = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new DomainError(DomainErrorCode.VALIDATION_FAILED, "stageTransitionEvents requires at least one event");
  }
  const staged = inputs.map((input) => stageTransitionEvent(input, { now }));
  if (new Set(staged.map((s) => s.key)).size !== staged.length || new Set(staged.map((s) => String(s.target))).size !== 1) {
    throw new DomainError(DomainErrorCode.VALIDATION_FAILED, "staged events must have distinct keys and one target");
  }
  // One intent keeps the plain single-entry shape (identical to `stageTransitionEvent`); several use `$each`.
  const pushed = staged.length === 1 ? staged[0].entry : { $each: staged.map((s) => s.entry) };
  return { staged, update: { $push: { governanceOutbox: pushed } } };
}

/** Appeal outcome/remediation fields, copied identically for staging and for delivery (ADR-0015 §4). */
function copyAppealFields(from, to) {
  if (typeof from.outcome === "string") to.outcome = from.outcome;
  if (typeof from.remediationRequested === "boolean") to.remediationRequested = from.remediationRequested;
  if (typeof from.remediationInstructions === "string") to.remediationInstructions = from.remediationInstructions;
}

function entryToInput(targetId, entry) {
  const input = {
    idempotencyKey: entry.key,
    action: entry.action,
    actorType: entry.actorType,
    target: targetId,
    previousState: entry.previousState,
    resultingState: entry.resultingState,
    occurredAt: entry.occurredAt,
  };
  if (entry.actor !== undefined && entry.actor !== null) input.actor = entry.actor;
  if (typeof entry.reason === "string") input.reason = entry.reason;
  if (typeof entry.safeReason === "string") input.safeReason = entry.safeReason;
  if (Array.isArray(entry.references) && entry.references.length > 0) {
    input.references = entry.references.map((r) => ({ type: r.type, id: r.id }));
  }
  copyAppealFields(entry, input);
  return input;
}

/** Best-effort delivery bookkeeping: the error NAME only, never a message. Never throws. */
async function noteFailure(targetId, key, err, permanent) {
  try {
    await User.updateOne(
      { _id: targetId, "governanceOutbox.key": key },
      {
        $inc: { "governanceOutbox.$.attempts": 1 },
        $set: {
          "governanceOutbox.$.lastAttemptAt": new Date(),
          "governanceOutbox.$.lastError": String(err?.name ?? "Error").slice(0, 100),
          ...(permanent ? { "governanceOutbox.$.poison": true } : {}),
        },
      },
    );
  } catch {
    // bookkeeping must never mask the delivery failure it describes
  }
}

/**
 * One delivery attempt: idempotent event insert, then `$pull` the intent.
 * Returns `{ ok, event?, pulled?, permanent?, error? }`; never throws except
 * from a test hook (a simulated crash).
 */
async function attemptDelivery(targetId, entry) {
  await runHook("beforeDelivery", { key: entry.key });

  let event;
  try {
    ({ event } = await recordGovernanceEvent(entryToInput(targetId, entry)));
  } catch (error) {
    const permanent = isPermanent(error);
    await noteFailure(targetId, entry.key, error, permanent);
    return { ok: false, permanent, error };
  }
  await runHook("afterEventInsert", { key: entry.key });

  try {
    await User.updateOne({ _id: targetId }, { $pull: { governanceOutbox: { key: entry.key } } });
  } catch (error) {
    // The event is durable; the intent stays and the next recovery pull removes it.
    await noteFailure(targetId, entry.key, error, false);
    return { ok: true, event, pulled: false, error };
  }
  await runHook("afterPull", { key: entry.key });
  return { ok: true, event, pulled: true };
}

/**
 * Step 3: deliver the staged intent after the state write. Bounded in-process
 * retries, then the durable intent is left for recovery. Never throws for a
 * delivery failure.
 */
export async function settleTransitionEvent(staged) {
  let last;
  for (let attempt = 1; attempt <= EVENT_WRITE_ATTEMPTS; attempt += 1) {
    last = await attemptDelivery(staged.target, staged.entry);
    if (last.ok) return { event: last.event, deferred: false };
    if (last.permanent) break; // deterministic failure; retrying cannot help
  }
  console.error(
    last?.permanent
      ? "[governance-audit] POISON: audit intent cannot be delivered (kept, flagged, not retried)"
      : "[governance-audit] audit event delivery deferred; durable intent retained for recovery",
    { action: staged.entry.action, target: String(staged.target), key: staged.key, name: last?.error?.name },
  );
  return { event: null, deferred: true };
}

/**
 * Settles several staged events of one write (ADR-0015 §4), independently and in order. Never throws for a delivery
 * failure; one failing event never blocks another (each is idempotent on its own key). Returns one result per event.
 */
export async function settleTransitionEvents(stagedList) {
  const results = [];
  for (const staged of stagedList) results.push(await settleTransitionEvent(staged));
  return results;
}

/**
 * Step 4: re-deliver every pending intent (oldest first per account). Idempotent
 * and safe to repeat or run concurrently. Poison entries are skipped (counted
 * by the stats, kept for investigation).
 */
export async function recoverPendingGovernanceEvents({ limit = RECOVERY_BATCH_SIZE } = {}) {
  const users = await User.find(RECOVERABLE_FILTER).select("+governanceOutbox").limit(limit).lean();

  const result = { accounts: users.length, delivered: 0, deferred: 0, poison: 0 };
  for (const user of users) {
    const entries = [...(user.governanceOutbox ?? [])].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    for (const entry of entries) {
      if (entry.poison) continue;
      const attempt = await attemptDelivery(user._id, entry);
      if (attempt.ok) result.delivered += 1;
      else if (attempt.permanent) result.poison += 1;
      else result.deferred += 1;
    }
  }
  return result;
}

/** Monitoring signal: how much audit work is outstanding and how old it is. */
export async function getGovernanceOutboxStats({ now = new Date() } = {}) {
  const [row] = await User.aggregate([
    { $match: { "governanceOutbox.key": { $exists: true } } },
    { $unwind: "$governanceOutbox" },
    {
      $group: {
        _id: null,
        pending: { $sum: 1 },
        poison: { $sum: { $cond: [{ $eq: ["$governanceOutbox.poison", true] }, 1, 0] } },
        oldestEnqueuedAt: { $min: "$governanceOutbox.enqueuedAt" },
      },
    },
  ]);
  if (!row) return { pending: 0, poison: 0, oldestEnqueuedAt: null, oldestAgeMs: 0 };
  return {
    pending: row.pending,
    poison: row.poison,
    oldestEnqueuedAt: row.oldestEnqueuedAt,
    oldestAgeMs: Math.max(0, now.getTime() - row.oldestEnqueuedAt.getTime()),
  };
}

/**
 * Process-level recovery loop: one run immediately (crash recovery after a
 * restart) and then every `intervalMs`. Ticks never overlap within a process;
 * several processes may run it concurrently (delivery is idempotent). Logs a
 * warning while anything is pending or poisoned. `stop()` waits for an
 * in-flight tick.
 */
export function startGovernanceAuditRecovery({
  intervalMs = RECOVERY_INTERVAL_MS,
  runImmediately = true,
  logger = console,
} = {}) {
  let current = null;
  let stopped = false;

  const tick = () => {
    if (stopped || current) return current ?? Promise.resolve(null);
    current = (async () => {
      try {
        const result = await recoverPendingGovernanceEvents();
        const stats = await getGovernanceOutboxStats();
        if (result.delivered > 0) logger.info?.("[governance-audit] recovered pending audit events", result);
        if (stats.pending > 0) logger.warn?.("[governance-audit] audit events still pending", stats);
        return { result, stats };
      } catch (error) {
        logger.error?.("[governance-audit] recovery tick failed", { name: error?.name });
        return null;
      } finally {
        current = null;
      }
    })();
    return current;
  };

  if (runImmediately) void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();

  return {
    tick,
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (current) await current;
    },
  };
}
