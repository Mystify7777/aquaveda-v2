import { describe, expect, it } from "vitest";

import { normalizeAccountEntry, parseAccountEntry, parseDirectoryPage } from "@/lib/accounts/directory-boundary";
import { ApiError } from "@/lib/api/client";

const valid = (extra: Record<string, unknown> = {}) => ({
  id: "a1",
  name: "Mira",
  email: "mira@example.test",
  role: "USER",
  registeredAt: "2026-01-02T03:04:05.000Z",
  accountState: "ACTIVE",
  accountStateChangedAt: null,
  deletionPending: false,
  deletionRequestedAt: null,
  restriction: null,
  ...extra,
});
const page = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, page: 1, limit: 20, total: items.length, totalPages: 1, ...extra });

describe("normalizeAccountEntry", () => {
  it("a valid entry is returned unchanged", () => {
    expect(normalizeAccountEntry(valid())).toEqual(valid());
    for (const role of ["USER", "EXPERT", "ADMIN"]) expect(normalizeAccountEntry(valid({ role }))?.role).toBe(role);
    for (const accountState of ["ACTIVE", "MUTED", "HARD_SUSPENDED", "DELETION_PENDING", "PERMANENTLY_DELETED"]) {
      expect(normalizeAccountEntry(valid({ accountState }))?.accountState).toBe(accountState);
    }
  });

  it("a missing key, null, empty and non-string account state all become null: NEVER defaulted to ACTIVE", () => {
    const { accountState: _omit, ...withoutKey } = valid();
    void _omit;
    for (const raw of [withoutKey, valid({ accountState: null }), valid({ accountState: "" }), valid({ accountState: "  " }), valid({ accountState: 7 }), valid({ accountState: {} })]) {
      expect(normalizeAccountEntry(raw)?.accountState).toBeNull();
    }
  });

  it("an unknown non-empty account state is kept as sent (a newer backend state still reads sensibly)", () => {
    expect(normalizeAccountEntry(valid({ accountState: "PENDING_REVIEW" }))?.accountState).toBe("PENDING_REVIEW");
  });

  it("an absent, empty or unrecognised role becomes null (and is never coerced to USER)", () => {
    const { role: _r, ...withoutRole } = valid();
    void _r;
    for (const raw of [withoutRole, valid({ role: null }), valid({ role: "" }), valid({ role: "ROOT" }), valid({ role: "user" }), valid({ role: 1 })]) {
      expect(normalizeAccountEntry(raw)?.role).toBeNull();
    }
  });

  it("an entry that cannot be represented safely is rejected: not an object, no usable id, or a malformed restriction", () => {
    for (const raw of [null, undefined, "x", 5, [], {}, valid({ id: "" }), valid({ id: 7 }), valid({ restriction: "oops" }), valid({ restriction: { kind: "WEIRD" } }), valid({ restriction: {} })]) {
      expect(normalizeAccountEntry(raw)).toBeNull();
    }
  });

  it("a valid restriction is kept; display text and booleans degrade without inventing values", () => {
    const e = normalizeAccountEntry(valid({ name: undefined, email: 3, registeredAt: null, deletionPending: "yes", restriction: { kind: "TEMPORARY", expiresAt: "2026-02-01T00:00:00.000Z", safeReason: null, lapsed: true } }));
    expect(e).toMatchObject({ name: "", email: "", registeredAt: "", deletionPending: false });
    expect(e?.restriction).toEqual({ kind: "TEMPORARY", expiresAt: "2026-02-01T00:00:00.000Z", safeReason: null, lapsed: true });
  });
});

describe("restriction fails CLOSED: only an explicit null means unrestricted", () => {
  it("explicit null is accepted as 'no restriction'", () => {
    expect(normalizeAccountEntry(valid({ restriction: null }))?.restriction).toBeNull();
  });

  it("a MISSING restriction key omits the entry (an incomplete response is not 'unrestricted')", () => {
    const { restriction: _drop, ...withoutKey } = valid();
    void _drop;
    expect(normalizeAccountEntry(withoutKey)).toBeNull();
    expect(normalizeAccountEntry(valid({ restriction: undefined }))).toBeNull();
    const parsed = parseDirectoryPage(page([valid(), withoutKey, valid({ id: "a2" })]));
    expect(parsed.items.map((i) => i.id)).toEqual(["a1", "a2"]);
    expect(parsed.omitted).toBe(1);
  });

  it("malformed restriction values are omitted (not an object, wrong kind, no kind, array, string)", () => {
    for (const restriction of ["oops", 5, true, [], {}, { kind: "WEIRD" }, { kind: null }, { expiresAt: "2026-01-01T00:00:00.000Z" }]) {
      expect(normalizeAccountEntry(valid({ restriction }))).toBeNull();
    }
  });

  it("a valid restriction is kept", () => {
    expect(normalizeAccountEntry(valid({ restriction: { kind: "INDEFINITE", expiresAt: null, safeReason: "Policy", lapsed: false } }))?.restriction).toEqual({
      kind: "INDEFINITE", expiresAt: null, safeReason: "Policy", lapsed: false,
    });
  });
});

describe("parseDirectoryPage", () => {
  it("a good page passes through with no `omitted` key", () => {
    const parsed = parseDirectoryPage(page([valid(), valid({ id: "a2" })]));
    expect(parsed.items).toHaveLength(2);
    expect("omitted" in parsed).toBe(false);
  });

  it("one malformed entry does not take the page down: the rest is returned and the loss is COUNTED", () => {
    const parsed = parseDirectoryPage(page([valid(), { nope: true }, valid({ id: "a3", restriction: { kind: "X" } }), valid({ id: "a4", accountState: null })]));
    expect(parsed.items.map((i) => i.id)).toEqual(["a1", "a4"]);
    expect(parsed.omitted).toBe(2);
    expect(parsed.items[1].accountState).toBeNull();
  });

  it("pagination must satisfy the contract: integers, page >= 1, limit >= 1, total >= 0, totalPages >= 0, totalPages == ceil(total/limit)", () => {
    const base = { items: [], page: 1, limit: 20, total: 0, totalPages: 0 };
    const bad: Record<string, unknown>[] = [
      { page: -1 }, { page: 0 }, { page: 1.5 }, { limit: 0 }, { limit: -5 }, { limit: 2.5 }, { total: -10 }, { total: 1.5 },
      { totalPages: -1 }, { totalPages: 1.5 }, { page: "1" }, { limit: null }, { total: undefined }, { totalPages: Infinity },
      { total: 45, totalPages: 2 }, // 45 / 20 -> 3 pages, not 2
      { total: 0, totalPages: 1 },
    ];
    for (const override of bad) {
      expect(() => parseDirectoryPage({ ...base, ...override }), JSON.stringify(override)).toThrowError(ApiError);
    }
  });

  it("a page may not carry more items than its limit or than the total", () => {
    expect(() => parseDirectoryPage(page([valid(), valid({ id: "a2" })], { limit: 1, total: 2, totalPages: 2 }))).toThrowError(ApiError);
    expect(() => parseDirectoryPage(page([valid(), valid({ id: "a2" })], { limit: 20, total: 1, totalPages: 1 }))).toThrowError(ApiError);
  });

  it("legitimate edge cases still parse: empty result, last partial page, and a past-the-end page", () => {
    expect(parseDirectoryPage({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 }).items).toEqual([]);
    expect(parseDirectoryPage(page([valid()], { page: 3, limit: 20, total: 41, totalPages: 3 })).items).toHaveLength(1);
    expect(parseDirectoryPage({ items: [], page: 9, limit: 20, total: 41, totalPages: 3 }).page).toBe(9);
  });

  it("an unusable envelope is a 'response' ApiError, not a crash later in rendering", () => {
    for (const raw of [null, undefined, "x", {}, { items: "no" }, { ...page([]), total: "9" }, { ...page([]), page: undefined }, { ...page([]), totalPages: NaN }]) {
      expect(() => parseDirectoryPage(raw)).toThrowError(ApiError);
      try {
        parseDirectoryPage(raw);
      } catch (e) {
        expect((e as ApiError).kind).toBe("response");
      }
    }
  });
});

describe("parseAccountEntry (detail)", () => {
  it("returns a valid entry and rejects an unusable one", () => {
    expect(parseAccountEntry(valid()).id).toBe("a1");
    expect(() => parseAccountEntry({})).toThrowError(ApiError);
  });
});
