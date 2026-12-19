import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import IssueDetailLoading from "@/app/explore/[issueId]/loading";

describe("Issue detail loading state", () => {
  it("announces loading for the issue (not the list) and renders skeleton structure", () => {
    const { container } = render(<IssueDetailLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading issue...");
    expect(screen.queryByText(/Loading issues/)).not.toBeInTheDocument();
    expect(container.querySelectorAll('[class*="animate-pulse"], [data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it("mirrors the loaded composition (#330): wide shell, same grid, stepper + rail before main in DOM order", () => {
    const { container } = render(<IssueDetailLoading />);
    expect(container.firstElementChild!.className).toContain("max-w-6xl");
    const grid = container.querySelector('[class*="lg:grid-cols-[minmax(0,1fr)_22rem]"]');
    expect(grid).not.toBeNull();

    const header = container.querySelector('[data-skeleton="header"]')!;
    const stepper = container.querySelector('[data-skeleton="stepper"]')!;
    const rail = container.querySelector('[data-skeleton="rail"]')!;
    const main = container.querySelector('[data-skeleton="main"]')!;
    expect(header.contains(stepper)).toBe(true);
    expect(stepper.children).toHaveLength(5);
    expect(rail.className).toContain("lg:col-start-2");
    expect(main.className).toContain("lg:col-start-1");
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(header, rail)).toBe(true);
    expect(follows(rail, main)).toBe(true);
    expect(container.innerHTML).not.toMatch(/sticky|overflow-|max-h-/);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
