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

const MAX_VISIBLE_TOPICS = 2;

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
    <Card className="flex h-full min-h-96 flex-col transition-colors hover:border-foreground/30 focus-within:border-foreground/30">
      <CardHeader className="min-h-24">
        <CardTitle className="min-h-10 line-clamp-2 text-base leading-5">
          <Link
            href={`/learn/${article._id}`}
            className="focus-visible:ring-ring rounded-sm outline-none focus-visible:ring-2"
          >
            {article.title}
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <p className="text-muted-foreground min-h-[3.75rem] line-clamp-3 text-sm leading-5">
          {userTextPreview(article.body)}
        </p>

        {(article.category || topics.length > 0) ? (
          <div className="grid min-h-12 grid-cols-2 content-start gap-2" aria-label="Article taxonomy">
            {article.category &&
              (learnState && activeCategories.has(article.category.slug) ? (
                <Link
                  href={taxonomyHref(learnState, {
                    ...learnState.filters,
                    category: article.category.slug,
                  })}
                  className="max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs font-medium hover:border-foreground/50 focus-visible:ring-ring outline-none focus-visible:ring-2"
                >
                  {article.category.displayName}
                </Link>
              ) : (
                <span className="max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs font-medium">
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
                  className="text-muted-foreground hover:text-foreground max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs font-medium hover:border-foreground/50 focus-visible:ring-ring outline-none focus-visible:ring-2"
                >
                  {topic.displayName}
                </Link>
              ) : (
                <span
                  key={topic.slug}
                  className="text-muted-foreground max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs font-medium"
                >
                  {topic.displayName}
                </span>
              ),
            )}

            {hiddenTopicCount > 0 && (
              <span
                className="text-muted-foreground max-w-full truncate text-xs"
                aria-label={`${hiddenTopicCount} more topics`}
              >
                +{hiddenTopicCount}
              </span>
            )}
          </div>
        ) : (
          <div aria-hidden="true" className="min-h-12" />
        )}

        <p
          className="text-muted-foreground mt-auto truncate pt-2 text-xs"
          title={"By " + article.author.name + " · " + formatDate(article.createdAt)}
        >
          By {article.author.name} · <time dateTime={article.createdAt}>{formatDate(article.createdAt)}</time>
        </p>
      </CardContent>
    </Card>
  );
}
