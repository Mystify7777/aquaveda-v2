"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import type {
  KnowledgeRegionOption,
  KnowledgeTaxonomyMetadata,
  KnowledgeTaxonomyTerm,
} from "@/lib/api/types/knowledge";
import type { LearnQueryState } from "@/lib/knowledge/discovery";

interface LearnFilterControlsProps {
  metadata: KnowledgeTaxonomyMetadata;
  state: LearnQueryState;
  resultCount: number;
  children: React.ReactNode;
}

export function LearnFilterControls({
  metadata,
  state,
  resultCount,
  children,
}: LearnFilterControlsProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();

  const filters = state.filters;
  const activeCount =
    (filters.q ? 1 : 0) +
    (filters.category ? 1 : 0) +
    (filters.topic?.length ?? 0) +
    (filters.region?.length ?? 0);

  React.useEffect(() => {
    if (!mobileOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  function navigate(next: URLSearchParams) {
    next.delete("page");
    router.push(pathname + (next.toString() ? "?" + next.toString() : ""));
    setMobileOpen(false);
  }

  function setSingle(key: string, value: string | undefined) {
    const next = new URLSearchParams(searchParams.toString());
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    navigate(next);
  }

  function toggleRepeated(key: "topic" | "region", value: string) {
    const next = new URLSearchParams(searchParams.toString());
    const current = next.getAll(key);
    next.delete(key);

    if (current.includes(value)) {
      for (const item of current) {
        if (item !== value) next.append(key, item);
      }
    } else {
      for (const item of current.concat(value)) next.append(key, item);
    }

    navigate(next);
  }

  function removeFilter(key: string, value?: string) {
    const next = new URLSearchParams(searchParams.toString());

    if (value === undefined) {
      next.delete(key);
    } else {
      const remaining = next.getAll(key).filter((item) => item !== value);
      next.delete(key);
      for (const item of remaining) next.append(key, item);
    }

    navigate(next);
  }

  function clearAll() {
    navigate(new URLSearchParams());
  }

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = String(form.get("q") ?? "").trim();
    const next = new URLSearchParams(searchParams.toString());

    if (value) next.set("q", value);
    else next.delete("q");

    navigate(next);
  }

  const activeFilters = [
    ...(filters.q
      ? [{ key: "q", value: filters.q, label: '"' + filters.q + '"' }]
      : []),
    ...(filters.category
      ? [{ key: "category", value: filters.category, label: termLabel(metadata.categories, filters.category) }]
      : []),
    ...(filters.topic ?? []).map((value) => ({
      key: "topic",
      value,
      label: termLabel(metadata.topics, value),
    })),
    ...(filters.region ?? []).map((value) => ({
      key: "region",
      value,
      label: regionLabel(metadata.regions, value),
    })),
  ];

  return (
    <section aria-label="Learn discovery filters" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form onSubmit={submitSearch} className="flex min-w-0 flex-1 gap-2" role="search">
          <label htmlFor="learn-search" className="sr-only">
            Search Learn articles
          </label>
          <input
            id="learn-search"
            name="q"
            type="search"
            defaultValue={filters.q ?? ""}
            placeholder="Search articles"
            className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>

        <div className="flex items-center gap-2">
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {resultCount} {resultCount === 1 ? "result" : "results"}
          </p>
          <Button
            type="button"
            variant="outline"
            className="md:hidden"
            aria-expanded={mobileOpen}
            aria-controls="learn-mobile-filters"
            onClick={() => setMobileOpen(true)}
          >
            Filters{activeCount ? " (" + activeCount + ")" : ""}
          </Button>
        </div>
      </div>

      {activeFilters.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Active filters">
          {activeFilters.map((filter) => (
            <button
              key={filter.key + ":" + filter.value}
              type="button"
              className="inline-flex min-h-8 items-center gap-1 rounded-full border border-input bg-muted px-3 text-xs font-medium hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => removeFilter(filter.key, filter.value)}
              aria-label={"Remove " + filter.key + " filter " + filter.label}
            >
              <span>{filter.label}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
          <Button type="button" variant="ghost" size="sm" onClick={clearAll}>
            Clear all
          </Button>
        </div>
      ) : null}

      <div className="grid gap-8 md:grid-cols-[16rem_minmax(0,1fr)] md:items-start">
        <aside className="hidden md:block md:sticky md:top-4" aria-label="Learn filters">
          <FilterPanel
            metadata={metadata}
            filters={filters}
            onCategoryChange={(value) => setSingle("category", value)}
            onTopicToggle={(value) => toggleRepeated("topic", value)}
            onRegionToggle={(value) => toggleRepeated("region", value)}
          />
        </aside>
        <div className="min-w-0">{children}</div>
      </div>

      {mobileOpen ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 md:hidden"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setMobileOpen(false);
          }}
        >
          <section
            id="learn-mobile-filters"
            role="dialog"
            aria-modal="true"
            aria-labelledby="learn-mobile-filters-title"
            className="ml-auto flex h-full w-[min(22rem,90vw)] flex-col overflow-y-auto bg-background p-5 shadow-xl"
          >
            <div className="mb-5 flex items-center justify-between gap-3">
              <h2 id="learn-mobile-filters-title" className="font-display text-lg font-semibold">
                Filters
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setMobileOpen(false)}
                aria-label="Close filters"
              >
                ×
              </Button>
            </div>
            <LearnFilterSidebar
              metadata={metadata}
              filters={filters}
              onCategoryChange={(value) => setSingle("category", value)}
              onTopicToggle={(value) => toggleRepeated("topic", value)}
              onRegionToggle={(value) => toggleRepeated("region", value)}
            />
          </section>
        </div>
      ) : null}
    </section>
  );
}

export function LearnFilterSidebar({
  metadata,
  filters,
  onCategoryChange,
  onTopicToggle,
  onRegionToggle,
}: {
  metadata: KnowledgeTaxonomyMetadata;
  filters: LearnQueryState["filters"];
  onCategoryChange: (value: string | undefined) => void;
  onTopicToggle: (value: string) => void;
  onRegionToggle: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-5 rounded-lg border border-border bg-card p-4">
      <FacetGroup title="Category" description="Choose one primary category.">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="learn-category"
            checked={filters.category === undefined}
            onChange={() => onCategoryChange(undefined)}
          />
          <span>All categories</span>
        </label>
        {metadata.categories.map((term) => (
          <label key={term.slug} className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio"
              name="learn-category"
              checked={filters.category === term.slug}
              onChange={() => onCategoryChange(term.slug)}
            />
            <span>{term.displayName}</span>
          </label>
        ))}
      </FacetGroup>

      <FacetGroup title="Topic / Tag" description="Select one or more topics.">
        {metadata.topics.length ? (
          metadata.topics.map((term) => (
            <label key={term.slug} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={filters.topic?.includes(term.slug) ?? false}
                onChange={() => onTopicToggle(term.slug)}
              />
              <span>{term.displayName}</span>
            </label>
          ))
        ) : (
          <p className="text-muted-foreground text-sm">No active topics.</p>
        )}
      </FacetGroup>

      <FacetGroup title="Region" description="Select one or more regions.">
        {metadata.regions.length ? (
          metadata.regions.map((region) => (
            <label key={region.key} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={filters.region?.includes(region.key) ?? false}
                onChange={() => onRegionToggle(region.key)}
              />
              <span>{region.displayName}</span>
            </label>
          ))
        ) : (
          <p className="text-muted-foreground text-sm">No regions available.</p>
        )}
      </FacetGroup>
    </div>
  );
}

function FacetGroup({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium text-sm">{title}</legend>
      <p className="text-muted-foreground text-xs">{description}</p>
      <div className="space-y-2 pt-1">{children}</div>
    </fieldset>
  );
}

function termLabel(terms: readonly KnowledgeTaxonomyTerm[], slug: string) {
  return terms.find((term) => term.slug === slug)?.displayName ?? slug;
}

function regionLabel(regions: readonly KnowledgeRegionOption[], key: string) {
  return regions.find((region) => region.key === key)?.displayName ?? key;
}
