import { describe, it, expect } from "vitest";

import { NEXT_ACTION_COPY } from "@/lib/issues/progress";
import { UNAVAILABLE_ACTION_HINT, pendingOfferText, unavailableActionHint } from "@/lib/issues/workflow-context";

describe("unavailableActionHint", () => {
  it("has exactly one entry per public nextAction (exhaustive)", () => {
    expect(Object.keys(UNAVAILABLE_ACTION_HINT).sort()).toEqual(Object.keys(NEXT_ACTION_COPY).sort());
  });

  it("verified, null and undefined produce no hint", () => {
    expect(unavailableActionHint("verified")).toBeNull();
    expect(unavailableActionHint(null)).toBeNull();
    expect(unavailableActionHint(undefined)).toBeNull();
  });

  it("every other nextAction has non-empty copy that mentions no pending/offer/grantee state", () => {
    for (const [key, text] of Object.entries(UNAVAILABLE_ACTION_HINT)) {
      if (key === "verified") continue;
      expect(text, key).toBeTruthy();
      expect(text!, key).not.toMatch(/pending|offer|grantee|invited|asked/i);
    }
  });

  it("is a function of nextAction alone: same input, same copy", () => {
    expect(unavailableActionHint("awaiting_responsible_party")).toBe(unavailableActionHint("awaiting_responsible_party"));
    expect(unavailableActionHint("awaiting_start")).toBe(unavailableActionHint("work_in_progress"));
  });
});

describe("pendingOfferText", () => {
  it("names the grantor only when the server sent one", () => {
    expect(pendingOfferText({ grantor: { _id: "e1", name: "Dev Expert", role: "EXPERT" } })).toMatch(/^Dev Expert offered you/);
    expect(pendingOfferText({ grantor: null })).toMatch(/^You were offered/);
    expect(pendingOfferText(null)).toMatch(/^You were offered/);
  });
});
