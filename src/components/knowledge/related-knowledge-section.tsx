import { KnowledgeCard } from "@/components/knowledge/knowledge-card";
import type { KnowledgeArticle } from "@/lib/api/types/knowledge";

interface RelatedKnowledgeSectionProps {
  articles: KnowledgeArticle[];
}

export function RelatedKnowledgeSection({ articles }: RelatedKnowledgeSectionProps) {
  return (
    <section aria-labelledby="related-knowledge-heading" className="space-y-4 border-t pt-6">
      <div className="space-y-1">
        <h2 id="related-knowledge-heading" className="font-display text-xl font-semibold">
          Related knowledge
        </h2>
        <p className="text-muted-foreground text-sm">
          Other reviewed articles connected by the knowledge taxonomy.
        </p>
      </div>

      {articles.length > 0 ? (
        <div className="grid gap-4">
          {articles.map((article) => (
            <KnowledgeCard key={article._id} article={article} />
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-5 text-sm">
          No related articles yet.
        </p>
      )}
    </section>
  );
}
