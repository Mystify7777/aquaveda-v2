import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { IssueDetail } from "@/components/issues/issue-detail";
import { IssueDetailsList } from "@/components/issues/issue-details-list";
import { IssueHeader } from "@/components/issues/issue-header";
import { IssueLocation } from "@/components/issues/issue-location-section";
import { IssueReportBody } from "@/components/issues/issue-report-body";
import { makeIssueDetail } from "@/test-utils/issue-detail";

vi.mock("@/components/issues/issue-map-loader", () => ({
  IssueMapLoader: ({ label }: { label: string }) => <div role="region" aria-label={label} />,
}));
vi.mock("@/components/issues/issue-recommendations", () => ({
  IssueRecommendations: () => <div data-testid="issue-recommendations" />,
}));
vi.mock("@/components/issues/issue-action-bar", () => ({
  IssueActionBar: () => <div data-testid="issue-action-bar" />,
}));

/** True iff `a` precedes `b` in document order. */
function before(a: Element, b: Element) {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe("IssueDetail composition order (#328)", () => {
  it("state and actions follow the header; report metadata, related content and the timeline follow", () => {
    render(<IssueDetail issue={makeIssueDetail({ nextAction: "work_in_progress", status: "in_progress" })} />);
    const h1 = screen.getByRole("heading", { level: 1 });
    const progress = screen.getByRole("region", { name: "Progress" });
    const actions = screen.getByTestId("issue-action-bar");
    const description = screen.getByText(/Line one/);
    const location = screen.getByText("Location");
    const category = screen.getByText("Category");
    const recommendations = screen.getByTestId("issue-recommendations");
    const timeline = screen.getByRole("region", { name: "Timeline" });

    const order = [h1, progress, actions, description, location, category, recommendations, timeline];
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
  it("IssueHeader: title, status badge, reporter, date", () => {
    render(<IssueHeader issue={makeIssueDetail({ status: "resolved" })} />);
    expect(screen.getByRole("heading", { level: 1, name: "Burst pipe" })).toBeInTheDocument();
    expect(screen.getByText("Resolved")).toBeInTheDocument();
    expect(screen.getByText(/Reported by Asha/)).toBeInTheDocument();
  });

  it("IssueReportBody: description only when there is no disposition; notice + canonical link when there is", () => {
    const { rerender } = render(<IssueReportBody issue={makeIssueDetail()} />);
    expect(screen.getByText(/Line one/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Issue disposition" })).not.toBeInTheDocument();

    rerender(
      <IssueReportBody
        issue={makeIssueDetail({
          disposition: { type: "duplicate", actorProfile: null, timestamp: "2026-03-06T10:00:00.000Z", canonicalIssueId: "c9" },
        })}
      />,
    );
    expect(screen.getByRole("heading", { name: "Duplicate report" })).toBeInTheDocument();
    expect(screen.getByText(/closed from further remediation/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "c9" })).toHaveAttribute("href", "/explore/c9");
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
