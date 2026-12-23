import { formatDate, formatDateTime } from "@/lib/format-date";
import type { IssueActivityEntry } from "@/lib/api/types/issue";
import { describeActivity } from "@/lib/issues/progress";
import { isTimelineCollapsed } from "@/lib/issues/timeline";

const KIND_LABEL = { status: "Status", responsibility: "Responsibility", dispute: "Resolution review" } as const;
const ROLE_LABEL: Partial<Record<string, string>> = { EXPERT: "Expert", ADMIN: "Admin" };

function actorText(actor: IssueActivityEntry["actor"]): string | null {
  if (!actor) return null;
  const role = ROLE_LABEL[actor.role];
  return role ? `${actor.name} (${role})` : actor.name;
}

function TimelineList({ activity }: { activity: IssueActivityEntry[] }) {
  return (
    <ol className="border-border space-y-5 border-l pl-5 text-sm">
      {activity.map((entry) => {
        const { kind, title } = describeActivity(entry);
        const by = actorText(entry.actor);
        return (
          <li key={entry.id} className="relative space-y-1">
            <span
              aria-hidden="true"
              className="bg-border absolute top-1.5 -left-[1.6rem] size-2 rounded-full"
            />
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {KIND_LABEL[kind]}
            </p>
            <p className="font-medium">{title}</p>
            <p className="text-muted-foreground text-xs">
              <time dateTime={entry.timestamp}>{formatDateTime(entry.timestamp)}</time>
              {by && <> · by {by}</>}
            </p>
            {entry.note && <p className="break-words whitespace-pre-line">{entry.note}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The Issue's public activity log as a vertical timeline (#148 slice).
 *
 * Renders the server-provided entries exactly as received: in the server's
 * order (never re-sorted), already redacted (a pending grantee and private
 * notes are never in the payload), never merged with `statusHistory` or any
 * other source. Each entry carries a TEXT kind label ("Status" or
 * "Responsibility"), so the two kinds are distinguishable without color.
 *
 * Transition notes are public, user-controlled text: rendered as plain React
 * text (`whitespace-pre-line`), never interpreted as markup, and never able
 * to introduce headings into the page outline.
 *
 * Long trails (more than `TIMELINE_COLLAPSE_THRESHOLD` events) are wrapped in a
 * native `<details>`, closed by default; its summary names the latest event
 * (the LAST entry in server order, never a sort by timestamp) and the total
 * count. This is a presentation choice only: the same complete, unmodified
 * list is in the document either way, so nothing is reordered, dropped or
 * reinterpreted, and no JavaScript is involved (this stays a Server Component).
 */
export function IssueTimeline({ activity }: { activity: IssueActivityEntry[] }) {
  const latest = activity.length > 0 ? activity[activity.length - 1] : null;
  return (
    <section aria-labelledby="issue-timeline-heading" className="space-y-3 border-t pt-4">
      <h2 id="issue-timeline-heading" className="font-display text-lg font-semibold">
        Timeline
      </h2>
      {latest === null ? (
        <p className="text-muted-foreground text-sm">No activity recorded.</p>
      ) : isTimelineCollapsed(activity.length) ? (
        <details data-slot="timeline-details" className="space-y-4">
          <summary className="cursor-pointer text-sm font-medium">
            <span>
              Latest: {describeActivity(latest).title} ·{" "}
              <time dateTime={latest.timestamp}>{formatDate(latest.timestamp)}</time>
            </span>
            <span className="text-muted-foreground"> · {activity.length} events</span>
          </summary>
          <TimelineList activity={activity} />
        </details>
      ) : (
        <TimelineList activity={activity} />
      )}
    </section>
  );
}
