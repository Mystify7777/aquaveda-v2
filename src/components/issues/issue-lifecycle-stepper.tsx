import { Check } from "lucide-react";

import type { IssueStatus } from "@/lib/api/types/issue";
import { cn } from "@/lib/utils";
import {
  LIFECYCLE_STATE_TEXT,
  VERIFICATION_FAILED_COPY,
  lifecycleSteps,
} from "@/lib/issues/lifecycle-steps";

/**
 * Where the issue is in its lifecycle: five fixed steps, a projection of
 * `status` only. It names no actor or time and offers no action (history is the
 * timeline; capabilities are `workflow.actions`). Each step's state is spelled
 * out in text for assistive technology and is also shown by shape (check /
 * filled / hollow), never by color alone. Below `sm` only the current label is
 * visible next to "Step n of 5"; all five items stay in the list, so nothing
 * scrolls horizontally. `verificationFailed` is derived upstream from the real
 * activity event and rendered as contextual copy. Server Component.
 */
export function IssueLifecycleStepper({
  status,
  verificationFailed = false,
}: {
  status: IssueStatus;
  verificationFailed?: boolean;
}) {
  const steps = lifecycleSteps(status);
  if (steps.length === 0) return null;
  const current = steps.find((s) => s.state === "current")!;

  return (
    <div className="space-y-2">
      <ol aria-label="Issue lifecycle" className="flex gap-1.5 sm:gap-3">
        {steps.map((step) => {
          const isCurrent = step.state === "current";
          return (
            <li
              key={step.status}
              data-state={step.state}
              aria-current={isCurrent ? "step" : undefined}
              className="min-w-0 flex-1 space-y-1.5"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block h-1.5 rounded-full",
                  step.state === "upcoming" ? "bg-border" : "bg-primary",
                  isCurrent && "ring-primary/30 ring-2",
                )}
              />
              <span
                className={cn(
                  "flex items-center gap-1 text-xs sm:text-sm",
                  isCurrent ? "font-semibold" : "text-muted-foreground",
                  !isCurrent && "max-sm:sr-only",
                )}
              >
                {step.state === "completed" && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
                <span className="truncate">{step.label}</span>
              </span>
              <span className="sr-only">{`, step ${step.position} of ${step.total}, ${LIFECYCLE_STATE_TEXT[step.state]}`}</span>
            </li>
          );
        })}
      </ol>
      <p aria-hidden="true" className="text-muted-foreground text-xs sm:hidden">
        Step {current.position} of {current.total}
      </p>
      {verificationFailed && <p className="text-sm font-medium">{VERIFICATION_FAILED_COPY}</p>}
    </div>
  );
}
