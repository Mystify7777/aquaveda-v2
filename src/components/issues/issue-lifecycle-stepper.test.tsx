import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { IssueClosedBanner } from "@/components/issues/issue-closed-banner";
import { IssueLifecycleStepper } from "@/components/issues/issue-lifecycle-stepper";
import type { IssueStatus } from "@/lib/api/types/issue";

const STATUSES: IssueStatus[] = ["open", "acknowledged", "in_progress", "resolved", "verified"];
const LABELS = ["Open", "Acknowledged", "In progress", "Resolved", "Verified"];

describe("IssueLifecycleStepper", () => {
  it.each(STATUSES.map((s, i) => [s, i] as const))("%s: five items, exactly one aria-current=step at its position", (status, index) => {
    render(<IssueLifecycleStepper status={status} />);
    const list = screen.getByRole("list", { name: "Issue lifecycle" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    const current = items.filter((li) => li.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]).toBe(items[index]);
    expect(list.querySelectorAll("[aria-current]")).toHaveLength(1);
  });

  it("conveys completed / current / upcoming in text for every step", () => {
    render(<IssueLifecycleStepper status="in_progress" />);
    const items = within(screen.getByRole("list", { name: "Issue lifecycle" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Open, step 1 of 5, completed");
    expect(items[1]).toHaveTextContent("Acknowledged, step 2 of 5, completed");
    expect(items[2]).toHaveTextContent("In progress, step 3 of 5, current step");
    expect(items[3]).toHaveTextContent("Resolved, step 4 of 5, upcoming");
    expect(items[4]).toHaveTextContent("Verified, step 5 of 5, upcoming");
  });

  it("terminal status: all earlier steps completed, none upcoming", () => {
    render(<IssueLifecycleStepper status="verified" />);
    const items = within(screen.getByRole("list", { name: "Issue lifecycle" })).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-state"))).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
      "current",
    ]);
  });

  it("compact (below sm): only the current label is visible, all five stay in the list, 'Step n of 5' shown", () => {
    const { container } = render(<IssueLifecycleStepper status="resolved" />);
    const items = within(screen.getByRole("list", { name: "Issue lifecycle" })).getAllByRole("listitem");
    const labelWrapper = (li: HTMLElement) => within(li).getByText(LABELS[items.indexOf(li)]).parentElement!;
    items.forEach((li, i) => {
      const hiddenOnMobile = labelWrapper(li).className.includes("max-sm:sr-only");
      expect(hiddenOnMobile).toBe(i !== 3);
    });
    expect(container.textContent).toContain("Step 4 of 5");
    expect(container.querySelector("[class*='overflow-x']")).toBeNull(); // no horizontal scroller
  });

  it("is a position indicator only: no controls, links or headings", () => {
    render(<IssueLifecycleStepper status="acknowledged" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("annotation: shown only when verificationFailed is set", () => {
    const { rerender } = render(<IssueLifecycleStepper status="in_progress" />);
    expect(screen.queryByText(/Verification failed/)).not.toBeInTheDocument();
    rerender(<IssueLifecycleStepper status="in_progress" verificationFailed />);
    expect(screen.getByText("Verification failed — work continues.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /Verification failed/ })).not.toBeInTheDocument(); // not a list entry
  });

  it("renders nothing for an unrecognized status", () => {
    const { container } = render(<IssueLifecycleStepper status={"archived" as IssueStatus} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("IssueClosedBanner", () => {
  const base = { actorProfile: null, timestamp: "2026-03-06T10:00:00.000Z" };

  it.each([
    ["invalid", "Invalid report"],
    ["duplicate", "Duplicate report"],
    ["withdrawn", "Withdrawn report"],
  ] as const)("%s: closed notice with default text", (type, title) => {
    render(<IssueClosedBanner disposition={{ ...base, type }} />);
    const region = screen.getByRole("region", { name: "Issue disposition" });
    expect(within(region).getByText("Closed")).toBeInTheDocument();
    expect(within(region).getByRole("heading", { name: title })).toBeInTheDocument();
    expect(within(region).getByText(/closed from further remediation/)).toBeInTheDocument();
  });

  it("shows the server note and links the canonical issue", () => {
    render(<IssueClosedBanner disposition={{ ...base, type: "duplicate", note: "Same pipe", canonicalIssueId: "c9" }} />);
    expect(screen.getByText("Same pipe")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "c9" })).toHaveAttribute("href", "/explore/c9");
  });
});
