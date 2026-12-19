import type { IssueActivityEntry, IssueStatus } from "@/lib/api/types/issue";
import { ISSUE_STATUSES, ISSUE_STATUS_LABELS } from "@/lib/issues/status";

/**
 * Lifecycle POSITION model for the Issue detail stepper (#329, plan #320 §6).
 *
 * PURE PRESENTATION. The stepper is a projection of `issue.status` onto the
 * five canonical states (ADR-0003). It carries no actors, timestamps, events,
 * authority or available actions: history is the activity timeline, actions
 * are `workflow.actions`.
 */

export type LifecycleStepState = "completed" | "current" | "upcoming";

export interface LifecycleStep {
  status: IssueStatus;
  label: string;
  /** 1-based position in the lifecycle. */
  position: number;
  total: number;
  state: LifecycleStepState;
}

/** Text equivalent of each state, so the state never depends on color or glyph alone. */
export const LIFECYCLE_STATE_TEXT: Record<LifecycleStepState, string> = {
  completed: "completed",
  current: "current step",
  upcoming: "upcoming",
};

/**
 * The five steps for `status`: every earlier step completed, exactly one
 * current, every later step upcoming. An unrecognized status (a future server
 * value) yields no steps rather than a guessed position.
 */
export function lifecycleSteps(status: IssueStatus): LifecycleStep[] {
  const currentIndex = ISSUE_STATUSES.indexOf(status);
  if (currentIndex === -1) return [];
  return ISSUE_STATUSES.map((step, index) => ({
    status: step,
    label: ISSUE_STATUS_LABELS[step],
    position: index + 1,
    total: ISSUE_STATUSES.length,
    state: index < currentIndex ? "completed" : index === currentIndex ? "current" : "upcoming",
  }));
}

export const VERIFICATION_FAILED_COPY = "Verification failed — work continues.";

/**
 * True only while the Issue is `in_progress` AND the latest `status_changed`
 * entry of the server's activity log is the failed-verification transition
 * (`resolved → in_progress`). Order is the server's (oldest first); never
 * re-sorted. A missing log, a different latest transition, or any other
 * current status means no annotation (a stale event never annotates a state
 * it no longer describes). Contextual copy only, not a second activity entry.
 */
export function isVerificationFailed(status: IssueStatus, activity: readonly IssueActivityEntry[]): boolean {
  if (status !== "in_progress") return false;
  for (let i = activity.length - 1; i >= 0; i--) {
    const entry = activity[i];
    if (entry.type !== "status_changed") continue;
    return entry.fromStatus === "resolved" && entry.toStatus === "in_progress";
  }
  return false;
}
