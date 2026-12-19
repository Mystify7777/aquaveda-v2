import Link from "next/link";

import { UserText } from "@/components/content/user-text";
import type { IssueDetailData } from "@/lib/api/types/issue";

const DISPOSITION_TITLE = {
  invalid: "Invalid report",
  duplicate: "Duplicate report",
  withdrawn: "Withdrawn report",
} as const;

/**
 * The report's own content: the reporter's description (untrusted text, rendered
 * only through `UserText`) and, when the server supplies one, the disposition
 * notice. Presents server data only; decides nothing. Server-compatible.
 */
export function IssueReportBody({ issue }: { issue: Pick<IssueDetailData, "description" | "disposition"> }) {
  const { disposition } = issue;
  return (
    <>
      <UserText text={issue.description} />
      {disposition && (
        <section aria-label="Issue disposition" className="rounded-lg border p-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold">{DISPOSITION_TITLE[disposition.type]}</h2>
            <p className="text-muted-foreground text-sm">
              {disposition.note ?? "This report has been closed from further remediation."}
            </p>
            {disposition.canonicalIssueId && (
              <p className="text-sm">
                Canonical Issue:{" "}
                <Link href={`/explore/${disposition.canonicalIssueId}`} className="underline">
                  {disposition.canonicalIssueId}
                </Link>
              </p>
            )}
          </div>
        </section>
      )}
    </>
  );
}
