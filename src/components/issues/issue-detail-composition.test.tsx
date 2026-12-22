import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { IssueDetail } from "@/components/issues/issue-detail";
import { IssueDetailsList } from "@/components/issues/issue-details-list";
import { IssueHeader } from "@/components/issues/issue-header";
import { IssueLocation } from "@/components/issues/issue-location-section";
import { IssueReportBody } from "@/components/issues/issue-report-body";
import { T0, makeIssueDetail, reportedEntry } from "@/test-utils/issue-detail";

vi.mock("@/components/issues/issue-map-loader", () => ({
  IssueMapLoader: ({ label, heightClassName }: { label: string; heightClassName?: string }) => (
    <div role="region" aria-label={label} data-height-class={heightClassName} />
  ),
}));
vi.mock("@/components/issues/issue-recommendations", () => ({
  IssueRecommendations: () => <div data-testid="issue-recommendations" />,
}));
vi.mock("@/components/issues/issue-action-bar", () => ({
  IssueActionBar: ({ nextAction, updatedAt }: { nextAction?: string | null; updatedAt?: string }) => (
    <div data-testid="issue-action-bar" data-next-action={nextAction ?? ""} data-updated-at={updatedAt ?? ""} />
  ),
}));

/** True iff `a` precedes `b` in document order. */
function before(a: Element, b: Element) {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe("IssueDetail composition order (#328)", () => {
  it("lifecycle position, state and actions follow the header; report metadata, related content and the timeline follow", () => {
    render(<IssueDetail issue={makeIssueDetail({ nextAction: "work_in_progress", status: "in_progress" })} />);
    const h1 = screen.getByRole("heading", { level: 1 });
    const stepper = screen.getByRole("list", { name: "Issue lifecycle" });
    const progress = screen.getByRole("region", { name: "Progress" });
    const actions = screen.getByTestId("issue-action-bar");
    const description = screen.getByText(/Line one/);
    const location = screen.getByText("Location");
    const category = screen.getByText("Category");
    const recommendations = screen.getByTestId("issue-recommendations");
    const timeline = screen.getByRole("region", { name: "Timeline" });

    const order = [h1, stepper, progress, actions, description, location, category, recommendations, timeline];
    for (let i = 0; i < order.length - 1; i++) {
      expect(before(order[i], order[i + 1]), `element ${i} should precede element ${i + 1}`).toBe(true);
    }
  });

  it("does not duplicate facts: one h1, one Progress, one Timeline, one Issue ID", () => {
    render(<IssueDetail issue={makeIssueDetail()} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "Progress" })).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "Timeline" })).toHaveLength(1);
    expect(screen.getAllByText("Issue ID", { exact: false })).toHaveLength(1);
  });
});

describe("extracted sections", () => {
  it("IssueHeader: title, reporter, date; status lives in the stepper, not here", () => {
    render(<IssueHeader issue={makeIssueDetail({ status: "resolved" })} />);
    expect(screen.getByRole("heading", { level: 1, name: "Burst pipe" })).toBeInTheDocument();
    expect(screen.getByText(/Reported by Asha/)).toBeInTheDocument();
    expect(screen.queryByText("Resolved")).not.toBeInTheDocument();
  });

  it("IssueReportBody: the description only; disposition is not part of the report", () => {
    render(
      <IssueReportBody
        issue={makeIssueDetail({
          disposition: { type: "duplicate", actorProfile: null, timestamp: T0, canonicalIssueId: "c9" },
        })}
      />,
    );
    expect(screen.getByText(/Line one/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Issue disposition" })).not.toBeInTheDocument();
  });

  it("IssueLocation: map region is always mounted; the location block is omitted when unusable", () => {
    render(
      <IssueLocation issue={makeIssueDetail({ location: { type: "Point", coordinates: [999, 0] } })} />,
    );
    expect(screen.queryByText("Location")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Map showing this issue's location" })).toBeInTheDocument();
  });

  it("IssueDetailsList: omits unclassified fields, always shows the ID", () => {
    render(<IssueDetailsList issue={makeIssueDetail({ category: "", severity: "" })} />);
    expect(screen.queryByText("Category")).not.toBeInTheDocument();
    expect(screen.queryByText("Severity")).not.toBeInTheDocument();
    expect(screen.getByText("Issue ID", { exact: false })).toBeInTheDocument();
  });
});

describe("IssueDetail lifecycle slot (#329)", () => {
  it("non-disposed: stepper in the slot, no closed banner; annotation only for the real failed-verification event", () => {
    const failed = makeIssueDetail({
      status: "in_progress",
      activity: [
        reportedEntry(),
        { id: "h:1", type: "status_changed", timestamp: T0, actor: null, note: null, fromStatus: "resolved", toStatus: "in_progress" },
      ],
    });
    const { unmount } = render(<IssueDetail issue={failed} />);
    expect(screen.getByRole("list", { name: "Issue lifecycle" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Issue disposition" })).not.toBeInTheDocument();
    expect(screen.getByText("Verification failed — work continues.")).toBeInTheDocument();
    // the annotation is not a second activity entry
    expect(within(screen.getByRole("region", { name: "Timeline" })).queryByText(/Verification failed/)).not.toBeInTheDocument();
    unmount();

    render(<IssueDetail issue={makeIssueDetail({ status: "in_progress" })} />);
    expect(screen.queryByText(/Verification failed/)).not.toBeInTheDocument();
  });

  it.each(["invalid", "duplicate", "withdrawn"] as const)(
    "disposed (%s): closed banner replaces the stepper in the same slot (after the header, before Progress)",
    (type) => {
      render(
        <IssueDetail
          issue={makeIssueDetail({
            status: "open",
            nextAction: null,
            disposition: { type, actorProfile: null, timestamp: T0 },
          })}
        />,
      );
      expect(screen.queryByRole("list", { name: "Issue lifecycle" })).not.toBeInTheDocument();
      const banner = screen.getByRole("region", { name: "Issue disposition" });
      expect(before(screen.getByRole("heading", { level: 1 }), banner)).toBe(true);
      expect(before(banner, screen.getByRole("region", { name: "Progress" }))).toBe(true);
      expect(before(banner, screen.getByText(/Line one/))).toBe(true);
    },
  );
});

describe("IssueDetail responsive composition (#330)", () => {
  const renderWithDiscussion = (over = {}) =>
    render(
      <IssueDetail issue={makeIssueDetail({ nextAction: "work_in_progress", status: "in_progress", ...over })}>
        <section aria-labelledby="discussion-heading">
          <h2 id="discussion-heading">Discussion</h2>
        </section>
      </IssueDetail>,
    );

  it("DOM order is the reading/focus order: header → stepper → state → actions → report → trail → discussion", () => {
    renderWithDiscussion();
    const order = [
      screen.getByRole("heading", { level: 1 }),
      screen.getByRole("list", { name: "Issue lifecycle" }),
      screen.getByRole("region", { name: "Progress" }),
      screen.getByTestId("issue-action-bar"),
      screen.getByText(/Line one/),
      screen.getByRole("region", { name: "Timeline" }),
      screen.getByRole("heading", { level: 2, name: "Discussion" }),
    ];
    for (let i = 0; i < order.length - 1; i++) {
      expect(before(order[i], order[i + 1]), `element ${i} should precede element ${i + 1}`).toBe(true);
    }
  });

  it("two-column grid at lg: header/stepper span both columns, a 22rem static rail holds state + actions, main holds the rest", () => {
    const { container } = renderWithDiscussion();
    const article = container.querySelector("article")!;
    expect(article.className).toContain("lg:grid-cols-[minmax(0,1fr)_22rem]");

    const rail = container.querySelector('[data-slot="issue-rail"]')!;
    const main = container.querySelector('[data-slot="issue-main"]')!;
    expect(rail.className).toContain("lg:col-start-2");
    expect(main.className).toContain("lg:col-start-1");
    expect(rail.contains(screen.getByRole("region", { name: "Progress" }))).toBe(true);
    expect(rail.contains(screen.getByTestId("issue-action-bar"))).toBe(true);
    expect(main.contains(screen.getByRole("region", { name: "Timeline" }))).toBe(true);
    expect(main.contains(screen.getByRole("heading", { level: 2, name: "Discussion" }))).toBe(true);
    expect(rail.contains(screen.getByText(/Line one/))).toBe(false);
    // rail precedes main in the DOM: grid placement does not reorder keyboard/reading order
    expect(before(rail, main)).toBe(true);
    // header + stepper share one full-width block ahead of both columns
    const top = screen.getByRole("heading", { level: 1 }).closest("div")!;
    expect(top.className).toContain("lg:col-span-2");
    expect(top.contains(screen.getByRole("list", { name: "Issue lifecycle" }))).toBe(true);
  });

  it("single set of component instances: no mobile/desktop twin trees", () => {
    renderWithDiscussion();
    expect(screen.getAllByTestId("issue-action-bar")).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "Progress" })).toHaveLength(1);
    expect(screen.getAllByRole("list", { name: "Issue lifecycle" })).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "Timeline" })).toHaveLength(1);
  });

  it("static rail: nothing from the action bar up to the article can clip, scroll, pin or cap height", () => {
    const { container } = renderWithDiscussion();
    const forbidden = /(^|[\s:])(sticky|fixed|absolute|overflow-\S+|max-h-\S+|h-screen|h-dvh)(\s|$)/;
    let node: HTMLElement | null = screen.getByTestId("issue-action-bar");
    while (node && node !== container.parentElement) {
      expect(node.className, `${node.tagName}.${node.className}`).not.toMatch(forbidden);
      node = node.parentElement;
    }
    expect(container.innerHTML).not.toMatch(/sticky/);
  });

  it("renders without children (the page owns Discussion)", () => {
    render(<IssueDetail issue={makeIssueDetail()} />);
    expect(screen.queryByRole("heading", { level: 2, name: "Discussion" })).not.toBeInTheDocument();
  });
});

describe("IssueDetail → IssueActionBar props (#331)", () => {
  it("passes the Issue's public nextAction and updatedAt, nothing viewer-specific", () => {
    render(<IssueDetail issue={makeIssueDetail({ nextAction: "awaiting_verification", status: "resolved", updatedAt: "2026-03-09T10:00:00.000Z" })} />);
    const bar = screen.getByTestId("issue-action-bar");
    expect(bar).toHaveAttribute("data-next-action", "awaiting_verification");
    expect(bar).toHaveAttribute("data-updated-at", "2026-03-09T10:00:00.000Z");
  });
});

describe("IssueLocation map size (#334)", () => {
  it("compact below sm (h-48), larger from sm up (h-64); the map region is still labeled and mounted", () => {
    render(<IssueLocation issue={makeIssueDetail()} />);
    const map = screen.getByRole("region", { name: "Map showing this issue's location" });
    expect(map).toHaveAttribute("data-height-class", "h-48 sm:h-64");
  });

  it("same sizing without usable coordinates (map region always mounted)", () => {
    render(<IssueLocation issue={makeIssueDetail({ location: { type: "Point", coordinates: [999, 0] } })} />);
    expect(screen.getByRole("region", { name: "Map showing this issue's location" })).toHaveAttribute(
      "data-height-class",
      "h-48 sm:h-64",
    );
  });
});
