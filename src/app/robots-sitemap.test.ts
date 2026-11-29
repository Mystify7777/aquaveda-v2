import { afterEach, describe, expect, it, vi } from "vitest";

import robots from "./robots";
import sitemap from "./sitemap";

vi.mock("@/lib/api/issues", () => ({ getIssues: vi.fn() }));
vi.mock("@/lib/api/knowledge", () => ({ getKnowledgeList: vi.fn() }));
vi.mock("@/lib/api/projects", () => ({ getProjects: vi.fn() }));
vi.mock("@/lib/api/discussions", () => ({ getDiscussions: vi.fn() }));
vi.mock("@/lib/api/community", () => ({ getCommunityActivity: vi.fn() }));

import { getIssues } from "@/lib/api/issues";
import { getKnowledgeList } from "@/lib/api/knowledge";
import { getProjects } from "@/lib/api/projects";
import { getDiscussions } from "@/lib/api/discussions";
import { getCommunityActivity } from "@/lib/api/community";

const issue = { _id: "i-1", updatedAt: "2026-11-01T00:00:00.000Z" };
const article = { _id: "k-1", status: "approved", updatedAt: "2026-11-02T00:00:00.000Z" };
const project = { _id: "p-1", updatedAt: "2026-11-03T00:00:00.000Z" };
const discussion = { _id: "d-1", status: "ACTIVE", updatedAt: "2026-11-04T00:00:00.000Z" };

function page<T>(items: T[]) {
  return { items, page: 1, limit: 100, total: items.length, totalPages: 1 };
}

afterEach(() => vi.resetAllMocks());

describe("robots.txt", () => {
  it("allows public discovery while excluding known authenticated and API surfaces", () => {
    const result = robots();
    expect(result.rules).toMatchObject({
      userAgent: "*",
      allow: ["/", "/explore", "/learn", "/act", "/community"],
    });
    expect(result.rules).toMatchObject({
      disallow: expect.arrayContaining([
        "/auth/",
        "/dashboard",
        "/admin/",
        "/learn/new",
        "/learn/mine",
        "/learn/review",
        "/act/new",
        "/community/discussions/new",
        "/api/",
      ]),
    });
    expect(result.sitemap).toBe("https://aquaveda-v2-one.vercel.app/sitemap.xml");
  });
});

describe("sitemap.xml", () => {
  it("includes canonical route roots and public detail resources only", async () => {
    vi.mocked(getIssues).mockResolvedValue(page([issue]) as never);
    vi.mocked(getKnowledgeList).mockResolvedValue(page([article]) as never);
    vi.mocked(getProjects).mockResolvedValue(page([project]) as never);
    vi.mocked(getDiscussions).mockResolvedValue(page([discussion]) as never);
    vi.mocked(getCommunityActivity).mockResolvedValue(page([]) as never);

    const result = await sitemap();
    const urls = result.map(({ url }) => new URL(url).pathname);

    expect(urls).toEqual(
      expect.arrayContaining([
        "/",
        "/explore",
        "/explore/i-1",
        "/learn",
        "/learn/k-1",
        "/act",
        "/act/p-1",
        "/community",
        "/community/discussions/d-1",
      ]),
    );
    expect(urls.some((url) => url.includes("?"))).toBe(false);
    expect(urls.some((url) => /auth|dashboard|admin|mine|review|new/.test(url))).toBe(false);
    expect(new Set(result.map(({ url }) => url)).size).toBe(result.length);
  });

  it("excludes non-public Knowledge and hidden discussions", async () => {
    vi.mocked(getIssues).mockResolvedValue(page([issue]) as never);
    vi.mocked(getKnowledgeList).mockResolvedValue(page([
      { ...article, _id: "draft-1", status: "draft" },
    ]) as never);
    vi.mocked(getProjects).mockResolvedValue(page([]) as never);
    vi.mocked(getDiscussions).mockResolvedValue(page([
      { ...discussion, _id: "hidden-1", status: "HIDDEN" },
    ]) as never);
    vi.mocked(getCommunityActivity).mockResolvedValue(page([]) as never);

    const result = await sitemap();
    const urls = result.map(({ url }) => url);

    expect(urls.some((url) => url.includes("draft-1"))).toBe(false);
    expect(urls.some((url) => url.includes("hidden-1"))).toBe(false);
  });

  it("still returns static public routes when the public API is unavailable", async () => {
    vi.mocked(getIssues).mockRejectedValue(new Error("offline"));
    vi.mocked(getKnowledgeList).mockRejectedValue(new Error("offline"));
    vi.mocked(getProjects).mockRejectedValue(new Error("offline"));
    vi.mocked(getDiscussions).mockRejectedValue(new Error("offline"));
    vi.mocked(getCommunityActivity).mockRejectedValue(new Error("offline"));

    const result = await sitemap();
    expect(result.map(({ url }) => new URL(url).pathname)).toEqual([
      "/",
      "/act",
      "/community",
      "/explore",
      "/learn",
    ]);
  });
});
