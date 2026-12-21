import { Skeleton } from "@/components/ui/skeleton";

/**
 * Detail-shaped loading state; the parent `explore/loading.tsx` is list-shaped.
 * Mirrors the loaded composition (#330): header, lifecycle stepper, then the
 * state/actions rail and the main column, in the same DOM order and with the
 * same grid, so nothing shifts when the page streams in.
 */
export default function IssueDetailLoading() {
  return (
    <div role="status" className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6">
      <span className="sr-only">Loading issue...</span>
      <Skeleton className="h-5 w-24" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-x-8">
        <div data-skeleton="header" className="min-w-0 space-y-6 lg:col-span-2">
          <div className="space-y-2">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-5 w-1/3" />
          </div>
          <div data-skeleton="stepper" className="flex gap-1.5 sm:gap-3">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-1.5 flex-1 rounded-full" />
            ))}
          </div>
        </div>
        <div data-skeleton="rail" className="min-w-0 space-y-6 lg:col-start-2 lg:row-start-2 lg:self-start">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
        <div data-skeleton="main" className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-2">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
