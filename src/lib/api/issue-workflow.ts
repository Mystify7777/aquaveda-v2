import { apiRequest } from "./client";
import { buildApiUrl } from "./config";
import type { PublicActor } from "./types/actor";
import {
  ACTION_SPECS,
  buildActionBody,
  type ActionInput,
  type WorkflowAction,
} from "@/lib/issues/issue-actions";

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

/** Viewer-specific workflow data; dispute records are already privacy-filtered by the server. */
export interface IssueWorkflow {
  actions: string[];
  disputes: IssueDisputeView[];
  [key: string]: unknown;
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
