"use client";

import type { KnowledgeTaxonomyMetadata, KnowledgeTaxonomyRef } from "@/lib/api/types/knowledge";
import { Input } from "@/components/ui/input";

interface KnowledgeTaxonomyFieldsProps {
  metadata: KnowledgeTaxonomyMetadata;
  category: string;
  topics: string[];
  region: string;
  onCategoryChange: (value: string) => void;
  onTopicsChange: (values: string[]) => void;
  onRegionChange: (value: string) => void;
  existingCategory?: KnowledgeTaxonomyRef;
  existingTopics?: KnowledgeTaxonomyRef[];
  topicError?: string;
  regionError?: string;
  topicError?: string;
  regionError?: string;
  disabled?: boolean;
}

export function KnowledgeTaxonomyFields({
  metadata,
  category,
  topics,
  region,
  onCategoryChange,
  onTopicsChange,
  onRegionChange,
  existingCategory,
  existingTopics = [],
  topicError,
  regionError,
  disabled = false,
}: KnowledgeTaxonomyFieldsProps) {
  const activeCategorySlugs = new Set(metadata.categories.map((term) => term.slug));
  const activeTopicSlugs = new Set(metadata.topics.map((term) => term.slug));
  const retiredCategory =
    existingCategory && existingCategory.status === "RETIRED" && !activeCategorySlugs.has(existingCategory.slug)
      ? existingCategory
      : undefined;
  const retiredTopics = existingTopics.filter(
    (topic) => topic.status === "RETIRED" && !activeTopicSlugs.has(topic.slug),
  );

  function toggleTopic(slug: string) {
    if (topics.includes(slug)) {
      onTopicsChange(topics.filter((value) => value !== slug));
      return;
    }

    const retiredSlugs = new Set(retiredTopics.map((topic) => topic.slug));
    onTopicsChange([...topics.filter((value) => !retiredSlugs.has(value)), slug]);
  }

  return (
    <div className="space-y-5">
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="text-sm font-medium">Category</legend>
        {retiredCategory && category === retiredCategory.slug && (
          <div className="rounded-md border border-dashed px-3 py-2 text-sm">
            <p className="font-medium">{retiredCategory.displayName}</p>
            <p className="text-muted-foreground text-xs">
              This category is retired. Choose an active category below to replace it.
            </p>
          </div>
        )}
        <select
          aria-label="Category"
          value={activeCategorySlugs.has(category) ? category : ""}
          onChange={(event) => onCategoryChange(event.target.value)}
          required
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
        >
          <option value="">Select a category</option>
          {metadata.categories.map((term) => (
            <option key={term.slug} value={term.slug}>
              {term.displayName}
            </option>
          ))}
        </select>
      </fieldset>

      <fieldset
        disabled={disabled}
        className="space-y-2"
        aria-invalid={Boolean(topicError)}
        aria-describedby={topicError ? "knowledge-topics-error" : undefined}
      >
        <legend className="text-sm font-medium">Topics / Tags <span aria-hidden="true">*</span></legend>
        <p className="text-muted-foreground text-xs">Select at least one active topic.</p>
        {retiredTopics.length > 0 && (
          <div className="rounded-md border border-dashed px-3 py-2 text-sm">
            <p className="font-medium">Retired topics</p>
            <ul className="text-muted-foreground mt-1 space-y-1 text-xs">
              {retiredTopics.map((topic) => (
                <li key={topic.slug}>{topic.displayName}</li>
              ))}
            </ul>
            <p className="mt-1 text-xs">
              Replace these retired values before saving this revision.
            </p>
          </div>
        )}
        {metadata.topics.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {metadata.topics.map((term) => (
              <label key={term.slug} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={topics.includes(term.slug)}
                  onChange={() => toggleTopic(term.slug)}
                />
                <span>{term.displayName}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">No active topics.</p>
        )}
        {topicError && (
          <p id="knowledge-topics-error" role="alert" className="text-destructive text-xs">
            {topicError}
          </p>
        )}
      </fieldset>

      <div className="space-y-2">
        <label htmlFor="knowledge-region" className="text-sm font-medium">
          Region <span aria-hidden="true">*</span>
        </label>
        <Input
          id="knowledge-region"
          value={region}
          onChange={(event) => onRegionChange(event.target.value)}
          disabled={disabled}
          placeholder="e.g. Bihar"
          required
          aria-required="true"
          aria-invalid={Boolean(regionError)}
          aria-describedby={regionError ? "knowledge-region-error" : undefined}
        />
        {regionError && (
          <p id="knowledge-region-error" role="alert" className="text-destructive text-xs">
            {regionError}
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          Keep the original region display value. Matching normalization is handled by the backend.
        </p>
      </div>
    </div>
  );
}
