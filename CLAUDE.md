@AGENTS.md

# AquaVeda Progress

## Current Milestone

Issue #334 (Issue Detail S7: description clamp + mobile polish) — **implemented in PR #340 (branch `ids7/334`, commit `20c070b9`); CI passed (frontend tests/lint/typecheck/build, browser smoke, backend verification, Docker Compose browser-auth smoke).** `IssueDescription` (Server Component): short text = exactly `UserText`'s output (no control); long text (server-side ESTIMATE of >12 wrapped lines at ~80 chars/line, `lib/issues/description.ts`; deterministic, no measurement/JS/layout shift — borderline texts may be clamped slightly early/late on very wide/narrow screens, accepted) is visually clamped (`max-h-[17rem]` + overflow + fade) with a native `<details>` placed directly after it that un-clamps through `has-[+details[open]]`; ONE copy of the text stays in the accessibility tree, summary toggles "Show full description"/"Show less" via `group-open`. Deviation from plan wording: clamp is `max-height`, not `line-clamp` (UserText emits nested blocks/tables; line-clamp is unreliable there). Map: `h-48 sm:h-64` (compact below sm, unchanged from sm up). New `SkipLink` + page "Skip to discussion" → `#discussion-heading` (now `tabIndex={-1}` so focus moves with the scroll; still `scroll-mt-20`); it is the next tab stop after the back link, ahead of all report content. No API/DTO/lifecycle/authority change; no animation. Tests: `description.test.ts` (12 vs 13 line boundary, wrapping, CRLF, non-strings), `issue-description.test.tsx` (short = UserText byte-for-byte, long structure/`+` sibling, native toggle, single copy, XSS/plain-text, no client JS), `skip-link.test.tsx`, page + composition (map classes, focus order, target focusable); `e2e/issue-detail-layout.spec.ts` extended (map 192px <640 / 256px otherwise, no toggle for the short seeded description, skip link focus + Enter lands focus on the heading) — e2e NOT RUN in sandbox, first CI run verifies; the seeded e2e data has no long description so expand/collapse is covered only in jsdom + compiled-CSS check. Verified in sandbox: vitest 1567/1567 (components 842 + app/lib/hooks/test-utils 725), `tsc` + eslint clean, `git diff --check` clean; real Tailwind compile confirms `:has( + details[open])` un-clamp rules and `mask-image: none`; 6 mutations (>= threshold, no un-clamp variant, old map height, heading not focusable, always clamp, skip link removed) each fail tests. #320 status: S1–S5 and S7 done; **S6 (#333 disposition activity projection + ADR-0007 §8 amendment) remains** and needs ADR approval before backend work.

Issue #332 (Issue Detail S5: activity trail collapse) — **implemented (pending review), branch `feat/332-issue-trail-collapse`, not committed; stacked on S4/fix2 locally (only `issue-timeline.tsx` + new `lib/issues/timeline.ts` are functionally touched; independent of S2–S4).** `IssueTimeline`: 0–8 events render the list expanded/static (unchanged markup); 9+ wrap the same complete list in a native `<details>` closed by default, summary = "Latest: <title> · <date> · N events" (latest = the LAST entry in server order, never a timestamp sort). Presentation threshold only (`TIMELINE_COLLAPSE_THRESHOLD = 8`, `isTimelineCollapsed`), no JS disclosure (still a Server Component; source-asserted), empty copy, kind labels and plain-text note rendering unchanged. No event contract, audit semantics or privacy change. Also records the #330 deep-link follow-up (delivered as `issue-detail-s3-330-fix2.patch`): CI showed the fragment was not applied on a cold load of the streamed page (heading in DOM, viewport ratio 0 at 1280px, flaky at 320px), so `ScrollToHash` (client, once after hydration/first paint, honors `scroll-mt-20`) is mounted in the Discussion section and the e2e failure now reports scroll diagnostics; fix2 NOT yet confirmed by CI. Tests: `issue-timeline.collapse.test.tsx` (0/1/8 static; 9/12/40 collapsed; summary latest + count; latest-by-position not timestamp; order and completeness before/after expansion; native-only markup; no client JS; hostile notes inert; IssueDetail placement), `lib/issues/timeline.test.ts`; existing timeline tests unchanged and passing. Verified in sandbox: vitest 1547/1547 (components 829 + app/lib/hooks/test-utils 718), `tsc` + eslint clean, `git diff --check` clean, 6 mutations (>=8, latest=first, open by default, reorder, truncate, drop count) each fail tests. Not verified: real-browser rendering/keyboard toggle (jsdom covers summary click only). **Next:** #333 (S6 disposition activity projection + ADR-0007 amendment; backend/architecture, needs ADR approval) or #334 (S7 description clamp + mobile polish).

Issue #331 (Issue Detail S4: workflow typing, action context, stale-safety) — **implemented (pending review), branch `feat/331-issue-workflow-context`, not committed; STACKED on S2 (#329) + S3 (#330, incl. its deep-link fix), none yet on `origin/main`.** `IssueWorkflow` is now typed from the real server DTO (`state`, `assignee`, `pending{actor,grantor,grantedAt}`, `events`, `actions: string[]`); finding: `events[].actor/grantee` are user-ID strings, not actor objects. Payloads are RECORDED from the real `projectWorkflowView` + `toWorkflowDTO` (no DB/HTTP) by new `server/scripts/record-workflow-fixtures.js` → `src/test-utils/fixtures/issue-workflow.envelopes.json` (9 viewer scenarios; deterministic; re-run after any workflow DTO change). `IssueActionBar` gains optional `nextAction` + `updatedAt` (passed by `IssueDetail` from the public Issue): (1) offer line only when the server lists `remediation.accept` (grantor name only if `pending.grantor` was sent); (2) viewer-independent "why no actions" hint keyed ONLY by public `nextAction` (`lib/issues/workflow-context.ts`), shown only for a settled /workflow read with an empty action list — never for 401/403, errors, adopted mutation results, `verified` or disposed (null nextAction); pending-hidden and no-grant viewers get identical copy; (3) loading reserves footprint (aria-hidden skeleton); (4) /workflow re-read keyed on `issueId` + epoch + `updatedAt`: adopted mutation result is shown until a read for newer Issue data lands (no flicker), STATE_RACE notice/epoch semantics unchanged (notice keyed by epoch, not updatedAt). No backend/API/DTO/authority change (server change = one recorder script); no role/identity read in the component (source-asserted). Known limitation: anonymous viewers briefly see the reserved skeleton until the 401 returns (could be avoided by not requesting /workflow when signed out; not done, outside this slice). Verified in sandbox: vitest 1519/1519 (components 807 + app/lib/hooks/test-utils 712), `tsc` + eslint clean, `git diff --check` clean, 6 mutations (hint from adopted, offer without accept, no updatedAt in key, hint with actions, adopted always wins, no skeleton) each fail tests; not browser-verified. **Next:** #332 (S5 trail collapse).

Issue #330 (Issue Detail S3: responsive grid + static rail) — **implemented (pending review), branch `feat/330-issue-detail-grid`, not committed; STACKED on S2 (#329), which is not yet on `origin/main`.** `IssueDetail` is a grid (`lg:grid-cols-[minmax(0,1fr)_22rem]`): header + stepper/closed banner span both columns; state + actions are a static rail (col 2); report/location/details/recommendations/timeline and `children` (page-mounted Discussion) are the main column (col 1). Same elements/DOM order at every width (header → stepper → state → actions → report → trail → discussion); below `lg` one column. Rail is static: no sticky, no max-height, no overflow (sticky stays deferred per #320 review Q3). Page Shell is `max-w-6xl` for the detail only (errors stay `max-w-2xl`); Discussion section, Suspense fallback and `#discussion-heading` remain page-level, passed as `IssueDetail` children. `loading.tsx` mirrors the grid (stepper segments, rail, main). No lifecycle/authority/API/DTO/route change. Deviation from plan §5: no `max-w-3xl` cap for tablet (viewport already bounds it). Tests: composition (order, grid slots, single instances, no clip/scroll/sticky ancestors), page (discussion placement/anchor, Suspense fallback with a suspending thread, shell widths), loading mirror; `e2e/issue-detail-layout.spec.ts` (1280/768/375/320: geometry, no horizontal overflow, deep link) — first CI run: 22/23 passed (all geometry/overflow/order checks at 1280/768/375/320 green); the 1280px deep-link test failed because it hash-navigated while `loading.tsx` was still showing (test sequencing, not layout) — now a cold load of the shared link after the page settled, plus `scroll-mt-20` on `#discussion-heading` so the sticky navbar does not cover the target. Fix NOT re-run in the sandbox (no browser); CI is its verification. No visual-regression baselines exist or were added. Verified in sandbox: vitest 1483/1483 (components 788 + app/lib/hooks/test-utils 695), `tsc` and eslint clean, `git diff --check` clean; 4 mutations (sticky, overflow, discussion-before-trail, rail-after-main) each fail tests. **Next:** #331 (S4 workflow typing, action context, stale-safety).

Issue #329 (Issue Detail S2: lifecycle stepper + closed banner) — **implemented (pending review), branch `feat/329-issue-lifecycle-stepper`, not committed.** `lib/issues/lifecycle-steps.ts` (pure: `lifecycleSteps(status)`, `isVerificationFailed(status, activity)`); Server Components `IssueLifecycleStepper` (5 fixed steps, `<ol aria-label>`, one `aria-current="step"`, state also in sr-only text, check/filled/hollow shape, below `sm` only the current label + "Step n of 5", no horizontal scroll) and `IssueClosedBanner` (disposed issues: banner replaces the stepper in the same slot; disposition moved out of `IssueReportBody`). Failed-verification copy only when status is `in_progress` and the LATEST `status_changed` is `resolved → in_progress` (server order, no re-sort); not a second activity entry. Header status badge removed (stepper is status's single home, plan §13); `IssueStatusBadge` still used by cards. No API/DTO/schema/lifecycle/authority change; stepper derives from `status` only, never actions. Not in S2: Progress panel text for disposed issues (still heading-only, `nextAction` null) — left for S3/S4. Tests: `lifecycle-steps.test.ts`, `issue-lifecycle-stepper.test.tsx`, composition tests extended. Verified in sandbox: full vitest 1474/1474 (138 files; run in two halves: components 783, app+lib+hooks+test-utils 691), `tsc` and eslint clean, `git diff --check` clean; 4 mutations (drop status guard, off-by-one current, first-vs-latest event, always-stepper) each fail tests. Not verified: real-browser rendering/responsive layout, build. **Next:** #330 (S3 grid + static rail).

CI baseline fix — auth bootstrap tests vs. retry budget — **implemented (pending review), branch `fix/auth-bootstrap-unavailable-tests`, not committed.** Root cause: test drift, not a provider bug. `AUTH_BOOTSTRAP_MAX_ELAPSED_MS` is 75 s, but `auth-provider.coordination.test.tsx` advanced 10 s and hard-coded 9 refresh calls, and `discussion-integration.test.tsx` waited ~1 s of real time for the `unavailable` fallback. Both now follow the `auth-provider.bootstrap.test.tsx` precedent: fake timers, `Math.random` pinned, advance derived from the exported budget; assertions strengthened to "retried, then bounded (no further calls once unavailable)", exact schedule left to `lib/auth-state.test.js`. No production code changed; no assertion weakened to a timeout bump. Verified: 3 consecutive runs of providers + learn suites 84/84; full vitest 1441/1441; tsc and eslint clean on touched files.

Issue #328 (Issue Detail S1: extract sections + composition) — **implemented (pending review), branch `feat/328-issue-detail-composition`, not committed.** `IssueDetail` is now composition only; new Server Components `IssueHeader`, `IssueReportBody` (description + disposition), `IssueLocation` (`issue-location-section.tsx`; place label/coords + map), `IssueDetailsList` (category/severity/ID). Order: header → Progress → actions → report → location → details → recommendations → timeline. Single column; header status badge kept (stepper is S2). No DTO/API/lifecycle/auth change; `IssueActionBar` untouched. Tests: `issue-detail-composition.test.tsx` (order + no-duplication + per-component); existing issue-view/real-payload tests unchanged and passing. Verified in sandbox: issues+explore suites 232/232, `tsc` clean, eslint clean on `src/components/issues`, `git diff --check` clean. Full vitest: 1439/1441 — 2 failures in `src/app/learn/**/discussion-integration.test.tsx` (auth-unreachable retry test); reproduced on clean `main` with my changes stashed, so pre-existing/unrelated. Not verified: real-browser rendering, build. **Next:** #329 (S2 stepper + closed banner).

Issue #320 (Issue Detail presentation redesign) — **plan approved with adjustments (static rail, sticky deferred; verification-failed annotation derived from the `resolved → in_progress` event; trail collapse >8 via `<details>`; Discussion after trail); planning only, NO code/DTO/lifecycle change. Implementation issues may now be opened per slices S1–S7.** `docs/architecture/issue-detail-redesign-plan.md`: audit (P1–P10), viewer journeys, 3 layouts compared; recommended hybrid = lifecycle stepper in header + static state/actions rail (desktop) + bounded audit trail in main column (collapsed >8). Stepper = position only; trail = events; single-home rule per fact. API gaps: G1 disposition missing from public activity log (needs ADR-0007 §8 amendment), G2 type the existing `/workflow` fields (`pending`, `state`). 7 slices S1–S7 (G1 = S6, separate ADR amendment).

Issue #297 (Knowledge inline images) — **architecture gate only; NO implementation, by decision (ADR-0017 hard stop).** ADR-0017 is on `main` and forbids any upload or rendering code until the owner's actual Cloudinary Free account proves authenticated delivery, signed eager derivatives, anonymous denial, signed success and no paid add-on. Prepared: `docs/architecture/knowledge-image-delivery-proof.md` (runbook plus a zero-dependency, self-cleaning, redacting proof script; its logic is covered by a bundled mock and `selftest.mjs`, 20 scenarios incl. 5xx/network/redirect denial probes, unexpected-type uploads, failing cleanup and an upload response that does not report the eager derivative; it has never run against Cloudinary, which this sandbox cannot reach) and an ADR-0017 update recording open decisions: plain signed URLs do not expire on Free, so unapproved assets need an application proxy; the on-the-fly-transformation statement needs evidence (`I1`); and readiness notes (shared parser, revision-snapshot asset set, new asset ADR, #293 sequencing). **Next step is the owner running the script**; a `FAIL` or `INCONCLUSIVE` means stop and reopen the ADR.

**Latest main updates (2026-12-11):** PR [#313](https://github.com/Mystify7777/aquaveda-v2/pull/313) hardened the Admin directory against legacy records; PR [#314](https://github.com/Mystify7777/aquaveda-v2/pull/314) added cross-context session-refresh coordination. Both are merged to `main`.


Issue #176 second review fix — **merged to `main` in PR #295.** Review finding F1 (P2): in `submitSuspensionAppeal`'s zero-match diagnosis, `User.exists` followed by `User.findById` let a concurrent account deletion slip between the two calls and dereference `null` (a 500 instead of NOT_FOUND). It now uses ONE authoritative read and a null check. Regression test reproduces the window deterministically (hook deletes the account, `User.exists` stubbed stale); confirmed failing before the fix. F2 (password reset does not bump `authGeneration`) and F3 (Admin actor re-check is not atomic with the write) remain documented limitations, not changed here (F2 should become its own security issue).

Issue #176 review pass — **merged to `main` in PR #295.** (1) Access-token credential generation: the reported bypass does **not** reproduce. #207 already signs `gen` into every access token and `authMiddleware` already rejects a mismatch (ADR-0015 amendment 4 previously said otherwise and was wrong; corrected, as is the ADR-0010 wording); `/auth/me` is a 200 with `user: null` for anonymous callers, which is what the earlier misleading status-code assertion tripped on. Added `access-token-generation.test.js` (older/future/missing/malformed claims, all three restoration paths, all issuers, no alternate verifier; mutation-checked: disabling the check fails 9 tests) and documented the missing-claim policy (absent = generation 0; no forced re-authentication). (2) Expiry persistence failure: **real defect, fixed.** `resolveEndedSuspension` swallowed every error, so the owner status read could return 200 with a stale suspended state and an OPEN appeal. It now has three outcomes (resolved / already_resolved confirmed by re-read / `SERVICE_UNAVAILABLE` 503, retryable, bounded re-attempts) and status, submit and both decisions propagate it; ADR-0014 untouched. Related finding, not changed: password reset deletes refresh sessions but does not bump `authGeneration`. See APP-L13/L14.

Issue #176 — suspension appeals and optional remediation — **merged to `main` in PR #295.** ADR-0015 (Accepted, with implementation amendments) / APP-L1–L12. Embedded, bounded `User.suspensionAppeals` (<= 2 per suspension, current cycle, reset by the next suspension); accept/reject/withdraw are single conditional writes with ADR-0014 outbox intents (accept = a mode of the restoration core, so state/version pin, generation bump and winner-only cleanup are reused; lift/expiry withdraw an open appeal in the same write). Appellant surface is credential-authenticated per request (`POST /api/v1/suspension-appeals`, `/status`; no session, cookies ignored, mounted before `authMiddleware` only for that reason, one shared login limiter instance); Admin surface is the queue (`GET /api/v1/appeals`, ordered by the OPEN appeal with an `_id` tie-break) plus per-account read/accept/reject behind active-account enforcement. Remediation is a non-blocking recorded expectation (`requested`). Events: `APPEAL_SUBMITTED` / `APPEAL_RESOLVED` + `outcome` and remediation fields end to end (canonical content, outbox, DTOs); actors are `USER`+id or `SYSTEM` (no `ADMIN` actor type). Verified in the authoring sandbox against real MongoDB 7.0.34: new suites on the replica set and 180/180 (new, durability and restoration suites) on a standalone `mongod`; full backend suite 2390/2390 on the replica set after the review pass (three file batches); `verify:models` 72/72, `verify:validation` 96/96, `verify:cookie-config` 10/10; eslint 0 errors. Not run: CI, frontend (untouched; no UI built). Implementation findings recorded in the ADR: the planned single-key partial index is not used by the planner (compound key shipped), the Admin history never exposed private `reason`. Two pre-existing tests had latent ordering assumptions and were made deterministic (#204 barrier test, `restoration-session-race`). **Open:** Admin read of private event content for earlier cycles; remediation completion/waiver tracking; notifications; #177-#179 decide `suspensionAppeals` retention; appeal UI.

Issue #204 — durable consistency between account-state transitions and governance audit events — **merged to `main` in PR #295.** ADR-0014 / GOV-D1–D10: the audit intent is `$push`ed onto `User.governanceOutbox` in the SAME conditional atomic update as the state change (no replica-set/transaction prerequisite; chosen over a transaction because production transaction support is unverified), then delivered idempotently into `GovernanceEvent` and `$pull`ed; a recovery loop (start-up + 60 s, `src/server.js`) re-delivers leftovers; same-key/different-content is flagged poison. All four write sites (mute, suspend, admin lift, expiry lift incl. request/login/sweep) use `stageTransitionEvent` → write → `settleTransitionEvent`; `recordTransitionEvent` removed. **Deliberate behavior change:** event-persistence failure no longer 5xx's a committed transition (`eventId: null`, logged, recovered); event input is validated before the state write. Tests: `governance-audit-durability.test.js` (59: deterministic and real SIGKILL crash boundaries, restart recovery, concurrency, expiry paths, privacy, partial-index plan), one `hard-suspension.test.js` test rewritten (old "error surfaces after commit" gap). Verified in the authoring sandbox against real MongoDB 7.0.34: durability file 59/59 on a single-node replica set AND on a standalone `mongod`; full backend suite 2284/2284 on the replica set (run in three file batches); `verify:models` 67/67, `verify:validation` 96/96, `verify:cookie-config` 10/10; eslint 0 errors. Not run: frontend (untouched), CI. **Open/follow-ups:** no poison-resolution tooling (Operator tooling); #262's transaction requirement is undocumented/unverified for production and `testing.md` still describes a plain `mongo:7` CI service while CI runs `rs0`; deletion/purge (#177/#178) must deliver pending intents first; `server.js` wiring is pinned by a source-level test only.

Issue #264 — Admin governance mutation UI — **merged to `main` in PR #273.** Mute, suspend, lift mute and lift suspension on the Admin account detail page, over the existing endpoints, for USER/EXPERT targets other than the viewer only (Admin and own rows: no controls, the GOV-T9 note stays); availability follows the persisted state (the backend remains the authority). Suspension has a separate confirmation step; the private reason is required only for suspension and is never echoed or rendered; ref-locked duplicate-submission prevention; **no blind retry**: `STATE_RACE`/`INVALID_STATE`/404/unknown outcomes/the two ADR-0012 reasons re-read the account and history in place (new keep-data `useApiResource().refresh()`), with the server's "reload and retry" text never shown. Client addition: `ApiError.serverReason` preserves the allowlisted backend `reason`. Separate `account-governance.ts` module; `accounts.ts` stays read-only. No backend/policy/privilege/Operator/appeal/deletion change (ADMUI-L7–L14). Tests: pure logic, API (recorded REAL mutation envelopes incl. a forced `STATE_RACE`), hook refresh, dialog component, detail integration; 14 mutation checks fail tests (one survivor, clear-on-close, is hygiene and not DOM-observable); the shared `useApiResource` change was audited (the detail page is the only `refresh()` caller) and its key-change-during-refresh and refresh+reload races are tested. **Follow-up to file:** a Playwright workflow over the real mutation path. **Not verified:** `next build` (Google Fonts) and browser smoke (no Chromium).

Issue #250 — read-only Admin accounts UI — **merged to `main` in PR #263.** `/admin/accounts` (directory: search `q`, `role` and `accountState` filters, URL-driven pagination matching #181) and `/admin/accounts/[userId]` (detail + paginated governance history) under `(protected)`; ADMIN nav "Accounts" link. `RequireAdmin` withholds requests from non-ADMINs (backend stays the authority; its 403/401 are rendered); loading/empty/error/past-the-end states; **strict query parsing matching #181's `.strict()` schema** (unknown/repeated parameter, bad role/state/`q`/`page` are surfaced and never sent, never silently dropped or coerced); allowlist rendering (private reason/references/idempotency key and other excluded fields never rendered, proven by injection tests); history in API order; SYSTEM actor labelled; Admin/own rows show the operator-managed note (ADR-0012 GOV-T9). **No mutation capability**: the API module exports only three reads (pinned), only a GET form exists (ADMUI-L1–L6; `docs/architecture/admin-directory.md`). Tests: pure URL/presentation modules, API (recorded real `/accounts` envelopes), directory/detail component tests, page and route-resolution tests, nav tests; 17 mutation checks each fail tests. **Not verified:** `next build` (sandbox cannot reach Google Fonts) and browser smoke (no Chromium) — CI is the verification; no e2e spec added.

Issue #255 — administrator targeting enforcement (ADR-0012 D2/D3/D8) — **merged to `main` in PR #261.** `muteAccount`, `suspendAccount` and both lifts reject a self target (`403 FORBIDDEN`, `SELF_TARGET_PROHIBITED`) or any other ADMIN in any state (`ADMIN_TARGET_PROTECTED`) after the target load and before state preconditions; the atomic write pins `role != ADMIN`, state and `accountStateVersion` (a role change does not bump the version, so the role pin is required); SYSTEM expiry is exempt and unpinned; rejections change no account field, version, `authGeneration`, session or event; USER/EXPERT behavior unchanged; both reasons added to the client-safe allowlist. I1 holds for the product path by construction (no count/write/recount, no lock/transaction); the Operator path stays procedural (single run at a time). ADR-0012 unchanged; no Operator tool, no UI, no appeals (GOV-T11–T15; `docs/architecture/admin-targeting-enforcement.md`). Tests: `admin-targeting.test.js` (53: self x4, peer x4 x3 states, USER/EXPERT regression, check order, side-effect snapshots, deterministic role-change races via barriers, mutual/all-pairs races, last-capable-Admin scenarios, SYSTEM expiry, filter pins); 11 mutation checks each fail tests; two existing fixtures changed to write Operator-imposed state directly. **Open:** F2 Operator tool, F3 #177/#178 guard, F4 runbook, F5 directory flag.

Issue #249 — administrator self-targeting and peer-targeting policy — **merged to `main` in PR #258 (ADR-0012 + register GOV-T1–T10; documentation only).** Admins cannot mute/suspend/lift themselves or other Admins (any state); ADMIN-only on USER/EXPERT targets is unchanged; restricting/restoring an Admin is an out-of-band **Operator** act (not a role); invariant I1: at least one governance-capable Admin (role ADMIN, effective state ACTIVE) always exists, no override, held by construction through the product and by an explicit guard in the Operator tool; Admin deletion of the last capable Admin barred for #177/#178; recovery: new Admin via bootstrap CLI (works today), Operator restore tool (not built), TEMPORARY restrictions self-heal, no Admin appeals. Reasons `SELF_TARGET_PROHIBITED` / `ADMIN_TARGET_PROTECTED`; audit `OPERATOR` actor type reserved. Supersedes the "no rule invented" notes (GOV-M6, GOV-S7). **Compliance gap:** the #174/#207 endpoints still allow self/peer restriction until **#255** (backend enforcement; #250 stays the read-only Admin UI and consumes the policy for presentation only); production must not rely on Admin-targeting safety before then. Follow-ups to file: Operator restrict/restore tool, #177/#178 guard, runbook, optional directory flag. Related: #174, #181, #207, #219; enforcement #255; read-only Admin UI #250.

Issue #251 — account state at session bootstrap — **merged to `main` in PR #253.** `AuthProvider` consumes `/auth/me.accountState`: `HARD_SUSPENDED` -> `status: "suspended"`, no user (never enters the authenticated surface); `MUTED` -> stays `authenticated` with `restriction: "muted"`; refresh answering `ACCOUNT_SUSPENDED` -> suspended; state learned via a best-effort `/me` after login and bootstrap refresh. One app-wide `AccountRestrictionBanner` reuses the #248 notice (`variant="banner"`); `RequireAuth`/`AuthControls` handle `suspended`. `/auth/me` contract and backend untouched; anonymous/session-failure/unavailable/logout unchanged (BOOT-L1–L6). Tests: node bootstrap matrix (`auth-state.test.js`), `/me` parsing and a real-provider integration test driven by `/auth/me` envelopes RECORDED from the real backend, banner/RequireAuth/AuthControls tests; 12 mutation checks each fail tests. **Open:** `DELETION_PENDING` presentation (#177); no layout-wiring test for the banner.

Issue #248 — frontend `ACCOUNT_MUTED` / `ACCOUNT_SUSPENDED` handling — **merged to `main` in PR #252.** `getAccountRestriction` (403 + exact `code`; `ApiError.code` already preserved), shared `RestrictedAccountNotice` (muted: contribution paused, reading preserved; suspended: explanation + existing sign-out), wired into `LoadError`/`loadErrorMessage` (client loads), login, and a branch ahead of the generic 403 in all nine write mappers. No private governance detail, no appeal policy, no backend/auth-flow change (FRS-L1–L3). Tests: `account-restriction.test.ts` (contract from envelopes RECORDED from the real backend: 403/`success:false`/`data:null`/`code`; generic 403/401/network/500 unchanged), `restricted-account-notice.test.tsx`, extended comment-composer and project-create tests; six mutation checks fail tests. Vitest 1073/1073, node 21/21, tsc and eslint clean; `next build` not completed (sandbox cannot reach Google Fonts). **Open:** `/auth/me` returns `accountState` but the frontend ignores it (suspension is discovered per request).

Issue #181 — Admin directory read API — **merged to `main` in PR #245.** ADMIN-only, read-only `GET /api/v1/accounts` (paginated; `role`/`accountState` filters; `q` = email/name prefix or exact id; `createdAt DESC, _id DESC`), `GET /:userId`, `GET /:userId/history` (governance events, safe actor projection, no private reason/references/idempotency key); `.strict()` query schemas; explicit allowlist DTOs (no password/sessions/bio/expertApplication/generations); `restriction.lapsed` for expired-unlifted restrictions; reads never mutate or write events; one new index `user_directory_order` (name-prefix search unindexed, documented). No governance mutation, no schema change besides the index (DIR-L1–L4; `docs/architecture/admin-directory.md`). Tests: `account-directory.test.js` (18, auth-before-validation enforced: authorization matrix, leakage, pagination/ties, filters, regex safety, history, no N+1, no-mutation surface, index plan); five mutation checks (ADMIN check, regex escape, private-reason leak, `_id` tiebreak x2, strict history query) each fail tests. Verified on real MongoDB 7.0.34 (conda-forge build, matches CI `mongo:7`): backend suite 2093/2093, `verify:models` 59/59, `verify:validation` 89/89, `verify:cookie-config` 10/10. **Open:** private-reason visibility to ADMIN, deletion-notification content (ADR-0010 deferred), read rate limiting. **Next:** Admin governance frontend surface consuming this contract.

Issue #219 (fixes #217) — HARD_SUSPENDED restoration / session-cleanup race — **merged to `main` in PR #224.** Root cause: restoration deleted the account's refresh sessions *before* its conditional state update, so a stale worker that lost the race to an Admin lift could delete the fresh post-restoration session (and merely moving the delete after the update would leave an ACTIVE account with reusable old sessions after a crash). Protocol (documented first, `docs/architecture/hard-suspension.md`): `Session.authGeneration` (optional, absent = 0, no migration) stamps the credential generation at issuance; `refresh()` rejects any session not at the user's current generation (crash-safe: old credentials are dead the instant the restoring write commits); one restoration core serves Admin lift, request-path expiry, login-path expiry and sweep; only the **winner** of the conditional update cleans up, bound to `generation <= restoredGeneration`, so no stale/late/duplicate cleanup (including a delayed suspension-time cleanup) can match a later session; cleanup is best-effort, never throws, never blocks the lift or its event; reconciliation via idempotent `purgeStaleSessions`, a login-time purge and the Session TTL. MUTE unchanged (no cleanup, no bump). Tests use explicit barriers on inert hook points (`governanceTestHooks`), no sleeps: stale worker vs Admin lift, concurrent workers, winner's late cleanup, expiry vs login, Admin lift vs expiry, sweep, delayed suspension cleanup, cleanup failure + recovery, pre-suspension refresh rejection on every restoration path, fresh-session usability, backward compatibility, MUTE. Seven mutation checks (including reintroducing the original unbound pre-flip delete) each fail tests. **Unchanged:** audit event is still a second non-transactional write (#204); #219 does not deliver durable state/event atomicity. **Remaining:** residual stale Session documents may linger until the next login, a bound cleanup or the TTL (inert by generation); the `governanceTestHooks` seam is intentionally exported. Verification: see the report.

Issue #207 — HARD_SUSPENDED lifecycle and suspension enforcement — **merged to `main` in PR #216.** Admin `POST /api/v1/accounts/:userId/suspend` (explicit `kind` TEMPORARY with future `expiresAt` | INDEFINITE; private `reason` required; optional `safeReason`) and `/suspend/lift`; only ACTIVE is an eligible source (MUTED, DELETION_PENDING, PERMANENTLY_DELETED -> 409), atomic state+version updates, one idempotent governance event per transition. Refresh sessions are deleted at suspension and stale ones at restoration through the generation-bound protocol of #219 (below); **access tokens are invalidated by a per-user credential generation** (`User.authGeneration`, `gen` claim only when non-zero, checked on every request) bumped in the same atomic write that restores eligibility (lift, expiry, sweep), so no pre-suspension access token is usable after restoration and a fresh login is required (found as a review blocker; bumped at restoration so stale tokens still get `ACCOUNT_SUSPENDED` while suspended; expiry discovered by an old-token request makes it unauthenticated; MUTE never bumps it). Enforcement reuses `accountStateMiddleware` (`403 ACCOUNT_SUSPENDED`, anonymous browsing unaffected, precedence over MUTE by single state). Expiry is effective-state evaluation in `authMiddleware` and at login (otherwise an expired suspension would stay locked out), persisted idempotently with a SYSTEM `SUSPENSION_LIFTED` event; INDEFINITE never expires; `liftExpiredSuspensions` sweep exists, unscheduled. **Audit:** #204 is still open, so #207 adds no new pattern: the #174 retry-and-surface step is extracted to the single seam `services/governance-audit.js#recordTransitionEvent` that #204 will replace (behavior unchanged: failure = missing event, never a false one). Verified on real MongoDB 8.3.7 (CI runs mongo:7): backend suite 2033/2033 incl. 53 new tests (credential-invalidation invariant tested for Admin lift, request-path expiry, login-path expiry, sweep, concurrent lift/expiry, repeated cycles); mutation checks on session purge, generation bump, middleware generation check, expiry promotion, source-state rule and login generation each fail tests. **Unresolved:** no rule on suspending Admins/self (indefinite self-suspension can lock an Admin out); MUTED -> HARD_SUSPENDED is a conservative implementation-level rejection (ADR-0010 defers, does not prohibit); no max duration; user-facing suspension details deferred to #176; durable audit (#204). A HARD_SUSPEND requires a private reason (not a universal governance rule). GOV-X1/X2 untouched. Doc: `docs/architecture/hard-suspension.md`.

Issue #174 — MUTE enforcement and expiration — **implemented; merged (PR #206).** `contributionRestrictionMiddleware` (mounted after `accountStateMiddleware`) rejects every non-safe method from a MUTED actor with `403 ACCOUNT_MUTED` — fail-closed, empty allowlist, no per-feature exceptions, so future write endpoints are blocked by default; reads, `/auth/*`, refresh and logout stay available and MUTE does not invalidate sessions. Expiry is server-side: `authMiddleware` computes the effective state per request (an expired mute stops blocking immediately) and lazily persists the lift (SYSTEM `MUTE_LIFTED`, idempotent, race-safe); `liftExpiredMutes` sweep exists but is not scheduled. New `account-governance.service` (`muteAccount`, `liftMute`, `expireMuteIfDue`, `liftExpiredMutes`) uses conditional atomic updates pinned on state+`accountStateVersion` and records one idempotent governance event per transition; Admin routes `POST /api/v1/accounts/:userId/mute` and `/mute/lift`. Verified on real MongoDB 8.3.7 (CI runs mongo:7): backend suite 1980/1980 incl. 28 new tests (every existing write route, drift test against the real router, synthetic future endpoints, expiry incl. concurrency, admin contract); mutation checks on guard mount, method rule and expiry each fail tests. **Unresolved/deferred:** the event write is a second, non-transactional operation (failure = missing event, never false); allowlist entries for appeals/deletion/recovery; whether to expose expiry/safe reason in `ACCOUNT_MUTED`; muting Admins/self (no rule invented); nothing schedules the sweep; frontend does not handle `ACCOUNT_MUTED`; the mute version pin is defense in depth not isolated by tests. GOV-X1/X2 untouched. Doc: `docs/architecture/mute-enforcement.md`.

Issue #172 — append-only governance audit events — **merged to `main` in PR #203.** New `GovernanceEvent` model (dedicated collection; ADR-0010 implementation amendment, `verify-models` 8j updated) with the 11 required event families, `actorType` USER|SYSTEM, `target`, `previousState`/`resultingState`, private `reason` + user-visible `safeReason`, typed `references`, explicit `occurredAt`, required unique `idempotencyKey`. Append-only at the application/Mongoose boundary (all event-domain fields immutable, `createdAt` is generated metadata; save of existing docs and update/replace/delete/bulkWrite rejected as `GOVERNANCE_EVENT_IMMUTABLE`; raw-driver writes are NOT blocked, so DB-level permissions are needed for an authoritative guarantee). The validator checks event shape, not lifecycle legality — mutation services own that; service exposes only `recordGovernanceEvent` (same key + same content returns the original, different content → `INVALID_STATE`/`IDEMPOTENCY_KEY_CONFLICT`, race-safe) and `getGovernanceEvent`. `toJSON` strips the private reason; only an affected-user allowlist projection exists. No routes, Admin UI, authorization, `User` change, or mutation APIs; GOV-X1/X2 untouched. Verified on real MongoDB 8.3.7 (CI runs mongo:7): backend suite 1897/1897 incl. 69 new tests; mutation checks on hooks and the unique index each fail tests. **Unresolved:** SYSTEM actor representation, per-action reason requirements beyond EXPERT_REVOKED, retention period, DB-level write protection (raw driver bypasses Mongoose), event reference on the User restriction (#171 follow-up). Doc: `docs/architecture/governance-audit-events.md`.

Issue #171 — account state and current restriction persistence — **merged to `main` in PR #200.** `User` gains optional `accountRestriction` (`kind` TEMPORARY|INDEFINITE, `expiresAt`, `safeReason`) and `accountStateChangedAt`; valid stored (state, restriction) combinations defined once in `server/src/domain/account-restriction.js` and enforced by a pre-validate hook (only when governance paths change; raw updates must call `validateAccountRecord`); `toJSON` strips the restriction; two partial indexes (state/changed-at over MUTED, HARD_SUSPENDED, DELETION_PENDING — PERMANENTLY_DELETED deliberately excluded; and expiry). No history, mutation API, expiry evaluation, appeals, deletion workflow, or Expert revocation; #173 code untouched; GOV-X1/X2 untouched. **Found:** pre-#173 users lacking stored `accountState`/`accountStateVersion` fail every refresh (`REFRESH_FAILED`) because the #173 reservation filters on the stored version; added idempotent `npm run backfill:account-state` (dry-run default, `--apply`, counts only, `updatedAt` untouched) — **run before relying on refresh for pre-#173 accounts.** Verified on real MongoDB 8.3.7: backend suite 1882/1882; persistence tests are target-state combinations, not transition policy, `verify:models` 55/55 (CI runs mongo:7). **Unresolved:** outstanding suspension under DELETION_PENDING not storable (ADR-0010 deferred); governance event reference awaits #172. Doc: `docs/architecture/account-state-persistence.md`.

Issue #170 — Account Governance ADR and decision-register recording — **merged to `main` in PR #195.** `docs/adr/ADR-0010-account-governance.md` records the decisions locked in #168 (lifecycle states, MUTE, HARD_SUSPENDED, sessions, `ACCOUNT_SUSPENDED` contract, anonymous boundary, evasion limits, appeals, user-owned deletion/recovery, async permanent deletion, Model B → Model C, Expert revocation, Admin capability boundary, append-only audit, directory vs analytics) with lifecycle/suspension/appeal/deletion diagrams and state, session, data-disposition, Admin-capability, audit and evasion matrices. Register: GOV-L1–L15 + reconciliation notes GOV-X1–X4 in `docs/architecture/decision-register.md`; pointers added to `account-state-enforcement.md`, `domain-model.md`, `authentication-session-storage-design.md`, AUTH-L6. No new policy, retention period, code, schema, route or UI. **Open, recorded not resolved:** Product Law 1/Invariant 10 vs Model B anonymization — a policy contradiction to resolve before permanent deletion (GOV-X1); ADR-0007 invariants constraining the future Expert-revocation policy — an unresolved intersection, not yet a contradiction (GOV-X2); all items under ADR-0010 "Deferred decisions". Source of truth was #168's resolution text; its comment history could not be retrieved in the authoring environment.

Issue #166 hardening — Community Activity data-access verification — **merged to `main` in PR #194.** The projection itself shipped earlier (PR #186; ADR-0009 offset pagination, comparator `activityAt DESC, sourceType ASC, resourceObjectId DESC`, unchanged). This pass adds `community-activity.hardening.test.js` (11 tests): page-boundary/tie determinism with no duplicates, past-the-end/empty/limit-bound behavior, exact item key set + no workflow/remediation/review/dispute/PII leakage, matching-`refType` comment scoping, reply counting, read-only guarantee, **one DB operation independent of population size (no N+1)**, and **`explain` proof that every comment lookup uses `refType_1_refId_1` with zero collection scans**. Service: comment stats now `$sum`/`$max` (no per-target `$sort`), explicit `allowDiskUse: true` for the global sort, `buildCommunityActivityPipeline` exported for plan inspection, and `category` is now always present (`null` when absent) to match the frontend `string | null` type. No API/ADR/index/schema change. **Accepted limitation (documented in `docs/architecture/community-activity.md`):** request-time derivation scans all eligible source documents database-side (O(N)); a materialized projection is a separate future decision. #166 stays open only for administrative closure.

Issue #192 — frontend lifecycle action UI (ADR-0008 slice 4) — **merged to `main` in PR #193.** `IssueDetail` mounts `IssueActionBar`, a client island that reads the viewer-specific `GET /api/v1/issues/:issueId/workflow` (via `useApiResource`) and renders lifecycle/remediation controls only for server-listed `workflow.actions` (11 known; unknown IDs ignored). No role/status/assignee permission inference; mutation endpoints remain the security boundary. The registry (`src/lib/issues/issue-actions.ts`) is descriptive (label/endpoint/input rules), never authoritative. A mutation's returned `workflow` is adopted and the Issue is refreshed with `router.refresh()`; 403/409/`INVALID_STATE`/`STATE_RACE` never retry, they re-read `/workflow` and explain afterwards; raw backend messages are never shown. Anonymous (401/403) renders nothing; the page stays public. No new dependency, no backend change, no dialog abstraction (inline form). **Debt:** grantee is a raw user-ID field (no user picker); nothing is rendered while the workflow read is in flight (small layout shift for signed-in viewers). **Not verified locally:** real-browser rendering/responsive layout and the Playwright smoke suite.

Workflow capability read model (`workflow.actions`; prerequisite of ADR-0008 slice 4) — **merged to `main` in PR #189.** The viewer-specific workflow view now lists the operations the viewer may perform (explicit list of 11 names), from one shared evaluator built on the same predicates the services enforce; an agreement matrix test runs every operation against the real services for every state × actor. Backend only, read-only, schema-free (WFA-1–7). Open policy questions (not decided): `resolution.fail` has no resolver-independence rule (mirrors the services); whether ADMIN may hold a grant (ADR-0007 §2 currently allows it). **Next:** lifecycle action UI (frontend) rendering only `workflow.actions`.

Issue-detail progression timeline (ADR-0008 slice 3, frontend) — **merged to `main` in PR #154.** `/explore/[issueId]` gains a "Progress" summary (`nextAction`, `waitingSince`, accepted responsible party, read-only `resolutionDisputed` notice) and a "Timeline" of the server's public activity log, replacing the duplicate "Status history" list (TL-1–8). Read-only: no lifecycle, progress-note, dispute or escalation controls; no backend change; route stays public. Tests include a payload recorded from the real backend. **Next:** lifecycle action UI (ADR-0008 slice 4).

Issue #148 — derived Issue progress read model (ADR-0008 slice 2) — **merged to `main` in PR #149.** Detail read gains `nextAction`, `waitingSince`, `resolutionDisputed` (`false` today only because dispute storage does not exist yet; a limitation, not a claim that disputes cannot exist); new `GET /api/v1/issues/attention?queue=…` EXPERT-only needs-attention queues (oldest first, paginated). Derived only: no status/schema/collection/index/mutation; pending grant indistinguishable from none (PRG-148-1–7). Tests: `issue-progress.test.js`, `issue.progress.routes.test.js`. **Next:** Issue-detail timeline (frontend), then lifecycle action UI; frontend types for the new fields ride with the timeline slice.

Issue #136 — Issue progression, accountability and escalation — **decided: ADR-0008 + register PRG-L1–L13, documentation only.** D-1..D-11 resolved at review: no new status; disputes are a stored, inert, embedded `disputeHistory` (any signed-in non-resolver raises; a non-resolver EXPERT or an ADMIN-for-abuse dismisses; the resolver can do neither; open only while `resolved`, history append-only afterwards; closed atomically by verify/fail-verification); progress notes approved (`progress` event); stalls/attention derived (`nextAction`, `waitingSince`, boolean `resolutionDisputed`); resolver sees reason not identity (privacy by interface, not anonymity); notifications/evidence/external referral/verified-disputes deferred. No code, route, schema or UI changed. **Next:** derived progress read model, then the Issue-detail timeline and action UI, then progress notes and the dispute slices.

Issue #128 — bounded timeout and cancellation in the shared API client — **merged to `main` in PR #147.** `apiRequest`: 15 s default limit over fetch + body read, composed `AbortController` with the caller's `signal`, timeout = `network`/`reason: "timeout"`, caller abort = `aborted` (APIC-L1–L4). `useApiResource` passes an `AbortSignal` aborted on unmount/key change/reload; the five hook consumers forward it. Frontend only. Tests: `client.timeout.test.ts`, `use-api-resource.test.tsx`, Dashboard timeout regression.

Issue #54 — authenticated Dashboard surface — **merged to `main` in PR #146.** `/dashboard` under `(protected)`, one `GET /api/v1/dashboard` through the existing API client/`useApiResource`, platform vs. "your activity" sections, status breakdowns with text labels, loading/error/zero states; no client-side aggregation, no backend change (DSH-L7). `/dashboard` removed from the nav test's deferred list. Tests: `dashboard.test.ts`, `dashboard-view.test.tsx`, `dashboard-view.contract.test.tsx`, `(protected)/dashboard/page.test.tsx`. **Not verified locally:** real-browser rendering/responsive layout (no Chromium in the authoring sandbox).

Issue #53 — Dashboard aggregation read contract — **implemented on `main`; consumed by PR #146.** `GET /api/v1/dashboard` (authenticated, any role): `platform` aggregates of public data + the caller's own `mine`, zero-filled, no ids. No approved metric list existed; contract bounded to inspected evidence (DSH-L1–L6). Users-by-role excluded; no indexes/collections added (revisit trigger recorded). Tests: `dashboard.service.test.js`, `dashboard.routes.test.js`. **Next:** #54 Dashboard frontend consumes this contract.

Issue #127 — separate liveness and database readiness — **implemented on `main` (issue closed).** `GET /api/v1/health` stays liveness (no MongoDB); new `GET /api/v1/ready` is readiness from `mongoose.connection.readyState` (`isDatabaseReady()`), 200/503 with fixed bodies, mounted before `authMiddleware` (HLT-L1–L5). Playwright now waits on `/api/v1/ready`. Tests: `server/tests/health.routes.test.js`. **Open:** deployed-platform probe configuration (liveness vs readiness) is hosting-side.

Issue #139 — pin JWT verification to HS256 and require `exp` — **merged to `main` in PR #144.** Access and refresh verification now use `algorithms: ["HS256"]` plus an explicit `exp` presence check (AUD-L4, resolves audit F-05); issuer unchanged apart from passing the default algorithm explicitly. Claims, lifetimes, secrets, cookies, rotation, actor context and D-3a untouched. Tests: `server/tests/auth-tokens.verification.test.js`.

Issue #142 — ADR-0007 HTTP exposure (explicit lifecycle + remediation routes, explicit public/workflow DTOs, allowlisted failure `reason`) — **merged to `main` in PR #143.** 13 routes under `/api/v1/issues` (RT-142-1), `PATCH .../status` removed (RT-142-2), `changeStatus` gains `expectedFrom` (RT-142-3, atomic filter unchanged), DTOs in `services/issue.dto.js`, compatibility ledger in `decision-register.md`. Domain policy, schema, indexes, frontend untouched. `POST /issues` 201 keeps its pre-#142 shape (dedicated mapper). **Follow-ups:** align the 201 shape with GET, frontend typings, timeline + action UI.

Issue #140 — ADR-0007 backend domain slice (remediation grants + lifecycle authorization) — **merged to `main` in PR #141.** Grant operations (`remediation.service.js`), accepted-grantee authorization for start/resolve, notes, append-only `remediationHistory`, adaptive self-grant, pure activity-log/visibility projections, `getIssueActivityLog` / `getIssueWorkflowView` service reads; no routes/UI/escalation/indexes/collections. Findings fixed in-slice: private fields leaked via raw-document serialization (REM-L11) and a status-level ABA race in verification (REM-L12). **Next:** routes + public/workflow DTOs (replace the generic PATCH), then timeline UI.

ADR-0007 — remediation authorization (D-3a resolved) — **accepted, revised after review, design only (no code).** Explicit EXPERT-issued, grantee-accepted, issue-scoped grant embedded on the Issue, identified by `grantId` (REM-L1–L10); adaptive self-grant below an EXPERT-count threshold; per-issue public activity log as a derived read model. **Next:** backend-domain implementation issue (no routes/UI/escalation), then routes/DTOs, timeline, UI.

Issue #129 — baseline HTTP security headers — **merged to `main` in PR #137.** Web via `next.config.ts` `headers()`, API via first-mounted Express middleware (HDR-L1–L4).
**Open:** production header verification on deployed hosts (HSTS, CDN/static behavior) and the separate CSP decision; see `docs/architecture/http-security-headers.md`.
Issue #27 — authentication security audit — **merged to `main` in PR #138.** Two confirmed defects fixed: rate-limit bypass via forged `X-Forwarded-For` (new required `TRUSTED_PROXY_HOPS`) and limiter reaper wiping live counters (AUD-L1–L3). **Open:** set/verify `TRUSTED_PROXY_HOPS` on the real host; browser verification (#29); optional hardening F-04…F-07 in `docs/architecture/authentication-security-audit-27.md`.

Issue #134 — copyable Issue IDs for every status + human-readable locations — **merged to `main` in PR #135.**
IDs: card/detail show the canonical ID for all statuses, decoupled from project eligibility. Locations: optional untrusted `Issue.locationLabel`
persisted at report time (LOC-L1–L9); authenticated, rate-limited, cached `GET /api/v1/geocode/search` over a Nominatim-compatible adapter;
place search is the primary report-form input, manual lat/lng collapsed; no reverse geocoding, device coordinates never leave the browser/server.
**Open:** production geocoding provider not chosen (`docs/architecture/geocoding-provider-comparison.md`); until configured, production has place search disabled.
Existing issues have no label (backfill not decided).

Issue #2 — navigation accessibility/responsive hardening — **implemented.** Active-route state on desktop and mobile via a small
client `NavLink` (any match highlights; only an exact match exposes `aria-current="page"`, so one current link per landmark; matcher in `src/lib/navigation.ts`) so the Navbar stays a Server
Component; drawer closes on any link activation, Escape/overlay/close, route change and growth to desktop width; 44px touch targets
on mobile controls; forced-colors focus outline fallback. No new dependencies or routes.

Expert application details — **backend and frontend implemented; merged (PR #124)**
Strict submission on the `->pending` history entry, server-hashed acknowledgement, revision-pinned atomic decisions, required reject note,
shared pure domain module, apply rate limit (EXP-L9–L15; design doc). BREAKING: apply body, approve/reject `{ revision, note }`; the
frontend sends them (contract boundary `src/lib/expert/submission-contract.ts`, `ExpertStatusProvider`, `AuthProvider.refreshUser`, applicant form + timeline, admin master-detail with revision-pinned decisions, nav chips; EXP-L16–L20, UI-L4 and UI-L2 superseded). Taxonomy provisional (EXP-L15). The governance E2E spec (`e2e/governance-lifecycle.spec.ts`) was
updated in #124 and runs in the CI `e2e` job (Playwright + `mongo:7`); no pass/fail result is recorded in this repository, so see the CI run for that PR.

Role-aware Expert UI (frontend over #91) — **implemented**
USER apply/status page, ADMIN Expert-application queue (approve/reject), role-aware nav (desktop/mobile/Learn).
No backend change. See decision-register UI-L1–L5. (#102 production bootstrap remains deferred.)

Issue #118 — remove credential-bearing `--mongo-uri` from the bootstrap CLI — **implemented**
Connection string only from `MONGO_URI`; `--mongo-uri` (any spelling) and any URI-shaped argument refused (right after the `--password` refusal, before production/confirmation/target/connection checks), no env fallback,
fixed non-echoing message (`hasCommandLineConnectionString`, BSC-L4). #109 target validation and exact-URI pass-through unchanged.
Runbook §3/§4.4/§5.3c. Tests: `bootstrap-mongo-uri-contract.test.js` (DB-free). #111 (PR #119) is merged; this builds on its `runCli()`/`main()`.

Issue #111 — bootstrap CLI orchestration and cleanup tests — **merged (PR #119)**
`runCli()`/`main()` extracted (all boundaries injectable); cleanup awaited exactly once after any connect attempt, never replaces the
primary error (BCO-L1–L4). Replaces unhandled `.finally(disconnectDB)`. `tests/bootstrap-cli.test.js` (37) + subprocess harness.

Issue #110 — secure production bootstrap credential input — **merged (PR #117)**
Hidden no-echo prompt (`scripts/secret-prompt.js`, raw-mode restore on submit/Ctrl+C/EOF/stream error/SIGINT|TERM|HUP/exit),
password entered twice; `--password` CLI flag **removed** (refused); password only via `ADMIN_PASSWORD` secret injection or hidden
prompt; non-tool errors print name/code only (`describeFailure`); `connectDB({ redactErrors })` opt-in. Runbook §4/§6 rewritten.
Residual `--mongo-uri` argv exposure: resolved by #118 (below).

Issue #89 — local ADMIN provisioning — **implemented**
`npm run provision:admin` (loopback + `_dev` DB + explicit opt-in, fail-closed); `seed:users` removed; shared
`local-db-guard.js`. See decision-register ADM-L1–L4 and server/README.md. Dev DB must be named `*_dev`.

Issue #90 — Knowledge moderation workflow — **implemented**
Lifecycle/authority already complete (ADR-0004); added public-read feedback-leak fix (MOD-L2), real-#91-Expert fixtures (MOD-L3),
end-to-end `knowledge.moderation.test.js`. No frontend change.

Issue #91 — Expert onboarding/verification — **implemented**
ADMIN-only approve/reject (EXP-L1); embedded `User.expertApplication` + append-only history (EXP-L2/L3);
atomic role grant (EXP-L4). Routes `/api/v1/expert-application`. Fixture: `server/tests/helpers/expert.js`.
Frontend + ADMIN provisioning deferred (#89). Details: decision-register "Locked — Expert Authority (#91)".

Issue #87 — copyable issue IDs — **implemented.**
`CopyIssueId` (`src/components/issues/`): ID + copy on Issue detail, compact copy button on
IssueCard; shown only for project-eligible statuses (`isProjectEligible`, mirrors server
`ELIGIBLE_ISSUE_STATUSES` — `open` excluded). Copies raw `_id` (= `originIssue`). Clipboard
failure → inline status, ID stays selectable. No backend/contract change. Frontend-only;
local state, no new deps.

Issue #85 — browser smoke coverage — **implemented.**
Playwright (Chromium) in `e2e/`; real backend + MongoDB, no mocks; seeded via domain
services (`server/scripts/seed-e2e.js`, `_e2e` DB only). New `e2e` CI job. Not yet
run end-to-end in the author's sandbox (no mongod / browser download); first CI run is
the verification. Details: `docs/engineering/testing.md` ("Browser smoke suite").

Issue #84 — CI verification — **implemented.**
`.github/workflows/ci.yml`: PRs to `main` + pushes to `main`. `frontend` job runs
`npm run verify:frontend`; `backend` job runs `npm --prefix server run verify`
against a pinned `mongo:7` service container (rationale in testing.md) (no skipped/mocked Mongo tests). Node 22,
lockfile-strict `npm ci` for root and `server/`. No app behavior changes.
Details: `docs/engineering/testing.md` ("CI").

Issue #83 — protected-route topology — **implemented** `src/app/protected/` → `src/app/(protected)/` (`git mv`; layout/auth
boundary unchanged). URLs are canonical (`/learn/new|mine|review[/id]`,
`/act/new`); `(protected)` is an implementation-only route group, never a URL
segment. All `/protected/...` links, test expectations and imports rewritten; no
redirects or duplicate tree. Route-contract tests assert canonical paths resolve
and `/protected/*` / `/(protected)/*` do not; public Explore/Learn/Act unchanged.
Docs: `docs/engineering/testing.md`, `docs/architecture/nextjs-patterns.md`.

Issue #82 — Explore adopts the #41 discovery filters — **implemented** `category`, `severity`, `q`, `bbox` +
existing `status`/`page`, all URL-driven (`src/lib/issues/discovery.ts`),
validated with the backend's own `issue-search.js`. Native GET filter form
(blank params redirect to the canonical URL), "Search this area" bbox
control on the map (explicit, never clamped). Backend contract and
protected-route topology untouched. Details:
`docs/architecture/issue-discovery-contract.md` ("Frontend adoption").

Issue #81 — route/link contract — **implemented.** Shared test-only
resolver `src/test-utils/app-routes.ts` (static, `[param]`, `(group)`,
catch-all reported-not-trusted; no Next router reimplementation, no new
deps). #80's auth test now uses it; new `navigation-links.test.tsx` covers
Navbar/MobileNav/Learn workflow links; `product-links.test.tsx` covers the
Explore/Learn/Act link-producing components. `/community` and `/dashboard` are
linked in the nav but unimplemented — explicitly listed as deferred, and the
test fails when a page appears. Details: `docs/engineering/testing.md`.
Not touched: auth, routes, #82/#83/#85.

Issue #80 — public auth page URLs — **fixed.** Canonical URLs are
`/auth/login` and `/auth/register` (where the pages actually live; also
what 16 components and their tests already used). `LoginForm`,
`RegisterForm` and `AuthControls` (Navbar/MobileNav) linked to
`/login` / `/register`, which 404ed; they now use the canonical URLs.
No redirects, duplicate pages, or auth/API changes (`/api/v1/auth/*` is
unrelated). `src/app/auth/auth-routes.test.tsx` maps each rendered auth
href to its `page.tsx`, with a negative control for the old paths. The
planned `(auth)` route group never shipped; docs that said `/login` /
`/register` were corrected. Broader route/link audit: Issue #81.

Issue #6 — client-boundary audit — **complete; no code change.** All 29
`"use client"` modules reviewed against the dependency graph; none is an
unnecessary boundary (hooks/context/events, browser APIs or client-only
libraries, `ssr:false` dynamic import, framework requirement, or the
documented `providers/` boundary). Findings and the deliberately retained
borderline cases are recorded in `docs/architecture/nextjs-patterns.md`
("Client boundary audit"); the same change corrects a statement there that
the `FoundationStatusCard` shell was not a Client Component.

Issue #41 — public Issue discovery (backend) — **implemented (on
`main`).** `GET /api/v1/issues` now also accepts `category`, `severity`,
`q` (text) and `bbox` (`west,south,east,north`), all optional and
combinable; ordering is `createdAt` desc then `_id` desc. Contract:
`docs/architecture/issue-discovery-contract.md`; decisions: register
ROUTE-L2e. One new index (`issue_text_search`); persistence-design
amended. No lifecycle, auth, or D-3a change. Verified at the time against a real
`mongod` 3.6.8; the backend suite now runs against `mongo:7` in CI (#84).

Issue #50 — frontend Explore surface — **implemented; merged
(PR #77).** Public `/explore` (server-rendered from `GET /issues`: `status`
filter as links + URL pagination, list + Leaflet map of the issues on the
*current page*, skip-link past the map, loading/empty/filtered-empty/
past-the-end/error states) and `/explore/[issueId]` (public detail:
description, classification, location + single-marker map, read-only
status history, ISSUE discussion via `CommentThread`/`DiscussionComposer`;
404/400 → not-found, transport failure → retryable alert). Reporting stays
the #44 dialog behind `RequireAuth`; it now refreshes the list after a
successful report and links to the new issue. Leaflet/react-leaflet added
(first consumer; map is client-only via `next/dynamic` ssr:false, uses a
`divIcon` to avoid bundler-hostile default marker assets, markers are
keyboard-focusable and titled). Only the contract the backend had at the time was
used: no geo, search, category/severity filter or sort parameters were
sent (superseded by #82, which adopts them). No backend, lifecycle, or D-3a change; the detail page exposes no
transition controls and omits the unpopulated status-history `actor` id.

Issue #74 — authenticated Knowledge workflow reads — **implemented;
merged (PR #75)**. (The implementation environment had no `mongod`, so no pass
count was recorded at the time; the backend suite now runs against a pinned
`mongo:7` service in CI, #84.)
3 read-only routes: `GET /api/v1/knowledge/mine`,
`GET /api/v1/knowledge/review-queue`,
`GET /api/v1/knowledge/:knowledgeId/workflow`. Unblocks the review
lifecycle portion of frontend #51 (approve/reject/revise had no
reachable target). No schema, index, role, permission, or lifecycle
change; D-3a untouched; public Knowledge routes/DTO unchanged
(regression-tested). Decisions: review queue excludes the caller's own
submissions; list items are summaries (no `body`/`reviewHistory`), the
detail read carries them; separate workflow DTO. Full detail:
`docs/architecture/decision-register.md` ROUTE-L2 amendment (#74) and
ROUTE-L2a–L2d. The #51 frontend (mine/review pages, submit/
approve/reject/revise UI) has since merged (PR #76).

Routes — **implemented, reviewed, and verified for real against real
MongoDB: 232/232 tests, 54 suites, 0 failures.** Executed as 6 reviewed
checkpoints (A: shared HTTP error infra; B: 4 validation modules; C:
Issue routes; D: Knowledge/Comment/Project routes; E: `app.js`
integration + global 404/error normalization + `auth.routes.js`
migration; F: full verification + docs, this update). At that milestone's close (historical; not the current route surface): exactly 9 domain
routes, 1:1 with the 9 existing service operations (2 Issue, 5
Knowledge, 1 Comment, 1 Project), with no GET/listing/edit/delete route
at that time, confirmed by direct enumeration. Public/workflow read routes (#40/#48/#41, #74) and
Expert application routes (#91) were added later; see `server/src/routes/`. `AUTHORIZATION_POLICY_UNRESOLVED`
maps to 409 with a distinguishing `code` field, never silently folded
into `FORBIDDEN`'s 403 — D-3a's two blocked transitions remain exactly
as unresolved through the HTTP layer as they were at the service layer.
`auth.routes.js` migrated onto the shared `ApiResponse<T>` envelope
(fixing a confirmed pre-existing incompatibility with the frontend's
`src/lib/api/types.ts` contract — its responses used to omit `data`/
`message` entirely). Full detail:
`docs/architecture/routes-milestone-discovery-report.md`,
`docs/architecture/routes-implementation-plan.md`,
`docs/architecture/checkpoint-e-incident-report.md` (6 test failures
surfaced during Checkpoint E's first real-MongoDB run — 1 genuine
product gap fixed, 5 defects in a pre-existing, independently-authored
test file corrected — full root-cause analysis there),
`docs/architecture/decision-register.md` §"Locked — Routes"
(ROUTE-L1–L6).

Authorization & Ownership Policy — **implemented, reviewed, and
verified for real against real MongoDB: 138/138 tests, 32 suites, 0
failures** (127 prior + 11 new in `authorization.service.test.js`).
Consolidated the duplicated `requireActor()` (4 identical copies → 1
shared module) and `requireRole()` (5 inline role checks → 1
single-role-only primitive — see `decision-register.md` AUTH-L1/L2)
across all four domain services. Ownership confirmed operation-specific,
not generalized (AUTH-L3). ADMIN's lack of a concrete capability
documented as an open gap, not manufactured (AUTH-L4). D-3a
re-confirmed out of scope, untouched (AUTH-L5). Full detail:
`docs/architecture/authorization-architecture-decision-report.md`,
`docs/architecture/authorization-implementation-plan.md`,
`docs/architecture/decision-register.md` §"Locked — Authorization &
Ownership Policy".

Authentication — Phases A–H **complete, reviewed, and verified for
real against real MongoDB**. Phases A–F: `npm run verify:models`
**44/44**, `npm run verify:validation` **44/44**, `npm test`
**113/113**, including every concurrency test (Issue, Knowledge, and
the refresh-token single-use race). Phase G (Zod validation): `npm run
verify:validation` **63/63** offline, three minor cleanup items
applied. Phase H (cookie deployment config): resolved topology is
genuine cross-site (frontend/backend on different registrable domains)
→ `SameSite=None` **default** (not just accepted — the code default was
corrected from `"lax"` to `"none"` during review, since a missing env
var must not silently produce a same-site cookie that only fails in
production), `Secure` forced regardless of `NODE_ENV`, `COOKIE_DOMAIN`
unset. `npm run verify:cookie-config` **10/10** offline. Full
authentication suite re-run against real MongoDB, closing both Phase G
and Phase H's open verification items: **127/127 passing, 30 suites**
(the 128-test figure in an earlier draft was an arithmetic error,
corrected against the actual reported run).

## Completed

### Routes
- Discovery report (`routes-milestone-discovery-report.md`): mapped
  all 9 existing domain-service operations to their eventual HTTP
  boundary; confirmed zero retrieval/listing operations exist anywhere
  (not deferred, genuinely absent); confirmed `auth.routes.js`'s
  response envelope did not conform to the frontend's `ApiResponse<T>`
  contract at all — a real, pre-existing defect. Reviewed; one
  contradiction caught before locking (`AUTHORIZATION_POLICY_UNRESOLVED`
  proposed at both 409-shared-with-two-other-codes and
  "must remain distinguishable" in the same review — resolved as 409
  + a distinguishing `code` field).
- Decisions locked as ROUTE-L1–L6 in `decision-register.md`, then
  renumbered once mid-review to match a corrected ID scheme (route
  inventory split out as its own decision, auth.routes.js migration
  split out from the general shared-error-utility decision) — every
  reference across `decision-register.md`, the implementation plan, and
  2 code files' comments updated consistently, not just the register.
- Implementation plan (`routes-implementation-plan.md`), 6 checkpoints
  (A–F), each reviewed before the next began.
- Checkpoint A: `server/src/http/respond.js` (`sendSuccess`, `sendError`,
  `sendValidationError`) — one shared error-mapping utility, replacing
  what would otherwise be 5 router-local copies. 21/21 pure unit tests,
  run for real (no DB needed).
- Checkpoint B: found 3 of 4 validation modules already existed
  (pre-dating this milestone) and already matched the locked service
  contracts; added the 2 genuinely-missing Knowledge schemas
  (`rejectKnowledgeSchema`, `reviseKnowledgeSchema`) rather than
  rebuilding what already worked. `verify:validation` 71/71.
- Checkpoint C: Issue routes (2). First DB-backed route tests, explicitly
  asserting D-3a's two blocked transitions return 409 +
  `AUTHORIZATION_POLICY_UNRESOLVED` and never 403.
- Checkpoint D: Knowledge (5), Comment (1), Project (1) routes — all 9
  domain operations now have a router. Reviewed with targeted
  coverage additions (EXPERT/non-EXPERT/self-review boundaries,
  D-COMMENT-1's cross-target-reply rejection, explicit envelope
  key-set assertions) before proceeding.
- Checkpoint E: mounted all 4 routers in `app.js`; normalized the
  global 404 and error handler onto the shared envelope; migrated
  `auth.routes.js` off its local error-mapping copy and onto the shared
  one, fixing its confirmed envelope non-conformance
  (`{success, user}` → `{success, data: {user}, message}`).
- **Incident, found and fully resolved same session**: first real
  `npm test` run after Checkpoint E reported 6 failures. Root-caused
  and fixed all 6 — 1 genuine gap (malformed JSON body handling, added
  to `app.js`), 5 defects in a pre-existing, independently-authored
  test file (`auth.failure-modes.test.js`, not part of this milestone's
  own deliverables): 3 stale envelope assertions, 1 inverted assertion
  (a test literally checking that an internal error message *was*
  leaking, backwards from its own stated purpose), 1 ES-module-import-
  hoisting environment-isolation bug. Full analysis:
  `checkpoint-e-incident-report.md`. Also recovered a sandbox-local
  regression mid-session (a `git stash drop` instead of `pop` during a
  pull had discarded Checkpoint E's own `app.js`/`auth.routes.js`
  changes in the working copy; restored from prior exports, no impact
  on already-shared deliverables).
- Checkpoint F (this update): confirmed by direct enumeration —
  exactly 9 domain routes, 1:1 with the 9 service operations, no
  extras. Full suite verified for real: **232/232 tests, 54 suites, 0
  failures.**

### Authorization & Ownership Policy
- Investigation report (`authorization-architecture-decision-report.md`):
  full inventory of existing authorization logic across all 4 domain
  services, distinguishing existing/deferred/genuinely-unbuilt policy.
  Reviewed and approved.
- Decisions promoted to `decision-register.md` as AUTH-L1–L5: shared
  `requireActor`/`requireRole` primitives (consolidation only, no new
  policy), ownership confirmed operation-specific (no generic
  `requireOwner()`), ADMIN's capability gap documented rather than
  manufactured, D-3a re-confirmed out of scope.
- Implementation plan reviewed; one correction applied before
  implementation (dropped the proposed `requireRole(actorContext, role,
  message)` third parameter in favor of one canonical FORBIDDEN message
  with structured `details.requiredRole`/`details.actualRole` — keeps
  the primitive narrow and deterministic per review).
- Implemented: `server/src/services/authorization.js` (new,
  `requireActor`/`requireRole`), all 4 domain services refactored to
  consume it. Found and fixed a gap in both the investigation report
  and the initial plan during implementation — `issue.service.js`
  actually has 3 EXPERT checks, not 2 (`open→acknowledged` was missed);
  corrected in code and retroactively in both docs.
- New `server/tests/authorization.service.test.js` — pure unit tests
  (no DB), 11 cases, run for real: **11/11**.
- Full suite verified for real against real MongoDB: **138/138 tests,
  32 suites, 0 failures**. Offline verify scripts unaffected:
  `verify:models` 44/44, `verify:validation` 63/63, `verify:cookie-config`
  10/10.

### Domain Model Decision Phase
- Full entity-by-entity Domain Model Analysis (User, Issue, Knowledge,
  Comment, Project, Recommendation)
- Issue status lifecycle resolved and documented in `docs/adr/ADR-0003-issue-lifecycle.md`
- Knowledge moderation lifecycle resolved and documented in `docs/adr/ADR-0004-knowledge-lifecycle.md`
- Issue↔Project relationship (cardinality, ownership, authority) resolved
  in `docs/domain/domain-model.md`
- Recommendation resolved as a derived, non-persisted service output
- Cross-entity consistency review performed — no contradictions found
- `docs/architecture/decision-register.md` records the full disposition: locked
  decisions, deferred items, implementation details, and the one
  remaining open dependency
- `docs/domain/domain-model.md` updated with resolved lifecycles and the
  cross-entity principle (ownership/participation/contribution/governance/
  verification are distinct forms of authority)

**Open dependency carried forward, not resolved:** D-3a — the mechanism by
which a user becomes an authorized remediation actor for
`acknowledged → in_progress` and `in_progress → resolved` is deferred to
the Project/Act authorization design. No role, assignment model, or
membership-based authority has been invented to close it. This blocks
final closure of the Issue authority matrix; it does not block persistence
design from proceeding.

### Persistence Design
- Five collections mapped: User, Issue, Knowledge, Comment, Project.
  Recommendation stays unpersisted (derived service output)
- Embedded status/review history (ADR-0005), conditional atomic lifecycle
  transitions (ADR-0006) — both locked and approved
- `docs/architecture/persistence-design.md` (approved)

### Phase D — Service Implementation
- `server/src/services/`: `issue.service.js` (createIssue, changeStatus),
  `knowledge.service.js` (createKnowledge, submitForReview, approve,
  reject, revise), `comment.service.js` (createComment),
  `project.service.js` (createProject)
- `server/src/services/errors.js`: `DomainError` + `DomainErrorCode`
  enum, including `AUTHORIZATION_POLICY_UNRESOLVED` as D-3a's concrete
  runtime representation — `changeStatus()` throws it unconditionally for
  `acknowledged → in_progress` and `in_progress → resolved`, for every
  role. No one can move an Issue past `acknowledged` through the service
  layer yet; this is intentional, not a bug
- Actor context boundary: every service takes `actorContext = { id,
  role }` as an opaque input; services never touch JWTs/headers/sessions
- D-COMMENT-1 locked and tested: replies must target the same
  `(refType, refId)` as their parent; cross-target and reply-to-reply
  both rejected
- `server/tests/`: one test file per service, plus
  `tests/helpers/testDb.js` (isolated `TEST_MONGO_URI` connection +
  cleanup). Full suite verified green against real MongoDB, including
  all three concurrency tests (Issue `open→acknowledged` race, Issue
  `resolved→verified` race, Knowledge `approve`/`reject` race)
- Fixed during verification: CastError → `VALIDATION_FAILED` translation
  on every service's first ID lookup; test discovery glob
  (`"tests/**/*.test.js"`); env loading moved from `server.js` to
  `db.js` so `npm test` (which never touches `server.js`) still gets a
  populated `process.env`, with `TEST_MONGO_URI` enforced distinct from
  `MONGO_URI` at runtime
- Full detail: `docs/architecture/decision-register.md` §Persistence Design,
  §Phase D

### Authentication — Architecture (locked) and Implementation Phases A–G

**Architecture**, reviewed and locked across four rounds of proposal →
correction (see `docs/architecture/decision-register.md` §"Locked —
Authentication" and the four supporting analysis documents in
`docs/architecture/authentication-*.md`): Topology B deployment,
HttpOnly-cookie-only browser transport, proportionate security posture,
five-endpoint minimal auth API scope, `actorContext = { id, role }`
unchanged, D-3a unaffected, dedicated `Session` collection, split
access/refresh JWT secrets, `{ sub }` / `{ sub, sid }` payload split,
fresh-DB role resolution, hashed-only refresh-credential storage, TTL ≠
runtime enforcement, single-use refresh rotation, and the L17
logout-vs-access-token-expiry trade-off.

**Implementation, Phases A–G of `authentication-implementation-plan.md`**:
- `server/src/config/env.js` — canonical, shared environment
  configuration entry point; `server/src/config/db.js` refactored to
  consume it (mechanical, `connectDB()`'s behavior and `{ envVar }`
  mechanism unchanged)
- `server/src/models/Session.js` — `userId`, `tokenHash` (`select:
  false`), `expiresAt` with a real MongoDB TTL index
  (`expireAfterSeconds: 0`); `_id` serves as `sid`
- `server/src/services/auth-tokens.js` — `node:crypto` scrypt password
  hashing (stored format embeds cost params for future upgrades),
  `jsonwebtoken` sign/verify for access (`{ sub }`) and refresh
  (`{ sub, sid }`) tokens via split `JWT_ACCESS_SECRET`/
  `JWT_REFRESH_SECRET`, SHA-256 refresh-token hashing (deliberately not
  the same mechanism as password hashing)
- `server/src/services/auth.service.js` — `register`, `login`,
  `refresh`, `logout`. No `resolveActor` — request-actor resolution is
  reserved exclusively for the future auth middleware (Phase E), per an
  explicit correction to the implementation plan
- Refresh rotation uses a single atomic `Session.findOneAndDelete`
  (`_id`, `userId`, `tokenHash`, `expiresAt: { $gt: now }`) — reuses
  Phase D's conditional-atomic-update pattern rather than a new
  concurrency strategy; verified with a strict concurrency test
  (exactly one of two simultaneous identical-token refreshes succeeds)
- `server/src/services/errors.js` extended with `INVALID_CREDENTIALS`,
  `EMAIL_ALREADY_REGISTERED`, `REFRESH_FAILED` — same flat
  `DomainError`/`DomainErrorCode` contract, no new hierarchy
- **Two real bugs found and fixed during focused review, before this
  was considered done**: (1) token signing originally happened *after*
  persisting the User/Session, so a signing failure (e.g. misconfigured
  secret) could leave a permanently-stuck, duplicate-blocked account —
  fixed by signing both tokens before any write; (2) `verifyPassword`
  could throw on a corrupted/malformed stored hash (invalid hex,
  invalid scrypt params) instead of safely returning `false` — fixed
  with explicit hex and parameter validation, plus 12 new tests proving
  each malformed case is rejected without throwing
- `server/src/middleware/auth.js` (Phase E) — the sole, exclusive owner
  of request-actor resolution: cookie extraction → `verifyAccessToken`
  → fresh `User` lookup by `sub` → `{ id, role }`. Advisory, never
  rejects a request itself — missing/invalid/expired tokens all resolve
  to `actorContext = null`, preserving Product Invariant 5 (anonymous
  browsing). Role is read fresh from the database on every request,
  never trusted from the token — verified directly with a test that
  changes a user's role mid-session and confirms the *same*, still-valid
  access token reflects the new role on the next request. As of Phase F,
  now actually wired into the real Express pipeline (see below) —
  Phase E's own review correctly identified this as a non-blocking,
  intentional integration gap at the time, not a defect.
- `server/src/routes/auth.routes.js` + `app.js` wiring (Phase F): the
  five-endpoint auth API (`register`, `login`, `logout`, `me`,
  `refresh`), self-contained — grep-verified (via a regex matching
  actual `from "..."` import specifiers, not naive substring search) to
  never import `issue.service.js`/`knowledge.service.js`/
  `comment.service.js`/`project.service.js`. `app.js` now wires
  `cookie-parser → cors → authMiddleware (global) → routes`, in that
  order. Two new dependencies added (`cookie-parser`, `cors`), both
  flagged as required before installing, per this project's standing
  practice.
- **Two service-contract gaps found and fixed before Phase F could be
  wired up**: `refresh()` returned only tokens, but the route needs
  `{ user }` in its response — fixed by resolving the user fresh
  (consistent with L11) and returning the same shape as
  register()/login(). `logout()` took a bare `sid`, but a route only
  ever has the raw refresh-token cookie — fixed to accept the raw
  token and internally attempt verification, staying idempotent for
  every failure mode (missing/malformed/expired/already-consumed).
- Duration parsing (JWT lifetimes, `Session.expiresAt`, cookie
  `maxAge`) consolidated into one shared function
  (`auth-tokens.js`'s `parseDurationToMs`) rather than three
  independent regexes that could silently drift apart — a correction
  applied during Phase F's own review.
- Cookies: `access_token` (`Path=/`) and `refresh_token`
  (`Path=/api/v1/auth` — the whole auth namespace, not just the two
  routes that read it; an earlier comment claiming otherwise was
  corrected). `HttpOnly` and `Secure` (production) are locked;
  `SameSite`/`Domain` read from env vars, explicitly not guessed from
  Topology B alone (separate deployment ≠ automatically cross-site).
- CORS: explicit `ALLOWED_ORIGINS` allowlist, `credentials: true`,
  never a wildcard with credentials; a disallowed origin gets no
  `Access-Control-Allow-Origin` header via `callback(null, false)`
  (not a thrown error, which had briefly produced a misleading 500
  before being caught and fixed). Verified directly against a live
  server, not just asserted, plus 3 dedicated regression tests.
- Error mapping is local to `auth.routes.js` only (no generic/global
  error module) and, per an explicit review correction, only forwards
  `.message` to the client for a **known, mapped** `DomainErrorCode` —
  any unmapped/unexpected error (a bug, a raw Mongoose/library error)
  is logged in full server-side and always returns a fixed generic
  body, never its own message. Originally verified with a
  currently-reachable scenario (a non-string password reaching
  `crypto.scrypt` with no Zod validation in front of it yet); Phase G
  has since closed that specific hole earlier and more precisely (see
  below) — the test was updated to reflect the improved behavior, not
  deleted.
- **Phase G (Zod validation)**: `server/src/validation/auth.validation.js`
  — `registerSchema` (name: trimmed, 1–100 chars; email: trimmed,
  lowercased, valid format; password: 8–128 chars, no composition
  rules) and `loginSchema` (email same canonicalization; password only
  checked for presence — deliberately does NOT enforce registration
  password-length rules, since a login attempt must still reach
  credential verification regardless of whether the password would
  satisfy today's registration policy). Wired into `/register` and
  `/login` only, via `parsed.data` (not raw `req.body`) — this is what
  actually delivers Zod's canonicalization forward, not just validates
  shape. No schema for `/refresh`, `/logout`, or `/me` (cookie/context-
  driven, nothing to validate).
- **Real bug found and fixed during Phase G gathering, not hypothetical**:
  `login()`'s `User.findOne({ email })` never normalized casing — Mongoose's
  `lowercase: true` schema option only fires when *saving* a document,
  not on a plain query filter, so a user registering as
  `Test@Example.com` (stored correctly as lowercase) who later typed the
  same casing at login would get a false `INVALID_CREDENTIALS`. Fixed
  with a local `canonicalizeEmail()` helper applied in **both**
  `register()` and `login()` directly — not only in Zod — specifically
  because every service function in this project is also called
  directly by tests, bypassing Zod/routes entirely; a fix living only
  in Zod would have left that direct-call path still broken. Proven with
  a test that calls `login()` directly (no HTTP, no Zod) with a
  differently-cased email against an already-registered lowercase one.
- Reviewed with three minor cleanup items, all applied: a stale
  "No Zod validation yet" comment in `auth.routes.js` (Phase G had
  since been implemented in that same file), stale "Phase C" labeling
  in `verify-validation.js`'s header/output (removed — a verification
  script shouldn't permanently encode milestone numbering), and one
  route-level test that claimed to prove name-trimming but only checked
  that registration succeeded — strengthened to assert the actual
  returned (trimmed) name.
- D-3a untouched: no file in this phase reads, writes, or reasons about
  Issue status/lifecycle
- **Phase H (cookie deployment config)**: `resolveCookieSameSite()`/
  `resolveCookieDomain()` added to `server/src/config/env.js` — fail
  fast on an invalid `COOKIE_SAME_SITE` (must be `strict`/`lax`/`none`)
  or a malformed `COOKIE_DOMAIN`, rather than letting an unvalidated
  string reach Express's cookie serializer. `baseCookieOptions()` in
  `auth.routes.js` now calls both; `secure` is forced whenever
  `sameSite === "none"`, independent of `NODE_ENV` (browser-enforced
  requirement, not optional). Resolved for this deployment: frontend
  and backend confirmed on genuinely different registrable domains →
  `SameSite=None`; `COOKIE_DOMAIN` stays unset (host-only) since the
  `Domain` attribute has no cross-registrable-domain use case here. No
  new abstraction added — `setAuthCookies`/`clearAuthCookies` already
  shared `baseCookieOptions()` before this phase. New offline verify
  script `scripts/verify-cookie-config.js` (`npm run
  verify:cookie-config`, 10/10) plus a new `auth.routes.test.js` block
  asserting `SameSite=None` + `Secure` even with `NODE_ENV=development`
  (requires real MongoDB; covered by the real-MongoDB 127/127 run recorded under Authentication above). D-3a untouched.
- Full detail: `docs/architecture/decision-register.md` §"Locked —
  Authentication"; implementation narrative in
  `docs/architecture/authentication-implementation-plan.md`

### Foundation Slice
- Root app shell: `layout.tsx` with metadata, fonts (Space Grotesk,
  IBM Plex Sans, IBM Plex Mono via `next/font/google`), Navbar, Footer
- ThemeProvider boundary (Client Component, isolated from Server layout)
- Route-level states: `loading.tsx`, `error.tsx`, `not-found.tsx`
- Design token system in `globals.css`: full named palette + semantic
  tokens, light and dark mode, `@theme inline` Tailwind v4 bridge,
  `contour-rule` utility, `prefers-reduced-motion` override
- One real Server → Client data loop: `getSystemSnapshot()` in `lib/system.ts`
  → `/api/system` Route Handler → `FoundationStatusCard` (server-seeded)
  → `FoundationRefreshButton` (client refetch via `useTransition`)

### UI Primitives
- `Button` (variant + size CVA, `asChild` via Radix Slot)
- `Card` + `CardHeader` + `CardTitle` + `CardDescription` + `CardContent` + `CardFooter`
- `Badge` (domain-aware variants: `default`, `verified`, `warning`, `critical`, `outline`)
- `Input`
- `Textarea` (vertical-resize only)
- `Separator` (`role="none"`, decorative)
- `Skeleton` (Server Component, animate-pulse)
- `Avatar` + `AvatarImage` + `AvatarFallback` (Radix-backed)

### Layout
- `Navbar` (Server Component, desktop nav)
- `ThemeToggle` (Client Component, hydration guard, Sun/Moon icons)
- `MobileNav` (Client Component, Radix Dialog drawer, auto-close on route
  change, active link highlight, proper ARIA)
- `Footer`

### Documentation
- `docs/vision/vision.md`
- `docs/vision/principles.md`
- `docs/vision/product-invariants.md` (standalone — constitutional rules
  that survive any domain model restructuring)
- `docs/engineering/standards.md` (coding rules, dependency policy, DoD, commits)
- `docs/engineering/testing.md`
- `docs/adr/ADR-0001-new-repository.md`
- `docs/adr/ADR-0002-backend-architecture.md`
- `docs/adr/ADR-0003-issue-lifecycle.md`
- `docs/adr/ADR-0004-knowledge-lifecycle.md`
- `docs/domain/domain-model.md`
- `docs/architecture/decision-register.md`
- `docs/architecture/nextjs-patterns.md`
- `docs/future/parking-lot.md`

### Repository layout
- `server/` sibling directory established with `package.json` and milestone
  build plan in `server/README.md` — backend built here, not in a separate repo.
  Future evolution path: `apps/web` + `apps/server` workspace layout.

- Issue category/severity contract (#67): canonical optional vocabularies in `server/src/domain/issue-classification.js` (single source of truth) → Zod enum validation, Issue schema enum, frontend selects/types via `src/lib/issues/classification.ts`. No filtering/lifecycle/auth changes. Documented in `docs/domain/domain-model.md`.
- Frontend issue reporting (#44): `IssueReportForm` + `ReportIssueButton` (Radix Dialog, `RequireAuth` around content only), mounted on minimal public `/explore`; `createIssue()` in `lib/api/issues.ts`; hand-rolled validation in `lib/issues/report-validation.ts` (no new deps). Fixed `RequireAuth` links `/login`→`/auth/login`.

## Architectural Decisions

- New repository over in-place migration (ADR-0001)
- Keep Express as separate API service, same repository (ADR-0002)
- Issue status lifecycle: 5-state, EXPERT-only verification,
  resolver≠verifier hard invariant (ADR-0003)
- Knowledge moderation lifecycle: revision-capable rejection, EXPERT-only
  review, reviewer≠author hard invariant (ADR-0004)
- Issue↔Project: `0..*` cardinality, immutable required origin reference,
  no automatic authority from Project membership
- Recommendation: derived service output, not a persisted entity
- Persistence Design: five collections only, embedded histories
  (ADR-0005), conditional atomic lifecycle transitions (ADR-0006), no
  transactions, no flat actor fields (identity lives in history entries)
- Phase D: opaque `actorContext` boundary — services never decode JWTs
  or touch sessions, so Authentication can be built independently and
  wired in later without touching service internals
- Authentication: dedicated `Session` collection rather than a
  `User`-embedded field (identity and session have different
  lifecycles/retention/invalidation semantics); split
  `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`; access JWT `{ sub }` only,
  refresh JWT `{ sub, sid }`, role never trusted from a token; refresh
  rotation is a single atomic `findOneAndDelete`, not a read-then-write
  pair; request-actor resolution belongs exclusively to middleware, not
  duplicated in the service layer
- Env loading anchored in `server/src/config/db.js`, not `server.js` —
  every entry point that needs the database (app, tests, future
  scripts) imports `db.js`, so `.env` loads consistently everywhere
- Domain/persistence boundary deliberately preserved throughout — domain
  decisions (e.g. "status history has domain significance") are recorded
  separately from persistence-shape decisions (embedded vs. referenced),
  which are explicitly left to the Persistence Design milestone
- Server Components by default; Client Components at the smallest boundary
- Tailwind v4 CSS-first theming; semantic tokens only in components
- Dependency policy: `package.json` reflects what's built today, never what's planned
- `MobileNav` uses Radix Dialog directly — one concrete use case does not
  justify a generic Sheet abstraction yet
- Product Invariants live in `docs/vision/product-invariants.md` separately
  from the domain model — constitutional rules should be findable independently

## Technical Debt

- Public Knowledge detail still returns `reviewHistory` (incl. rejection
  `feedback`, unpopulated reviewer ids) for articles rejected then
  approved. Left unchanged by #74 (public contract locked); a narrower
  public DTO is a candidate follow-up (register: ROUTE-L2d).
- `not-found.tsx` copy says "hasn't been built yet" — will need updating
  as real routes ship (acceptable for now, honest placeholder)
- **D-3a (remediation-assertion authority) remains unresolved** — not
  technical debt in the usual sense, but an explicitly deferred domain
  dependency, now enforced in code as `AUTHORIZATION_POLICY_UNRESOLVED`.
  Do not resolve it by inventing a role, assignment model, or
  membership-based authority without a dedicated Project/Act
  authorization design session.
- The recommendation service (#123) has no HTTP route yet; it is
  reachable only from tests (`docs/architecture/recommendation-service.md`).
- Auth middleware and routes now exist (`server/src/middleware/auth.js`,
  `server/src/routes/auth.routes.js`) and are wired into the real
  Express pipeline (`app.js`: `cookie-parser → cors → authMiddleware →
  routes`). Implemented, reviewed, and **verified for real: 127/127,
  30 suites** against real MongoDB — Phases A–H, all closed.

## Next Milestone

Sequencing is tracked in GitHub issues and PRs, not in this file. The
paragraph below is the status recorded when the Routes milestone closed; it
is retained as history. The frontend integrations it lists as next have since
shipped (see Current Milestone), and the recommendation service (#123) has no
HTTP route yet.

Authentication (Phases A–H), Authorization & Ownership Policy, and
Routes are all fully complete, reviewed, and verified: **232/232
tests, 54 suites, real MongoDB**. The backend now has a genuinely
consumable HTTP API — 9 domain routes + 5 auth routes, all conforming
to the frontend's `ApiResponse<T>` envelope. (At that point the
next steps were frontend Authentication integration and frontend
domain-feature integration against the 9 new routes.)

D-3a remains unresolved and untouched across all three milestones — it
produces/consumes identity, not remediation authority. Still depends on
a Project membership model that does not exist yet (confirmed three
times now: Authorization's investigation, Routes' discovery report, and
Routes' own decision-locking pass — `Project.contributors` is still
write-once-at-creation, never read or modified by any service
function).

## Reviewer Notes

Routes milestone reviewed at every checkpoint (A through F), same
propose → review → correct → lock discipline as every prior milestone.
Notable corrections made during review, not after the fact:
- Discovery report caught its own internal contradiction before
  locking: an early draft proposed `AUTHORIZATION_POLICY_UNRESOLVED` →
  409 while also requiring it stay "distinguishable from
  `INVALID_STATE`/`STATE_RACE`" — both of which are also 409. Resolved
  as 409 + a distinguishing `code` field rather than picking a
  different status that would have broken the "shares HTTP semantic
  level" reasoning.
- ROUTE-L1–L6 were renumbered once, mid-review, to match a corrected ID
  scheme (route inventory and the `auth.routes.js` migration each
  deserved their own decision ID rather than being folded into
  neighboring ones); every reference across the register, the
  implementation plan, and 2 code files' comments was updated in the
  same pass, not left partially stale.
- Checkpoint D's review requested additional targeted test coverage
  (404/malformed-ID on Knowledge mutation routes, anonymous-rejection
  beyond create, non-EXPERT/non-author boundaries, explicit envelope
  key-set assertions) before Checkpoint E began — all added and
  verified before proceeding, not deferred.
- Checkpoint E's real-MongoDB run surfaced 6 failures. Diagnosed before
  changing anything: 1 was a genuine gap in this milestone's own code
  (malformed JSON body handling — fixed), 5 were in a test file that
  predates and was not authored as part of this milestone
  (`auth.failure-modes.test.js`) — including one test whose own
  assertion was inverted (checking that an internal error message
  *was* leaking, the opposite of its stated purpose) and one caused by
  ES-module import-hoisting interacting with a `||`-fallback
  environment-variable pattern. Full root-cause analysis, with
  before/after verification for each, in
  `checkpoint-e-incident-report.md` — nothing was "fixed" by editing a
  test's expected value without first reproducing and understanding
  why the actual behavior was correct.

Authorization & Ownership Policy reviewed end-to-end (investigation
report → decision promotion → implementation plan → code). One
required correction applied before implementation: rejected the
proposed `requireRole()` third `message` parameter as scope creep on
the primitive's contract; canonical FORBIDDEN message + structured
`details` adopted instead. Code review after implementation: approved,
with two documentation corrections required and applied — the plan
doc's Issue-service section was missing the `open→acknowledged` check
(found only during implementation, never back-ported into the plan
until this correction) and undercounted role-check call sites as 4
instead of 5 throughout. A third observation (pure `authorization.service.test.js`
importing `fakeActor` from the DB-oriented `testDb.js` helper — harmless
but unnecessary coupling) was flagged non-blocking and left as-is per
explicit instruction.

Design System + Foundation milestone reviewed and rated 9.8/10 (prior review).

Domain Model decision phase reviewed and accepted, with one substantive
correction made during review (Knowledge approval authority corrected from
EXPERT-or-ADMIN to EXPERT-only, to stay consistent with the Issue
verification precedent and Product Invariant 9). Corrected consistently
across `ADR-0004-knowledge-lifecycle.md`, `domain-model.md`, and
`decision-register.md`; verified with a full cross-document consistency
check afterward.

D-3a is the sole remaining open domain dependency. It is intentionally
unresolved, not overlooked — closing it requires a Project/Act
authorization design this project doesn't have yet, and inventing an
answer now would be exactly the premature-abstraction failure mode this
project has been deliberately avoiding.

Persistence Design (ADR-0005, ADR-0006) is recorded as Approved
(`persistence-design.md`) and Phase D (service implementation) as
complete and verified (below); Authentication work proceeded after both.

Phase D closure is backed by real test execution (`npm test` against
live MongoDB via `TEST_MONGO_URI`), not just code existing — including
all three concurrency tests. Two fixes were required during verification
(CastError translation, env-loading anchored in `db.js` instead of
`server.js`) — both are recorded in `decision-register.md` so they don't
get silently reverted later.

Authentication's architecture went through four full review rounds
(deployment/cookie/security posture → scope boundary → session storage
→ consolidated decision report), each with corrections actually applied,
not rubber-stamped — see `decision-register.md`'s "Locked —
Authentication" section for the final, corrected form. Implementation
Phases A–D then went through their own focused review pass, which
caught two real bugs (a registration partial-failure ordering issue and
an unguarded `verifyPassword` crash path on a malformed stored hash) —
both fixed and covered by new tests before this phase was accepted as
done, not after. Verification after Phases A–D, run against real
MongoDB on the developer's own machine after two secrets were missing
from local `.env` on the first attempt: **88/88 tests, 44/44 model
checks, 44/44 validation checks** — all actually green, not assumed.

Phase E (middleware) reviewed separately: approved with no required
changes — one style suggestion explicitly marked optional (a
try/catch-based restructure of the branch logic) and one architectural
observation explicitly marked non-blocking (database failures during
role lookup currently look identical to "not authenticated"; flagged
for a future milestone, not this one). Confirmed non-blocking: the
middleware is unit-tested but not yet wired into the real Express
pipeline (no `cookie-parser`, `app.js` untouched) — explicitly called
out by the reviewer as an intentional Phase F dependency, not a Phase E
defect. Verified for real after review: **96/96 tests** (88 + 8 new
middleware tests) against real MongoDB.

Phase F (routes + `app.js` wiring) reviewed with one required fix
(error-message leakage for unmapped/unexpected errors — could have
exposed raw Mongoose/library detail to a client; fixed to log
server-side and always return a fixed generic body for anything not a
known `DomainErrorCode`) plus two cleanup items (a misleading cookie-
path comment, and explicit CORS regression tests). Two genuine
service-contract gaps were also found and fixed *before* wiring, not
patched around: `refresh()`'s missing `user` in its response, and
`logout()` expecting a `sid` a route can never actually have. All
corrections applied and verified standalone (a real non-string-password
request confirmed to produce a sanitized 500, not a leaked error; CORS
allow/deny behavior confirmed against a live server). The developer's
first real local run after the required fix caught **two bugs in the
new tests themselves** (an `/me` test asserting a field `actorContext`
never carries, and a scope-boundary test whose naive substring search
false-positived on the router's own documentation comment) — both
fixed and re-verified standalone. Final local re-run: **113/113,
0 failures** — confirmed against real MongoDB.

Note on test-count bookkeeping: Claude's own sandbox (no `mongod`
available there) had reported "114 tests discovered" from a
connection-failure run, which turned out to be a red herring — when a
suite's setup hook throws before any of its children can run, Node's
test runner counts that suite's own failure as one aggregate entry
distinct from how it tallies `cancelled` children in later suites,
producing an off-by-one artifact specific to a broken-DB environment.
Both environments report the same `suites: 28` (identical file/test
structure), confirming nothing was actually missing — 113 is the real,
correct total, verified by an actual successful run rather than by
counting discovered-but-unexecuted tests in a broken environment.

Phase G (Zod validation) reviewed: approved, no architectural violation
or blocking bug found. Three minor cleanup items required (a stale
Phase-F-era comment in `auth.routes.js`, stale "Phase C" labeling in
`verify-validation.js`, and one route-level test that didn't actually
prove what its name claimed) — all applied. `npm run verify:validation`
confirmed **63/63** offline after cleanup. **Closed**: full local
`npm test` re-confirmation against real MongoDB came back clean as part
of the Phase H run below (127/127) — no Phase-G-specific regression.

Phase H (cookie configuration) implemented: the developer confirmed the
actual hosting topology is genuine cross-site (different registrable
domains, not sibling subdomains) — the specific fact this phase existed
to wait for, per Phase F/G's own notes. `SameSite=None`/forced `Secure`
resolved accordingly; `COOKIE_DOMAIN` correctly left unset since it has
no cross-registrable-domain use case in this topology.
`resolveCookieSameSite()`/`resolveCookieDomain()` validate env input at
first read rather than letting an unchecked string reach Express — no
new framework/abstraction introduced, per the handoff's explicit
instruction not to build a `config/cookies.js` module unless real
duplication justified it (it didn't).

**Review correction applied before closure**: the code default for a
missing `COOKIE_SAME_SITE` was originally `"lax"` — a same-site default
that would have silently broken production auth on this deployment's
confirmed cross-site topology, contradicting Phase H's own stated
fail-fast intent. Corrected to default to `"none"` (this deployment's
locked value), with `verify-cookie-config.js`'s corresponding check
updated to assert the corrected default. This is a hardcoded
deployment-specific default, not a generic library default — acceptable
because this codebase serves one locked deployment topology, not a
reusable package.

**Closed**: `npm run verify:cookie-config` **10/10** offline. Full
authentication suite re-run against real MongoDB after the fix:
**127/127 tests, 30 suites** — closing both Phase H and the previously-
open Phase G re-confirmation together. (An earlier draft of this
document cited 128 tests; that was an arithmetic error against the
actual reported run, corrected here.) Authentication (Phases A–H) is
now fully complete, reviewed, and verified.


## Issue #290 — Knowledge revision lifecycle

**Accepted for implementation.** ADR-0016 specifies stable published Knowledge content, an embedded optimistic-concurrency working revision, immutable submitted snapshots in KnowledgeRevision, and revision-specific append-only review decisions. Public DTOs remain approved-only. Submission uses insert ownership and exact content/provenance comparison for duplicate-key idempotency; reused snapshots are never deleted. Failed submissions leave orphans for bounded deferred collection. The collector checks all three parent references by exact snapshot _id, rechecks immediately before deletion, and relies on an enforced grace period longer than the durable parent submissionLease lifetime; snapshot attachment requires the same lease token and an unexpired lease in the conditional Knowledge update. Grace-expired snapshots cannot be reused. This ordering is required because cross-collection reference-check plus delete is not atomic. Snapshot write paths are insert/read only; guarded collector is the sole deletion path. See `docs/adr/ADR-0016-knowledge-revision-lifecycle.md`. ADR-0016 is Accepted. Implement the approved lifecycle in separately reviewed milestones. Client-generated UUID idempotency keys persist until the submission outcome is known; maximum lease 15 minutes; collector grace 24 hours after lease expiry plus 5-minute skew; bounded hourly cleanup. Migration is additive, backed up, dry-run first, indexed first, paused for writes during batched migration, resumable and fail-closed on conflicts. Retain legacy fields until separate approval.
