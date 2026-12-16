/**
 * Resolution-dispute facts and limits (ADR-0008 §5).
 *
 * Disputes are derived from append-only Issue.disputeHistory. This module is
 * pure: it neither authorizes a mutation nor performs persistence.
 */

export const DISPUTE_LIMITS = Object.freeze({
  MAX_OPEN_PER_USER_PER_CYCLE: 1,
  MAX_OPEN_PER_CYCLE: 5,
  MAX_RAISED_PER_ISSUE: 20,
});

export const DISPUTE_EVENT_TYPES = Object.freeze([
  "raised",
  "dismissed",
  "upheld",
  "closed_verified",
]);

const CLOSING_TYPES = new Set(["dismissed", "upheld", "closed_verified"]);
const idOf = (value) => (value == null ? null : String(value._id ?? value));

/**
 * Returns the current resolved cycle, identified by the index of the exact
 * in_progress -> resolved statusHistory entry. A malformed or stale history
 * cannot silently invent a resolver or resolution reference.
 */
export function currentResolution(issue) {
  if (!issue || issue.status !== "resolved") return null;
  const history = Array.isArray(issue.statusHistory) ? issue.statusHistory : [];
  const resolutionRef = history.length - 1;
  const entry = history[resolutionRef];
  if (!entry || entry.fromStatus !== "in_progress" || entry.toStatus !== "resolved") {
    return null;
  }
  const resolverId = idOf(entry.actor);
  if (!resolverId) return null;
  return { resolutionRef, resolverId };
}

/**
 * Reconstructs currently-open disputes by replaying the append-only event log.
 * A closing event closes only the matching disputeId; old cycles remain
 * auditable and are not confused with the current resolution.
 */
export function deriveOpenDisputes(issue) {
  const open = new Map();
  const history = Array.isArray(issue?.disputeHistory) ? issue.disputeHistory : [];

  for (const event of history) {
    const disputeId = idOf(event?.disputeId);
    if (!disputeId) continue;
    if (event.type === "raised") {
      open.set(disputeId, { ...event, disputeId });
    } else if (CLOSING_TYPES.has(event.type)) {
      open.delete(disputeId);
    }
  }

  return [...open.values()];
}

export function openDisputesForResolution(issue, resolutionRef) {
  return deriveOpenDisputes(issue).filter((event) => event.resolutionRef === resolutionRef);
}

/** True only when a signed-in non-resolver can still raise within every cap. */
export function canRaiseDispute(issue, actor) {
  const resolution = currentResolution(issue);
  if (!resolution || !actor?.id || idOf(actor.id) === resolution.resolverId) return false;

  const raisedCount = (issue.disputeHistory ?? []).filter((event) => event.type === "raised").length;
  if (raisedCount >= DISPUTE_LIMITS.MAX_RAISED_PER_ISSUE) return false;

  const open = openDisputesForResolution(issue, resolution.resolutionRef);
  if (open.length >= DISPUTE_LIMITS.MAX_OPEN_PER_CYCLE) return false;
  return !open.some((event) => idOf(event.actor) === idOf(actor.id));
}

/** EXPERT/ADMIN may dismiss an open dispute, except the resolver of its cycle. */
export function canDismissDispute(issue, actor) {
  const resolution = currentResolution(issue);
  if (!resolution || !actor?.id || idOf(actor.id) === resolution.resolverId) return false;
  if (actor.role !== "EXPERT" && actor.role !== "ADMIN") return false;
  return openDisputesForResolution(issue, resolution.resolutionRef).length > 0;
}
