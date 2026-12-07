import { Router } from "express";
import { listAppealQueue } from "../services/suspension-appeal.service.js";
import { sendError, sendSuccess, sendValidationError } from "../http/respond.js";
import { requireActor, requireRole } from "../services/authorization.js";
import { appealQueueQuerySchema } from "../validation/suspension-appeal.validation.js";

/**
 * Admin appeal review queue (ADR-0015 §6). Mounted AFTER `accountStateMiddleware`, so a suspended Admin is blocked at
 * the HTTP layer; the service re-checks `ADMIN` + `ACTIVE`. ADMIN is checked BEFORE query validation so a non-ADMIN never
 * receives field-level validation detail.
 *
 *   GET /api/v1/appeals?status=OPEN&page&limit   oldest OPEN appeal first (paginated)
 */
export const appealReviewRouter = Router();

appealReviewRouter.get("/", (req, res, next) => {
  try {
    requireActor(req.actorContext);
    requireRole(req.actorContext, "ADMIN");
    next();
  } catch (err) {
    sendError(res, err);
  }
}, async (req, res) => {
  const query = appealQueueQuerySchema.safeParse(req.query ?? {});
  if (!query.success) return sendValidationError(res, query.error);
  try {
    sendSuccess(res, await listAppealQueue(req.actorContext, query.data), "Appeals retrieved");
  } catch (err) {
    sendError(res, err);
  }
});
