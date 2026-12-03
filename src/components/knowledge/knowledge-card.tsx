import Link from "next/link";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { userTextPreview } from "@/lib/content/user-text";
import { formatDate } from "@/lib/format-date";
import { learnHref, type LearnQueryState } from "@/lib/knowledge/discovery";
import type {
  KnowledgeArticle,
  KnowledgeTaxonomyMetadata,
} from "@/lib/api/types/knowledge";

interface KnowledgeCardProps {
  article: KnowledgeArticle;
  learnState?: LearnQueryState;
  taxonomy?: KnowledgeTaxonomyMetadata;
}

const MAX_VISIBLE_TOPICS = 3;

function taxonomyHref(
  state: LearnQueryState,
  filters: LearnQueryState["filters"],
): string {
  return learnHref({ ...state, filters, page: 1 });
}

export function KnowledgeCard({
  article,
  learnState,
  taxonomy,
}: KnowledgeCardProps) {
  const activeCategories = new Set(taxonomy?.categories.map((term) => term.slug));
  const activeTopics = new Set(taxonomy?.topics.map((term) => term.slug));
  const topics = article.topics ?? [];
  const visibleTopics = topics.slice(0, MAX_VISIBLE_TOPICS);
  const hiddenTopicCount = Math.max(topics.length - visibleTopics.length, 0);

  return (
    <Card className="hover:border-foreground/30 focus-within:border-foreground/30 transition-colors">
      <CardHeader>
        <CardTitle className="text-base">
          <Link
            href={`/learn/${article._id}`}
            className="focus-visible:ring-ring rounded-sm outline-none focus-visible:ring-2"
          >
            {article.title}
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-muted-foreground line-clamp-3 text-sm">
          {userTextPreview(article.body)}
        </p>

        {(article.category || topics.length > 0 || (article.region ?? "").trim()) && (
          <div className="flex flex-wrap items-center gap-2" aria-label="Article taxonomy">
            {article.category &&
              (learnState && activeCategories.has(article.category.slug) ? (
                <Link
                  href={taxonomyHref(learnState, {
                    ...learnState.filters,
                    category: article.category.slug,
                  })}
                  className="rounded-full border px-2.5 py-0.5 text-xs font-medium hover:border-foreground/50 focus-visible:ring-ring outline-none focus-visible:ring-2"
                >
                  {article.category.displayName}
                </Link>
              ) : (
                <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium">
                  {article.category.displayName}
                </span>
              ))}

            {visibleTopics.map((topic) =>
              learnState && activeTopics.has(topic.slug) ? (
                <Link
                  key={topic.slug}
                  href={taxonomyHref(learnState, {
                    ...learnState.filters,
                    topic: [...new Set([...(learnState.filters.topic ?? []), topic.slug])],
                  })}
                  className="text-muted-foreground hover:text-foreground rounded-full border px-2.5 py-0.5 text-xs font-medium hover:border-foreground/50 focus-visible:ring-ring outline-none focus-visible:ring-2"
                >
                  {topic.displayName}
                </Link>
              ) : (
                <span
                  key={topic.slug}
                  className="text-muted-foreground rounded-full border px-2.5 py-0.5 text-xs font-medium"
                >
                  {topic.displayName}
                </span>
              ),
            )}

            {hiddenTopicCount > 0 && (
              <span
                className="text-muted-foreground text-xs"
                aria-label={`${hiddenTopicCount} more topics`}
              >
                +{hiddenTopicCount}
              </span>
            )}
            {(article.region ?? "").trim() && (
              <span className="text-muted-foreground rounded-full border px-2.5 py-0.5 text-xs font-medium">
                {article.region.trim()}
              </span>
            )}
          </div>
        )}

        <p className="text-muted-foreground text-xs">
          By {article.author.name} · <time dateTime={article.createdAt}>{formatDate(article.createdAt)}</time>
        </p>
      </CardContent>
    </Card>
  );
}
