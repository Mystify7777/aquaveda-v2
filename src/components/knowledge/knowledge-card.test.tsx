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
  regions: [{ slug: "bihar", displayName: "Bihar" }],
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

  it("shows at most three Topic links and reports the remaining count", () => {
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
    expect(screen.getByRole("link", { name: "Rainwater Harvesting" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Groundwater" })).not.toBeInTheDocument();
    expect(screen.getByText("+1")).toHaveAttribute("aria-label", "1 more topics");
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
