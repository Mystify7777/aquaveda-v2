import { z } from "zod";
import { objectIdString } from "./shared/objectId.js";
import { paginationQuerySchema } from "./shared/pagination.js";
import { loginSchema } from "./auth.validation.js";

/**
 * Suspension-appeal request shapes (ADR-0015). Free text is validated for SHAPE here (strings, strict keys); the
 * normalization and length bounds are the service's (ADR-0007 note rules), so direct service callers get them too.
 */
export const appealCredentialsSchema = loginSchema.strict();

export const submitAppealSchema = loginSchema.extend({ statement: z.string() }).strict();

export const appealIdParamsSchema = z.object({ userId: objectIdString, appealId: objectIdString });

export const acceptAppealSchema = z
  .object({
    note: z.string().optional(),
    remediation: z
      .object({ requested: z.boolean(), instructions: z.string().optional() })
      .strict()
      .optional(),
  })
  .strict();

export const rejectAppealSchema = z.object({ note: z.string() }).strict();

export const appealQueueQuerySchema = paginationQuerySchema.extend({ status: z.literal("OPEN").optional() }).strict();
