import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { LearnFilterControls } from "@/components/knowledge/learn-filter-controls";
import type { KnowledgeTaxonomyMetadata } from "@/lib/api/types/knowledge";
import type { LearnQueryState } from "@/lib/knowledge/discovery";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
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
  return render(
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
    expect(screen.getAllByLabelText("Water Conservation")).toHaveLength(1);
    expect(screen.getAllByLabelText("Rainwater Harvesting")).toHaveLength(1);
    expect(screen.getAllByLabelText("Bihar")).toHaveLength(1);
  });

  it("updates a single category in the URL, preserves other facets and limit, and resets page", () => {
    renderControls({
      filters: {
        q: "water",
        topic: ["water_reuse"],
        region: ["bihar"],
      },
      page: 3,
      limit: 40,
    });

    fireEvent.click(screen.getAllByLabelText("Water Conservation")[0]);

    expect(mockPush).toHaveBeenCalledWith(
      "/learn?q=water&category=water_conservation&topic=water_reuse&region=bihar&limit=40",
    );
  });

  it("updates Category, Topic, and Region immediately while hiding stale results during rapid navigation", async () => {
    const view = renderControls();

    fireEvent.click(screen.getAllByLabelText("Water Conservation")[0]);
    expect(screen.getAllByLabelText("Water Conservation")[0]).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating results…");

    fireEvent.click(screen.getAllByLabelText("Rainwater Harvesting")[0]);
    expect(screen.getAllByLabelText("Rainwater Harvesting")[0]).toBeChecked();

    fireEvent.click(screen.getAllByLabelText("Bihar")[0]);
    expect(screen.getAllByLabelText("Bihar")[0]).toBeChecked();

    expect(mockPush).toHaveBeenNthCalledWith(
      1,
      "/learn?category=water_conservation",
    );
    expect(mockPush).toHaveBeenNthCalledWith(
      2,
      "/learn?category=water_conservation&topic=rainwater_harvesting",
    );
    expect(mockPush).toHaveBeenNthCalledWith(
      3,
      "/learn?category=water_conservation&topic=rainwater_harvesting&region=bihar",
    );

    // An older server response must not roll the controls back while the
    // latest navigation is still resolving.
    view.rerender(
      <LearnFilterControls
        metadata={metadata}
        state={{
          filters: {
            category: "water_conservation",
            topic: ["rainwater_harvesting"],
          },
          page: 1,
          limit: 20,
        }}
        resultCount={12}
      >
        <div>Stale results</div>
      </LearnFilterControls>,
    );

    expect(screen.getAllByLabelText("Water Conservation")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Rainwater Harvesting")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Bihar")[0]).toBeChecked();
    expect(screen.queryByText("Stale results")).not.toBeInTheDocument();

    // Once the latest URL-backed state arrives, pending mode clears and the
    // authoritative result content becomes visible again.
    view.rerender(
      <LearnFilterControls
        metadata={metadata}
        state={{
          filters: {
            category: "water_conservation",
            topic: ["rainwater_harvesting"],
            region: ["bihar"],
          },
          page: 1,
          limit: 20,
        }}
        resultCount={3}
      >
        <div>Fresh results</div>
      </LearnFilterControls>,
    );

    await waitFor(() => {
      expect(screen.getByText("Fresh results")).toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
    expect(screen.getAllByLabelText("Water Conservation")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Rainwater Harvesting")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Bihar")[0]).toBeChecked();
    expect(screen.getByText("3 results")).toBeInTheDocument();
  });

  it("clears the optimistic selection when browser history changes", () => {
    const view = renderControls();

    fireEvent.click(screen.getAllByLabelText("Water Conservation")[0]);
    expect(screen.getAllByLabelText("Water Conservation")[0]).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating results…");

    window.dispatchEvent(new PopStateEvent("popstate"));

    view.rerender(
      <LearnFilterControls
        metadata={metadata}
        state={state}
        resultCount={12}
      >
        <div>Previous URL results</div>
      </LearnFilterControls>,
    );

    expect(screen.getAllByLabelText("Water Conservation")[0]).not.toBeChecked();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("Previous URL results")).toBeInTheDocument();
  });

  it("adds and removes repeated Topic values without duplicating state", () => {
    renderControls({
      filters: { topic: ["water_reuse"] },
      page: 2,
    });

    fireEvent.click(screen.getAllByLabelText("Rainwater Harvesting")[0]);
    expect(mockPush).toHaveBeenCalledWith(
      "/learn?topic=rainwater_harvesting&topic=water_reuse",
    );

    mockPush.mockReset();
    fireEvent.click(screen.getAllByLabelText("Water Reuse")[0]);
    expect(mockPush).toHaveBeenCalledWith(
      "/learn?topic=rainwater_harvesting",
    );
  });

  it("keeps all facets active together and removing one Topic preserves the rest", () => {
    renderControls({
      filters: {
        q: "rain",
        category: "water_conservation",
        topic: ["rainwater_harvesting", "water_reuse"],
        region: ["bihar"],
      },
      page: 1,
      limit: 40,
    });

    expect(screen.getByRole("searchbox", { name: "Search Learn articles" })).toHaveValue("rain");
    expect(screen.getAllByLabelText("Water Conservation")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Rainwater Harvesting")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Water Reuse")[0]).toBeChecked();
    expect(screen.getAllByLabelText("Bihar")[0]).toBeChecked();

    fireEvent.click(
      screen.getByRole("button", { name: "Remove topic filter Rainwater Harvesting" }),
    );

    expect(mockPush).toHaveBeenCalledWith(
      "/learn?q=rain&category=water_conservation&topic=water_reuse&region=bihar&limit=40",
    );
  });

  it("renders active chips and supports removing a region filter", () => {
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

  it("uses a focus-managed mobile dialog, supports Escape, and restores trigger focus", async () => {
    renderControls();

    const trigger = screen.getByRole("button", { name: "Filters" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = (await screen.findByRole("dialog", { name: "Filters" })) as HTMLElement;
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeInTheDocument();

    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Filters" })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });
  });

  it("submits search into the URL without preserving an old page", () => {
    renderControls({
      filters: { category: "water_conservation" },
      page: 3,
    });

    const input = screen.getByRole("searchbox", { name: "Search Learn articles" });
    fireEvent.change(input, { target: { value: "rainwater" } });
    fireEvent.submit(screen.getByRole("search"));

    expect(mockPush).toHaveBeenCalledWith(
      "/learn?q=rainwater&category=water_conservation",
    );
  });

  it("synchronizes the visible search value when URL-backed props change", () => {
    const view = renderControls({ filters: { q: "first" } });
    expect(screen.getByRole("searchbox", { name: "Search Learn articles" })).toHaveValue("first");

    view.rerender(
      <LearnFilterControls
        metadata={metadata}
        state={{
          filters: { q: "second", category: "water_quality" },
          page: 1,
          limit: 20,
        }}
        resultCount={3}
      >
        <div>Results</div>
      </LearnFilterControls>,
    );

    expect(screen.getByRole("searchbox", { name: "Search Learn articles" })).toHaveValue("second");
    expect(screen.getAllByLabelText("Water Quality")[0]).toBeChecked();
  });
});
