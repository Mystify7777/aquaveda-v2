import { IssueActionBar } from "@/components/issues/issue-action-bar";
import { IssueClosedBanner } from "@/components/issues/issue-closed-banner";
import { IssueDetailsList } from "@/components/issues/issue-details-list";
import { IssueHeader } from "@/components/issues/issue-header";
import { IssueLifecycleStepper } from "@/components/issues/issue-lifecycle-stepper";
import { IssueLocation } from "@/components/issues/issue-location-section";
import { IssueProgress } from "@/components/issues/issue-progress";
import { IssueRecommendations } from "@/components/issues/issue-recommendations";
import { IssueReportBody } from "@/components/issues/issue-report-body";
import { IssueTimeline } from "@/components/issues/issue-timeline";
import type { IssueDetailData } from "@/lib/api/types/issue";
import { isVerificationFailed } from "@/lib/issues/lifecycle-steps";

/**
 * Public Issue detail: composition only. Reading order (#328/#329, plan #320):
 * identity → lifecycle position (stepper, or the closed banner for a disposed
 * issue) → current state (`IssueProgress`: what it waits on, since when, who
 * is responsible, disputed) → available actions → the report → where →
 * details → related → the public activity timeline.
 *
 * Everything shown is supplied by the backend DTO; nothing is derived or
 * authorized here. `IssueActionBar` is the only interactive part: a client
 * island rendering exclusively from the viewer-specific `workflow.actions`
 * (ADR-0008 §11); this component never infers a capability.
 */
export function IssueDetail({ issue }: { issue: IssueDetailData }) {
  return (
    <article className="space-y-6">
      <IssueHeader issue={issue} />
      {issue.disposition ? (
        <IssueClosedBanner disposition={issue.disposition} />
      ) : (
        <IssueLifecycleStepper
          status={issue.status}
          verificationFailed={isVerificationFailed(issue.status, issue.activity)}
        />
      )}
      <IssueProgress issue={issue} />
      <IssueActionBar issueId={issue._id} />
      <IssueReportBody issue={issue} />
      <IssueLocation issue={issue} />
      <IssueDetailsList issue={issue} />
      <IssueRecommendations issueId={issue._id} />
      <IssueTimeline activity={issue.activity} />
    </article>
  );
}
