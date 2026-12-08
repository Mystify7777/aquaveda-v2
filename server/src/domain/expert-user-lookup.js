/**
 * Expert grantee lookup query contract (#304).
 * Names use a case-insensitive prefix and matching collation index.
 */
export const USER_LOOKUP_MIN_LENGTH = 2;
export const USER_LOOKUP_MAX_LENGTH = 80;
export const USER_LOOKUP_DEFAULT_LIMIT = 10;
export const USER_LOOKUP_MAX_LIMIT = 20;

export function normalizeUserLookupQuery(value) {
  return String(value ?? "").normalize("NFC").replace(/\\s+/g, " ").trim();
}

export function buildUserLookupFilter(q) {
  return { name: { $gte: q, $lt: q + "\\uffff" } };
}

export function userLookupPage(items, total, page, limit) {
  return { items, page, limit, total, totalPages: limit > 0 ? Math.ceil(total / limit) : 0 };
}
