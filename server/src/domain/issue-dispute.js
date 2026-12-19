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
export function resolverAtResolutionRef(issue, resolutionRef) {
  if (!Number.isInteger(resolutionRef) || resolutionRef < 0) return null;
  const entry = issue?.statusHistory?.[resolutionRef];
  if (!entry || entry.fromStatus !== "in_progress" || entry.toStatus !== "resolved") return null;
  return idOf(entry.actor);
}

export function currentResolution(issue) {
  if (!issue || issue.status !== "resolved") return null;
  const history = Array.isArray(issue.statusHistory) ? issue.statusHistory : [];
  const resolutionRef = history.length - 1;
  const resolverId = resolverAtResolutionRef(issue, resolutionRef);
  return resolverId ? { resolutionRef, resolverId } : null;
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
      // Mongoose subdocuments expose schema fields through getters, but object
      // spread copies their internal state rather than those fields. Convert
      // before retaining the event so actor/resolutionRef remain available to
      // service authorization and per-cycle filtering.
      const plainEvent = typeof event.toObject === "function" ? event.toObject() : event;
      open.set(disputeId, { ...plainEvent, disputeId });
    } else if (CLOSING_TYPES.has(event.type)) {
      open.delete(disputeId);
    }
  }

  return [...open.values()];
}

export function openDisputesForResolution(issue, resolutionRef) {
  return deriveOpenDisputes(issue).filter((event) => event.resolutionRef === resolutionRef);
}

/**
 * Shared decision used by both workflow capability projection and the
 * mutation service. Returning the facts avoids re-deriving cycle/cap rules in
 * two separate authorization paths.
 */
export function assessRaiseDispute(issue, actor) {
  const resolution = currentResolution(issue);
  if (!resolution || !actor?.id) {
    return { allowed: false, failure: "unavailable", resolution: null, open: [] };
  }
  if (idOf(actor.id) === resolution.resolverId) {
    return { allowed: false, failure: "resolver", resolution, open: [] };
  }

  const history = Array.isArray(issue.disputeHistory) ? issue.disputeHistory : [];
  const raisedCount = history.filter((event) => event.type === "raised").length;
  const open = openDisputesForResolution(issue, resolution.resolutionRef);
  if (open.some((event) => idOf(event.actor) === idOf(actor.id))) {
    return { allowed: false, failure: "already_open", resolution, open };
  }
  if (
    raisedCount >= DISPUTE_LIMITS.MAX_RAISED_PER_ISSUE ||
    open.length >= DISPUTE_LIMITS.MAX_OPEN_PER_CYCLE
  ) {
    return { allowed: false, failure: "cap_reached", resolution, open };
  }
  return { allowed: true, failure: null, resolution, open };
}

/** EXPERT/ADMIN may dismiss an open dispute, except the resolver of its cycle. */
export function assessDismissDispute(issue, actor) {
  const resolution = currentResolution(issue);
  if (!actor?.id || (actor.role !== "EXPERT" && actor.role !== "ADMIN")) {
    return { allowed: false, failure: "role", resolution, open: [] };
  }
  if (!resolution) return { allowed: false, failure: "unavailable", resolution: null, open: [] };
  if (idOf(actor.id) === resolution.resolverId) {
    return { allowed: false, failure: "resolver", resolution, open: [] };
  }
  const open = openDisputesForResolution(issue, resolution.resolutionRef);
  if (open.length === 0) {
    return { allowed: false, failure: "not_open", resolution, open };
  }
  return { allowed: true, failure: null, resolution, open };
}

export function canRaiseDispute(issue, actor) {
  return assessRaiseDispute(issue, actor).allowed;
}

export function canDismissDispute(issue, actor) {
  return assessDismissDispute(issue, actor).allowed;
}

function lookupActor(actorsById, id) {
  const key = idOf(id);
  if (!key) return null;
  const found = actorsById instanceof Map ? actorsById.get(key) : actorsById?.[key];
  return found ? { _id: key, name: found.name ?? null, role: found.role ?? null } : null;
}

/**
 * Viewer-specific, allowlisted dispute projection. The resolver receives the
 * reason and dismissal note but never the disputant identity, even if their
 * current role is EXPERT/ADMIN. Current EXPERT/ADMIN viewers otherwise see all
 * disputes; disputants see only their own. A dismissal reference and raiser\n * profile are included only for non-resolver EXPERT/ADMIN reviewers; raw\n * history events are never returned.
 */
export function visibleDisputes(issue, viewer, actorsById) {
  const history = Array.isArray(issue?.disputeHistory) ? issue.disputeHistory : [];
  const records = new Map();

  for (const event of history) {
    const disputeId = idOf(event?.disputeId);
    if (!disputeId) continue;
    if (event.type === "raised") {
      records.set(disputeId, {
        disputeId,
        resolutionRef: event.resolutionRef,
        raisedAt: event.timestamp,
        raisedById: idOf(event.actor),
        reason: event.note,
        outcome: null,
        closedAt: null,
        dismissalNote: undefined,
      });
    } else if (CLOSING_TYPES.has(event.type)) {
      const record = records.get(disputeId);
      if (!record) continue;
      record.outcome = event.type;
      record.closedAt = event.timestamp;
      record.dismissalNote = event.type === "dismissed" ? event.note : undefined;
    }
  }

  if (!viewer?.id) return [];
  const viewerId = idOf(viewer.id);
  const roleViewer = viewer.role === "EXPERT" || viewer.role === "ADMIN";

  return [...records.values()].filter((record) => {
    const isOwn = record.raisedById === viewerId;
    const isResolver = resolverAtResolutionRef(issue, record.resolutionRef) === viewerId;
    return roleViewer || isOwn || isResolver;
  }).map((record) => {
    const isResolver = resolverAtResolutionRef(issue, record.resolutionRef) === viewerId;
    return {
      resolutionRef: record.resolutionRef,
      raisedAt: record.raisedAt,
      ...(roleViewer && !isResolver ? { disputeId: record.disputeId } : {}),
      reason: record.reason,
      outcome: record.outcome,
      closedAt: record.closedAt,
      ...(record.dismissalNote !== undefined ? { dismissalNote: record.dismissalNote } : {}),
      ...(roleViewer && !isResolver ? { raisedBy: lookupActor(actorsById, record.raisedById) } : {}),
    };
  });
}
