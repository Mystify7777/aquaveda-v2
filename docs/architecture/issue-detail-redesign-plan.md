# Issue Detail presentation redesign — plan (#320)

Status: **Approved with adjustments (review of #320; see §13).** Planning only. No code, route, DTO, schema or lifecycle change.
Binding constraints: ADR-0003/0007/0008 (lifecycle, authority, privacy boundaries), ADR-0008 §11 (server-authoritative actions; derived attention is never a button/deadline).

## 1. Audit of current implementation

Route: `src/app/explore/[issueId]/page.tsx` (Server Component, public). Shell is `max-w-2xl` single column; Discussion section is mounted in the page, outside `IssueDetail`.

`IssueDetail` stacking order (one column, 7 sibling blocks, no grouping):

| # | Block | Component | Kind |
|---|---|---|---|
| 1 | title + status badge + reporter/date | inline `header` | report |
| 2 | description | `UserText` | report |
| 3 | disposition (invalid/duplicate/withdrawn) | inline `section` | **state** |
| 4 | Progress (nextAction, since, assignee, disputed) | `IssueProgress` (server) | **state** |
| 5 | Actions | `IssueActionBar` (client island, `GET /workflow`) | **actions** |
| 6 | Recommendations | `IssueRecommendations` | related |
| 7 | metadata dl (category, severity, ID, location) | inline | report meta |
| 8 | map | `IssueMapLoader` | report meta |
| 9 | Timeline | `IssueTimeline` | **history** |
| 10 | Discussion | page | related |

Problems (evidence from code):
- **P1** State (3,4), actions (5), and history (9) are separated by recommendations/metadata/map; current state is below the fold behind the description; history is ~5 screens below the state it explains.
- **P2** No lifecycle position indicator. `status` is a single outline badge; nothing shows the 5-step path or what remains.
- **P3** `IssueProgress` and `IssueTimeline` both state responsibility facts with different grammar; no rule for which owns what.
- **P4** `IssueActionBar` renders `null` when empty/anonymous/403: viewers get no explanation of why nothing is actionable. Pending-offer and grantee contexts are unlabeled (buttons "Accept remediation" appear with no sentence saying you were asked).
- **P5** `/workflow` already returns `state`, `pending {actor, grantor, grantedAt}`, `assignee`, `events` (viewer-specific, `toWorkflowDTO`); frontend type is `{actions: string[]; [k]: unknown}` — the pending-offer context is available and unused.
- **P6** Timeline is unbounded `<ol>`; long histories (progress notes ≤50/grant, retries after failed verification) push Discussion off-page. No collapse.
- **P7** Description unbounded; metadata `dl` + map precede history.
- **P8** Disposed issues: `nextAction` is `null` server-side (`issue-progress.js:44,71`), so the Progress section renders only a heading. Disposition also **never appears in the activity log** (0 references in `issue-activity.js`) → trail ends without a closing event.
- **P9** Stale capabilities: `IssueActionBar` keys `/workflow` on `issueId` + local epoch only. If the Issue changes via another actor and the server component re-renders (`router.refresh`, navigation back), action list is not re-read.
- **P10** `max-w-2xl` wastes desktop width; map `h-64` competes with report.

## 2. Viewer journeys (what each must understand in <5 s)

Source of truth per viewer: public DTO (everyone) + `GET /workflow` (signed-in; 401 for anonymous; `actions[]` plus viewer-filtered `pending`/`events`).

| Viewer | Needs | Data source |
|---|---|---|
| Anonymous | status, who/what it waits on, history, discussion; no controls | public DTO; `/workflow` 401 ⇒ no controls |
| Reporter | same + "is anything happening?" — no authority granted by being reporter (no actions unless role/grant) | public DTO; `actions` empty |
| Unrelated signed-in | same as anonymous; why no actions | `actions` empty |
| Pending grantee | "You were asked to take responsibility" + Accept/Decline | `actions ∋ remediation.accept/decline`, `workflow.pending` |
| Accepted grantee | start/resolve/release at the right step | `actions` |
| EXPERT | acknowledge / grant / withdraw / verify / request changes; sees who is pending | `actions`, `workflow.pending` |
| ADMIN | revoke only; disposition if granted | `actions` (`remediation.revoke`, disposition.*) |

Rules: panel copy that references "you" keys off the **presence of server-listed actions**, never off role/identity comparison (no frontend authority inference). No viewer-relationship badges in slice 1.

## 3. Information hierarchy

1. **Identity**: title, category/severity chips, reporter, date.
2. **Where it is**: lifecycle stepper (position only).
3. **What happens next / who**: Status panel (nextAction, since, responsible party, disputed).
4. **What I can do**: Action panel (server list only).
5. **The report**: description, location (+map), details.
6. **What happened**: audit trail.
7. **Related**: recommendations, discussion.

Single-home rule (anti-duplication):

| Fact | Single home | Trail may mention? |
|---|---|---|
| Current status / position | Stepper | no (trail shows transitions, not "current") |
| Next expected action, waiting since | Status panel | no |
| Accepted responsible party | Status panel | yes, as the dated *event* |
| Pending offer detail (named grantee) | Action/Status panel, privileged viewers only | no (public log never names) |
| Events (who/what/when/note) | Trail | — |
| Available actions | Action panel | no |
| Disposition (terminal) | Closed banner | yes, as closing event (needs G1) |

## 4. Layout alternatives

**A. Sticky right rail holding the full timeline** (the issue's suggestion). + history always visible on desktop. − rail height is unbounded (progress notes, failed-verification loops) ⇒ nested scroll container or sticky element taller than viewport (bottom unreachable); keyboard users tab through N entries before main content; mobile still needs a separate pattern ⇒ two renderings of the same trail (duplicate a11y tree or CSS-hidden twin). − competes with the action form (note textarea expands inside the rail).

**B. Top stepper + collapsible history in main column, no rail.** + one rendering per breakpoint, bounded layout, no nested scroll. − wastes desktop width; actions not persistently visible while reading a long report.

**C. (Recommended) Hybrid: stepper in header (all breakpoints) + *state & actions* rail (desktop; static initially, sticky deferred per review) + audit trail as bounded section in main column.** The rail contains only *bounded* content (Status panel, Action panel, key details). The trail — unbounded by nature — lives in flow, collapsed when long. Same components reflow on mobile (rail becomes a block directly under the stepper). Challenges the brief: a persistent timeline rail is rejected because the *state* (small, bounded) benefits from persistence, the *history* (unbounded) does not; and on phones a horizontally scrolling history strip is rejected because the lifecycle has fixed cardinality (5) and fits without scroll, while history needs vertical reading.

Decision matrix:

| Criterion | A | B | C |
|---|---|---|---|
| State/actions visible while reading report | ✓ (rail) | ✗ | ✓ |
| Bounded rail height | ✗ | n/a | ✓ |
| Single DOM per component | ✗ (needs mobile twin) | ✓ | ✓ |
| Long-history safe | ✗ | ✓ | ✓ |
| Desktop width used | ✓ | ✗ | ✓ |
| Complexity | high | low | medium |

## 5. Wireframes

### Desktop ≥1024px (`max-w-6xl`, grid `minmax(0,1fr) 22rem`, gap-8; rail static)

```
← All issues
┌────────────────────────────────────────────────────────────┐
│ Title (h1)                       [Category] [Severity]     │
│ Reported by X · date                                       │
│ ●Open ─ ○Acknowledged ─ ○In progress ─ ○Resolved ─ ○Verified│  Stepper (ol, full width)
└────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────┐ ┌───────────────────┐
│ Report                               │ │ STATE (static)    │
│  description (clamped)               │ │ Awaiting …        │
│  [Closed banner if disposed]         │ │ since · responsible│
│ Location                             │ │ [Resolution       │
│  place label · coords · map          │ │   disputed]       │
│ Details (ID copy, project hint)      │ ├───────────────────┤
│ Recommendations                      │ │ ACTIONS           │
│ Activity (audit trail, collapsible)  │ │ [btn][btn]        │
│ Discussion                           │ │ inline form       │
│                                      │ │ or "why none" hint│
└──────────────────────────────────────┘ └───────────────────┘
```
Rail is **static** (normal flow, `self-start`). Sticky positioning is deferred until browser testing shows value; a min-height media query alone does not guarantee an expanded action panel fits. Action forms expand in place: no `max-height`, no `overflow` container, no clipping.

### Tablet 640–1023px
Single column, `max-w-3xl`. Order: header → stepper → State/Actions card (one bordered card, two sections) → report → location (two-col `dl`) → recommendations → activity → discussion.

### Mobile <640px
```
Title, chips, reporter/date
Step 3 of 5 · In progress          (stepper, compact)
▰▰▰▱▱
┌ State ───────────────┐
│ Work in progress …    │
└ Actions ─────────────┘
Description (clamped, "Show more")
Location (map h-48)
Details
Activity: Latest: <title> · date  ▸ (details, N events)
Recommendations
Discussion
```
Compact stepper: same `<ol>`; all items present, non-current labels `sr-only` below `sm`, current label visible with "Step n of 5". No horizontal scroll (5 fixed nodes).

## 6. Timeline semantics

- **Stepper = lifecycle position.** Source: `issue.status` only. Fixed 5 nodes (`open → acknowledged → in_progress → resolved → verified`). States: done / current (`aria-current="step"`) / upcoming. Text label always present (not color-only). Shows no actors/timestamps except current-step "since" (from `waitingSince`, shown once in Status panel, not repeated).
- **Failed verification** (`resolved → in_progress`): the graph has a backward edge; stepper shows `in_progress` current. Annotation "Verification failed — work continues" is contextual state copy (in the State panel/stepper note, **not** a second activity entry), derived by a pure tested helper from the actual `status_changed` entry `resolved → in_progress`. Shown only while that is the latest status change and status is `in_progress`; no matching event ⇒ no annotation. No server field (G3 closed).
- **Disposed** (invalid/duplicate/withdrawn): stepper **not rendered** (lifecycle halted); Closed banner replaces it in the same slot; Status panel shows banner text instead of `nextAction` (null server-side); actions are whatever `workflow.actions` lists.
- **Trail = audit log**, server order, never re-sorted/merged (existing rule kept). Entries keep kind label ("Status"/"Responsibility"), plain-text notes. Collapsible when `activity.length > 8` (presentation threshold, not a domain rule): native `<details>`, order preserved, summary = latest event + total count ("Latest: <title> · <date> · N events"); default closed; ≤8 ⇒ open and static. No JS needed ⇒ stays a Server Component.
- Trail has no "you are here"; stepper has no history. They never render the same fact.

## 7. Component boundaries

All presentational pieces are Server Components except `IssueActionBar` (existing client island).

| Component | Status | Responsibility |
|---|---|---|
| `IssueDetail` | modify → composition only | layout grid, ordering; no markup of its own beyond slots |
| `IssueHeader` | new | title, chips, reporter/date |
| `IssueLifecycleStepper` | new | position from `status`; compact variant by CSS |
| `IssueStatePanel` | rename/extend `IssueProgress` | nextAction, since, assignee, disputed, closed variant |
| `IssueActionBar` | modify | add context line + empty hint + stale re-read (see §9); contract unchanged |
| `IssueReportBody` | new | clamped description (`<details>`-based), disposition banner |
| `IssueLocation` | extract from `IssueDetail` | place label, coords, map |
| `IssueDetailsList` | extract | category/severity/ID `dl` |
| `IssueTimeline` | modify | collapse >8; semantics unchanged |
| Page | modify | `max-w-6xl`; Discussion renders in the main column after the activity trail. The page keeps mounting it (slot prop on `IssueDetail`) so `CommentThread` Suspense streaming, `#discussion-heading` anchor and deep links are preserved |

Pure helpers in `src/lib/issues/`: `lifecycle-steps.ts` (step model from status), `progress.ts` (copy; add `UNAVAILABLE_ACTION_HINT` keyed by `nextAction`).

## 8. Action availability & "why unavailable"

- Actions: render only `workflow.actions` (unchanged). Never infer.
- Empty-state hint is **viewer-independent, public-derived copy** keyed by `nextAction` (no private data):
  - `awaiting_acknowledgement`: "Only an expert can acknowledge this issue."
  - `awaiting_responsible_party`: "Only an expert can assign responsibility."
  - `awaiting_start` / `work_in_progress`: "Only the accepted responsible party can progress this issue."
  - `awaiting_verification`: "Only an expert other than the resolver can verify."
  - `verified` / disposed: no hint.
  Shown only to signed-in viewers with empty `actions` (`/workflow` 200). Anonymous (401) sees nothing extra; 403 same. A pending offer is indistinguishable from none for non-participants (ADR-0008 §6): hint copy never differs by pending state.
- Pending-grantee context line (only when `actions ∋ remediation.accept`): "An expert asked you to take responsibility for this issue." Grantor name shown only if `workflow.pending.grantor` is present (server already filters by viewer).
- EXPERT with pending grant: "Offered to <pending.actor.name>, awaiting acceptance" from `workflow.pending` (server supplies only when permitted).
- Attention guidance (`nextAction`, `waitingSince`) stays read-only text; no button, no deadline, no age styling.

## 9. States

| State | Behavior |
|---|---|
| Loading (page) | `loading.tsx` skeleton updated to mirror grid: header+stepper bar+two columns |
| Loading (workflow) | reserve rail slot height with skeleton (`aria-busy`), no layout shift; currently returns `null` ⇒ shift when actions appear |
| Error (issue) | unchanged (`LoadError`, retry) |
| Error (workflow, non-401/403) | existing alert + Retry, placed in Action panel |
| Anonymous / 403 | no controls, no hint |
| Empty trail | existing "No activity recorded." |
| Private data | frontend renders only DTO fields; no field is hidden client-side that was sent (nothing to hide) |
| Stale capability | (a) existing STATE_RACE → re-read; (b) new: key `/workflow` on `issueId` + `issue.updatedAt` so a `router.refresh()` that brings new server data re-reads capabilities; (c) after any action success, adopted workflow stays scoped to the epoch (existing). Optional later: revalidate on `visibilitychange`. |
| Disputed | notice in Status panel (existing copy); future dispute action lives in Action panel, visually subordinate (ADR-0008 §11) |
| Long text | description clamp ≥ ~12 lines (`<details>`); notes `break-words whitespace-pre-line` (existing) |
| Narrow viewport | no horizontal scroll at 320px; map `h-48` below `sm` |

## 10. Accessibility & keyboard

- One `h1`; sections `h2` with `aria-labelledby`; notes can't create headings (existing).
- Stepper: `<ol>` with `aria-label="Issue lifecycle"`, current item `aria-current="step"`, done/upcoming conveyed by sr-only text ("completed", "upcoming"), not color/glyph alone.
- DOM order = reading order: header → stepper → State → Actions → report → trail → discussion. On desktop the rail is **after the stepper in DOM** and placed via grid, so keyboard order matches mobile and no focus jump.
- Skip links: "Skip to discussion" (long pages); map keeps existing skip pattern.
- `<details>` for trail/description: native keyboard toggle; summary carries counts.
- Action results: existing `role="status"`/`role="alert"`; focus returns to the triggering button on cancel, to the status message on success (to add).
- Forced-colors/contrast: no state encoded by color alone; rail cards use opaque `bg-background` (relevant if sticky is later adopted).
- `prefers-reduced-motion`: no animations added; stepper has none.

## 11. API gaps (separate from frontend work)

| ID | Gap | Why | Proposal | Blocks |
|---|---|---|---|---|
| G1 | Disposition not in `activity` | Trail ends with no closing event for invalid/duplicate/withdrawn (verified: 0 `disposition` refs in `issue-activity.js`) | Project disposition as public `issue_disposed` entry (disposition DTO is already public incl. note/actor) — needs ADR-0007 §8 projection amendment + `IssueActivityType` | Trail completeness for disposed issues only |
| G2 | Frontend `IssueWorkflow` is untyped passthrough | Not a backend gap: server already returns `state`, `pending`, `assignee`, `events` | Type them in `src/lib/api/issue-workflow.ts`, contract-tested against recorded payload | Pending-offer context |
| G3 | Failed-verification flag | annotation derived from the `resolved → in_progress` activity entry | **Closed by review: no server field.** | none |
| G4 | Future event types (`progress_noted`, `resolution_disputed`, `dispute_closed`) | ADR-0008 slices 5–7 not implemented | extend `IssueActivityType` + `describeActivity` in those slices; unknown types already degrade neutrally | none now |
| G5 | `/workflow` has no explicit "viewer relation" field | would enable "You are the assignee" labels | **Not requested**; skip. Do not infer from ids client-side | none |

No frontend-only fields are introduced.

## 12. Incremental slices (each independently shippable, each with review gate)

1. **S1 — Structure, no behavior change.** Extract `IssueHeader`, `IssueReportBody`, `IssueLocation`, `IssueDetailsList`; `IssueDetail` becomes composition; reorder: state+actions directly after header. Single column still. *Tests:* update `issue-views`, `issue-detail.real-payload`; add order assertion (Progress before Report meta; Timeline after).
2. **S2 — Stepper + closed banner.** `lifecycle-steps.ts`, `IssueLifecycleStepper`; disposed ⇒ banner not stepper. *Tests:* each status ⇒ one `aria-current`; done/upcoming text; disposed has no stepper; failed-verification annotation from fixture; compact labels sr-only.
3. **S3 — Desktop grid + static rail.** `max-w-6xl`, grid, `IssueStatePanel` + `IssueActionBar` in rail (no sticky, no scroll container); Discussion after trail in main column with Suspense/anchors preserved; update `loading.tsx`. *Tests:* DOM order == mobile order; action form expands without `overflow`/`max-height` ancestors; discussion anchor + Suspense fallback retained; `loading.test.tsx`; route-contract tests unaffected (no URL change). Real-browser check at 1280/768/375/320 (Playwright smoke addition, no visual regression).
4. **S4 — Action context & stale-safety.** Type `IssueWorkflow` (G2); pending-offer line; empty-hint copy; reserve skeleton; key workflow on `updatedAt`. *Tests:* matrix viewer×status of rendered hint vs `actions` (anonymous 401/403 ⇒ nothing; empty ⇒ hint; accept action ⇒ pending line; hint identical for pending vs none); refresh re-read; no authority inference (grep-style test: component never reads auth role).
5. **S5 — Trail collapse.** `<details>` for >8; counts in summary. *Tests:* ≤8 open, >8 closed with latest summary; order preserved; notes plain-text (existing XSS test kept).
6. **S6 — G1 (backend + trail).** Separate ADR amendment + backend projection + frontend type/copy. Not bundled with S1–S5.
7. **S7 — Description clamp + mobile polish** (map height, skip link).

Deferred (not a slice): sticky rail — revisit only after real-browser testing (S3) shows value and an expanded action panel provably fits.

Regression guard throughout: `workflow.actions` is the only source of buttons; `nextAction` never becomes interactive; public payload contains no pending grantee; `IssueTimeline` never re-sorts.

## 13. Review decisions (recorded)

- Q1 approved: failed-verification annotation derived from the actual `status_changed` `resolved → in_progress` entry; no server field; missing event ⇒ no annotation; contextual copy, not a second activity entry.
- Q2 approved: collapse threshold 8 (presentation only); native `<details>`; order preserved; summary = latest event + total count.
- Q3 modified: static rail initially; sticky deferred pending browser testing; action forms expand without clipping or nested scrolling.
- Q4 approved: Discussion in main column after the trail; page-level composition, `CommentThread` Suspense streaming, anchors and deep links preserved.
- Constraints: stepper = position only, trail = history; `workflow.actions` is the sole authority for action buttons; G1 stays a separate slice (S6) with its ADR-0007 §8 amendment; all privacy/authority boundaries unchanged.
- Note: header status badge is removed (stepper's current node is the status); disposed issues keep a status-bearing banner.

## 14. Alternatives rejected

Timeline rail (A); horizontal scrollable history strip on mobile; tabs (Report / Activity / Discussion) — hides state-relevant content and breaks deep-link/anchor reading; stored "why unavailable" reasons from server — leaks private workflow state and was not requested.
