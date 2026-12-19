import { UserText } from "@/components/content/user-text";
import { IssueActionBar } from "@/components/issues/issue-action-bar";
import { CopyIssueId } from "@/components/issues/copy-issue-id";
import { LOCATION_FALLBACK_TEXT, readableLocation } from "@/components/issues/issue-location";
import { IssueMapLoader } from "@/components/issues/issue-map-loader";
import { IssueProgress } from "@/components/issues/issue-progress";
import { IssueRecommendations } from "@/components/issues/issue-recommendations";
import { IssueStatusBadge } from "@/components/issues/issue-status-badge";
import { IssueTimeline } from "@/components/issues/issue-timeline";
import Link from "next/link";
import { formatDate } from "@/lib/format-date";
import type { IssueDetailData } from "@/lib/api/types/issue";
import { toLatLng } from "@/lib/issues/geo";
import { categoryLabel, severityLabel } from "@/lib/issues/labels";
import { isProjectEligible } from "@/lib/issues/status";

/**
 * Read-only public Issue detail. It presents the server's progression read
 * model (#148): a "Progress" summary (what the issue is waiting on, since
 * when, who is responsible, whether the resolution is disputed) and the
 * public activity "Timeline". Everything shown is supplied by the backend
 * DTO; nothing is derived or authorized here. Lifecycle/remediation controls
 * are the only interactive exception (#192): `IssueActionBar` is a client
 * island that renders exclusively from the viewer-specific `workflow.actions`
 * (ADR-0008 §11); this component never infers a capability. The action bar
 * also owns the viewer-authorized dispute controls; this component only
 * renders the public progress and activity projections.
 */
export function IssueDetail({ issue }: { issue: IssueDetailData }) {
  const position = toLatLng(issue.location);
  const locationName = readableLocation(issue);
  const category = categoryLabel(issue.category);
  const severity = severityLabel(issue.severity);

  return (
    <article className="space-y-6">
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

      <UserText text={issue.description} />

      {issue.disposition && (
        <section aria-label="Issue disposition" className="rounded-lg border p-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold">
              {issue.disposition.type === "invalid"
                ? "Invalid report"
                : issue.disposition.type === "duplicate"
                  ? "Duplicate report"
                  : "Withdrawn report"}
            </h2>
            <p className="text-muted-foreground text-sm">
              {issue.disposition.note ?? "This report has been closed from further remediation."}
            </p>
            {issue.disposition.canonicalIssueId && (
              <p className="text-sm">
                Canonical Issue:{" "}
                <Link href={`/explore/${issue.disposition.canonicalIssueId}`} className="underline">
                  {issue.disposition.canonicalIssueId}
                </Link>
              </p>
            )}
          </div>
        </section>
      )}

      <IssueProgress issue={issue} />

      <IssueActionBar issueId={issue._id} />

      <IssueRecommendations issueId={issue._id} />

      <dl className="grid gap-4 border-t pt-4 text-sm sm:grid-cols-2">
        {category && (
          <div className="space-y-1">
            <dt className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Category</dt>
            <dd>{category}</dd>
          </div>
        )}
        {severity && (
          <div className="space-y-1">
            <dt className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Severity</dt>
            <dd>{severity}</dd>
          </div>
        )}
        <div className="space-y-1 sm:col-span-2">
          <dt className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Issue ID
            {isProjectEligible(issue.status) && (
              <span className="font-normal normal-case"> (for creating a project)</span>
            )}
          </dt>
          <dd>
            <CopyIssueId issueId={issue._id} showId />
          </dd>
        </div>
        {(position || locationName) && (
          <div className="space-y-1 sm:col-span-2">
            <dt className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Location</dt>
            <dd className="space-y-0.5">
              <p dir="auto" className={locationName ? "break-words" : "text-muted-foreground italic"}>
                {locationName ?? LOCATION_FALLBACK_TEXT}
              </p>
              {locationName && (
                <p className="text-muted-foreground text-xs">
                  Place name entered by the reporter; not a verified address. The map uses the coordinates below.
                </p>
              )}
              {position && (
                <p className="text-muted-foreground font-mono text-xs">
                  {position[0].toFixed(5)}, {position[1].toFixed(5)}
                </p>
              )}
            </dd>
          </div>
        )}
      </dl>

      <IssueMapLoader issues={[issue]} label="Map showing this issue's location" heightClassName="h-64" />

      <IssueTimeline activity={issue.activity} />
    </article>
  );
}
