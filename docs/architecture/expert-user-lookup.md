# Expert User Lookup (#304)

## Contract

GET /api/v1/identity/users?q=<display-name-prefix>&page=1&limit=10 is a private, read-only lookup for the remediation-grant form.

- Requires an authenticated actor with the exact EXPERT role; enforced in route and service.
- Search is a normalized, case-insensitive display-name prefix; minimum 2 and maximum 80 characters.
- Pagination is bounded to pages 1–1000; page size defaults to 10 and is capped at 20.
- Results are ordered by display name, then stable user ID.
- Rate limited to 20 requests per IP per 60 seconds; responses use Cache-Control: private, no-store.
- DTO is explicitly allowlisted: { id, name, role }. Email, password/session fields, account state/restriction metadata, expert applications, and governance records are never selected or serialized.

## Recipient visibility and account-state policy

Every persisted User is eligible to appear in lookup results, regardless of role or current account state. This preserves ADR-0007: any existing User may receive a remediation grant; the grant is not role-derived. The endpoint does not reveal account state or restriction details.

Discovery is not a promise that the recipient can act immediately. Existing accountStateMiddleware and contributionRestrictionMiddleware continue to govern the recipient's subsequent authenticated requests. A blocked or muted recipient may be unable to accept or act on a grant while the existing restriction applies. This feature does not change grant creation, self-grant, acceptance, or lifecycle policy.

## Query/index behavior

Names are matched with a bounded range using the same en collation as the compound { name: 1, _id: 1 } lookup index (strength 2). The stable _id suffix supports deterministic ordering and pagination. Search input is normalized and bounded before database access; regex input is not accepted.

## Non-goals

No public directory, email lookup, arbitrary ID-existence endpoint, profile page, role-based recipient restriction, or account-state policy change.

## Authorization and quota ordering

The route authenticates the actor and enforces the exact EXPERT role before invoking the per-IP lookup limiter. Anonymous and non-EXPERT requests therefore do not consume the EXPERT lookup quota. The route tests assert this ordering with a one-request limit. The quota applies to authenticated EXPERT lookup attempts, including malformed queries.

## Query plan verification

The backend route suite seeds a selective prefix-search fixture and runs MongoDB `explain("executionStats")` against the same collation, range predicate, projection, sort, and limit used by the service. The test requires an `IXSCAN` on `expert_user_lookup_name` and no blocking `SORT` stage. The CI test log emits the winning plan and execution counters; record the actual CI output here after the run.
