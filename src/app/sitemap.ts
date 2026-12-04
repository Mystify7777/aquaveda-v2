import type { MetadataRoute } from "next";

import { getDiscussions } from "@/lib/api/discussions";
import { getIssues } from "@/lib/api/issues";
import { getKnowledgeList } from "@/lib/api/knowledge";
import { getProjects } from "@/lib/api/projects";
import { SITE_URL } from "@/lib/seo";

const SITEMAP_PAGE_SIZE = 100;

/**
 * Public route roots plus a bounded first page of public detail resources.
 * Query/filter/pagination variants are deliberately never emitted.
 *
 * Each detail collection comes from its own anonymous public list endpoint.
 * In particular, this avoids using the Community activity aggregate as a
 * source of URLs: its references are not an authoritative visibility check.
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
  ]);

  const [issues, knowledge, projects, discussions] = results;

  if (issues.status === "fulfilled") {
    for (const issue of issues.value.items) {
      entries.push({
        url: new URL(`/explore/${encodeURIComponent(issue._id)}`, SITE_URL).toString(),
        lastModified: issue.updatedAt,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }

  if (knowledge.status === "fulfilled") {
    for (const article of knowledge.value.items) {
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
    for (const project of projects.value.items) {
      entries.push({
        url: new URL(`/act/${encodeURIComponent(project._id)}`, SITE_URL).toString(),
        lastModified: project.updatedAt,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }

  if (discussions.status === "fulfilled") {
    for (const discussion of discussions.value.items) {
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

  // A resource should occur once even if more than one public contract can
  // expose it. Prefer the most recent source timestamp.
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
