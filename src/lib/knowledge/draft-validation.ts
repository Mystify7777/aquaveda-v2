import type { CreateKnowledgePayload } from "@/lib/api/types/knowledge";

export interface KnowledgeDraftValues {
  title: string;
  body: string;
  category: string;
  topics: string[];
  region: string;
}

export type KnowledgeDraftField = keyof KnowledgeDraftValues;
export type KnowledgeDraftErrors = Partial<Record<KnowledgeDraftField, string>>;

export const EMPTY_KNOWLEDGE_DRAFT: KnowledgeDraftValues = { title: "", body: "", category: "", topics: [], region: "" };

/**
 * Advisory frontend-boundary validation mirroring server
 * createKnowledgeSchema (title/body/Category/Topic/Region required, trimmed).
 * The backend remains authoritative.
 */
export function validateKnowledgeDraft(
  values: KnowledgeDraftValues,
): { ok: true; payload: CreateKnowledgePayload } | { ok: false; errors: KnowledgeDraftErrors } {
  const title = values.title.trim();
  const body = values.body.trim();
  const category = values.category.trim();
  const topics = [...new Set(values.topics.map((topic) => topic.trim()).filter(Boolean))];
  const region = values.region.trim();
  const errors: KnowledgeDraftErrors = {};
  if (!title) errors.title = "Title is required.";
  if (!body) errors.body = "Body is required.";
  if (!category) errors.category = "Category is required.";
  if (topics.length === 0) errors.topics = "At least one topic is required.";
  if (!region) errors.region = "Region is required.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, payload: { title, body, category, topics, region } };
}
