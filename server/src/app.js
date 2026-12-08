import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";

import { authMiddleware } from "./middleware/auth.js";
import { accountStateMiddleware } from "./middleware/account-state.js";
import { contributionRestrictionMiddleware } from "./middleware/contribution-restriction.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { requestLogger } from "./middleware/request-logger.js";
import { authRouter } from "./routes/auth.routes.js";
import { issueRouter } from "./routes/issue.routes.js";
import { geocodeRouter } from "./routes/geocode.routes.js";
import { knowledgeRouter } from "./routes/knowledge.routes.js";
import { commentRouter } from "./routes/comment.routes.js";
import { discussionRouter } from "./routes/discussion.routes.js";
import { discussionReportRouter } from "./routes/discussion-report.routes.js";
import { communityRouter } from "./routes/community.routes.js";
import { projectRouter } from "./routes/project.routes.js";
import { expertApplicationRouter } from "./routes/expert-application.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { dashboardRouter } from "./routes/dashboard.routes.js";
import { accountGovernanceRouter } from "./routes/account-governance.routes.js";
import { identityRouter } from "./routes/identity.routes.js";
import { suspensionAppealRouter } from "./routes/suspension-appeal.routes.js";
import { appealReviewRouter } from "./routes/appeal-review.routes.js";
import { sendError } from "./http/respond.js";

/**
 * Express application boundary.
 *
 * This module defines the app only — it does not call listen() and does
 * not connect to the database. That separation is what server.js exists
 * for, and is deliberately preserved to avoid the v1 startup import
 * mismatch (server.js/app.js export shape disagreement) documented in
 * server/README.md.
 *
 * createApp() is a factory rather than a shared singleton instance so
 * tests can construct an isolated app per test run without import-order
 * side effects.
 */

/**
 * CORS origin-checking function, per Phase F review: NEVER a wildcard
 * combined with credentials — `origin: "*"` plus `credentials: true` is
 * both meaningless (browsers reject it) and a common credentialed-CORS
 * misconfiguration this project explicitly avoids. `ALLOWED_ORIGINS` is
 * a comma-separated allowlist (already reserved in server/README.md's
 * env block). CORS itself may still omit response headers for requests
 * without an Origin, but state-changing requests are separately subject
 * to the fail-closed CSRF provenance check below.
 */
function getAllowedOrigins() {
  return (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function buildCorsOptions() {
  const allowedOrigins = getAllowedOrigins();

  return {
    origin(requestOrigin, callback) {
      if (!requestOrigin || allowedOrigins.includes(requestOrigin)) {
        callback(null, true);
        return;
      }
      // `callback(null, false)`, not `callback(new Error(...))`: the
      // `cors` package's own documented pattern for "reject this
      // origin" is to pass `false`, which simply omits the CORS
      // headers (leaving the browser's own same-origin policy to block
      // the response) rather than throwing an error that would
      // otherwise surface as a noisy, misleading 500 from this app's
      // generic error handler for what is really just an expected,
      // well-understood rejection.
      callback(null, false);
    },
    credentials: true,
  };
}

/**
 * CORS controls whether a browser may read a response; it does not stop a
 * browser from sending a credentialed state-changing request. Validate the
 * browser's origin separately for methods that can mutate state. A missing
 * allowlist or missing provenance headers is rejected: this cookie-based
 * API has no safe implicit trust boundary for headerless state changes.
 */
function csrfOriginGuard(req, res, next) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    next();
    return;
  }

  const origin = req.get("origin");
  const referer = req.get("referer");
  const allowedOrigins = getAllowedOrigins();

  // An empty allowlist means that no browser provenance is trusted. It is
  // intentionally fail-closed rather than disabling CSRF protection.
  if (allowedOrigins.length === 0 || (!origin && !referer)) {
    sendError(res, { code: "FORBIDDEN", message: "Forbidden" });
    return;
  }

  if (origin && !allowedOrigins.includes(origin)) {
    sendError(res, { code: "FORBIDDEN", message: "Forbidden" });
    return;
  }

  if (referer) {
    let refererOrigin;
    try {
      refererOrigin = new URL(referer).origin;
    } catch {
      sendError(res, { code: "FORBIDDEN", message: "Forbidden" });
      return;
    }

    if (!allowedOrigins.includes(refererOrigin)) {
      sendError(res, { code: "FORBIDDEN", message: "Forbidden" });
      return;
    }
  }

  next();
}

export function createApp() {
  const app = express();

  // Do not advertise the framework (Issue #129).
  app.disable("x-powered-by");

  // Baseline security headers (Issue #129). MUST stay first: it has to run
  // before CORS preflight handling, the CSRF guard and the body parser so
  // that their early/error responses carry the headers too.
  app.use(securityHeaders);

  app.use(express.json());
  app.use(cookieParser());
  app.use(cors(buildCorsOptions()));
  app.use(requestLogger);
  app.use(csrfOriginGuard);

  // Liveness + readiness probes (#127). Mounted BEFORE authMiddleware on
  // purpose: actor resolution reads the database when a valid access cookie is
  // present, and a probe must never depend on MongoDB or on a cookie.
  app.use("/api/v1", healthRouter);

  // Suspension-appeal appellant surface (#176, ADR-0015 §6). Mounted BEFORE authMiddleware ONLY because these routes
  // authenticate independently (email + password on every request): they never read cookies or req.actorContext, so
  // they cannot be affected by, or trigger, cookie-driven actor resolution (DB lookup, lazy expiry lift). A suspended
  // account has no session by design. Pinned by tests/suspension-appeal.routes.test.js (order + cookies ignored).
  app.use("/api/v1/suspension-appeals", suspensionAppealRouter);

  // Global actor resolution (Phase E/L6): every route, present and
  // future, receives req.actorContext (populated or null) before it
  // runs. This is the ONLY place actorContext is produced — routes
  // never resolve it themselves. Advisory only: a missing/invalid
  // token never rejects the request here, preserving Product
  // Invariant 5 (anonymous browsing).
  app.use(authMiddleware);

  // The five-endpoint minimal auth API (decision-register.md L4). This
  // router is self-contained — it never calls issue/knowledge/comment/
  // project.service.js.
  app.use("/api/v1/auth", authRouter);

  // Account-state enforcement (#173): the auth router remains reachable
  // for /me, logout, and refresh so blocked users can discover their
  // current state and recover/invalidate sessions. All application/domain
  // routes after this point require the current account state to be
  // eligible for authenticated use.
  app.use(accountStateMiddleware);
  // MUTE (#174): fail-closed contribution guard for every domain write below.
  app.use(contributionRestrictionMiddleware);

  // Routes milestone (decision-register.md "Locked — Routes",
  // ROUTE-L1–L6): issueRouter includes public list endpoint (Issue #40)
  // along with create and update status operations.
  app.use("/api/v1/issues", issueRouter);
  // Place search for the report form (Issue #134). Authenticated, rate
  // limited, persists nothing.
  app.use("/api/v1/geocode", geocodeRouter);
  app.use("/api/v1/knowledge", knowledgeRouter);
  app.use("/api/v1/comments", commentRouter);
  app.use("/api/v1/discussions", discussionRouter);
  app.use("/api/v1/discussion-reports", discussionReportRouter);
  app.use("/api/v1/community", communityRouter);
  app.use("/api/v1/projects", projectRouter);
  // Authenticated, derived Dashboard read (Issue #53).
  app.use("/api/v1/dashboard", dashboardRouter);
  app.use("/api/v1/expert-application", expertApplicationRouter);
  app.use("/api/v1/accounts", accountGovernanceRouter);
  app.use("/api/v1/identity", identityRouter);
  // Admin appeal review queue (ADR-0015): behind accountStateMiddleware, so a suspended Admin is blocked here too.
  app.use("/api/v1/appeals", appealReviewRouter);

  // No route matched. Conforms to the ApiResponse<T> envelope
  // (ROUTE-L6) via the same shared sendError used by every router —
  // this is the one call site that doesn't have a real DomainError to
  // pass, so it constructs the minimal shape sendError expects.
  app.use((req, res) => {
    sendError(res, { code: "NOT_FOUND", message: "Not found" });
  });

  // Centralized error-handling boundary — the outermost safety net for
  // anything that reaches here without having gone through a router's
  // own try/catch (e.g. a synchronous throw in middleware itself).
  // Routed through the same shared sendError as every other error path
  // (ROUTE-L4/L6) rather than constructing its own bespoke shape, which
  // is what this handler did prior to the Routes milestone.
  //
  // `next` is required and must stay fourth: Express only recognizes a
  // middleware function as an error handler when it has arity 4, and
  // detects that by literal parameter count, not by whether the
  // function body references `next`. Removing it (or making it a rest
  // param) would silently turn this into a normal middleware that never
  // fires on errors.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err, req, res, next) => {
    // Malformed JSON request bodies never reach a router's own
    // try/catch — express.json() throws before any route handler runs,
    // landing directly here. body-parser's error has no DomainErrorCode
    // (it's a raw SyntaxError with `.type === "entity.parse.failed"`),
    // so without this translation it would fall into sendError's
    // generic-500 branch — technically safe (nothing leaks) but the
    // wrong HTTP semantic: a malformed request body is a 400 client
    // error, not a 500 server error. Translated here, once, rather than
    // inside respond.js — respond.js's job is mapping DomainErrorCode
    // specifically; this is an Express/body-parser-specific concern
    // that belongs at the boundary where express.json() is mounted.
    if (err?.type === "entity.parse.failed") {
      sendError(res, { code: "VALIDATION_FAILED", message: "Malformed JSON body" });
      return;
    }
    sendError(res, err);
  });

  return app;
}

export default createApp;
