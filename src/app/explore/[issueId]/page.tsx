import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { CommentThread } from "@/components/comments/comment-thread";
import { DiscussionComposer } from "@/components/comments/discussion-actions";
import { IssueDetail } from "@/components/issues/issue-detail";
import { ScrollToHash } from "@/components/layout/scroll-to-hash";
import { SkipLink } from "@/components/layout/skip-link";
import { LoadError, loadErrorMessage } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { getIssue } from "@/lib/api/issues";
import { cleanMetadataText, publicPageMetadata } from "@/lib/seo";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ issueId: string }>;
}): Promise<Metadata> {
  const { issueId } = await params;

  try {
    const issue = await getIssue(issueId);
    return publicPageMetadata({
      title: issue.title,
      description: cleanMetadataText(issue.description),
      canonical: `/explore/${encodeURIComponent(issueId)}`,
    });
  } catch {
    return publicPageMetadata({
      title: "Issue",
      description: "Public environmental issue details on AquaVeda.",
      canonical: `/explore/${encodeURIComponent(issueId)}`,
    });
  }
}

/**
 * Public Issue detail (#50). 404 (unknown) and 400 VALIDATION_FAILED
 * (malformed id) both mean "no such issue" to a visitor; transport/server
 * failures are a retryable alert. The discussion (ISSUE comments, #48 read
 * contract + #46 composer) is mounted per the approved plan, as a child of
 * `IssueDetail` so it sits in the main column after the activity trail while
 * its Suspense boundary and `#discussion-heading` anchor stay page-level (#330).
 */
export default async function IssuePage({ params }: { params: Promise<{ issueId: string }> }) {
  const { issueId } = await params;
  const href = `/explore/${encodeURIComponent(issueId)}`;

  let issue;
  try {
    issue = await getIssue(issueId);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || (error.status === 400 && error.code === "VALIDATION_FAILED")) {
      notFound();
    }
    return (
      <Shell>
        <LoadError message={loadErrorMessage(error, "this issue")} retryHref={href} />
      </Shell>
    );
  }

  return (
    <Shell wide>
      <SkipLink href="#discussion-heading">Skip to discussion</SkipLink>
      <IssueDetail issue={issue}>
        <section aria-labelledby="discussion-heading" className="space-y-4 border-t pt-6">
          {/* The page streams: apply a shared link's fragment once the content is actually laid out. */}
          <ScrollToHash />
          <h2 id="discussion-heading" tabIndex={-1} className="font-display scroll-mt-20 text-xl font-semibold">
            Discussion
          </h2>
          <Suspense
            fallback={
              <div role="status">
                <span className="sr-only">Loading comments...</span>
                <Skeleton className="h-16 w-full" />
              </div>
            }
          >
            <CommentThread refType="ISSUE" refId={issue._id} retryHref={href} />
          </Suspense>
          <DiscussionComposer refType="ISSUE" refId={issue._id} />
        </section>
      </IssueDetail>
    </Shell>
  );
}

/** `wide` is the two-column Issue detail (#330); error states keep the narrow reading width. */
function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`mx-auto flex flex-col gap-6 px-4 py-16 sm:px-6 ${wide ? "max-w-6xl" : "max-w-2xl"}`}>
      <Link href="/explore" className="text-muted-foreground hover:text-foreground w-fit text-sm">
        ← All issues
      </Link>
      {children}
    </div>
  );
}
