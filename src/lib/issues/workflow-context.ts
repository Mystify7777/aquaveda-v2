import type { IssueNextAction } from "@/lib/api/types/issue";
import type { WorkflowPending } from "@/lib/api/issue-workflow";

/**
 * Wording for the action panel's context lines (#331, plan #320 §8). PURE COPY:
 * it decides nothing, derives no state and infers no authority.
 */

/**
 * Why a signed-in viewer with no listed actions has none. Keyed ONLY by the
 * public `nextAction` (identical for every viewer), so it cannot reveal a
 * pending grant, its grantee or any private workflow state: a pending offer is
 * indistinguishable from none (ADR-0007 §7 / ADR-0008 §6). `null` = no hint.
 */
export const UNAVAILABLE_ACTION_HINT: Record<IssueNextAction, string | null> = {
  awaiting_acknowledgement: "Only an expert can acknowledge this issue.",
  awaiting_responsible_party: "Only an expert can assign responsibility for this issue.",
  awaiting_start: "Only the accepted responsible party can progress this issue.",
  work_in_progress: "Only the accepted responsible party can progress this issue.",
  awaiting_verification: "Only an expert other than the resolver can verify this resolution.",
  verified: null,
};

export function unavailableActionHint(nextAction: IssueNextAction | null | undefined): string | null {
  return nextAction ? (UNAVAILABLE_ACTION_HINT[nextAction] ?? null) : null;
}

/**
 * The offer line for a viewer the server lists `remediation.accept` for. The
 * grantor is shown only if the server sent it for this viewer.
 */
export function pendingOfferText(pending: Pick<WorkflowPending, "grantor"> | null): string {
  const grantor = pending?.grantor?.name;
  return grantor
    ? `${grantor} offered you responsibility for resolving this issue. Accept to take it on, or decline.`
    : "You were offered responsibility for resolving this issue. Accept to take it on, or decline.";
}
