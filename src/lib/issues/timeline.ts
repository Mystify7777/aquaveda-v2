/**
 * Presentation threshold for the Issue activity trail (#332, plan #320 §6/§13).
 * NOT a domain rule: it only decides whether a long audit log is shown
 * collapsed. The trail itself is always complete and in the server's order.
 */
export const TIMELINE_COLLAPSE_THRESHOLD = 8;

/** More than the threshold collapses; 0..threshold stays expanded and static. */
export function isTimelineCollapsed(eventCount: number): boolean {
  return eventCount > TIMELINE_COLLAPSE_THRESHOLD;
}
