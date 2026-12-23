import { Router } from "express";

import { createIssue, changeStatus, disposeIssue, raiseResolutionDispute, dismissResolutionDispute, getPublicIssueDetail, listPublicIssues, getIssueWorkflowDTO, buildMutationResult } from "../services/issue.service.js";
import {
  grantRemediation,
  acceptRemediation,
  declineRemediation,
  releaseRemediation,
  withdrawRemediation,
  revokeRemediation,
} from "../services/remediation.service.js";
import { toCreatedIssueDTO } from "../services/issue.dto.js";
import { sendSuccess, sendError, sendValidationError } from "../http/respond.js";
import { attentionQueueQuerySchema, createIssueSchema, listIssuesQuerySchema, issueDispositionSchema, issueDisputeIdParamSchema } from "../validation/issue.validation.js";
import { listAttentionQueue } from "../services/issue-attention.service.js";
import { getRecommendationsForIssue } from "../services/recommendation.service.js";
import { grantRemediationSchema, noteBodySchema } from "../validation/remediation.validation.js";
import { createRateLimiter } from "../middleware/rate-limiter.js";

/**
 * Issue routes.
 *
 * Contract: docs/architecture/decision-register.md "Locked — Routes" plus the
 * RT-142-* entries (Issue #142, ADR-0007). Routes stay thin: validate request
 * SHAPE -> domain service -> mapped DTO -> sendSuccess/sendError. Authorization,
 * transition legality, notes and concurrency all live in the services; no
 * route checks a role or a grant. Every Issue payload leaves through an
 * explicit-allowlist mapper (issue.dto.js) — never a raw document.
 *
 * Public reads (GET /, GET /:issueId, GET /:issueId/recommendations) require
 * no actor. GET /:issueId/workflow and every POST need an actor; the services
 * enforce it (requireActor).
 *
 * Registration order: GET /:issueId/workflow is a distinct two-segment path, so
 * it cannot shadow or be shadowed by GET /:issueId; GET /attention (EXPERT
 * needs-attention queues, #148) is registered before GET /:issueId so the
 * literal is never parsed as an Issue id (route-order test).
 *
 * `PATCH /:issueId/status` was REMOVED in #142: the explicit transition routes
 * below name their exact source edge (`expectedFrom`) and can carry a note.
 */

export const issueRouter = Router();

// ADR-0008 §5.2: abuse control for raising public disputes, keyed by trusted client IP.
const disputeRaiseLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: "issue:dispute:raise:",
});

issueRouter.get("/", async (req, res) => {
  const parsed = listIssuesQuerySchema.safeParse(req.query ?? {});
  if (!parsed.success) {
    sendValidationError(res, parsed.error);
    return;
  }

  try {
    sendSuccess(res, await listPublicIssues(parsed.data), "Issues retrieved");
  } catch (err) {
    sendError(res, err);
  }
});

// Registered BEFORE `GET /:issueId` so "attention" is never read as an Issue id.
issueRouter.get("/attention", async (req, res) => {
  const parsed = attentionQueueQuerySchema.safeParse(req.query ?? {});
  if (!parsed.success) {
    sendValidationError(res, parsed.error);
    return;
  }

  try {
    const page = await listAttentionQueue(req.actorContext, parsed.data);
    res.set("Cache-Control", "private, no-store");
    sendSuccess(res, page, "Attention queue retrieved");
  } catch (err) {
    sendError(res, err);
  }
});

issueRouter.get("/:issueId/recommendations", async (req, res) => {
  try {
    sendSuccess(
      res,
      await getRecommendationsForIssue(req.params.issueId),
      "Recommendations retrieved",
    );
  } catch (err) {
    sendError(res, err);
  }
});

issueRouter.get("/:issueId/workflow", async (req, res) => {
  try {
    const workflow = await getIssueWorkflowDTO(req.actorContext, req.params.issueId);
    // Viewer-specific remediation and dispute data must never enter a shared cache.
    res.set("Cache-Control", "private, no-store");
    sendSuccess(res, workflow, "Issue workflow retrieved");
  } catch (err) {
    sendError(res, err);
  }
});

issueRouter.get("/:issueId", async (req, res) => {
  try {
    sendSuccess(res, await getPublicIssueDetail(req.params.issueId), "Issue retrieved");
  } catch (err) {
    sendError(res, err);
  }
});

issueRouter.post("/", async (req, res) => {
  const parsed = createIssueSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendValidationError(res, parsed.error);
    return;
  }

  try {
    const issue = await createIssue(req.actorContext, parsed.data);
    sendSuccess(res, toCreatedIssueDTO(issue.toObject()), "Issue created", 201);
  } catch (err) {
    sendError(res, err);
  }
});

/**
 * Registers one explicit action route. `perform(actor, issueId, body)` is a
 * domain-service call; its post-write document becomes the viewer-specific
 * mutation DTO. No raw-document fallback: a mapping failure is a 500.
 */
function action(path, schema, message, perform, status = 200, middleware = []) {
  issueRouter.post(path, ...middleware, async (req, res) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      const doc = await perform(req.actorContext, req.params.issueId, parsed.data);
      sendSuccess(res, await buildMutationResult(req.actorContext, doc), message, status);
    } catch (err) {
      sendError(res, err);
    }
  });
}

const transition = (target, expectedFrom) => (actor, id, { note }) =>
  changeStatus(actor, id, target, { note: note ?? undefined, expectedFrom });
const withNote = (fn) => (actor, id, { note }) => fn(actor, id, { note: note ?? undefined });

// Terminal Issue dispositions (ADR-0013). These are metadata outcomes, not lifecycle statuses.
action(
  "/:issueId/disposition",
  issueDispositionSchema,
  "Issue disposition recorded",
  (actor, id, { type, note, canonicalIssueId }) =>
    disposeIssue(actor, id, type, { note: note ?? undefined, canonicalIssueId }),
);

// Lifecycle transitions (ADR-0003 / ADR-0007 §3): each names its exact source edge.
action("/:issueId/acknowledge", noteBodySchema, "Issue acknowledged", transition("acknowledged", "open"));
action("/:issueId/start", noteBodySchema, "Remediation started", transition("in_progress", "acknowledged"));
action("/:issueId/resolve", noteBodySchema, "Issue resolved", transition("resolved", "in_progress"));
action("/:issueId/verify", noteBodySchema, "Resolution verified", transition("verified", "resolved"));
action("/:issueId/fail-verification", noteBodySchema, "Verification failed; remediation continues", transition("in_progress", "resolved"));

// Resolution disputes (ADR-0008 §5). The raise route is rate-limited by client IP.
action(
  "/:issueId/disputes",
  noteBodySchema,
  "Resolution dispute raised",
  raiseResolutionDispute,
  201,
  [disputeRaiseLimiter],
);

issueRouter.post("/:issueId/disputes/:disputeId/dismiss", async (req, res) => {
  const params = issueDisputeIdParamSchema.safeParse({ disputeId: req.params.disputeId });
  if (!params.success) {
    sendValidationError(res, params.error);
    return;
  }
  const parsed = noteBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendValidationError(res, parsed.error);
    return;
  }
  try {
    const doc = await dismissResolutionDispute(
      req.actorContext,
      req.params.issueId,
      params.data.disputeId,
      parsed.data,
    );
    sendSuccess(res, await buildMutationResult(req.actorContext, doc), "Resolution dispute dismissed");
  } catch (err) {
    sendError(res, err);
  }
});

// Remediation grant operations (ADR-0007 §2).
action(
  "/:issueId/remediation/grant",
  grantRemediationSchema,
  "Remediation offered",
  (actor, id, { granteeId, note }) => grantRemediation(actor, id, granteeId, { note: note ?? undefined }),
  201,
);
action("/:issueId/remediation/accept", noteBodySchema, "Remediation accepted", (actor, id) => acceptRemediation(actor, id));
action("/:issueId/remediation/decline", noteBodySchema, "Remediation declined", withNote(declineRemediation));
action("/:issueId/remediation/release", noteBodySchema, "Remediation released", withNote(releaseRemediation));
action("/:issueId/remediation/withdraw", noteBodySchema, "Remediation withdrawn", withNote(withdrawRemediation));
action("/:issueId/remediation/revoke", noteBodySchema, "Remediation revoked", withNote(revokeRemediation));

export default issueRouter;
