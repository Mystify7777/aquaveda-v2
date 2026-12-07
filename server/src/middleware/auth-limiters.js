import { createRateLimiter } from "./rate-limiter.js";

/**
 * The login rate limiter, as ONE shared instance (ADR-0015 §6). `/auth/login` and the credential-authenticated
 * suspension-appeal endpoints must draw from the SAME budget (same `defaultStore`, same `auth:login:<clientIp>` key,
 * same window) so the appeal endpoints cannot be used to bypass the login limit. Import this instance; never create
 * a second limiter with the same prefix.
 */
export const loginLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: "auth:login:",
});
