import { IssueDescription } from "@/components/issues/issue-description";
import type { IssueDetailData } from "@/lib/api/types/issue";

/**
 * The report's own content: the reporter's description (untrusted text,
 * rendered only through `UserText`, clamped by `IssueDescription` when long). The disposition notice belongs to the
 * lifecycle slot (`IssueClosedBanner`), not to the report. Server-compatible.
 */
export function IssueReportBody({ issue }: { issue: Pick<IssueDetailData, "description"> }) {
  return <IssueDescription text={issue.description} />;
}
