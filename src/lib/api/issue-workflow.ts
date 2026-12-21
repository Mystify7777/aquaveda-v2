import { apiRequest } from "./client";
import { buildApiUrl } from "./config";
import type { PublicActor } from "./types/actor";
import {
  ACTION_SPECS,
  buildActionBody,
  type ActionInput,
  type WorkflowAction,
} from "@/lib/issues/issue-actions";

/**
 * `GET /api/v1/issues/:id/workflow` (`data`), viewer-specific. Mirrors
 * `toWorkflowDTO` (server/src/services/issue.dto.js) exactly; no field here is
 * added or derived by the frontend. Verified against payloads recorded from the
 * real server code (`src/test-utils/fixtures/issue-workflow.envelopes.json`).
 *
 * Privacy is the SERVER's: `state`, `pending` and `events` are already filtered
 * for this viewer (ADR-0007 §7). A viewer who may not see a pending grant gets
 * `state: "unassigned"` and `pending: null`, indistinguishable from no grant.
 * The frontend renders what is present and never infers what is absent.
 *
 * `actions` is the exclusive authority for rendering controls (ADR-0008 §11).
 * It stays `string[]`: the server may list identifiers this client does not
 * know yet, which the action bar drops (`isKnownAction`).
 */
export type ResponsibilityState = "unassigned" | "pending" | "accepted";

export interface WorkflowAssignee {
  actor: PublicActor | null;
  acceptedAt: string;
}

export interface WorkflowPending {
  /** The offered grantee. */
  actor: PublicActor | null;
  /** Who offered it (the server's `grantedBy`). */
  grantor: PublicActor | null;
  grantedAt: string;
}

export type RemediationEventType = "granted" | "accepted" | "declined" | "released" | "withdrawn" | "revoked";

/**
 * Events the viewer may see. `actor`/`grantee` are user ID STRINGS here (not
 * actor objects). A participant's view of `withdrawn`/`revoked` carries only
 * the performer's role (never identity or note).
 */
export type WorkflowEvent =
  | { type: RemediationEventType; actor: string | null; grantee: string | null; timestamp: string; note?: string }
  | { type: "withdrawn" | "revoked"; performerRole: "EXPERT" | "ADMIN"; timestamp: string };

export type IssueDisputeOutcome = "dismissed" | "upheld" | "closed_verified";

export interface IssueDisputeView {
  /** Present only to a current EXPERT/ADMIN who is not the resolver. */
  disputeId?: string;
  resolutionRef: number;
  raisedAt: string;
  reason: string;
  outcome: IssueDisputeOutcome | null;
  closedAt: string | null;
  dismissalNote?: string;
  /** Never present to the resolver. */
  raisedBy?: PublicActor | null;
}

export interface IssueWorkflow {
  state: ResponsibilityState;
  assignee: WorkflowAssignee | null;
  pending: WorkflowPending | null;
  events: WorkflowEvent[];
  disputes: IssueDisputeView[];
  actions: string[];
}

export interface IssueActionResult {
  issue: unknown;
  workflow: IssueWorkflow;
}

const issueUrl = (issueId: string, suffix: string) =>
  buildApiUrl(`/api/v1/issues/${encodeURIComponent(issueId)}/${suffix}`);

/** Viewer-specific; requires an authenticated actor (401 for anonymous). */
export function getIssueWorkflow(issueId: string, options: { signal?: AbortSignal } = {}) {
  return apiRequest<IssueWorkflow>(issueUrl(issueId, "workflow"), {
    cache: "no-store",
    signal: options.signal,
  });
}

export function executeIssueAction(issueId: string, action: WorkflowAction, input: ActionInput) {
  return apiRequest<IssueActionResult>(issueUrl(issueId, ACTION_SPECS[action].path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildActionBody(action, input)),
  });
}

/** Raise a dispute against the current resolution. */
export function raiseIssueDispute(issueId: string, note: string) {
  return apiRequest<IssueActionResult>(issueUrl(issueId, "disputes"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note }),
  });
}

/** Dismiss one dispute; only the server-provided reviewer projection contains its id. */
export function dismissIssueDispute(issueId: string, disputeId: string, note: string) {
  return apiRequest<IssueActionResult>(
    issueUrl(issueId, `disputes/${encodeURIComponent(disputeId)}/dismiss`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note }),
    },
  );
}
