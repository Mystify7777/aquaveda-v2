import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { IssueDetail } from "@/components/issues/issue-detail";
import { IssueTimeline } from "@/components/issues/issue-timeline";
import type { IssueActivityEntry } from "@/lib/api/types/issue";
import { formatDate } from "@/lib/format-date";
import { describeActivity } from "@/lib/issues/progress";
import { makeIssueDetail, reportedEntry } from "@/test-utils/issue-detail";

vi.mock("@/components/issues/issue-action-bar", () => ({ IssueActionBar: () => null }));
vi.mock("@/components/issues/issue-map-loader", () => ({
  IssueMapLoader: ({ label }: { label: string }) => <div role="region" aria-label={label} />,
}));
vi.mock("@/components/issues/issue-recommendations", () => ({ IssueRecommendations: () => null }));

const EXPERT = { _id: "u2", name: "Ed", role: "EXPERT" as const };

/** n entries in server order: a report, alternating responsibility events, and a distinctive final transition. */
function trail(n: number): IssueActivityEntry[] {
  if (n === 0) return [];
  const out: IssueActivityEntry[] = [reportedEntry()];
  for (let i = 1; i < n - 1; i++) {
    out.push({
      id: `r:${i}`,
      type: i % 2 ? "responsibility_offered" : "responsibility_released",
      timestamp: `2026-03-${String(5 + i).padStart(2, "0")}T10:00:00.000Z`,
      actor: null,
      note: null,
    });
  }
  if (n > 1) {
    out.push({
      id: "h:last",
      type: "status_changed",
      timestamp: `2026-03-${String(5 + n).padStart(2, "0")}T12:00:00.000Z`,
      actor: EXPERT,
      note: null,
      fromStatus: "resolved",
      toStatus: "verified",
    });
  }
  return out;
}

const section = () => screen.getByRole("region", { name: "Timeline" });
const details = (c: HTMLElement) => c.querySelector<HTMLDetailsElement>("details");
const itemTitles = (c: HTMLElement) =>
  [...c.querySelectorAll("li")].map((li) => li.querySelector("p:nth-of-type(2)")!.textContent);
const expectedTitles = (a: IssueActivityEntry[]) => a.map((e) => describeActivity(e).title);

describe("IssueTimeline collapse (#332)", () => {
  it.each([0, 1, 8])("%i events: expanded and static (no disclosure)", (n) => {
    const a = trail(n);
    const { container } = render(<IssueTimeline activity={a} />);
    expect(details(container)).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(itemTitles(container)).toEqual(expectedTitles(a));
    expect(screen.getByRole("heading", { level: 2, name: "Timeline" })).toBeInTheDocument();
  });

  it("0 events keeps the existing empty copy", () => {
    render(<IssueTimeline activity={[]} />);
    expect(within(section()).getByText("No activity recorded.")).toBeInTheDocument();
    expect(within(section()).queryByRole("list")).toBeNull();
  });

  it.each([9, 12, 40])("%i events: collapsed by default, complete list still in the document", (n) => {
    const a = trail(n);
    const { container } = render(<IssueTimeline activity={a} />);
    const d = details(container)!;
    expect(d).not.toBeNull();
    expect(d.open).toBe(false);
    expect(container.querySelectorAll("li")).toHaveLength(n); // nothing truncated, merged or dropped
    expect(itemTitles(container)).toEqual(expectedTitles(a));
  });

  it("summary names the latest event (title + date) and the total count", () => {
    const a = trail(12);
    const { container } = render(<IssueTimeline activity={a} />);
    const summary = container.querySelector("summary")!;
    const last = a[a.length - 1];
    expect(summary).toHaveTextContent(`Latest: ${describeActivity(last).title}`);
    expect(summary).toHaveTextContent(formatDate(last.timestamp));
    expect(summary).toHaveTextContent("12 events");
    expect(summary.querySelector("time")).toHaveAttribute("datetime", last.timestamp);
    // the latest title is distinct from the first, so this cannot pass by accident
    expect(describeActivity(last).title).not.toBe(describeActivity(a[0]).title);
  });

  it("'latest' is the LAST entry in server order, not the newest timestamp (never re-sorted)", () => {
    const a = trail(9);
    a[a.length - 1] = { ...a[a.length - 1], timestamp: "2026-01-01T00:00:00.000Z" }; // older than everything before it
    const { container } = render(<IssueTimeline activity={a} />);
    expect(container.querySelector("summary")).toHaveTextContent(formatDate("2026-01-01T00:00:00.000Z"));
    expect(itemTitles(container)).toEqual(expectedTitles(a));
  });

  it("expanding reveals the same complete trail in the same server order", async () => {
    const a = trail(10).reverse(); // arbitrary, non-chronological order supplied by the server
    const { container } = render(<IssueTimeline activity={a} />);
    const before = itemTitles(container);
    expect(before).toEqual(expectedTitles(a));

    await userEvent.setup().click(container.querySelector("summary")!);
    expect(details(container)!.open).toBe(true);
    expect(itemTitles(container)).toEqual(before);
    expect(container.querySelectorAll("li")).toHaveLength(10);
  });

  it("is a native disclosure: summary is the first child, no custom roles, no aria-expanded, no buttons", () => {
    const { container } = render(<IssueTimeline activity={trail(9)} />);
    const d = details(container)!;
    const summary = d.querySelector("summary")!;
    expect(d.firstElementChild).toBe(summary);
    for (const attr of ["role", "tabindex", "aria-expanded", "aria-controls", "onclick"]) {
      expect(summary.hasAttribute(attr)).toBe(false);
      expect(d.hasAttribute(attr)).toBe(false);
    }
    expect(container.querySelector("button")).toBeNull();
  });

  it("no JavaScript disclosure: the component is a Server Component with no state, effects or handlers", () => {
    const src = readFileSync(path.join(__dirname, "issue-timeline.tsx"), "utf8");
    expect(src).not.toMatch(/"use client"|useState|useEffect|useReducer|onClick|onToggle/);
  });

  it("keeps plain-text notes inert inside a collapsed trail", () => {
    const a = trail(10);
    a[4] = { ...a[4], note: '<img src=x onerror=alert(1)><script>boom()</script> **not bold**' };
    const { container } = render(<IssueTimeline activity={a} />);
    expect(container.querySelector("img, script, strong, a")).toBeNull();
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)><script>boom()</script> **not bold**");
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1); // a note cannot add outline
  });

  it("keeps kind labels and actor text for every collapsed entry", () => {
    const a = trail(10);
    const { container } = render(<IssueTimeline activity={a} />);
    const labels = [...container.querySelectorAll("li")].map((li) => li.querySelector("p")!.textContent);
    expect(labels.every((l) => l === "Status" || l === "Responsibility")).toBe(true);
    expect(container.querySelectorAll("li")[9]).toHaveTextContent("by Ed (Expert)");
  });

  it("IssueDetail: a long trail stays in the main column, collapsed, with Discussion still after it", () => {
    const { container } = render(
      <IssueDetail issue={makeIssueDetail({ activity: trail(9) })}>
        <h2 id="discussion-heading">Discussion</h2>
      </IssueDetail>,
    );
    const main = container.querySelector('[data-slot="issue-main"]')!;
    const d = main.querySelector<HTMLDetailsElement>("details")!;
    expect(d).not.toBeNull();
    expect(d.open).toBe(false);
    const heading = screen.getByRole("heading", { level: 2, name: "Discussion" });
    expect(Boolean(d.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });
});
