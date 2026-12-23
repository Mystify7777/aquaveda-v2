"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ExpertUserPicker } from "@/components/issues/expert-user-picker";
import { dismissIssueDispute, executeIssueAction, getIssueWorkflow, raiseIssueDispute, type IssueWorkflow } from "@/lib/api/issue-workflow";
import type { IssueNextAction } from "@/lib/api/types/issue";
import { useApiResource } from "@/lib/api/use-api-resource";
import {
  ACTION_SPECS,
  describeActionFailure,
  isKnownAction,
  validateActionInput,
  type ActionFailure,
  type ActionInput,
  type WorkflowAction,
} from "@/lib/issues/issue-actions";
import { pendingOfferText, unavailableActionHint } from "@/lib/issues/workflow-context";

function ActionForm({
  action,
  pending,
  onSubmit,
  onCancel,
  onEdit,
}: {
  action: WorkflowAction;
  pending: boolean;
  onSubmit: (input: ActionInput) => void;
  onCancel: () => void;
  /** Editing a field invalidates the previous submission error. */
  onEdit: () => void;
}) {
  const spec = ACTION_SPECS[action];
  const uid = useId();
  const [input, setInput] = useState<ActionInput>({ note: "", granteeId: "", canonicalIssueId: "" });
  const [errors, setErrors] = useState<{ note?: string; granteeId?: string; canonicalIssueId?: string }>({});

  function edit(field: keyof ActionInput, value: string) {
    setInput((p) => ({ ...p, [field]: value }));
    setErrors((p) => ({ ...p, [field]: undefined }));
    onEdit();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const found = validateActionInput(action, input);
    setErrors(found);
    if (Object.keys(found).length === 0) onSubmit(input);
  }

  return (
    <form onSubmit={handleSubmit} noValidate aria-label={spec.label} className="mt-3 space-y-3">
      {spec.canonicalIssue && (
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${uid}-canonical`}>Canonical Issue ID</label>
          <Input
            id={`${uid}-canonical`}
            value={input.canonicalIssueId}
            onChange={(e) => edit("canonicalIssueId", e.target.value)}
            aria-invalid={Boolean(errors.canonicalIssueId)}
            aria-describedby={errors.canonicalIssueId ? `${uid}-canonical-err` : undefined}
            disabled={pending}
            autoComplete="off"
          />
          {errors.canonicalIssueId && (
            <p id={`${uid}-canonical-err`} role="alert" className="text-sm">
              {errors.canonicalIssueId}
            </p>
          )}
        </div>
      )}
      {spec.grantee && (
        <div className="space-y-1">
          <ExpertUserPicker
            value={input.granteeId}
            onChange={(id) => edit("granteeId", id)}
            disabled={pending}
            error={errors.granteeId}
          />
        </div>
      )}
      {spec.consequence && (
        <p className="bg-muted/50 text-muted-foreground rounded-md border p-3 text-sm leading-5">
          {spec.consequence}
        </p>
      )}
      {spec.note !== "none" && (
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${uid}-note`}>
            {spec.noteLabel ?? "Note"} {spec.note === "optional" ? "(optional)" : "(required)"}
          </label>
          <Textarea
            id={`${uid}-note`}
            value={input.note}
            onChange={(e) => edit("note", e.target.value)}
            aria-invalid={Boolean(errors.note)}
            aria-describedby={errors.note ? `${uid}-note-err` : undefined}
            disabled={pending}
            rows={3}
          />
          {errors.note && (
            <p id={`${uid}-note-err`} role="alert" className="text-sm">
              {errors.note}
            </p>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={spec.destructive ? "destructive" : "default"}
          disabled={pending}
          aria-busy={pending}
        >
          {pending ? "Submitting…" : spec.confirmLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DisputePanel({
  issueId,
  workflow,
  busy,
  onWorkflowUpdated,
  onReload,
  onRefresh,
}: {
  issueId: string;
  workflow: IssueWorkflow;
  busy: boolean;
  onWorkflowUpdated: (workflow: IssueWorkflow) => void;
  onReload: () => void;
  onRefresh: () => void;
}) {
  const canRaise = workflow.actions.includes("resolution.dispute.raise");
  const canDismiss = workflow.actions.includes("resolution.dispute.dismiss");
  const disputes = workflow.disputes ?? [];
  const [raising, setRaising] = useState(false);
  const [raiseNote, setRaiseNote] = useState("");
  const [dismissNotes, setDismissNotes] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submitRaise(event: FormEvent) {
    event.preventDefault();
    if (pending || busy) return;
    if (!raiseNote.trim()) {
      setError("A reason is required.");
      return;
    }
    setPending("raise");
    setError(null);
    try {
      const result = await raiseIssueDispute(issueId, raiseNote);
      onWorkflowUpdated(result.workflow);
      setRaiseNote("");
      setRaising(false);
      onRefresh();
    } catch (cause) {
      const failure = describeActionFailure(cause);
      setError(failure.message);
      if (failure.refresh) onRefresh();
      if (failure.reload) onReload();
    } finally {
      setPending(null);
    }
  }

  async function submitDismiss(disputeId: string) {
    if (pending || busy) return;
    const note = dismissNotes[disputeId] ?? "";
    if (!note.trim()) {
      setError("A dismissal note is required.");
      return;
    }
    setPending(disputeId);
    setError(null);
    try {
      const result = await dismissIssueDispute(issueId, disputeId, note);
      onWorkflowUpdated(result.workflow);
      setDismissNotes((current) => ({ ...current, [disputeId]: "" }));
      onRefresh();
    } catch (cause) {
      const failure = describeActionFailure(cause);
      setError(failure.message);
      if (failure.refresh) onRefresh();
      if (failure.reload) onReload();
    } finally {
      setPending(null);
    }
  }

  if (!canRaise && !canDismiss && disputes.length === 0) return null;

  return (
    <section aria-label="Resolution disputes" className="mt-4 space-y-3 border-t pt-4">
      <div className="space-y-1">
        <h3 className="font-medium">Resolution review</h3>
        <p className="text-muted-foreground text-sm">
          Disputes provide context for independent review. They do not change the Issue status or force a verification outcome.
        </p>
      </div>

      {disputes.map((dispute, index) => {
        const disputeId = dispute.disputeId;
        const canDismissThis = canDismiss && !!disputeId && dispute.outcome === null;
        const outcomeLabel = dispute.outcome === "dismissed"
          ? "Dismissed"
          : dispute.outcome === "upheld"
            ? "Upheld during failed verification"
            : dispute.outcome === "closed_verified"
              ? "Closed after verification"
              : "Open";
        return (
          <article key={disputeId ?? `${dispute.resolutionRef}:${dispute.raisedAt}:${index}`} className="rounded-md border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">Dispute · {outcomeLabel}</p>
              {dispute.raisedBy && (
                <p className="text-muted-foreground text-xs">Raised by {dispute.raisedBy.name}</p>
              )}
            </div>
            <p className="mt-2 break-words whitespace-pre-line text-sm">{dispute.reason}</p>
            {dispute.dismissalNote && (
              <p className="text-muted-foreground mt-2 whitespace-pre-line text-sm">
                Review note: {dispute.dismissalNote}
              </p>
            )}
            {canDismissThis && (
              <form
                className="mt-3 space-y-2"
                aria-label="Dismiss resolution dispute"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitDismiss(disputeId);
                }}
              >
                <label className="text-sm font-medium" htmlFor={`dismiss-${disputeId}`}>
                  Dismissal note (required)
                </label>
                <Textarea
                  id={`dismiss-${disputeId}`}
                  rows={2}
                  value={dismissNotes[disputeId] ?? ""}
                  onChange={(event) => {
                    setDismissNotes((current) => ({ ...current, [disputeId]: event.target.value }));
                    setError(null);
                  }}
                  disabled={pending !== null || busy}
                />
                <Button type="submit" variant="outline" disabled={pending !== null || busy} aria-busy={pending === disputeId}>
                  {pending === disputeId ? "Dismissing…" : "Dismiss dispute"}
                </Button>
              </form>
            )}
          </article>
        );
      })}

      {canRaise && (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs">
            The resolver will see the reason you provide. Anonymity is not guaranteed: the reason itself may identify you, and EXPERT/ADMIN reviewers can see the disputant&apos;s identity.
          </p>
          {!raising ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setRaising(true)} disabled={pending !== null || busy}>
              Challenge this resolution
            </Button>
          ) : (
            <form onSubmit={submitRaise} className="space-y-2" aria-label="Challenge this resolution">
              <label className="text-sm font-medium" htmlFor="resolution-dispute-reason">Reason for challenging this resolution</label>
              <Textarea
                id="resolution-dispute-reason"
                rows={3}
                value={raiseNote}
                onChange={(event) => {
                  setRaiseNote(event.target.value);
                  setError(null);
                }}
                disabled={pending !== null || busy}
              />
              <div className="flex gap-2">
                <Button type="submit" variant="outline" disabled={pending !== null || busy} aria-busy={pending === "raise"}>
                  {pending === "raise" ? "Submitting…" : "Submit challenge"}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setRaising(false)} disabled={pending !== null || busy}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-sm">{error}</p>}
    </section>
  );
}

/**
 * Capability panel. Buttons come ONLY from the viewer-specific
 * `workflow.actions`; nothing here reads a role, an identity or the Issue's
 * status to decide a control (ADR-0008 §11).
 *
 * `nextAction` (public, identical for every viewer) and `updatedAt` come from
 * the Issue the page already loaded: `nextAction` keys the "why no actions"
 * hint; `updatedAt` re-reads capabilities when the server data changed
 * (e.g. after `router.refresh()` or navigation back). Both are optional.
 */
export function IssueActionBar({
  issueId,
  nextAction = null,
  updatedAt = "",
}: {
  issueId: string;
  nextAction?: IssueNextAction | null;
  updatedAt?: string;
}) {
  const router = useRouter();
  // `scope` = one generation of authoritative state: it changes only on `reload()` (a stale-capability
  // failure), which discards anything adopted earlier. `readKey` also changes when the Issue data
  // changed (`updatedAt`) and drives the /workflow read.
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);
  const scopeOf = (n: number) => `${issueId}:${n}`;
  const scope = scopeOf(epoch);
  const readKey = `${scope}:${updatedAt}`;
  const { resource } = useApiResource(
    (signal) => getIssueWorkflow(issueId, { signal }),
    `issue-workflow:${readKey}`,
  );
  const [adopted, setAdopted] = useState<{ scope: string; readKey: string; workflow: IssueWorkflow } | null>(null);
  const [notice, setNotice] = useState<{ scope: string; text: string } | null>(null);
  const [activeId, setActiveId] = useState<WorkflowAction | null>(null);
  const [pendingId, setPendingId] = useState<WorkflowAction | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const inFlight = useRef(false);

  const reload = () => {
    epochRef.current += 1;
    setEpoch(epochRef.current);
  };

  // A mutation result is newer than a read of the SAME key, but older than a read made for LATER Issue
  // data. So: adopted wins until a read for a different key lands, then the read is authoritative.
  const adoptedHere = adopted?.scope === scope ? adopted : null;
  const read = resource.status === "success" ? resource.data : null;
  const useAdopted = adoptedHere !== null && (adoptedHere.readKey === readKey || read === null);
  const workflow = useAdopted ? adoptedHere.workflow : read;

  // Server order preserved; unknown identifiers dropped; duplicates collapsed.
  const actions: WorkflowAction[] = workflow ? [...new Set(workflow.actions.filter(isKnownAction))] : [];
  // Derived: if a reload removed the action, its form disappears with it.
  const active = activeId && actions.includes(activeId) ? activeId : null;
  // The explanation for a stale-capability reload is shown only once that re-read has landed.
  const shownMessage = message ?? (workflow && notice?.scope === scope ? notice.text : null);
  // Context lines. The offer line requires the server to list `remediation.accept`. The "why no actions"
  // hint needs a settled read (never an adopted mutation result, whose Issue data may still be refreshing).
  const offerLine = workflow && actions.includes("remediation.accept") ? pendingOfferText(workflow.pending) : null;
  const disputeVisible = workflow !== null && (
    workflow.actions.some((action) => action === "resolution.dispute.raise" || action === "resolution.dispute.dismiss") ||
    (workflow.disputes?.length ?? 0) > 0
  );
  const hint = !useAdopted && workflow && actions.length === 0 && !disputeVisible ? unavailableActionHint(nextAction) : null;

  async function run(action: WorkflowAction, input: ActionInput) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPendingId(action);
    setFailure(null);
    setMessage(null);
    try {
      const result = await executeIssueAction(issueId, action, input);
      setAdopted({ scope: scopeOf(epochRef.current), readKey, workflow: result.workflow });
      setActiveId(null);
      setMessage(`${ACTION_SPECS[action].label}: done.`);
      router.refresh();
    } catch (error) {
      const next = describeActionFailure(error);
      if (next.refresh) router.refresh();
      if (next.reload) {
        // Authoritative re-read; never retry the mutation.
        reload();
        setNotice({ scope: scopeOf(epochRef.current), text: next.message });
      } else {
        setFailure(next);
      }
    } finally {
      inFlight.current = false;
      setPendingId(null);
    }
  }

  function choose(action: WorkflowAction) {
    if (inFlight.current) return;
    setFailure(null);
    setMessage(null);
    if (ACTION_SPECS[action].note === "none" && !ACTION_SPECS[action].grantee) {
      void run(action, { note: "", granteeId: "" });
    } else {
      setActiveId(action);
    }
  }

  if (!workflow) {
    if (resource.status !== "error") {
      // Loading: reserve the panel's footprint (no controls, nothing announced) so the rail does not jump.
      return (
        <div aria-hidden="true" data-slot="issue-actions-skeleton" className="rounded-lg border p-4">
          <Skeleton className="h-9 w-40" />
        </div>
      );
    }
    const denied = resource.error.status === 401 || resource.error.status === 403;
    if (denied) return null; // anonymous / not permitted: no controls
    return (
      <div role="alert" className="flex items-center gap-3 text-sm">
        <span>Couldn&apos;t load available actions.</span>
        <Button type="button" variant="outline" onClick={reload}>
          Retry
        </Button>
      </div>
    );
  }

  if (actions.length === 0 && !disputeVisible && !shownMessage && !failure && !hint) return null;

  return (
    <section aria-label="Issue actions" className="rounded-lg border p-4">
      {shownMessage && (
        <p role="status" className="mb-3 text-sm">
          {shownMessage}
        </p>
      )}
      {offerLine && (
        <p data-slot="pending-offer" className="mb-3 text-sm">
          {offerLine}
        </p>
      )}
      {hint && (
        <p data-slot="actions-hint" className="text-muted-foreground text-sm">
          {hint}
        </p>
      )}
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action}
              type="button"
              variant="outline"
              className={
                action === "resolution.fail"
                  ? "border-warning text-warning hover:bg-warning/10"
                  : undefined
              }
              onClick={() => choose(action)}
              disabled={pendingId !== null}
              aria-busy={pendingId === action}
              aria-expanded={active === action}
            >
              {ACTION_SPECS[action].label}
            </Button>
          ))}
        </div>
      )}
      {active && (
        <ActionForm
          key={active}
          action={active}
          pending={pendingId === active}
          onSubmit={(input) => void run(active, input)}
          onCancel={() => setActiveId(null)}
          onEdit={() => setFailure(null)}
        />
      )}
      <DisputePanel
        issueId={issueId}
        workflow={workflow}
        busy={pendingId !== null}
        onWorkflowUpdated={(nextWorkflow) => setAdopted({ scope: scopeOf(epochRef.current), readKey, workflow: nextWorkflow })}
        onReload={reload}
        onRefresh={() => router.refresh()}
      />
      {failure && (
        <p role="alert" className="mt-3 text-sm">
          {failure.message}{" "}
          {failure.signIn && (
            <Link href="/auth/login" className="underline">
              Sign in
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
