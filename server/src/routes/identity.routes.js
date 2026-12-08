import { Router } from "express";
import { createRateLimiter } from "../middleware/rate-limiter.js";
import { sendError, sendSuccess, sendValidationError } from "../http/respond.js";
import { requireActor, requireRole } from "../services/authorization.js";
import { searchUsersForExpert } from "../services/expert-user-lookup.service.js";
import { expertUserLookupQuerySchema } from "../validation/expert-user-lookup.validation.js";

/** Private, EXPERT-only identity lookup. Never a public user directory. */
export function createIdentityRouter({
  limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: "identity-user-search:" }),
} = {}) {
  const router = Router();

  router.get("/users", limiter, async (req, res) => {
    try {
      requireActor(req.actorContext);
      requireRole(req.actorContext, "EXPERT");
      const parsed = expertUserLookupQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) {
        sendValidationError(res, parsed.error);
        return;
      }
      const result = await searchUsersForExpert(req.actorContext, parsed.data);
      res.set("Cache-Control", "private, no-store");
      sendSuccess(res, result, "Users retrieved");
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}

export const identityRouter = createIdentityRouter();
export default identityRouter;
