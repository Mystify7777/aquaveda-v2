import { z } from "zod";
import {
  USER_LOOKUP_DEFAULT_LIMIT,
  USER_LOOKUP_MAX_LENGTH,
  USER_LOOKUP_MAX_LIMIT,
  USER_LOOKUP_MIN_LENGTH,
  normalizeUserLookupQuery,
} from "../domain/expert-user-lookup.js";

const positiveInteger = (fallback, max) =>
  z.coerce.number().int().min(1).max(max).default(fallback);

export const expertUserLookupQuerySchema = z.object({
  q: z.string().max(500).transform(normalizeUserLookupQuery).pipe(
    z.string().min(USER_LOOKUP_MIN_LENGTH).max(USER_LOOKUP_MAX_LENGTH),
  ),
  page: positiveInteger(1, 1000),
  limit: positiveInteger(USER_LOOKUP_DEFAULT_LIMIT, USER_LOOKUP_MAX_LIMIT),
}).strict();
