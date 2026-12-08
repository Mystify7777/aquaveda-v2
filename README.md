# AquaVeda v2

A civic intelligence platform: communities, experts, and organizations collaboratively identify, understand, prioritize, and resolve environmental challenges through geospatial reporting, verified knowledge, AI-assisted guidance, and coordinated action.

**Water is the flagship domain, not the ceiling.**

This is a reconstruction, not a migration, of the original AquaVeda (React + Vite + Express, SIH 2024). See [`docs/adr/ADR-0001-new-repository.md`](docs/adr/ADR-0001-new-repository.md).

---

## Current status

**Authentication, authorization, routes, and Issue #36 frontend boundaries are implemented and verified.**

The project now has a working Express authentication foundation with:

- `User` and `Session` persistence
- Password hashing with Node.js `crypto.scrypt`
- Separate access and refresh JWTs
- Single-use refresh-token rotation with atomic session consumption
- HttpOnly access and refresh cookies
- Fresh database-backed role resolution through `req.actorContext`
- Five auth endpoints: register, login, logout, me, refresh
- Explicit credentialed CORS allowlisting
- Zod validation and email canonicalization for registration/login
- Local auth-route error mapping with generic handling for unexpected errors
- Anonymous public exploration remains outside authentication gating
- Contribution entry points use `RequireAuth` to guide anonymous users to sign in or register
- Session bootstrap distinguishes initializing, authenticated, confirmed anonymous, session failure, and backend unavailability

Verification is defined by scripts rather than recorded counts, which go stale: `npm run verify` (root) runs the backend and frontend pipelines concurrently; it does not include the Playwright browser smoke suite (`npm run test:e2e`). CI (`.github/workflows/ci.yml`) runs on every PR and push to `main` with three jobs: `frontend`, `backend` (against a pinned `mongo:7` service) and `e2e` (Playwright smoke suite, also against `mongo:7`). Offline backend checks: `npm --prefix server run verify:models`, `verify:validation`, `verify:cookie-config`.

The backend exposes the five authentication routes plus Issue, Knowledge, Comment, Project, and Expert-application routes under `/api/v1`, including public read/list routes (see `server/src/routes/`). Issue guidance is available as a service (`server/src/services/recommendation.service.js`); it has no HTTP route yet. The frontend implements public Explore/Learn/Act/Community surfaces and authenticated workflows, including the Dashboard.

---

## What is already built

### Web foundation

The Next.js application has the initial product shell and design foundation in place:

- Next.js App Router application shell
- Design tokens and light/dark themes
- Responsive navigation and footer
- Reusable UI primitives
- Loading, error, and not-found states
- Hydration-safe theme switching
- A validated Server → Client data loop through the system-status API

### Backend foundation

The Express service now includes the persistence, service, and authentication layers needed to build the domain surface safely:

- Mongoose persistence for the domain model foundations
- Service-layer actor-context boundary
- Conditional atomic lifecycle update patterns for domain services
- Authentication configuration and session persistence
- Access/refresh token utilities
- Authentication services and middleware
- Auth API routes, cookies, CORS, and request validation
- Automated model, validation, service, middleware, and route tests

The remaining domain work is deliberately sequenced behind the architecture decisions in `docs/architecture/decision-register.md`.

---

## Repository layout

```text
aquaveda-v2/
  src/          Next.js web application (App Router)
  server/       Express API service
  docs/         Architecture, ADRs, engineering standards, vision
```

Frontend and backend share one repository: one roadmap, one documentation set, and one release cadence. A future `apps/web` + `apps/server` workspace layout remains an evolution path if additional surfaces justify it.

---

## Getting started

### Web app

```bash
npm install
npm run dev        # http://localhost:3000
npm run typecheck
npm run lint
npm run build
```

For local browser authentication, create a root `.env.local` file for the
Next.js app (alongside `package.json`, not under `src/`) with:

```env
NEXT_PUBLIC_API_URL=http://localhost:5000
```

The web app runs on `http://localhost:3000` and the Express API runs on
`http://localhost:5000`. The frontend sends credentialed requests to the API;
authentication remains in the backend's HttpOnly cookies. `/api/system` is a
Next.js route handler and stays on the web origin. Configure the API's
`ALLOWED_ORIGINS` separately in `server/.env` as documented in
[`server/README.md`](server/README.md).

### Docker Compose (recommended for full local stack)

Requirements: Docker Desktop with the Compose v2 plugin (Windows: use the WSL2 engine; keep the clone inside the WSL2 filesystem for reliable file watching).

From a clean clone:

```bash
cp .env.compose.example .env.compose
cp server/.env.compose.example server/.env.compose
```

Replace the three local secrets in `server/.env.compose` with independently generated values. Use:

```bash
# JWT_ACCESS_SECRET and JWT_REFRESH_SECRET: run twice, keeping the outputs distinct
openssl rand -base64 32
# SESSION_RECOVERY_SECRET: generate a third independent 32-byte key
openssl rand -base64 32
```

Then start the stack:

```bash
docker compose up --build
```

Open **https://localhost**. Browser API requests use **https://localhost:5443**; both origins share the localhost host, while remaining cross-origin due to the port. The Compose stack uses MongoDB 7 with a single-node `rs0` replica set; the backend waits for the replica-set initializer to finish and the primary to be writable. MongoDB, frontend HTTPS, and API ports bind to `127.0.0.1` only, so the unauthenticated development database and app are not exposed to the local network. MongoDB data lives in the named `mongodb_data` volume.

#### Trust local HTTPS (one-time per machine)

Caddy creates a local development CA. After the first start, export its root certificate:

```bash
docker compose cp https-proxy:/data/caddy/pki/authorities/local/root.crt ./aquaveda-local-root.crt
```

On Windows PowerShell, trust it for the current user:

```powershell
Import-Certificate -FilePath .\aquaveda-local-root.crt -CertStoreLocation Cert:\CurrentUser\Root
```

On macOS, import it into the System or login Keychain and mark it trusted. On Debian/Ubuntu, install it under `/usr/local/share/ca-certificates/` and run `sudo update-ca-certificates`. Restart the browser after trusting the certificate. Do not commit the exported certificate.

#### Common commands

```bash
docker compose ps
docker compose logs -f backend
docker compose logs -f mongo-init
docker compose down                 # stop containers; preserve MongoDB data
docker compose down -v              # destructive: remove all Compose volumes/data
```

The first run initializes `rs0` idempotently. Later starts reuse the persisted replica-set configuration. Do not run `docker compose down -v` unless you intend to erase the local database.

#### Local Admin provisioning

The provisioning tool deliberately accepts only a loopback `MONGO_URI` whose database name ends in `_dev`. Do not point it at the Compose service hostname. For a Compose database, run the existing provisioner on the host using the published MongoDB port and the host-loopback URI shown in `server/README.md`. This preserves the loopback and `_dev` checks; no guard bypass is needed.

On Windows, `scripts/dev/compose-up.ps1` creates the ignored local environment files with fresh secrets, validates the Compose config, starts the stack, waits for `rs0`, and installs Caddy's local root certificate into the current-user trust store. Use a WSL2-backed clone (not a Windows-mounted `/mnt/c` or `C:\` workspace) for reliable bind-mount file watching. The script uses only the standard `localhost` hostname, so no `api.localhost` hosts-file entry is needed.

#### Native development is unchanged

The existing root `npm run dev` and `npm --prefix server run dev` commands remain supported. Native MongoDB uses the loopback `MONGO_URI` in `server/.env`; because the replica set advertises its Compose hostname, native connections use `directConnection=true` to stay on the loopback seed. The browser HTTPS/Caddy proxy is specific to Compose. Keep using the original native instructions below when running the two applications outside Docker.

### Server

```bash
cd server
npm install
npm run dev
```

For the full backend verification workflow, see [`server/README.md`](server/README.md).

The backend expects MongoDB and the environment variables documented in that file. Tests require a dedicated `TEST_MONGO_URI` that is different from `MONGO_URI`.

The supported backend test command is `cd server && npm test`; locally it uses the MongoDB named by `TEST_MONGO_URI` when set, and may start an in-memory MongoDB when it is unset. CI sets `TEST_MONGO_URI` to its `mongo:7` service and does not use the in-memory fallback. `TEST_MONGO_URI` must never point at the same database as `MONGO_URI`. The root `npm test` command runs the frontend Vitest suite and the root Node tests.

---

## Tech stack

**Web (`src/`)**

Next.js 16 · React 19 · TypeScript · Tailwind CSS v4 · Radix UI · `class-variance-authority` · `clsx` · `tailwind-merge` · `lucide-react` · `next-themes`

**Server (`server/`)**

Node.js 20+ · Express 4 · Mongoose 8 · Zod 3 · `jsonwebtoken` · `cookie-parser` · `cors`

Authentication uses Node's built-in `crypto.scrypt` for password hashing and SHA-256 for refresh-token-at-rest hashing.

Dependencies are introduced when the milestone that needs them is implemented rather than being preinstalled for hypothetical future features.

---

## Authentication API

The current authentication surface is intentionally minimal:

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/v1/auth/register` | Create an account and establish an authenticated session |
| `POST` | `/api/v1/auth/login` | Authenticate and establish an authenticated session |
| `POST` | `/api/v1/auth/logout` | Clear auth cookies and invalidate the refresh session |
| `GET` | `/api/v1/auth/me` | Return the current request actor context, or `null` when anonymous |
| `POST` | `/api/v1/auth/refresh` | Rotate the refresh token and issue a new access token |

Browser authentication is cookie-only. Access and refresh tokens are not returned in response bodies or stored in browser storage.

Authentication is intentionally separated from domain authorization. The unresolved D-3a policy for authorized Issue remediation actors remains a domain/application decision and is not encoded into authentication.

## Anonymous exploration and contribution boundaries

Public navigation and public read surfaces are not protected by the frontend authentication provider. The current backend has no Issue, Knowledge, Comment, or Project GET/list routes yet; its domain routes are state-changing operations only.

All currently implemented domain operations require an authenticated actor at the service boundary. The global middleware is advisory: it resolves the HttpOnly access cookie to `req.actorContext = { id, role }`, or `null` when no valid session is available. Each service still enforces `requireActor()` and its existing operation-specific role and identity checks. Frontend gating is UX guidance only and never replaces backend authorization.

Browser authentication uses HttpOnly cookies only. Access or refresh tokens are not stored in `localStorage` or `sessionStorage`, and the frontend does not create bearer-token headers. For local browser authentication, set `NEXT_PUBLIC_API_URL=http://localhost:5000` in the root `.env.local`; keep backend secrets and database URIs in the ignored `server/.env` file.

The frontend session bootstrap distinguishes `initializing`, `authenticated`, `anonymous`, `session-failure`, and `unavailable`. A confirmed anonymous state is only reached after the expected unauthenticated `/me` plus expected refresh rejection; network failures and unexpected backend responses remain explicit failure states rather than being misreported as anonymous.

See [`docs/architecture/auth-boundaries.md`](docs/architecture/auth-boundaries.md) for the concrete route contracts, session states, failure handling, unresolved D-3a boundary, and current limitations.

---

## Frontend authentication

The frontend authentication experience is available at `/auth/login` and `/auth/register`. Anonymous users see public navigation and authentication links; authenticated users see session controls and can sign out. The app initializes session state through `/api/v1/auth/me` and makes one refresh attempt when an expired access session may be recoverable. A successful logout clears the frontend session state after the backend clears the session cookies.

Authentication uses HttpOnly cookies. The frontend does not store authentication tokens, parse JWTs, or send Bearer headers. `RequireAuth` provides the reusable boundary for contribution actions: it waits while session state is loading, guides anonymous users to sign in, and allows authenticated users to continue. Backend authentication and authorization remain authoritative.

---

## Documentation

```text
docs/
  vision/        Product vision, principles, and invariants
  engineering/   Engineering standards and testing guidance
  adr/           Architecture decision records
  domain/        Domain model and lifecycle decisions
  architecture/ Decision register, persistence/auth architecture, implementation plans
  future/        Deferred ideas and parking-lot material
```

Start with [`docs/vision/vision.md`](docs/vision/vision.md).

Read [`docs/vision/product-invariants.md`](docs/vision/product-invariants.md) for the non-negotiable product rules.

Read [`docs/architecture/decision-register.md`](docs/architecture/decision-register.md) for the canonical record of locked, deferred, and implementation decisions.

Read [`CLAUDE.md`](CLAUDE.md) for the current engineering progress log and milestone verification state.

Read [`docs/engineering/frontend-contributing.md`](docs/engineering/frontend-contributing.md) before taking a frontend issue; it provides the recommended reading path, contribution workflow, Server/Client boundary guidance, verification expectations, and the rule for unresolved domain/backend questions.

Read [`docs/architecture/seo-metadata.md`](docs/architecture/seo-metadata.md) for the public-route metadata, canonical URL, social preview, and noindex policy.

---

## Development approach

AquaVeda v2 is being rebuilt as a sequence of explicit architectural milestones rather than as a direct port of v1 code.

The working order is intentionally bottom-up:

```text
Architecture
    ↓
Persistence
    ↓
Domain/services
    ↓
Authentication
    ↓
Validation + HTTP integration
    ↓
Domain/application routes
    ↓
Frontend integration
    ↓
Feature milestones
```

The repository treats architecture decisions, implementation scope, and verification results as first-class project artifacts. Changes that affect those decisions are recorded before implementation rather than being smuggled in through whichever file happened to be open at 2 a.m.
