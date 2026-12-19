import { z } from "zod";

import {
  ISSUE_CATEGORY_VALUES,
  ISSUE_SEVERITY_VALUES,
} from "../domain/issue-classification.js";
import { ATTENTION_QUEUES } from "../domain/issue-progress.js";
import {
  bboxProblem,
  parseBbox,
  searchTextProblem,
} from "../domain/issue-search.js";
import {
  locationLabelProblem,
  normalizeLocationLabel,
} from "../domain/location-label.js";
import { paginationQuerySchema } from "./shared/pagination.js";
import { objectIdString } from "./shared/objectId.js";

/**
 * Issue request-shape validation.
 *
 * Zod's job here is strictly: "is this request shaped correctly?" It does
 * NOT decide domain legality — see the transition schema below for the
 * clearest example of that boundary.
 */

const ISSUE_STATUSES = [
  "open",
  "acknowledged",
  "in_progress",
  "resolved",
  "verified",
];

/**
 * GeoJSON Point, with geographic range validation included here.
 *
 * This is deliberately the layer that owns range checking — the
 * Mongoose schema (Issue.js) only enforces the *structural* shape
 * (exactly two finite numbers) and explicitly defers range validation
 * to "the Zod/service validation layer." This is that layer.
 */
export const geoPointSchema = z.object({
  type: z.literal("Point"),
  coordinates: z
    .tuple([z.number(), z.number()])
    .refine(([lon]) => lon >= -180 && lon <= 180, {
      message: "longitude must be between -180 and 180",
    })
    .refine(([, lat]) => lat >= -90 && lat <= 90, {
      message: "latitude must be between -90 and 90",
    }),
});

/**
 * Optional reporter-supplied place name (#134). Normalized, then validated;
 * a blank label is treated as absent. Untrusted display text only — see
 * domain/location-label.js.
 */
export const locationLabelSchema = z
  .string({ invalid_type_error: "locationLabel must be a string" })
  .max(1000, "locationLabel is too long")
  .transform((raw) => normalizeLocationLabel(raw))
  .superRefine((value, ctx) => {
    const problem = locationLabelProblem(value);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  })
  .optional();

export const createIssueSchema = z.object({
  title: z.string().trim().min(1, "title is required"),
  description: z.string().trim().min(1, "description is required"),
  location: geoPointSchema,
  locationLabel: locationLabelSchema,
  // Optional at creation; when supplied, must be a canonical value from
  // domain/issue-classification.js (Issue #67, decision-register D-9).
  // Omit the key to leave unclassified — empty strings are rejected.
  severity: z.enum(ISSUE_SEVERITY_VALUES).optional(),
  category: z.enum(ISSUE_CATEGORY_VALUES).optional(),
});

/**
 * Issue status-transition request shape.
 *
 * Zod validates only that `targetStatus` is one of the five recognized
 * status strings — it does NOT validate that the requested transition is
 * legal from the Issue's current state, and it deliberately does not
 * narrow the enum to exclude states that could never be a valid *target*
 * of a transition (e.g. "open" is only ever a starting state in
 * ADR-0003's graph, never a target). Encoding that here would mean this
 * schema needs to know the transition graph, which is exactly the
 * responsibility ADR-0003/ADR-0006 assign to the service layer's
 * `changeStatus()` operation, not to input validation.
 */
export const issueDispositionSchema = z.object({
  type: z.enum(["invalid", "duplicate", "withdrawn"]),
  note: z.string().optional(),
  canonicalIssueId: z.string().regex(/^[a-f\d]{24}$/i, "canonicalIssueId must be a valid ObjectId").optional(),
}).superRefine((value, ctx) => {
  if ((value.type === "invalid" || value.type === "duplicate") && !value.note?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["note"], message: "A note is required." });
  }
  if (value.type === "duplicate" && !value.canonicalIssueId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["canonicalIssueId"], message: "canonicalIssueId is required for duplicate disposition." });
  }
  if (value.type !== "duplicate" && value.canonicalIssueId !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["canonicalIssueId"], message: "canonicalIssueId is only valid for duplicate disposition." });
  }
});

export const changeIssueStatusSchema = z.object({
  targetStatus: z.enum(ISSUE_STATUSES),
});

/**
 * Public Issue list query shape (Issue #48).
 *
 * `status` filtering is optional and, when given, must be one of the 5
 * recognized statuses — reuses the same enum as changeIssueStatusSchema
 * rather than re-deriving it, since it's the same underlying vocabulary
 * for a different purpose (filtering, not transitioning).
 */
const searchTextSchema = z
  .string()
  .superRefine((value, ctx) => {
    const problem = searchTextProblem(value);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  })
  .transform((value) => value.trim());

const bboxSchema = z.string().transform((raw, ctx) => {
  const tuple = parseBbox(raw);
  const problem = tuple ? bboxProblem(tuple) : "bbox must be four numbers: west,south,east,north";
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    return z.NEVER;
  }
  return tuple;
});

/**
 * Public Issue discovery query (Issues #40/#48/#41) — contract:
 * docs/architecture/issue-discovery-contract.md.
 *
 * All parameters are optional and combinable. A recognized parameter with
 * an invalid value is a 400, never clamped or dropped. `category` and
 * `severity` are the canonical vocabularies (domain/issue-classification.js);
 * `q` and `bbox` rules live in domain/issue-search.js so the service layer
 * enforces the same definition. `bbox` parses to
 * [west, south, east, north].
 */
export const listIssuesQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ISSUE_STATUSES).optional(),
  category: z.enum(ISSUE_CATEGORY_VALUES).optional(),
  severity: z.enum(ISSUE_SEVERITY_VALUES).optional(),
  q: searchTextSchema.optional(),
  bbox: bboxSchema.optional(),
});

/**
 * Query for the EXPERT needs-attention queues (#148). `queue` is required: a
 * queue is chosen explicitly, never defaulted. Page/limit are the shared pair.
 */
export const attentionQueueQuerySchema = paginationQuerySchema.extend({
  queue: z.enum(ATTENTION_QUEUES),
});


/** URL parameter shape for a dispute-specific operation. */
export const issueDisputeIdParamSchema = z.object({
  disputeId: objectIdString,
});
