import { describe, it, expect } from "vitest";

import { EMPTY_KNOWLEDGE_DRAFT, validateKnowledgeDraft } from "@/lib/knowledge/draft-validation";

describe("validateKnowledgeDraft", () => {
  it("returns a trimmed payload with canonical taxonomy fields", () => {
    expect(validateKnowledgeDraft({ title: " Drip irrigation ", body: " Steps... ", category: " water_conservation ", topics: [" water_reuse ", "water_reuse"], region: " Bihar " })).toEqual({
      ok: true,
      payload: { title: "Drip irrigation", body: "Steps...", category: "water_conservation", topics: ["water_reuse"], region: "Bihar" },
    });
  });

  it("flags both required fields when empty", () => {
    const r = validateKnowledgeDraft(EMPTY_KNOWLEDGE_DRAFT);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["body", "category", "region", "title", "topics"]);
  });

  it("requires at least one Topic and a non-empty Region", () => {
    const missingTopics = validateKnowledgeDraft({
      title: "Title",
      body: "Body",
      category: "other",
      topics: [],
      region: "Bihar",
    });
    expect(missingTopics).toEqual({
      ok: false,
      errors: { topics: "At least one topic is required." },
    });

    const missingRegion = validateKnowledgeDraft({
      title: "Title",
      body: "Body",
      category: "other",
      topics: ["water_reuse"],
      region: "   ",
    });
    expect(missingRegion).toEqual({
      ok: false,
      errors: { region: "Region is required." },
    });
  });

  it("treats whitespace-only values as empty", () => {
    const r = validateKnowledgeDraft({ title: "  ", body: "\n\t", category: "", topics: [], region: "" });
    expect(r.ok).toBe(false);
  });
});
