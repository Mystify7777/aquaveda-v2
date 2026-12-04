import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

import LearnPage from "@/app/learn/page";
import LearnLoading from "@/app/learn/loading";
import { ApiError } from "@/lib/api/client";
import type { KnowledgeArticle, KnowledgeTaxonomyMetadata } from "@/lib/api/types/knowledge";

const mockGetKnowledgeList = vi.fn();
const mockGetKnowledgeTaxonomyMetadata = vi.fn();
const mockRouterPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
}));
const validTaxonomy: KnowledgeTaxonomyMetadata = {
  categories: [{ slug: "water_conservation", displayName: "Water Conservation" }],
  topics: [
    { slug: "water_reuse", displayName: "Water Reuse" },
    { slug: "efficient_irrigation", displayName: "Efficient Irrigation" },
  ],
  regions: [],
  query: { search: "q", category: "category", topic: "topic", region: "region", pagination: { page: "page", limit: "limit" }, repeatedValues: "topic=slug&topic=slug&region=key&region=key" },
};
vi.mock("@/lib/api/knowledge", () => ({ getKnowledgeList: (q: unknown) => mockGetKnowledgeList(q), getKnowledgeTaxonomyMetadata: () => mockGetKnowledgeTaxonomyMetadata() }));
// Session-dependent links are covered by learn-workflow-links.test.tsx.
vi.mock("@/components/knowledge/learn-workflow-links", () => ({ LearnWorkflowLinks: () => null }));

function article(n: number): KnowledgeArticle {
  return {
    _id: `k${n}`,
    title: `Article ${n}`,
    body: `Body ${n}`,
    region: "",
    status: "approved",
    author: { _id: "u1", name: "Asha", role: "USER" },
    reviewHistory: [],
    createdAt: "2026-03-05T10:00:00.000Z",
    updatedAt: "2026-03-05T10:00:00.000Z",
    category: { slug: "water_conservation", displayName: "Water Conservation" },
    topics: [{ slug: "water_reuse", displayName: "Water Reuse" }],
  };
}

async function renderPage(sp: { [key: string]: string | string[] | undefined } = {}) {
  render(await LearnPage({ searchParams: Promise.resolve(sp) }));
}

describe("/learn", () => {
  beforeEach(() => {
    mockGetKnowledgeList.mockReset();
    mockGetKnowledgeTaxonomyMetadata.mockReset();
    mockGetKnowledgeTaxonomyMetadata.mockResolvedValue(validTaxonomy);
  });

  it("lists articles as links to detail pages; requests the default page size without a status parameter", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [article(1), article(2)], page: 1, limit: 20, total: 2, totalPages: 1 });
    await renderPage();
    expect(mockGetKnowledgeList).toHaveBeenCalledWith({ page: 1, limit: 20 });
    expect(screen.getByRole("heading", { level: 1, name: "Learn" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Article 1" })).toHaveAttribute("href", "/learn/k1");
    expect(screen.getByRole("link", { name: "Article 2" })).toHaveAttribute("href", "/learn/k2");
    expect(screen.getAllByText(/By Asha/)).toHaveLength(2);
    expect(screen.getAllByText("Mar 5, 2026")).toHaveLength(2);
    // Discovery controls are present; no lifecycle/review controls are exposed.
    expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve|reject|review/i })).not.toBeInTheDocument();
  });

  it("renders canonical taxonomy labels and navigates through the shared Learn URL state", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [article(1)], page: 2, limit: 10, total: 1, totalPages: 1 });

    await renderPage({ q: "reuse", category: "water_conservation", region: "bihar", page: "2", limit: "10" });

    expect(screen.getByRole("link", { name: "Water Conservation" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_conservation&region=bihar&limit=10",
    );
    expect(screen.getByRole("link", { name: "Water Reuse" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_conservation&topic=water_reuse&region=bihar&limit=10",
    );
  });

  it("preserves selected topics when adding a topic from a card", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [article(1)], page: 1, limit: 10, total: 1, totalPages: 1 });

    await renderPage({
      q: "reuse",
      category: "water_conservation",
      topic: ["efficient_irrigation"],
      region: "bihar",
      limit: "10",
    });

    expect(screen.getByRole("link", { name: "Water Reuse" })).toHaveAttribute(
      "href",
      "/learn?q=reuse&category=water_conservation&topic=efficient_irrigation&topic=water_reuse&region=bihar&limit=10",
    );
  });

  it("loads taxonomy metadata for the discovery controls and validates active filters", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 });

    await renderPage();
    expect(mockGetKnowledgeTaxonomyMetadata).toHaveBeenCalledTimes(1);
    expect(mockGetKnowledgeList).toHaveBeenCalledWith({ page: 1, limit: 20 });

    mockGetKnowledgeTaxonomyMetadata.mockClear();
    mockGetKnowledgeList.mockClear();

    await renderPage({ category: "water_conservation", topic: ["water_reuse"] });
    expect(mockGetKnowledgeTaxonomyMetadata).toHaveBeenCalledTimes(1);
    expect(mockGetKnowledgeList).toHaveBeenCalledWith({
      page: 1,
      limit: 20,
      category: "water_conservation",
      topic: ["water_reuse"],
    });
  });

  it("rejects unknown category and topic values before querying the article list", async () => {
    mockGetKnowledgeTaxonomyMetadata.mockResolvedValue({ ...validTaxonomy, categories: [], topics: [] });

    await renderPage({ category: "retired", topic: ["unknown"] });
    expect(screen.getByRole("heading", { name: "Invalid Learn filters" })).toBeInTheDocument();
    expect(mockGetKnowledgeList).not.toHaveBeenCalled();
  });

  it("authoring entry point: public link to the established draft route", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    await renderPage();
    expect(screen.getByRole("link", { name: "Write an article" })).toHaveAttribute("href", "/learn/new");
  });

  it("empty: copy speaks only of published articles", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    await renderPage();
    expect(screen.getByRole("heading", { name: "No articles match these filters" })).toBeInTheDocument();
  });

  it("page past the end: distinct empty state", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [], page: 9, limit: 20, total: 3, totalPages: 1 });
    await renderPage({ page: "9" });
    expect(screen.getByRole("link", { name: "Back to first page" })).toHaveAttribute("href", "/learn");
  });

  it("pagination: URL-driven prev/next", async () => {
    mockGetKnowledgeList.mockResolvedValue({ items: [article(1)], page: 2, limit: 1, total: 3, totalPages: 3 });
    await renderPage({ page: "2" });
    expect(screen.getByRole("navigation", { name: "Article pages" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute("href", "/learn");
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/learn?page=3");
  });

  it.each([["abc"], ["0"], ["-2"], ["1.5"]])("invalid page %s falls back to 1", async (raw) => {
    mockGetKnowledgeList.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    await renderPage({ page: raw });
    expect(screen.getByRole("heading", { name: "Invalid Learn filters" })).toBeInTheDocument();
    expect(mockGetKnowledgeList).not.toHaveBeenCalled();
  });

  it("network failure: alert with retry, no fabricated empty state", async () => {
    mockGetKnowledgeList.mockRejectedValue(new ApiError("Failed to fetch", "network"));
    await renderPage({ page: "2" });
    expect(screen.getByRole("alert")).toHaveTextContent(/unreachable/i);
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/learn?page=2");
    expect(screen.queryByRole("heading", { name: /No published articles/ })).not.toBeInTheDocument();
  });

  it("HTTP failure: generic alert", async () => {
    mockGetKnowledgeList.mockRejectedValue(new ApiError("boom", "http", 500));
    await renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load articles/i);
  });

  it("non-API errors propagate to the error boundary", async () => {
    mockGetKnowledgeList.mockRejectedValue(new TypeError("bug"));
    await expect(LearnPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("bug");
  });

  it("loading state is an announced status region", () => {
    render(<LearnLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading articles...");
  });
});
