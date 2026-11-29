import type { MetadataRoute } from "next";

import { getCommunityActivity } from "@/lib/api/community";
import { getDiscussions } from "@/lib/api/discussions";
import { getIssues } from "@/lib/api/issues";
import { getKnowledgeList } from "@/lib/api/knowledge";
import { getProjects } from "@/lib/api/projects";
import { SITE_URL } from "@/lib/seo";

const SITEMAP_PAGE_SIZE = 100;
const DETAIL_INDEX_LIMIT = 500;

/**
 * Static public route roots and a bounded first page of currently public
 * detail resources. Query/filter/pagination variants are deliberately never
 * emitted. Dynamic records come only from anonymous public list endpoints.
 *
 * This is a conservative discoverability list, not a database export. The
 * bounded first-page cap keeps generation independent of unbounded content
 * growth; search and discovery routes remain usable outside the sitemap.
 */
export async function generateSitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const entries: MetadataRoute.Sitemap = [
    { url: SITE_URL.toString(), lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: new URL("/explore", SITE_URL).toString(), lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: new URL("/learn", SITE_URL).toString(), lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: new URL("/act", SITE_URL).toString(), lastModified: now, changeFrequency: "weekly", priority: 0.8 },
    { url: new URL("/community", SITE_URL).toString(), lastModified: now, changeFrequency: "daily", priority: 0.7 },
  ];

  const results = await Promise.allSettled([
    getIssues({ page: 1, limit: SITEMAP_PAGE_SIZE }),
    getKnowledgeList({ page: 1, limit: SITEMAP_PAGE_SIZE }),
    getProjects({ page: 1, limit: SITEMAP_PAGE_SIZE }),
    getDiscussions({ page: 1, limit: SITEMAP_PAGE_SIZE }),
    getCommunityActivity({ page: 1, limit: SITEMAP_PAGE_SIZE }),
  ]);

  const [issues, knowledge, projects, discussions, community] = results;

  if (issues.status === "fulfilled") {
    for (const issue of issues.value.items.slice(0, DETAIL_INDEX_LIMIT)) {
      entries.push({
        url: new URL(`/explore/${encodeURIComponent(issue._id)}`, SITE_URL).toString(),
        lastModified: issue.updatedAt,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }

  if (knowledge.status === "fulfilled") {
    for (const article of knowledge.value.items.slice(0, DETAIL_INDEX_LIMIT)) {
      if (article.status !== "approved") continue;
      entries.push({
        url: new URL(`/learn/${encodeURIComponent(article._id)}`, SITE_URL).toString(),
        lastModified: article.updatedAt,
        changeFrequency: "monthly",
        priority: 0.7,
      });
    }
  }

  if (projects.status === "fulfilled") {
    for (const project of projects.value.items.slice(0, DETAIL_INDEX_LIMIT)) {
      entries.push({
        url: new URL(`/act/${encodeURIComponent(project._id)}`, SITE_URL).toString(),
        lastModified: project.updatedAt,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }

  if (discussions.status === "fulfilled") {
    for (const discussion of discussions.value.items.slice(0, DETAIL_INDEX_LIMIT)) {
      if (discussion.status !== "ACTIVE") continue;
      entries.push({
        url: new URL(
          `/community/discussions/${encodeURIComponent(discussion._id)}`,
          SITE_URL,
        ).toString(),
        lastModified: discussion.updatedAt,
        changeFrequency: "monthly",
        priority: 0.5,
      });
    }
  }

  // Community activity uses the public aggregate only; include detail targets
  // only when the activity contract provides a recognized public resource type.
  if (community.status === "fulfilled") {
    for (const item of community.value.items.slice(0, DETAIL_INDEX_LIMIT)) {
      if (!item.resource?.id) continue;
      let pathname: string | null = null;
      if (item.type === "ISSUE") pathname = `/explore/${encodeURIComponent(item.resource.id)}`;
      if (item.type === "KNOWLEDGE") pathname = `/learn/${encodeURIComponent(item.resource.id)}`;
      if (item.type === "DISCUSSION") pathname = `/community/discussions/${encodeURIComponent(item.resource.id)}`;
      if (!pathname) continue;

      entries.push({
        url: new URL(pathname, SITE_URL).toString(),
        lastModified: item.activityAt,
        changeFrequency: "monthly",
        priority: 0.5,
      });
    }
  }

  // Several public feeds can reference the same resource. Keep one canonical
  // URL and prefer the most recently observed lastModified value.
  const unique = new Map<string, MetadataRoute.Sitemap[number]>();
  for (const entry of entries) {
    const current = unique.get(entry.url);
    if (!current) {
      unique.set(entry.url, entry);
      continue;
    }
    const currentTime = current.lastModified ? new Date(current.lastModified).getTime() : 0;
    const nextTime = entry.lastModified ? new Date(entry.lastModified).getTime() : 0;
    if (nextTime > currentTime) unique.set(entry.url, entry);
  }

  return [...unique.values()].sort((a, b) => a.url.localeCompare(b.url));
}

export default generateSitemap;
