import Link from "next/link";

import type { IssueDisposition } from "@/lib/api/types/issue";

const DISPOSITION_TITLE = {
  invalid: "Invalid report",
  duplicate: "Duplicate report",
  withdrawn: "Withdrawn report",
} as const;

/**
 * Shown INSTEAD of the lifecycle stepper for a disposed issue (invalid,
 * duplicate, withdrawn): its lifecycle has stopped, so a position indicator
 * would mislead. Presents the server's disposition only. Server Component.
 */
export function IssueClosedBanner({ disposition }: { disposition: IssueDisposition }) {
  return (
    <section aria-label="Issue disposition" className="rounded-lg border p-4">
      <div className="space-y-1">
        <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Closed</p>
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
  );
}
