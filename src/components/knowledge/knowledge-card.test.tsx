import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { KnowledgeCard } from "@/components/knowledge/knowledge-card";
import type {
  KnowledgeArticle,
  KnowledgeTaxonomyMetadata,
} from "@/lib/api/types/knowledge";

const taxonomy: KnowledgeTaxonomyMetadata = {
  categories: [
    { slug: "water_conservation", displayName: "Water Conservation" },
    { slug: "water_quality", displayName: "Water Quality" },
  ],
  topics: [
    { slug: "water_reuse", displayName: "Water Reuse" },
    { slug: "efficient_irrigation", displayName: "Efficient Irrigation" },
    { slug: "rainwater_harvesting", displayName: "Rainwater Harvesting" },
    { slug: "groundwater", displayName: "Groundwater" },
  ],
  regions: [{ key: "bihar", displayName: "Bihar" }],
  query: {
    search: "q",
    category: "category",
    topic: "topic",
    region: "region",
    pagination: { page: "page", limit: "limit" },
    repeatedValues: "topic=slug&topic=slug&region=key&region=key",
  },
};

function article(overrides: Partial<KnowledgeArticle> = {}): KnowledgeArticle {
  return {
    _id: "k1",
    title: "Water article",
    body: "Useful water article body.",
    region: "bihar",
    status: "approved",
    author: { _id: "u1", name: "Asha", role: "USER" },
    reviewHistory: [],
    createdAt: "2026-03-05T10:00:00.000Z",
    updatedAt: "2026-03-05T10:00:00.000Z",
    category: { slug: "water_conservation", displayName: "Water Conservation" },
    topics: [{ slug: "water_reuse", displayName: "Water Reuse" }],
    ...overrides,
  };
}

const baseState = {
  filters: {
    q: "reuse",
    category: "water_conservation",
    topic: ["efficient_irrigation"],
    region: ["bihar"],
  },
  page: 3,
  limit: 10,
};

describe("KnowledgeCard taxonomy navigation", () => {
  it("adds a Topic without discarding existing Topics or other URL state", () => {
    render(<KnowledgeCard article={article()} learnState={baseState} taxonomy={taxonomy} />);

    expect(screen.getByRole("link", { name: "Water Reuse" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_conservation&topic=efficient_irrigation&topic=water_reuse&region=bihar&limit=10",
    );
  });

  it("deduplicates a Topic that is already selected", () => {
    render(
      <KnowledgeCard
        article={article()}
        learnState={{ ...baseState, filters: { ...baseState.filters, topic: ["water_reuse"] } }}
        taxonomy={taxonomy}
      />,
    );

    expect(screen.getByRole("link", { name: "Water Reuse" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_conservation&topic=water_reuse&region=bihar&limit=10",
    );
  });

  it("replaces only Category while preserving selected Topics and other URL state", () => {
    render(
      <KnowledgeCard
        article={article({ category: { slug: "water_quality", displayName: "Water Quality" } })}
        learnState={baseState}
        taxonomy={taxonomy}
      />,
    );

    expect(screen.getByRole("link", { name: "Water Quality" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_quality&topic=efficient_irrigation&region=bihar&limit=10",
    );
  });

  it("renders retired taxonomy terms as plain labels", () => {
    render(
      <KnowledgeCard
        article={article({
          category: { slug: "retired_category", displayName: "Retired Category" },
          topics: [{ slug: "retired_topic", displayName: "Retired Topic" }],
        })}
        learnState={baseState}
        taxonomy={taxonomy}
      />,
    );

    expect(screen.getByText("Retired Category").tagName).toBe("SPAN");
    expect(screen.getByText("Retired Topic").tagName).toBe("SPAN");
    expect(screen.queryByRole("link", { name: "Retired Category" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Retired Topic" })).not.toBeInTheDocument();
  });

  it("shows at most two Topic links and reports the remaining count", () => {
    render(
      <KnowledgeCard
        article={article({
          topics: [
            { slug: "water_reuse", displayName: "Water Reuse" },
            { slug: "efficient_irrigation", displayName: "Efficient Irrigation" },
            { slug: "rainwater_harvesting", displayName: "Rainwater Harvesting" },
            { slug: "groundwater", displayName: "Groundwater" },
          ],
        })}
        learnState={baseState}
        taxonomy={taxonomy}
      />,
    );

    expect(screen.getByRole("link", { name: "Water Reuse" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Efficient Irrigation" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Rainwater Harvesting" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Groundwater" })).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toHaveAttribute("aria-label", "2 more topics");
  });

  it("renders validly when taxonomy is missing or empty", () => {
    render(
      <KnowledgeCard
        article={article({ category: undefined, topics: [] })}
        learnState={baseState}
        taxonomy={{ ...taxonomy, categories: [], topics: [] }}
      />,
    );

    expect(screen.getByRole("link", { name: "Water article" })).toHaveAttribute("href", "/learn/k1");
    expect(screen.queryByLabelText("Article taxonomy")).not.toBeInTheDocument();
  });
});


describe("KnowledgeCard consistent dimensions", () => {
  it("keeps title, description, taxonomy and metadata in fixed layout slots", () => {
    const { container } = render(
      <div className="grid auto-rows-fr gap-4 sm:grid-cols-2">
        <div className="h-full">
          <KnowledgeCard article={article()} />
        </div>
        <div className="h-full">
          <KnowledgeCard
            article={article({
              _id: "k2",
              title: "A very long article title that should be clamped before it changes the card dimensions",
              body: Array.from({ length: 12 }, () => "A long description sentence for the Knowledge card preview.").join(" "),
              topics: [
                { slug: "water_reuse", displayName: "Water Reuse" },
                { slug: "efficient_irrigation", displayName: "Efficient Irrigation" },
                { slug: "rainwater_harvesting", displayName: "Rainwater Harvesting" },
                { slug: "groundwater", displayName: "Groundwater" },
              ],
            })}
          />
        </div>
      </div>,
    );

    const cards = [...container.querySelectorAll(".rounded-xl")];
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toHaveClass("h-full", "min-h-96", "flex", "flex-col");
      expect(card.querySelector("h2")).toHaveClass("line-clamp-2", "min-h-10");
      expect(card.querySelector("p.line-clamp-3")).toHaveClass("min-h-[3.75rem]");
      expect(card.querySelector('[aria-label="Article taxonomy"]')).toHaveClass("grid", "min-h-12", "grid-cols-2");
      expect(card.querySelector("p.mt-auto")).toHaveClass("truncate");
    }
    expect(cards[0].className).toBe(cards[1].className);
  });
});
