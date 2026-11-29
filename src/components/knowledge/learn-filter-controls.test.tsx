import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { LearnFilterControls } from "@/components/knowledge/learn-filter-controls";
import type { KnowledgeTaxonomyMetadata } from "@/lib/api/types/knowledge";
import type { LearnQueryState } from "@/lib/knowledge/discovery";

const mockPush = vi.fn();
let currentSearch = "";

vi.mock("next/navigation", () => ({
  usePathname: () => "/learn",
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

const metadata: KnowledgeTaxonomyMetadata = {
  categories: [
    { slug: "water_conservation", displayName: "Water Conservation" },
    { slug: "water_quality", displayName: "Water Quality" },
  ],
  topics: [
    { slug: "rainwater_harvesting", displayName: "Rainwater Harvesting" },
    { slug: "water_reuse", displayName: "Water Reuse" },
  ],
  regions: [
    { key: "bihar", displayName: "Bihar" },
    { key: "jharkhand", displayName: "Jharkhand" },
  ],
  query: {
    search: "q",
    category: "category",
    topic: "topic",
    region: "region",
    pagination: { page: "page", limit: "limit" },
    repeatedValues: "topic=slug&topic=slug&region=key&region=key",
  },
};

const state: LearnQueryState = {
  filters: {},
  page: 1,
  limit: 20,
};

function renderControls(overrides: Partial<LearnQueryState> = {}) {
  render(
    <LearnFilterControls
      metadata={metadata}
      state={{ ...state, ...overrides }}
      resultCount={12}
    >
      <div>Results</div>
    </LearnFilterControls>,
  );
}

describe("LearnFilterControls", () => {
  beforeEach(() => {
    currentSearch = "";
    mockPush.mockReset();
  });

  it("renders the search control and result count", () => {
    renderControls();

    expect(screen.getByRole("search")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search Learn articles" })).toBeInTheDocument();
    expect(screen.getByText("12 results")).toBeInTheDocument();
    expect(screen.getByText("Results")).toBeInTheDocument();
  });

  it("renders category, topic, and region facets from API metadata", () => {
    renderControls();

    expect(screen.getByRole("group", { name: "Category" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Topic / Tag" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Region" })).toBeInTheDocument();
    expect(screen.getByLabelText("Water Conservation")).toBeInTheDocument();
    expect(screen.getByLabelText("Rainwater Harvesting")).toBeInTheDocument();
    expect(screen.getByLabelText("Bihar")).toBeInTheDocument();
  });

  it("updates a single category in the URL and clears pagination", () => {
    currentSearch = "q=water&page=3&topic=water_reuse";
    renderControls();

    fireEvent.click(screen.getByLabelText("Water Conservation"));

    expect(mockPush).toHaveBeenCalledWith(
      "/learn?q=water&category=water_conservation&topic=water_reuse",
    );
  });

  it("adds and removes repeated Topic values without duplicating state", () => {
    currentSearch = "topic=water_reuse&page=2";
    renderControls({
      filters: { topic: ["water_reuse"] },
      page: 2,
    });

    fireEvent.click(screen.getByLabelText("Rainwater Harvesting"));
    expect(mockPush).toHaveBeenCalledWith(
      "/learn?topic=rainwater_harvesting&topic=water_reuse",
    );

    mockPush.mockReset();
    fireEvent.click(screen.getByLabelText("Water Reuse"));
    expect(mockPush).toHaveBeenCalledWith("/learn");
  });

  it("renders active chips and supports removing a filter", () => {
    currentSearch = "category=water_conservation&region=bihar&page=2";
    renderControls({
      filters: {
        category: "water_conservation",
        region: ["bihar"],
      },
      page: 2,
    });

    expect(screen.getByRole("button", { name: "Remove category filter Water Conservation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove region filter Bihar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove region filter Bihar" }));

    expect(mockPush).toHaveBeenCalledWith("/learn?category=water_conservation");
  });

  it("clears all filters and pagination", () => {
    currentSearch = "q=water&category=water_conservation&topic=water_reuse&region=bihar&page=4";
    renderControls({
      filters: {
        q: "water",
        category: "water_conservation",
        topic: ["water_reuse"],
        region: ["bihar"],
      },
      page: 4,
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    expect(mockPush).toHaveBeenCalledWith("/learn");
  });

  it("opens an accessible mobile filter dialog and closes with Escape", () => {
    renderControls();

    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("dialog", { name: "Filters" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Filters" })).not.toBeInTheDocument();
  });

  it("submits search into the URL without preserving an old page", () => {
    currentSearch = "category=water_conservation&page=3";
    renderControls();

    const input = screen.getByRole("searchbox", { name: "Search Learn articles" });
    fireEvent.change(input, { target: { value: "rainwater" } });
    fireEvent.submit(screen.getByRole("search"));

    expect(mockPush).toHaveBeenCalledWith(
      "/learn?q=rainwater&category=water_conservation",
    );
  });
});
