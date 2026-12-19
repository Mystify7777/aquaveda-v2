import { IssueStatusBadge } from "@/components/issues/issue-status-badge";
import { formatDate } from "@/lib/format-date";
import type { IssueDetailData } from "@/lib/api/types/issue";

/** Identity of the report: title, current status badge, reporter and date. Server-compatible. */
export function IssueHeader({ issue }: { issue: Pick<IssueDetailData, "title" | "status" | "reportedBy" | "createdAt"> }) {
  return (
    <header className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{issue.title}</h1>
        <IssueStatusBadge status={issue.status} />
      </div>
      <p className="text-muted-foreground text-sm">
        Reported by {issue.reportedBy.name} ·{" "}
        <time dateTime={issue.createdAt}>{formatDate(issue.createdAt)}</time>
      </p>
    </header>
  );
}
