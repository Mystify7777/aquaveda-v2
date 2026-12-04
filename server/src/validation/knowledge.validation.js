import { z } from "zod";

import { paginationQuerySchema } from "./shared/pagination.js";
import {
  getAssignableCategory,
  getAssignableTopic,
} from "../domain/knowledge-taxonomy.js";

/**
 * Knowledge request-shape validation.
 *
 * Create requires title, body, an active canonical Category, at least one
 * Topic, and a non-empty Region. Canonical taxonomy identity and active
 * status are checked by the service against the authoritative application-
 * owned taxonomy registry.
 */
export const createKnowledgeSchema = z.object({
  title: z.string().trim().min(1, "title is required"),
  body: z.string().trim().min(1, "body is required"),
  category: z.string().trim().min(1, "category is required"),
  topics: z.array(z.string().trim().min(1, "topic must not be empty")).min(1, "at least one topic is required"),
  // Region is a freeform display value; regionKey is derived server-side.
  region: z.string().refine((value) => value.trim().length > 0, "region is required"),
});

/**
 * Knowledge review-decision request shape.
 *
 * Added during Phase C review: Phase D's approve()/reject() service
 * operations need a validated request body, and the "does this request
 * include non-empty feedback when decision is 'rejected'" check is
 * exactly the same conditional-requiredness pattern already implemented
 * as Mongoose defense-in-depth in Knowledge.js's reviewHistory subdocument.
 * Per the established validation-boundary principle, Zod is the *primary*
 * enforcement point for this — the Mongoose-level check exists only as a
 * backstop, not the main line of defense.
 *
 * This schema validates request shape ONLY. It does NOT validate:
 * - who is allowed to submit this request (review authority — EXPERT
 *   only, per ADR-0004; the schema has no concept of roles)
 * - whether the target Knowledge document is actually in `pending_review`
 *   (requires reading the document's current state — service layer)
 * - `reviewerId !== authorId` (requires reading the document's `author`
 *   field — cross-document/contextual, service layer)
 */
export const reviewKnowledgeSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    feedback: z.string().trim().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.decision === "rejected") {
      const hasFeedback =
        typeof data.feedback === "string" && data.feedback.length > 0;
      if (!hasFeedback) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["feedback"],
          message:
            "feedback is required and must be non-empty when decision is 'rejected'",
        });
      }
    }
  });

/**
 * Routes milestone note: `reviewKnowledgeSchema` above predates the
 * locked route contract (decision-register.md ROUTE-L2) and assumes a
 * single combined review endpoint (`{decision, feedback?}`). The
 * locked contract instead exposes `approve` and `reject` as two
 * separate routes, matching the two separate service functions
 * (`approve(actorContext, knowledgeId)` — no body at all —
 * and `reject(actorContext, knowledgeId, feedback)`). Left in place
 * unmodified rather than removed (predates this milestone, still valid
 * Zod); the two schemas actually used by the Routes milestone's
 * `knowledge.routes.js` are `rejectKnowledgeSchema` and
 * `reviseKnowledgeSchema` below. `approve`/`submitForReview` need no
 * schema at all — no request body, same pattern as auth's `/refresh`,
 * `/logout`, `/me`.
 */

/**
 * Knowledge rejection request shape.
 *
 * Matches reject(actorContext, knowledgeId, feedback)'s actual
 * signature exactly — feedback is the entire request body, required
 * and non-empty (the service throws INVALID_STATE-adjacent domain
 * errors for a missing target/state, but an empty feedback string is a
 * shape problem Zod should catch before the service is ever called).
 */
export const rejectKnowledgeSchema = z.object({
  feedback: z.string().trim().min(1, "feedback is required"),
});

/**
 * Knowledge revision request shape.
 *
 * Mirrors revise(actorContext, knowledgeId, updatedContent): each supported
 * content/taxonomy field is optional so an author can change only what needs
 * correction. The service validates the resulting complete discovery
 * metadata, so a rejected legacy record cannot return to draft with an
 * incomplete public-approval payload. Lifecycle,
 * ownership, moderation, and derived fields are never accepted here.
 */
export const reviseKnowledgeSchema = z.object({
  title: z.string().trim().min(1, "title must not be empty if provided").optional(),
  body: z.string().trim().min(1, "body must not be empty if provided").optional(),
  category: z.string().trim().min(1, "category must not be empty if provided").optional(),
  topics: z.array(z.string().trim().min(1, "topic must not be empty")).optional(),
  region: z.string().refine((value) => value.trim().length > 0, "region must not be empty if provided").optional(),
});

const multiValueQueryParam = z.preprocess(
  (value) => {
    if (value === undefined) return undefined;
    return Array.isArray(value) ? value : [value];
  },
  z.array(z.string().trim().min(1)).optional(),
);

/**
 * Public Learn discovery query contract (Issue #232 / ADR-0011).
 *
 * URL keys are intentionally stable and explicit:
 * - q: title/body search term
 * - category: one canonical active Category slug
 * - topic: repeated canonical active Topic slugs (OR)
 * - region: repeated canonical normalized Region keys (OR)
 * - page/limit: existing pagination contract
 */
export const listApprovedKnowledgeQuerySchema = paginationQuerySchema
  .extend({
    q: z.string().trim().min(1, "search must not be empty").max(200).optional(),
    category: z.string().trim().min(1).optional(),
    topic: multiValueQueryParam,
    region: multiValueQueryParam,
  })
  .superRefine((data, ctx) => {
    if (data.category !== undefined) {
      const category = getAssignableCategory(data.category);
      if (!category || category.slug !== data.category) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["category"],
          message: "category must be an active canonical taxonomy slug",
        });
      }
    }

    for (const [index, topic] of (data.topic ?? []).entries()) {
      const resolved = getAssignableTopic(topic);
      if (!resolved || resolved.slug !== topic) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["topic", index],
          message: "topic must contain only active canonical taxonomy slugs",
        });
      }
    }
  });

/**
 * Authenticated workflow read queries (Issue #74).
 *
 * `status` on "My Knowledge" is validated against the four existing
 * lifecycle states (Knowledge.js / ADR-0004) — no new state is
 * introduced. The review queue takes no `status`: it is fixed to
 * `pending_review` at the service layer. Neither accepts an author or
 * region parameter.
 */
export const KNOWLEDGE_WORKFLOW_STATUSES = ["draft", "pending_review", "approved", "rejected"];

export const myKnowledgeQuerySchema = paginationQuerySchema.extend({
  status: z.enum(KNOWLEDGE_WORKFLOW_STATUSES).optional(),
});

export const reviewQueueQuerySchema = paginationQuerySchema;


/**
 * Public related-Knowledge query contract (Issue #237 / ADR-0011).
 * The service applies the authoritative bound again so direct callers cannot
 * bypass the API limit.
 */
export const relatedKnowledgeQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).optional().default(5),
});
