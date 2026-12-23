import type { ReactNode } from "react";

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
 * Public Issue detail: composition only (#328/#329/#330, plan #320 §§4-5).
 *
 * DOM order IS the reading and focus order at every width:
 *   header → lifecycle position (stepper, or closed banner) → state
 *   (`IssueProgress`) → actions (`IssueActionBar`) → report → location →
 *   details → recommendations → activity timeline → `children` (the page's
 *   Discussion).
 *
 * Below `lg` that is a single column. At `lg` the SAME elements are placed by
 * grid, not re-ordered or duplicated: header and stepper span both columns;
 * state + actions form a bounded (22rem) rail in column 2; everything else is
 * the main reading column in column 1. The rail is static by decision
 * (review of #320 Q3): no sticky, no max-height, no overflow container, so an
 * expanded action form grows in place with nothing to clip or scroll.
 *
 * Everything shown is supplied by the backend DTO; nothing is derived or
 * authorized here. `IssueActionBar` is the only interactive part: a client
 * island rendering lifecycle controls exclusively from viewer-specific
 * `workflow.actions` and dispute controls from the viewer-filtered workflow
 * projection (ADR-0008 §§5,11). `children` is mounted by the page so its
 * Suspense boundary and `#discussion-heading` anchor stay page-level.
 */
export function IssueDetail({ issue, children }: { issue: IssueDetailData; children?: ReactNode }) {
  return (
    <article className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-x-8">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <IssueHeader issue={issue} />
        {issue.disposition ? (
          <IssueClosedBanner disposition={issue.disposition} />
        ) : (
          <IssueLifecycleStepper
            status={issue.status}
            verificationFailed={isVerificationFailed(issue.status, issue.activity)}
          />
        )}
      </div>
      <div data-slot="issue-rail" className="min-w-0 space-y-6 lg:col-start-2 lg:row-start-2 lg:self-start">
        <IssueProgress issue={issue} />
        <IssueActionBar issueId={issue._id} nextAction={issue.nextAction} updatedAt={issue.updatedAt} />
      </div>
      <div data-slot="issue-main" className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-2">
        <IssueReportBody issue={issue} />
        <IssueLocation issue={issue} />
        <IssueDetailsList issue={issue} />
        <IssueRecommendations issueId={issue._id} />
        <IssueTimeline activity={issue.activity} />
        {children}
      </div>
    </article>
  );
}
