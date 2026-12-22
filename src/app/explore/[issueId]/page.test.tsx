import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import IssuePage from "@/app/explore/[issueId]/page";
import IssueNotFound from "@/app/explore/[issueId]/not-found";
import { ApiError } from "@/lib/api/client";
import { makeIssueDetail, reportedEntry } from "@/test-utils/issue-detail";

const mockGetIssue = vi.fn();
// Client island (own tests: issue-action-bar.test.tsx); inert here so IssueDetail stays a pure render.
vi.mock("@/components/issues/issue-action-bar", () => ({ IssueActionBar: () => null }));
vi.mock("@/lib/api/issues", () => ({ getIssue: (id: string) => mockGetIssue(id) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/issues/issue-map-loader", () => ({
  IssueMapLoader: ({ label }: { label: string }) => <div role="region" aria-label={label} />,
}));
vi.mock("@/components/layout/scroll-to-hash", () => ({ ScrollToHash: () => <span data-testid="scroll-to-hash" /> }));

// `suspendThread` models the async Server Component still streaming: the boundary must show its fallback.
let suspendThread = false;
vi.mock("@/components/comments/comment-thread", async () => {
  const { use } = await import("react");
  return {
    CommentThread: ({ refType, refId }: { refType: string; refId: string }) => {
      if (suspendThread) use(new Promise<never>(() => {}));
      return <div data-testid="thread">{`${refType}:${refId}`}</div>;
    },
  };
});
vi.mock("@/components/comments/discussion-actions", () => ({
  DiscussionComposer: ({ refType, refId }: { refType: string; refId: string }) => (
    <div data-testid="composer">{`${refType}:${refId}`}</div>
  ),
}));

const ISSUE = makeIssueDetail({ title: "Burst pipe", description: "Water everywhere", severity: "", category: "", status: "acknowledged", statusHistory: [], activity: [] });
const call = (id = "i1") => IssuePage({ params: Promise.resolve({ issueId: id }) });

describe("/explore/[issueId]", () => {
  beforeEach(() => {
    mockGetIssue.mockReset();
    suspendThread = false;
  });

  it("anonymous: renders the public issue detail with a way back", async () => {
    mockGetIssue.mockResolvedValue(ISSUE);
    render(await call());
    expect(mockGetIssue).toHaveBeenCalledWith("i1");
    expect(screen.getByRole("heading", { level: 1, name: "Burst pipe" })).toBeInTheDocument();
    expect(screen.getByText("Acknowledged")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /All issues/ })).toHaveAttribute("href", "/explore");
  });

  it("anonymous: the public route shows the API's progress and timeline from one getIssue call", async () => {
    mockGetIssue.mockResolvedValue(
      makeIssueDetail({
        status: "resolved",
        nextAction: "awaiting_verification",
        waitingSince: "2026-04-18T09:30:00.000Z",
        resolutionDisputed: true,
        activity: [reportedEntry()],
      }),
    );
    render(await call());
    expect(mockGetIssue).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "Progress" })).toHaveTextContent("Awaiting verification");
    expect(screen.getByRole("region", { name: "Progress" })).toHaveTextContent("Apr 18, 2026");
    expect(screen.getByText("Resolution disputed")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Timeline" })).toHaveTextContent("Issue reported");
    // still public: no sign-in gate was added by the timeline slice
    expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument();
  });

  it("mounts the ISSUE discussion: thread and composer", async () => {
    mockGetIssue.mockResolvedValue(ISSUE);
    render(await call());
    expect(screen.getByRole("heading", { level: 2, name: "Discussion" })).toBeInTheDocument();
    expect(screen.getByTestId("thread")).toHaveTextContent("ISSUE:i1");
    expect(screen.getByTestId("composer")).toHaveTextContent("ISSUE:i1");
  });

  it("Discussion sits in the main column after the activity trail, keeps its anchor, thread before composer (#330)", async () => {
    mockGetIssue.mockResolvedValue(ISSUE);
    const { container } = render(await call());
    const heading = screen.getByRole("heading", { level: 2, name: "Discussion" });
    expect(heading).toHaveAttribute("id", "discussion-heading");
    expect(heading.className).toContain("scroll-mt-20"); // anchor lands clear of the sticky h-14 navbar
    expect(screen.getByRole("region", { name: "Discussion" })).toHaveAttribute("aria-labelledby", "discussion-heading");
    const main = container.querySelector('[data-slot="issue-main"]')!;
    const rail = container.querySelector('[data-slot="issue-rail"]')!;
    expect(main.contains(heading)).toBe(true);
    expect(rail.contains(heading)).toBe(false);
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByRole("region", { name: "Timeline" }), heading)).toBe(true);
    expect(follows(screen.getByTestId("thread"), screen.getByTestId("composer"))).toBe(true);
    expect(document.getElementById("discussion-heading")).toBe(heading); // deep link target
    // the page streams, so a shared #fragment is re-applied once this content is laid out
    expect(main.contains(screen.getByTestId("scroll-to-hash"))).toBe(true);
  });

  it("Skip to discussion: next focusable after the back link and ahead of all Issue content; targets the existing heading, which can take focus (#334)", async () => {
    mockGetIssue.mockResolvedValue(ISSUE);
    const { container } = render(await call());
    const skip = screen.getByRole("link", { name: "Skip to discussion" });
    expect(skip).toHaveAttribute("href", "#discussion-heading");
    const target = document.getElementById("discussion-heading")!;
    expect(target).toBe(screen.getByRole("heading", { level: 2, name: "Discussion" }));
    expect(target).toHaveAttribute("tabindex", "-1"); // in-page navigation moves focus with the scroll
    expect(target.className).toContain("scroll-mt-20"); // and clears the sticky navbar
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(skip, screen.getByRole("heading", { level: 1 }))).toBe(true);
    expect(follows(skip, target)).toBe(true);
    expect(container.querySelectorAll("a[href='#discussion-heading']")).toHaveLength(1);
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("link", { name: /All issues/ })).toHaveFocus();
    await user.tab();
    expect(skip).toHaveFocus(); // nothing from the report (copy button, map markers, ...) is tabbed before it
  });

  it("wide shell for the detail (max-w-6xl); error states keep the narrow reading width", async () => {
    mockGetIssue.mockResolvedValue(ISSUE);
    const { container, unmount } = render(await call());
    expect(container.firstElementChild!.className).toContain("max-w-6xl");
    unmount();
    mockGetIssue.mockRejectedValue(new ApiError("down", "network"));
    const failed = render(await call());
    expect(failed.container.firstElementChild!.className).toContain("max-w-2xl");
  });

  it("Suspense: a streaming thread shows the loading fallback while the report and composer are already rendered", async () => {
    suspendThread = true;
    mockGetIssue.mockResolvedValue(ISSUE);
    render(await call());
    expect(screen.getByText("Loading comments...")).toBeInTheDocument();
    expect(screen.queryByTestId("thread")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Burst pipe" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Discussion" })).toBeInTheDocument();
    expect(screen.getByTestId("composer")).toBeInTheDocument();
  });

  it("404 -> notFound()", async () => {
    mockGetIssue.mockRejectedValue(new ApiError("nf", "http", 404, "NOT_FOUND"));
    await expect(call()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("malformed id (400 VALIDATION_FAILED) -> notFound()", async () => {
    mockGetIssue.mockRejectedValue(new ApiError("bad", "http", 400, "VALIDATION_FAILED"));
    await expect(call("nope")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("VALIDATION_FAILED with a non-400 status is a load error, not not-found", async () => {
    mockGetIssue.mockRejectedValue(new ApiError("odd", "http", 500, "VALIDATION_FAILED"));
    render(await call());
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("network failure: alert with retry to the same issue", async () => {
    mockGetIssue.mockRejectedValue(new ApiError("Failed to fetch", "network"));
    render(await call());
    expect(screen.getByRole("alert")).toHaveTextContent(/unreachable/i);
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/explore/i1");
  });

  it("server error: generic alert, not a 404", async () => {
    mockGetIssue.mockRejectedValue(new ApiError("boom", "http", 500));
    render(await call());
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load this issue/i);
  });

  it("not-found UI links back to Explore", () => {
    render(<IssueNotFound />);
    expect(screen.getByRole("heading", { name: "Issue not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Explore" })).toHaveAttribute("href", "/explore");
  });
});
