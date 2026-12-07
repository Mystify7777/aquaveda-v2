# AquaVeda Server

The Express API service for AquaVeda v2. Lives alongside the Next.js web
app in the same repository (`apps/web` + `apps/server` in a future workspace
layout; flat `web/` + `server/` siblings today).

See `docs/adr/ADR-0002-backend-architecture.md` for why the backend is a
separate Express service rather than Next.js Route Handlers.

## Status

The v2 Express service includes the domain models, service layer,
authentication, authorization primitives, HTTP routes, and request
validation needed by the current milestones.

The v1 Express service (`AquaVeda2-main/server/`, now archived as a legacy
reference) is the starting point for the business logic. It is not copied
here — it is rebuilt milestone by milestone, using the v1 service as a
specification, not as code to port.

## What arrives at each milestone

### Domain Model milestone

- `src/config/db.js` — Mongoose connection singleton with graceful shutdown
- `src/models/` — User, Issue, Knowledge, Comment, Project schemas
  - Corrects v1 bugs: `password select:false` always present, consistent
    Zod validation on all routes (not just Issues/Comments), auth middleware
    does a DB lookup instead of trusting the JWT payload directly
- `src/app.js` — Express app with a credentialed CORS allowlist and an
  Origin/Referer guard for state-changing requests (per-route IP rate
  limiting lives in the routers; Helmet is not used)

### Authentication and boundary implementation

- `src/services/auth.service.js` — register, login, logout, refresh
- `src/middleware/auth.js` — advisory cookie-to-`actorContext` resolution
- `src/routes/auth.routes.js` — register, login, logout, me, refresh
- `src/models/Session.js` — dedicated refresh-session persistence
- JWT via `jsonwebtoken`, with HttpOnly access and refresh cookies
- Zod validation on register/login request bodies
- Password recovery through `/api/v1/auth/password-reset/request` and
  `/api/v1/auth/password-reset/confirm`; reset credentials are random,
  single-use, expire after one hour, and are stored only as SHA-256
  hashes. Successful resets delete all refresh `Session` records for the
  user; already-issued access JWTs expire naturally.
- Reset mail uses SMTP variables below and `FRONTEND_BASE_URL` for its
  link. In non-production, absent SMTP configuration emits a generic
  warning without printing a credential or link.
- `requireActor()` and existing operation-specific service authorization remain the backend contribution boundary

The domain HTTP surface (`src/routes/`) covers Issue, Knowledge, Comment,
Project and Expert-application operations, including public read/list routes
and the authenticated Knowledge workflow reads. The recommendation service
(`src/services/recommendation.service.js`) has no HTTP route yet.

### Explore / Learn / Act / Community milestones

Implemented in the existing layered layout (not a `src/modules/` tree):
`src/services/{issue,knowledge,project,comment}.service.js`,
`src/routes/*.routes.js`, `src/validation/*.validation.js`. The rule-based
recommendation engine is `src/services/recommendation.service.js` (service
only).

### Dashboard milestone

Not implemented.

## Environment variables

The server runtime environment configuration is defined in `server/.env` (git-ignored; see `server/.env.example` for the full reference template).

```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb://127.0.0.1:27017/aquaveda_v2_dev?replicaSet=rs0&directConnection=true
TEST_MONGO_URI=mongodb://127.0.0.1:27017/aquaveda_v2_test   # optional: real MongoDB for `npm test`; if unset, in-memory MongoDB auto-starts
ALLOWED_ORIGINS=http://localhost:3000                        # exact origins trusted for CORS and state-changing requests
JWT_ACCESS_SECRET=    # required; generate: openssl rand -base64 32
JWT_REFRESH_SECRET=   # required; distinct from JWT_ACCESS_SECRET; generate: openssl rand -base64 32
SESSION_RECOVERY_SECRET= # required; separate 32-byte key; generate: openssl rand -base64 32
JWT_ACCESS_EXPIRES=15m
JWT_REFRESH_EXPIRES=30d
FRONTEND_BASE_URL=http://localhost:3000
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-smtp-username
SMTP_PASS=your-smtp-password
SMTP_FROM=AquaVeda <no-reply@example.com>
RATE_LIMIT_WINDOW_MS=900000
RATE_LIMIT_MAX=200
AUTH_RATE_LIMIT_WINDOW_MS=900000
AUTH_RATE_LIMIT_MAX=20
COOKIE_SAME_SITE=none  # locked: frontend/backend are different registrable
                        # domains (genuine cross-site). "none" is mandatory —
                        # "lax"/"strict" would silently drop auth cookies on
                        # cross-site requests. Forces Secure regardless of
                        # NODE_ENV (browser requirement for SameSite=None).
COOKIE_DOMAIN=          # leave unset. No cross-registrable-domain use case
                        # exists for the Domain attribute in this topology.

# Rate-limit client identity (Issue #27) — REQUIRED in production
TRUSTED_PROXY_HOPS=     # number of trusted reverse proxies in front of the API. 0 = directly
                        # exposed (forwarded headers ignored). N = take the X-Forwarded-For entry the
                        # Nth proxy appended. Production startup fails if unset. Wrong value =
                        # limiter bypass (too high) or one shared bucket for all users (too low).

# Remediation grants (ADR-0007) — optional, policy default
SELF_GRANT_EXPERT_THRESHOLD=   # an EXPERT may grant remediation to THEMSELVES only while the number of
                               # EXPERT accounts is below this value (default 5; 0 disables self-grant).
                               # Counts accounts, not active experts. Affects only future grants.

# Place search (Issue #134) — all optional in development
GEOCODER_BASE_URL=      # Nominatim-compatible https base URL. Unset: dev uses the public
                        # OSMF instance (dev-only usage policy); PRODUCTION unset = place
                        # search disabled (503, UI falls back to coordinates). Production
                        # refuses the public OSMF host.
GEOCODER_USER_AGENT=    # required in production when enabled; identifies the application
GEOCODER_API_KEY=       # optional, server-side only; sent as `key=`
GEOCODER_TIMEOUT_MS=4000
GEOCODER_MIN_INTERVAL_MS=1100   # app-wide spacing between provider calls (>=1000 for public OSMF)
GEOCODER_CACHE_TTL_MS=86400000
GEOCODER_ATTRIBUTION_TEXT=      # default "© OpenStreetMap contributors"; set per provider terms
GEOCODER_ATTRIBUTION_URL=       # default https://www.openstreetmap.org/copyright
```

`ALLOWED_ORIGINS` is a comma-separated exact-origin allowlist. For
state-changing requests (`POST`, `PUT`, `PATCH`, and `DELETE`), the CSRF
provenance guard requires an allowed `Origin` or a `Referer` whose parsed
origin is allowed. Requests with neither header are rejected; they are not
treated as trusted server-to-server traffic. If `ALLOWED_ORIGINS` is empty,
no browser provenance is trusted and every state-changing request is rejected
until an explicit allowlist is configured. This fail-closed behavior does
not disable CSRF protection.

### Configuration hygiene & startup validation

Environment variables are loaded and validated by `src/config/env.js`.
`server.js` calls `validateStartupConfig()` at boot time, failing fast with
descriptive errors before opening database connections or listening on ports:

- **Missing configuration fails clearly:** `MONGO_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
  and `SESSION_RECOVERY_SECRET` are required. Missing variables throw a startup
  error naming the exact missing variable.
- **Cryptographic key separation:** `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`
  must never be identical strings. Reusing the same secret for both tokens is
  blocked at startup and point-of-use to prevent token confusion attacks.
- **Session recovery key:** `SESSION_RECOVERY_SECRET` must decode from canonical
  base64 to exactly 32 random bytes. Keep it independent from both JWT secrets,
  stable across deployments, and identical on every running backend instance.
  Rotating it makes recovery records created with the previous key unreadable
  for their remaining 60-second recovery window; it does not invalidate normal
  sessions after that window.
- **Production security constraints (`NODE_ENV=production`):**
  - Secrets must be at least 32 characters in length (256-bit entropy).
  - Secrets must not contain predictable placeholder patterns (e.g. `test-`, `secret`, `changeme`).
  - `ALLOWED_ORIGINS` must be explicitly configured and must never contain the wildcard `*`.
- **Token lifetimes:** `JWT_ACCESS_EXPIRES` is locked to `15m` because the
  client refresh scheduler uses that same invariant. `JWT_REFRESH_EXPIRES` must
  remain longer. If the access lifetime changes, update the client scheduler and
  both sides' tests together.
- **Database separation guards:** `connectDB()` defaults to `MONGO_URI`. The test
  helper explicitly passes `{ envVar: "TEST_MONGO_URI" }` and validates separation
  via `assertTestDatabaseSeparation()` — refusing to run tests if `TEST_MONGO_URI`
  matches `MONGO_URI` (including normalized loopback host/port/query variants) or
  targets a database ending in `_dev`. If `TEST_MONGO_URI` is omitted, tests
  transparently start an isolated in-process `mongodb-memory-server`.

### Governance audit recovery (ADR-0014, #204)

The API process starts a recovery loop after it begins listening (immediately, then every 60 s) that re-delivers governance
audit events whose in-request delivery did not complete. It needs no extra environment variables and no replica set or
transaction support; it is idempotent, so several instances can run it. Monitoring and failure modes:
`docs/ops/governance-audit-recovery.md`.

### Local ADMIN provisioning (development only)

There is no other way to obtain an `ADMIN` (registration always creates a
`USER`; `EXPERT` comes only from an ADMIN-approved Expert application).
To exercise governance locally:

```bash
# server/.env (git-ignored) — never commit these values
ALLOW_DEV_ADMIN_PROVISIONING=true
MONGO_URI=mongodb://127.0.0.1:27017/aquaveda_v2_dev?replicaSet=rs0&directConnection=true   # must be loopback AND end in _dev
ADMIN_BOOTSTRAP_EMAIL=admin@example.test
ADMIN_BOOTSTRAP_PASSWORD=<choose a local password, min 8 chars>
ADMIN_BOOTSTRAP_NAME=Local Admin                      # optional

npm run provision:admin
```

- **One database variable:** `MONGO_URI` is the only database setting this tool reads. The exact string it validates is the exact string it connects to (there is no second, separately configured URI).
- **Safety (fails closed, checked before any DB connection):** refuses if
  `NODE_ENV=production`, if `ALLOW_DEV_ADMIN_PROVISIONING` is not exactly
  `true`, or if `MONGO_URI` is not a loopback host (`127.0.0.1`, `localhost`,
  `::1`) with a database name ending `_dev`. There is no override. The
  previously documented `aquaveda_v2` development database must be renamed
  `aquaveda_v2_dev` to use this tool.
- **Idempotent:** the first run creates the ADMIN; later runs change nothing
  (a warning is printed if the stored password differs from the configured
  one — it is never overwritten).
- **No escalation:** if the email already belongs to a `USER` or `EXPERT`,
  the tool refuses and modifies nothing. It provisions only the one
  configured identity and has no HTTP surface.
- **Secret-safe:** output never contains the password, its hash, or tokens.
- **Use:** sign in through the normal `/auth/login` with those credentials.
  ADMIN governs (e.g. approves/rejects Expert applications); it does **not**
  review Knowledge — that stays EXPERT-only. To get an EXPERT locally,
  register a user, `POST /api/v1/expert-application` with a valid submission
  (see `tests/helpers/expert.js` `validSubmission()` for the shape), then approve
  it as the ADMIN with the application's `revision`.

Run backend tests from this directory with `npm test`. The suite uses the
MongoDB named by `TEST_MONGO_URI` when set (a dedicated database that must
never be the same as `MONGO_URI`); when it is unset, locally, an in-memory
MongoDB is started instead (see the environment block above). CI sets
`TEST_MONGO_URI` to its `mongo:7` service and does not use the fallback. The frontend has a separate root `npm test`
command (Vitest plus root Node tests).

## Known v1 bugs that do NOT carry forward

- `server.js` named import against default export — will crash at module load
- `dashboard.service.js` calls `Comment.countDocuments()` without importing Comment
- Auth middleware trusts JWT payload as `req.user` without a DB lookup
- Two error-handling middlewares, only one wired
- Wiki routes have no Zod validation (Issues/Comments did, Wiki didn't)

## Docker Compose local development

The repository-root README documents the full Compose flow. The Compose-only template is `server/.env.compose.example`; copy it to the git-ignored `server/.env.compose` and replace the three secret placeholders with independent values. Compose uses:

```env
MONGO_URI=mongodb://mongo:27017/aquaveda_v2_dev?replicaSet=rs0
ALLOWED_ORIGINS=https://localhost
COOKIE_SAME_SITE=none
COOKIE_DOMAIN=
FRONTEND_BASE_URL=https://localhost
```

The native `server/.env.example` remains separate. Its local MongoDB URI uses `127.0.0.1` with `replicaSet=rs0&directConnection=true` because the single-node replica set advertises `mongo:27017` for containers. `directConnection=true` prevents a host-native driver from attempting to resolve the Docker-only member hostname. Do not copy the Compose URI into a native `server/.env`.

The backend container does not start until the `mongo-init` one-shot service has initialized `rs0` and observed a writable primary. The application still validates all secrets, cookie configuration, CORS origins and the database URI at startup; Compose does not bypass or weaken those checks.

### Local Admin provisioning with Compose

The existing Admin provisioner remains unchanged and fail-closed. Run it **on the host** (not inside the backend container) against the published MongoDB port using the host-loopback URI, which satisfies the existing guard and reaches the same Compose database:

```powershell
$env:ALLOW_DEV_ADMIN_PROVISIONING = "true"
$env:MONGO_URI = "mongodb://127.0.0.1:27017/aquaveda_v2_dev?replicaSet=rs0&directConnection=true?replicaSet=rs0&directConnection=true"
$env:ADMIN_BOOTSTRAP_EMAIL = "admin@example.test"
$env:ADMIN_BOOTSTRAP_PASSWORD = "<choose a local password>"
$env:ADMIN_BOOTSTRAP_NAME = "Local Admin"
npm --prefix server run provision:admin
```

Use independent local secrets and keep them out of Git. The database name still ends in `_dev`, the host is loopback, and no provisioning guard is bypassed. On PowerShell, clear the temporary variables after use with `Remove-Item Env:...`; on Bash, prefix the command with the environment variables instead.
