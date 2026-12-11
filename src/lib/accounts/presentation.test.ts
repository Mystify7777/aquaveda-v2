import { describe, expect, it } from "vitest";

import {
  actionLabel,
  deletionSummary,
  restrictionSummary,
  roleLabel,
  stateLabel,
  stateTone,
  transitionStateLabel,
} from "@/lib/accounts/presentation";

describe("labels", () => {
  it("covers every account state, role and governance action; unknown values degrade safely", () => {
    expect(stateLabel("HARD_SUSPENDED")).toBe("Suspended");
    expect(stateLabel("DELETION_PENDING")).toBe("Deletion pending");
    expect(roleLabel("ADMIN")).toBe("Admin");
    expect(actionLabel("MUTE_LIFTED")).toBe("Mute lifted");
    expect(actionLabel("EXPERT_REVOKED")).toBe("Expert status revoked");
    expect(actionLabel("SOMETHING_NEW")).toBe("Something new");
    expect(stateLabel("toString")).toBe("Tostring"); // no prototype-key lookups
    expect(transitionStateLabel("EXPERT")).toBe("Expert");
    expect(transitionStateLabel("MUTED")).toBe("Muted");
  });

  it("state tone never relies on a single unknown default", () => {
    expect(stateTone("ACTIVE")).toBe("verified");
    expect(stateTone("MUTED")).toBe("warning");
    expect(stateTone("HARD_SUSPENDED")).toBe("critical");
    expect(stateTone("PERMANENTLY_DELETED")).toBe("outline");
  });
});

describe("untrusted values (#294): labels and tone never throw and never print undefined/null", () => {
  const absent: unknown[] = [undefined, null, "", "   ", 0, false, {}, [], 42];

  it.each([
    ["roleLabel", roleLabel, "Unknown role"],
    ["stateLabel", stateLabel, "Unknown state"],
    ["actionLabel", actionLabel, "Unknown action"],
    ["transitionStateLabel", transitionStateLabel, "Unknown state"],
  ] as const)("%s: absent / null / empty / non-string -> the explicit neutral fallback", (_name, fn, fallback) => {
    for (const value of absent) expect(fn(value)).toBe(fallback);
  });

  it("an unknown NON-EMPTY string is still humanized (a newer backend value reads sensibly)", () => {
    expect(roleLabel("MODERATOR")).toBe("Moderator");
    expect(stateLabel("PENDING_REVIEW")).toBe("Pending review");
    expect(actionLabel("SOMETHING_NEW")).toBe("Something new");
    expect(transitionStateLabel("  EXPERT ")).toBe("Expert");
  });

  it("every supported role and account state keeps its exact label", () => {
    expect([roleLabel("USER"), roleLabel("EXPERT"), roleLabel("ADMIN")]).toEqual(["User", "Expert", "Admin"]);
    expect(
      ["ACTIVE", "MUTED", "HARD_SUSPENDED", "DELETION_PENDING", "PERMANENTLY_DELETED"].map(stateLabel),
    ).toEqual(["Active", "Muted", "Suspended", "Deletion pending", "Permanently deleted"]);
  });

  it("no helper ever returns the literal text 'undefined' or 'null'", () => {
    for (const fn of [roleLabel, stateLabel, actionLabel, transitionStateLabel]) {
      for (const value of absent) expect(fn(value)).not.toMatch(/undefined|null/i);
    }
  });

  it("stateTone: unknown, absent and malformed values are NEUTRAL, known ones are unchanged", () => {
    for (const value of [...absent, "WEIRD", "active", "Suspended"]) expect(stateTone(value)).toBe("outline");
    expect(stateTone("ACTIVE")).toBe("verified");
    expect(stateTone("DELETION_PENDING")).toBe("warning");
    expect(stateTone("HARD_SUSPENDED")).toBe("critical");
  });
});

describe("restrictionSummary / deletionSummary", () => {
  it("null when unrestricted", () => {
    expect(restrictionSummary(null)).toBeNull();
    expect(deletionSummary({ deletionPending: false, deletionRequestedAt: null })).toBeNull();
  });

  it("indefinite, temporary and lapsed", () => {
    expect(restrictionSummary({ kind: "INDEFINITE", expiresAt: null, safeReason: null, lapsed: false })).toBe("No end date");
    expect(restrictionSummary({ kind: "TEMPORARY", expiresAt: "2026-11-24T07:29:00.000Z", safeReason: null, lapsed: false })).toBe(
      "Until Nov 24, 2026, 7:29 AM UTC",
    );
    expect(restrictionSummary({ kind: "TEMPORARY", expiresAt: "2026-11-24T05:28:00.000Z", safeReason: null, lapsed: true })).toBe(
      "Expired Nov 24, 2026, 5:28 AM UTC; not yet lifted",
    );
  });

  it("deletion pending with and without a timestamp", () => {
    expect(deletionSummary({ deletionPending: true, deletionRequestedAt: "2026-11-23T10:00:00.000Z" })).toBe("Deletion requested Nov 23, 2026");
    expect(deletionSummary({ deletionPending: true, deletionRequestedAt: null })).toBe("Deletion pending");
  });
});
