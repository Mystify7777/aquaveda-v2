import { Router } from "express";
import { loginLimiter } from "../middleware/auth-limiters.js";
import { getSuspensionAppealStatus, submitSuspensionAppeal } from "../services/suspension-appeal.service.js";
import { sendError, sendSuccess, sendValidationError } from "../http/respond.js";
import { appealCredentialsSchema, submitAppealSchema } from "../validation/suspension-appeal.validation.js";

/**
 * Appellant surface (ADR-0015 §6). Mounted BEFORE the global `authMiddleware` in app.js, and ONLY because these routes
 * authenticate independently: every request carries email + password, verified by the same path as `login()`.
 * They never read `req.actorContext` and never read cookies. Rate limited by the LOGIN limiter instance (one shared
 * budget with /auth/login). A suspended account has no session by design (GOV-L4).
 *
 *   POST /api/v1/suspension-appeals          submit an appeal for the caller's own suspension
 *   POST /api/v1/suspension-appeals/status   read the suspension + this cycle's appeals (any non-deleted state)
 *
 * (POST for both: credentials must not travel in a URL.)
 */
export const suspensionAppealRouter = Router();

suspensionAppealRouter.post("/", loginLimiter, async (req, res) => {
  const body = submitAppealSchema.safeParse(req.body ?? {});
  if (!body.success) return sendValidationError(res, body.error);
  try {
    sendSuccess(res, await submitSuspensionAppeal(body.data), "Appeal submitted", 201);
  } catch (err) {
    sendError(res, err);
  }
});

suspensionAppealRouter.post("/status", loginLimiter, async (req, res) => {
  const body = appealCredentialsSchema.safeParse(req.body ?? {});
  if (!body.success) return sendValidationError(res, body.error);
  try {
    sendSuccess(res, await getSuspensionAppealStatus(body.data), "Appeal status retrieved");
  } catch (err) {
    sendError(res, err);
  }
});
