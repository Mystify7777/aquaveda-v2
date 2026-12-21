import { formatDate } from "@/lib/format-date";
import type { IssueDetailData } from "@/lib/api/types/issue";

/**
 * Identity of the report: title, reporter and date. Status is not repeated
 * here: the lifecycle stepper's current step (or the closed banner) is its one
 * home (plan #320 §3). Server-compatible.
 */
export function IssueHeader({ issue }: { issue: Pick<IssueDetailData, "title" | "reportedBy" | "createdAt"> }) {
  return (
    <header className="space-y-2">
      <h1 className="font-display text-3xl font-semibold tracking-tight">{issue.title}</h1>
      <p className="text-muted-foreground text-sm">
        Reported by {issue.reportedBy.name} ·{" "}
        <time dateTime={issue.createdAt}>{formatDate(issue.createdAt)}</time>
      </p>
    </header>
  );
}
