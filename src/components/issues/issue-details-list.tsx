import { CopyIssueId } from "@/components/issues/copy-issue-id";
import type { IssueDetailData } from "@/lib/api/types/issue";
import { categoryLabel, severityLabel } from "@/lib/issues/labels";
import { isProjectEligible } from "@/lib/issues/status";

const DT = "text-muted-foreground text-xs font-medium tracking-wide uppercase";

/** Classification and the canonical Issue ID. Unclassified fields are omitted, never blank. Server-compatible. */
export function IssueDetailsList({ issue }: { issue: Pick<IssueDetailData, "_id" | "status" | "category" | "severity"> }) {
  const category = categoryLabel(issue.category);
  const severity = severityLabel(issue.severity);

  return (
    <dl className="grid gap-4 border-t pt-4 text-sm sm:grid-cols-2">
      {category && (
        <div className="space-y-1">
          <dt className={DT}>Category</dt>
          <dd>{category}</dd>
        </div>
      )}
      {severity && (
        <div className="space-y-1">
          <dt className={DT}>Severity</dt>
          <dd>{severity}</dd>
        </div>
      )}
      <div className="space-y-1 sm:col-span-2">
        <dt className={DT}>
          Issue ID
          {isProjectEligible(issue.status) && (
            <span className="font-normal normal-case"> (for creating a project)</span>
          )}
        </dt>
        <dd>
          <CopyIssueId issueId={issue._id} showId />
        </dd>
      </div>
    </dl>
  );
}
