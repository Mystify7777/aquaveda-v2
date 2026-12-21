import { readFileSync } from "node:fs";
import path from "node:path";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/api/identity", () => ({ searchUsersForExpert: vi.fn() }));
vi.mock("@/lib/api/issue-workflow", () => ({
  getIssueWorkflow: vi.fn(),
  executeIssueAction: vi.fn(),
  raiseIssueDispute: vi.fn(),
  dismissIssueDispute: vi.fn(),
}));

import { ApiError, type ApiErrorKind } from "@/lib/api/client";
import { executeIssueAction, getIssueWorkflow, type IssueWorkflow } from "@/lib/api/issue-workflow";
import type { IssueNextAction } from "@/lib/api/types/issue";
import recordedFile from "@/test-utils/fixtures/issue-workflow.envelopes.json";
import { IssueActionBar } from "./issue-action-bar";

const getWf = vi.mocked(getIssueWorkflow);
const exec = vi.mocked(executeIssueAction);

type Recorded = { scenario: string; nextAction: IssueNextAction | null; workflow: IssueWorkflow };
const recorded = recordedFile.recorded as unknown as Recorded[];
const rec = (scenario: string): Recorded => {
  const found = recorded.find((r) => r.scenario === scenario);
  if (!found) throw new Error(`no recorded scenario: ${scenario}`);
  return found;
};
const apiError = (kind: ApiErrorKind, status: number, code: string) =>
  new ApiError("RAW BACKEND TEXT", kind, status || undefined, code || undefined);
const wf = (...actions: string[]): IssueWorkflow => ({ state: "unassigned", assignee: null, pending: null, events: [], disputes: [], actions });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const hintOf = () => document.querySelector('[data-slot="actions-hint"]');
const offerOf = () => document.querySelector('[data-slot="pending-offer"]');
const skeletonOf = () => document.querySelector('[data-slot="issue-actions-skeleton"]');

beforeEach(() => {
  vi.resetAllMocks();
});

describe("pending-offer context (requires remediation.accept)", () => {
  it("grantee: offer line from server-filtered pending.grantor + Accept/Decline, no hint", async () => {
    const r = rec("pending offer, seen by the grantee");
    getWf.mockResolvedValue(r.workflow);
    render(<IssueActionBar issueId="i1" nextAction={r.nextAction} updatedAt="u1" />);
    expect(await screen.findByRole("button", { name: "Accept remediation" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Decline remediation" })).toBeVisible();
    expect(offerOf()).toHaveTextContent(/^Dev Expert offered you responsibility/);
    expect(hintOf()).toBeNull();
  });

  it("pending data WITHOUT remediation.accept (expert) renders no offer line", async () => {
    const r = rec("pending offer, seen by another expert");
    expect(r.workflow.pending).not.toBeNull();
    expect(r.workflow.actions).not.toContain("remediation.accept");
    getWf.mockResolvedValue(r.workflow);
    render(<IssueActionBar issueId="i1" nextAction={r.nextAction} updatedAt="u1" />);
    expect(await screen.findByRole("button", { name: "Withdraw grant" })).toBeVisible();
    expect(offerOf()).toBeNull();
    expect(screen.queryByText(/offered/i)).toBeNull();
  });

  it("accept listed but pending absent: generic line, no invented grantor", async () => {
    getWf.mockResolvedValue(wf("remediation.accept"));
    render(<IssueActionBar issueId="i1" nextAction="awaiting_responsible_party" updatedAt="u1" />);
    await screen.findByRole("button", { name: "Accept remediation" });
    expect(offerOf()).toHaveTextContent(/^You were offered responsibility/);
  });
});

describe("empty-action hint (public nextAction only, signed-in settled read)", () => {
  it("pending-hidden viewers and no-grant viewers get the IDENTICAL hint", async () => {
    const texts: string[] = [];
    for (const name of [
      "pending offer, hidden from an unrelated signed-in user",
      "pending offer, hidden from the reporter",
      "unassigned and acknowledged, unrelated signed-in user",
    ]) {
      const r = rec(name);
      expect(r.workflow.actions).toEqual([]);
      getWf.mockResolvedValueOnce(r.workflow);
      const view = render(<IssueActionBar issueId="i1" nextAction={r.nextAction} updatedAt="u1" />);
      await waitFor(() => expect(hintOf()).not.toBeNull());
      texts.push(hintOf()!.textContent!);
      expect(screen.queryByRole("button")).toBeNull();
      expect(offerOf()).toBeNull();
      view.unmount();
    }
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toBe("Only an expert can assign responsibility for this issue.");
  });

  it.each([
    ["open, unrelated signed-in user", "Only an expert can acknowledge this issue."],
    ["accepted, seen by an unrelated signed-in user", "Only the accepted responsible party can progress this issue."],
  ])("%s → keyed by nextAction", async (scenario, expected) => {
    const r = rec(scenario);
    getWf.mockResolvedValue(r.workflow);
    render(<IssueActionBar issueId="i1" nextAction={r.nextAction} updatedAt="u1" />);
    await waitFor(() => expect(hintOf()).toHaveTextContent(expected));
  });

  it("no hint without a nextAction (disposed issue / not supplied) or for verified", async () => {
    getWf.mockResolvedValue(wf());
    const a = render(<IssueActionBar issueId="i1" nextAction={null} updatedAt="u1" />);
    await waitFor(() => expect(getWf).toHaveBeenCalled());
    await waitFor(() => expect(skeletonOf()).toBeNull());
    expect(hintOf()).toBeNull();
    a.unmount();
    getWf.mockResolvedValue(wf());
    render(<IssueActionBar issueId="i1" nextAction="verified" updatedAt="u1" />);
    await waitFor(() => expect(skeletonOf()).toBeNull());
    expect(hintOf()).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("no hint when the viewer has actions", async () => {
    const r = rec("unassigned and acknowledged, expert");
    getWf.mockResolvedValue(r.workflow);
    render(<IssueActionBar issueId="i1" nextAction={r.nextAction} updatedAt="u1" />);
    await screen.findByRole("button", { name: "Grant remediation" });
    expect(hintOf()).toBeNull();
  });

  it.each([401, 403])("anonymous/forbidden (%i): no controls, no hint, no alert, no skeleton left", async (status) => {
    getWf.mockRejectedValue(apiError("http", status, status === 401 ? "UNAUTHORIZED" : "FORBIDDEN"));
    render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    await waitFor(() => expect(skeletonOf()).toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(hintOf()).toBeNull();
    expect(document.body.textContent).not.toMatch(/Only an expert/);
  });

  it("transport failure: retryable alert, never the hint", async () => {
    getWf.mockRejectedValue(apiError("network", 0, ""));
    render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(hintOf()).toBeNull();
  });
});

describe("loading footprint", () => {
  it("reserves space while loading (aria-hidden, no controls, nothing announced), then yields to content", async () => {
    const d = deferred<IssueWorkflow>();
    getWf.mockReturnValue(d.promise);
    render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    const sk = skeletonOf();
    expect(sk).not.toBeNull();
    expect(sk).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    await act(async () => d.resolve(wf("acknowledge")));
    expect(await screen.findByRole("button", { name: "Acknowledge" })).toBeVisible();
    expect(skeletonOf()).toBeNull();
  });
});

describe("stale-safety: re-read when the server data changed", () => {
  it("a new updatedAt re-reads /workflow (skeleton, no stale buttons, then the new actions)", async () => {
    getWf.mockResolvedValueOnce(wf("acknowledge"));
    const view = render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    await screen.findByRole("button", { name: "Acknowledge" });
    expect(getWf).toHaveBeenCalledTimes(1);

    view.rerender(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />); // same data
    expect(getWf).toHaveBeenCalledTimes(1);

    const d = deferred<IssueWorkflow>();
    getWf.mockReturnValueOnce(d.promise);
    view.rerender(<IssueActionBar issueId="i1" nextAction="awaiting_responsible_party" updatedAt="u2" />);
    await waitFor(() => expect(getWf).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull(); // stale capability not offered
    expect(skeletonOf()).not.toBeNull();
    await act(async () => d.resolve(wf()));
    await waitFor(() => expect(hintOf()).toHaveTextContent("Only an expert can assign responsibility"));
  });

  it("own action success: adopted result stays visible while the refreshed-data re-read is in flight, then the read wins", async () => {
    getWf.mockResolvedValueOnce(wf("remediation.resolve"));
    exec.mockResolvedValue({ issue: {}, workflow: wf("resolution.verify") });
    const view = render(<IssueActionBar issueId="i1" nextAction="work_in_progress" updatedAt="u1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Mark resolved" }));
    await user.type(screen.getByLabelText(/resolution note/i), "fixed");
    await user.click(screen.getByRole("button", { name: "Confirm resolution" }));
    expect(await screen.findByRole("button", { name: "Verify resolution" })).toBeVisible();
    expect(refresh).toHaveBeenCalled();

    const d = deferred<IssueWorkflow>();
    getWf.mockReturnValueOnce(d.promise);
    view.rerender(<IssueActionBar issueId="i1" nextAction="awaiting_verification" updatedAt="u2" />); // router.refresh landed
    await waitFor(() => expect(getWf).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Verify resolution" })).toBeVisible(); // no flicker
    expect(screen.getByRole("status")).toHaveTextContent("done"); // success message kept
    expect(hintOf()).toBeNull();

    await act(async () => d.resolve(wf())); // authoritative: nothing left to do for this viewer
    await waitFor(() => expect(screen.queryByRole("button", { name: "Verify resolution" })).toBeNull());
    expect(hintOf()).toHaveTextContent("Only an expert other than the resolver");
  });

  it("an adopted (mutation) result never produces the hint, even with an empty action list and a stale nextAction", async () => {
    getWf.mockResolvedValueOnce(wf("acknowledge"));
    exec.mockResolvedValue({ issue: {}, workflow: wf() });
    render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
    await user.click(screen.getByRole("button", { name: "Confirm acknowledge" }));
    await screen.findByRole("status");
    expect(hintOf()).toBeNull(); // nextAction prop still says "awaiting_acknowledgement" until the refresh lands
  });

  it("STATE_RACE: re-read once, no retry of the mutation, notice survives a refresh that changes updatedAt", async () => {
    getWf.mockResolvedValueOnce(wf("acknowledge")).mockResolvedValueOnce(wf());
    exec.mockRejectedValue(apiError("http", 409, "STATE_RACE"));
    const view = render(<IssueActionBar issueId="i1" nextAction="awaiting_acknowledgement" updatedAt="u1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
    await user.click(screen.getByRole("button", { name: "Confirm acknowledge" }));
    await waitFor(() => expect(getWf).toHaveBeenCalledTimes(2));
    expect(exec).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalled(); // STATE_RACE also refreshes the Issue

    getWf.mockResolvedValueOnce(wf());
    view.rerender(<IssueActionBar issueId="i1" nextAction="awaiting_responsible_party" updatedAt="u2" />);
    await waitFor(() => expect(getWf).toHaveBeenCalledTimes(3));
    const status = await screen.findByRole("status");
    expect(status).not.toHaveTextContent("RAW BACKEND TEXT");
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

describe("authority comes from workflow.actions alone", () => {
  it("the component reads no role, identity or session", () => {
    const source = readFileSync(path.join(__dirname, "issue-action-bar.tsx"), "utf8");
    expect(source).not.toMatch(/useAuth|useSession|auth-provider|currentUser|actorContext|\.role\b|session/i);
  });

  it("identical actions yield identical controls regardless of the surrounding Issue props", async () => {
    for (const nextAction of ["awaiting_acknowledgement", "work_in_progress", "verified", null] as const) {
      getWf.mockResolvedValueOnce(wf("remediation.resolve"));
      const view = render(<IssueActionBar issueId="i1" nextAction={nextAction} updatedAt="u1" />);
      expect(await screen.findByRole("button", { name: "Mark resolved" })).toBeVisible();
      expect(screen.getAllByRole("button")).toHaveLength(1);
      view.unmount();
    }
  });
});
