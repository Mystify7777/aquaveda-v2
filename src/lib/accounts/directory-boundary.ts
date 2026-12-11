import { ApiError } from "@/lib/api/client";
import type {
  AdminAccountEntry,
  AdminAccountRestriction,
  AdminDirectoryPage,
  DirectoryRole,
} from "@/lib/api/types/accounts";

import { DIRECTORY_ROLES } from "./directory-contract";

/**
 * API boundary for the Admin directory (#294). The response is UNTRUSTED data: a legacy persisted record can lack a field
 * (the backend now sends an explicit `null` instead of dropping the key, but this module must not depend on that) and a
 * different backend version can send something this build does not know. Parsing here means the rest of the UI works with
 * what the runtime actually guarantees, and one bad record can never take the whole directory down.
 *
 * Rules (the backend stays authoritative; nothing is invented or coerced into a valid-looking value):
 *  - `role`: one of the contract's roles, otherwise `null` (rendered "Unknown role"; no governance actions are offered).
 *  - `accountState`: a non-empty string as sent (a state this build does not know still reads sensibly), otherwise `null`
 *    (rendered "Unknown state", neutral tone). It is NEVER defaulted to ACTIVE.
 *  - An entry that cannot be represented safely is OMITTED and COUNTED (`omitted`), never silently dropped: no usable `id`,
 *    or a `restriction` that is missing or malformed (explicit `null` is the only "unrestricted"; see `parseRestriction`).
 *  - Display text/dates degrade to "" / null; booleans are `=== true`.
 *  - A response whose envelope is unusable is a "response" ApiError: no `items` array, or paging that breaks the contract
 *    (integers: page >= 1, limit >= 1, total >= 0, totalPages >= 0, `totalPages === ceil(total / limit)`, and no more items
 *    than `limit` or `total`).
 */
type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const RESTRICTION_KINDS = ["TEMPORARY", "INDEFINITE"] as const;

type RestrictionParse = { ok: true; value: AdminAccountRestriction | null } | { ok: false };

/**
 * FAIL CLOSED. The backend always sends the `restriction` key: an explicit `null` means "no restriction". A key that is
 * MISSING is an incomplete response, not the same fact, and must never be read as "unrestricted": showing a possibly
 * suspended or muted account as unrestricted would mislead an Admin. So: `null` -> no restriction; a valid object -> that
 * restriction; missing / malformed -> not ok (the entry is omitted and counted).
 */
function parseRestriction(raw: unknown): RestrictionParse {
  if (raw === null) return { ok: true, value: null };
  if (!isRecord(raw)) return { ok: false }; // includes `undefined` (missing key)
  const kind = (RESTRICTION_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as AdminAccountRestriction["kind"]) : null;
  if (kind === null) return { ok: false };
  return {
    ok: true,
    value: { kind, expiresAt: nonEmpty(raw.expiresAt), safeReason: nonEmpty(raw.safeReason), lapsed: raw.lapsed === true },
  };
}

/** One entry, or `null` when it cannot be represented safely (see the rules above). */
export function normalizeAccountEntry(raw: unknown): AdminAccountEntry | null {
  if (!isRecord(raw)) return null;
  const id = nonEmpty(raw.id);
  if (id === null) return null;
  const restriction = parseRestriction(raw.restriction);
  if (!restriction.ok) return null;
  return {
    id,
    name: text(raw.name),
    email: text(raw.email),
    role: (DIRECTORY_ROLES as readonly unknown[]).includes(raw.role) ? (raw.role as DirectoryRole) : null,
    registeredAt: text(raw.registeredAt),
    accountState: nonEmpty(raw.accountState),
    accountStateChangedAt: nonEmpty(raw.accountStateChangedAt),
    deletionPending: raw.deletionPending === true,
    deletionRequestedAt: nonEmpty(raw.deletionRequestedAt),
    restriction: restriction.value,
  };
}

const unexpected = (what: string) => new ApiError(`The server returned an unexpected ${what} response.`, "response");

export function parseAccountEntry(raw: unknown): AdminAccountEntry {
  const entry = normalizeAccountEntry(raw);
  if (entry === null) throw unexpected("account");
  return entry;
}

export function parseDirectoryPage(raw: unknown): AdminDirectoryPage {
  if (!isRecord(raw) || !Array.isArray(raw.items)) throw unexpected("account directory");
  const { page, limit, total, totalPages } = raw;
  const integerAtLeast = (n: unknown, min: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= min;
  if (!integerAtLeast(page, 1) || !integerAtLeast(limit, 1) || !integerAtLeast(total, 0) || !integerAtLeast(totalPages, 0)) {
    throw unexpected("account directory");
  }
  // The server computes totalPages = ceil(total / limit); a response that disagrees with itself cannot be trusted.
  if (totalPages !== Math.ceil(total / limit) || raw.items.length > limit || raw.items.length > total) {
    throw unexpected("account directory");
  }
  const items = raw.items.map(normalizeAccountEntry).filter((e): e is AdminAccountEntry => e !== null);
  const omitted = raw.items.length - items.length;
  return {
    items,
    page,
    limit,
    total,
    totalPages,
    ...(omitted > 0 ? { omitted } : {}),
  };
}
