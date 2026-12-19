/**
 * Client-safe failure reasons (Issue #142, ADR-0007 section 10).
 *
 * `sendError` forwards `err.details.reason` ONLY when `isClientSafeReason`
 * accepts it. Everything else in `details` (expertCount, threshold, status
 * snapshots, ...) is never forwarded. The backing Set is module-private, so
 * nothing outside this file can add to the allowlist at runtime; the exported
 * array is frozen and exists for documentation and tests. Adding a value is an
 * API contract change and must be recorded in the decision register.
 */
const REASONS = [
  "GRANT_EXISTS",
  "GRANT_ALREADY_ACCEPTED",
  "GRANT_NOT_ACCEPTED",
  "NO_GRANT",
  "SELF_GRANT_NOT_PERMITTED",
  // ADR-0012 (#255): administrator targeting protection on account governance.
  "SELF_TARGET_PROHIBITED",
  "ADMIN_TARGET_PROTECTED",
  // ADR-0015 (#176): suspension appeals. None reveals private content; each describes the caller's own request.
  "ADMIN_APPEAL_NOT_APPLICABLE",
  "NOT_SUSPENDED",
  "SUSPENSION_ENDED",
  "APPEAL_ALREADY_OPEN",
  "APPEAL_LIMIT_REACHED",
  "APPEAL_NOT_OPEN",
  "ACTOR_NOT_ACTIVE_ADMIN",
  "ACCOUNT_STATE_NOT_SUPPORTED",
  // ADR-0008 (#198): dispute lifecycle constraints safe to return to the actor.
  "DISPUTE_RESOLVER_CANNOT_RAISE",
  "DISPUTE_ALREADY_OPEN",
  "DISPUTE_CAP_REACHED",
];
const ALLOWED = new Set(REASONS);

export const CLIENT_SAFE_REASONS = Object.freeze([...REASONS]);

export function isClientSafeReason(value) {
  return typeof value === "string" && ALLOWED.has(value);
}
