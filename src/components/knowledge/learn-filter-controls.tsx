"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";

import { Button } from "@/components/ui/button";
import type {
  KnowledgeRegionOption,
  KnowledgeTaxonomyMetadata,
  KnowledgeTaxonomyTerm,
} from "@/lib/api/types/knowledge";
import { learnHref, type LearnQueryState } from "@/lib/knowledge/discovery";

interface LearnFilterControlsProps {
  metadata: KnowledgeTaxonomyMetadata;
  state: LearnQueryState;
  resultCount: number;
  children: React.ReactNode;
}

type ActiveFilter = {
  key: "q" | "category" | "topic" | "region";
  value: string;
  label: string;
};

export function LearnFilterControls({
  metadata,
  state,
  resultCount,
  children,
}: LearnFilterControlsProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [pendingState, setPendingState] = React.useState<LearnQueryState | null>(null);
  const router = useRouter();

  React.useEffect(() => {
    function handlePopState() {
      setPendingState(null);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const pendingMatchesCurrentState =
    pendingState !== null && learnHref(state) === learnHref(pendingState);
  const displayedState = pendingMatchesCurrentState ? state : (pendingState ?? state);
  const filters = displayedState.filters;
  const isNavigationPending = pendingState !== null && !pendingMatchesCurrentState;
  const [searchDraft, setSearchDraft] = React.useState({
    sourceQuery: filters.q,
    value: filters.q ?? "",
  });
  const mobileTriggerRef = React.useRef<HTMLButtonElement>(null);
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);
  const dialogDescriptionId = React.useId();
  const activeCount =
    (filters.q ? 1 : 0) +
    (filters.category ? 1 : 0) +
    (filters.topic?.length ?? 0) +
    (filters.region?.length ?? 0);

  const currentSearchDraft =
    searchDraft.sourceQuery === filters.q
      ? searchDraft.value
      : (filters.q ?? "");

  function navigate(next: LearnQueryState) {
    setPendingState(next);
    router.push(learnHref(next));
  }

  function setSingle(key: "category", value: string | undefined) {
    navigate({
      ...state,
      page: 1,
      filters: {
        ...filters,
        [key]: value,
      },
    });
  }

  function toggleRepeated(key: "topic" | "region", value: string) {
    const current = filters[key] ?? [];
    const nextValues = current.includes(value)
      ? current.filter((item) => item !== value)
      : current.concat(value);

    navigate({
      ...state,
      page: 1,
      filters: {
        ...filters,
        [key]: nextValues.length ? nextValues : undefined,
      },
    });
  }

  function removeFilter(
    key: "q" | "category" | "topic" | "region",
    value?: string,
  ) {
    if (key === "q" || key === "category") {
      navigate({
        ...state,
        page: 1,
        filters: {
          ...filters,
          [key]: undefined,
        },
      });
      return;
    }

    const remaining = (filters[key] ?? []).filter((item) => item !== value);
    navigate({
      ...state,
      page: 1,
      filters: {
        ...filters,
        [key]: remaining.length ? remaining : undefined,
      },
    });
  }

  function clearAll() {
    navigate({ ...state, page: 1, filters: {} });
    setMobileOpen(false);
  }

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = currentSearchDraft.trim();

    navigate({
      ...state,
      page: 1,
      filters: {
        ...filters,
        q: value || undefined,
      },
    });
  }

  const activeFilters: ActiveFilter[] = [];

  if (filters.q) {
    activeFilters.push({
      key: "q",
      value: filters.q,
      label: '"' + filters.q + '"',
    });
  }

  if (filters.category) {
    activeFilters.push({
      key: "category",
      value: filters.category,
      label: termLabel(metadata.categories, filters.category),
    });
  }

  for (const value of filters.topic ?? []) {
    activeFilters.push({
      key: "topic",
      value,
      label: termLabel(metadata.topics, value),
    });
  }

  for (const value of filters.region ?? []) {
    activeFilters.push({
      key: "region",
      value,
      label: regionLabel(metadata.regions, value),
    });
  }

  return (
    <section aria-label="Learn discovery filters" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form
          onSubmit={submitSearch}
          className="flex min-w-0 flex-1 gap-2"
          role="search"
        >
          <label htmlFor="learn-search" className="sr-only">
            Search Learn articles
          </label>
          <input
            id="learn-search"
            name="q"
            type="search"
            value={currentSearchDraft}
            onChange={(event) =>
              setSearchDraft({
                sourceQuery: filters.q,
                value: event.target.value,
              })
            }
            placeholder="Search articles"
            className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>

        <div className="flex items-center gap-2">
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {isNavigationPending
              ? "Updating results…"
              : resultCount + " " + (resultCount === 1 ? "result" : "results")}
          </p>
          <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
            <Dialog.Trigger asChild>
              <Button
                ref={mobileTriggerRef}
                type="button"
                variant="outline"
                className="md:hidden"
                aria-expanded={mobileOpen}
              >
                Filters{activeCount ? " (" + activeCount + ")" : ""}
              </Button>
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 md:hidden" />
              <Dialog.Content
                className="fixed inset-y-0 right-0 z-50 flex h-full w-[min(22rem,90vw)] flex-col overflow-y-auto bg-background p-5 shadow-xl md:hidden"
                aria-describedby={dialogDescriptionId}
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  closeButtonRef.current?.focus();
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  mobileTriggerRef.current?.focus();
                }}
              >
                <div className="mb-5 flex items-center justify-between gap-3">
                  <div>
                    <Dialog.Title className="font-display text-lg font-semibold">
                      Filters
                    </Dialog.Title>
                    <Dialog.Description
                      id={dialogDescriptionId}
                      className="sr-only"
                    >
                      Choose article categories, topics, and regions.
                    </Dialog.Description>
                  </div>
                  <Dialog.Close asChild>
                    <Button
                      ref={closeButtonRef}
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Close filters"
                    >
                      ×
                    </Button>
                  </Dialog.Close>
                </div>
                <LearnFilterSidebar
                  idPrefix="mobile"
                  metadata={metadata}
                  filters={filters}
                  onCategoryChange={(value) => setSingle("category", value)}
                  onTopicToggle={(value) => toggleRepeated("topic", value)}
                  onRegionToggle={(value) => toggleRepeated("region", value)}
                />
                <Dialog.Close asChild>
                  <Button type="button" className="mt-6 w-full">
                    Done
                  </Button>
                </Dialog.Close>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>

      {activeFilters.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2"
          aria-label="Active filters"
        >
          {activeFilters.map((filter) => (
            <button
              key={filter.key + ":" + filter.value}
              type="button"
              className="inline-flex min-h-8 items-center gap-1 rounded-full border border-input bg-muted px-3 text-xs font-medium hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => removeFilter(filter.key, filter.value)}
              aria-label={
                "Remove " + filter.key + " filter " + filter.label
              }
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
        <aside
          className="hidden md:block md:sticky md:top-4"
          aria-label="Learn filters"
        >
          <LearnFilterSidebar
            idPrefix="desktop"
            metadata={metadata}
            filters={filters}
            onCategoryChange={(value) => setSingle("category", value)}
            onTopicToggle={(value) => toggleRepeated("topic", value)}
            onRegionToggle={(value) => toggleRepeated("region", value)}
          />
        </aside>
        <div
          className="min-w-0"
          aria-busy={isNavigationPending}
          aria-live={isNavigationPending ? "polite" : undefined}
        >
          {isNavigationPending ? <PendingResultsState /> : children}
        </div>
      </div>
    </section>
  );
}

export function LearnFilterSidebar({
  idPrefix,
  metadata,
  filters,
  onCategoryChange,
  onTopicToggle,
  onRegionToggle,
}: {
  idPrefix: string;
  metadata: KnowledgeTaxonomyMetadata;
  filters: LearnQueryState["filters"];
  onCategoryChange: (value: string | undefined) => void;
  onTopicToggle: (value: string) => void;
  onRegionToggle: (value: string) => void;
}) {
  const categoryName = "learn-category-" + idPrefix;

  return (
    <div className="grid grid-cols-1 gap-5 rounded-lg border border-border bg-card p-4">
      <FacetGroup title="Category" description="Choose one primary category.">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name={categoryName}
            checked={filters.category === undefined}
            onChange={() => onCategoryChange(undefined)}
          />
          <span>All categories</span>
        </label>
        {metadata.categories.map((term) => (
          <label
            key={term.slug}
            className="flex cursor-pointer items-center gap-2 text-sm"
          >
            <input
              type="radio"
              name={categoryName}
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
            <label
              key={term.slug}
              className="flex cursor-pointer items-center gap-2 text-sm"
            >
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
            <label
              key={region.key}
              className="flex cursor-pointer items-center gap-2 text-sm"
            >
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
  const id = React.useId();
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium text-sm">{title}</legend>
      <p id={id} className="text-muted-foreground text-xs">{description}</p>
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


function PendingResultsState() {
  return (
    <div
      role="status"
      className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground"
    >
      Updating results…
    </div>
  );
}
