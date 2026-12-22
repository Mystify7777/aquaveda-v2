import { LOCATION_FALLBACK_TEXT, readableLocation } from "@/components/issues/issue-location";
import { IssueMapLoader } from "@/components/issues/issue-map-loader";
import type { IssueDetailData } from "@/lib/api/types/issue";
import { toLatLng } from "@/lib/issues/geo";

/**
 * Where the issue is: the reporter's place name (untrusted, unverified; says
 * so), the coordinates the map actually uses, and the single-marker map. The
 * place-name/coordinate block is omitted when neither is usable; the map
 * region is always mounted, as before. Server-compatible (the map is its own
 * client-only island).
 */
export function IssueLocation({ issue }: { issue: IssueDetailData }) {
  const position = toLatLng(issue.location);
  const locationName = readableLocation(issue);

  return (
    <>
      {(position || locationName) && (
        <dl className="space-y-1 border-t pt-4 text-sm">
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
        </dl>
      )}
      <IssueMapLoader issues={[issue]} label="Map showing this issue's location" heightClassName="h-48 sm:h-64" />
    </>
  );
}
