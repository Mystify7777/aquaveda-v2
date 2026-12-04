import { Knowledge } from "../models/Knowledge.js";
// Model-registration side effect only — see issue.service.js's
// identical import for the full explanation.
import "../models/User.js";
import {
  notFound,
  forbidden,
  invalidState,
  stateRace,
  DomainError,
  DomainErrorCode,
} from "./errors.js";
import { requireActor, requireRole } from "./authorization.js";
import {
  getAssignableCategory,
  getAssignableTopic,
  getActiveCategories,
  getActiveTopics,
} from "../domain/knowledge-taxonomy.js";
import { hasCompletePublicKnowledgeMetadata } from "../domain/knowledge-migration.js";
import {
  REGION_ALIASES,
  normalizeRegionBase,
  normalizeRegionDisplayVariant,
  normalizeRegionKey,
} from "../domain/region-normalization.js";
import { toWorkflowKnowledgeDTO, toWorkflowKnowledgeSummaryDTO } from "./knowledge.dto.js";

/**
 * Knowledge domain service.
 *
 * Implements createKnowledge, submitForReview, approve, reject, and
 * revise per ADR-0004 (moderation lifecycle) and ADR-0005/0006 (embedded
 * review history, conditional atomic transitions).
 *
 * Same actor-context and validation-boundary assumptions as
 * issue.service.js — see that file's header comment; not repeated here.
 */

function wrapMongooseValidationError(err) {
  if (err.name === "ValidationError" || err.name === "CastError") {
    return new DomainError(DomainErrorCode.VALIDATION_FAILED, err.message, {
      cause: err.name,
    });
  }
  return err;
}

// Public-read attribution: name/role only. See issue.service.js's
// identical constant for the full rationale.
const PUBLIC_ACTOR_FIELDS = "_id name role";

function resolveCanonicalCategory(value) {
  if (typeof value !== "string") return null;
  const term = getAssignableCategory(value);
  return term && value === term.slug ? term : null;
}

function resolveCanonicalTopic(value) {
  if (typeof value !== "string") return null;
  const term = getAssignableTopic(value);
  return term && value === term.slug ? term : null;
}

/**
 * Public-approval discovery invariant (Issue #282 / ADR-0011).
 *
 * Approved Knowledge must expose exactly one active Category, at least one
 * active Topic, and a non-empty Region display value. This is intentionally
 * enforced at the service boundary as well as Zod because services are
 * directly callable by tests, scripts, and other trusted code paths.
 */
export function assertCompletePublicKnowledgeMetadata({ category, topics, region } = {}) {
  const resolvedCategory = resolveCanonicalCategory(category);
  if (!resolvedCategory) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "category must be exactly one active canonical taxonomy value",
      { field: "category" },
    );
  }

  if (!Array.isArray(topics) || topics.length === 0) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "at least one active canonical topic is required",
      { field: "topics" },
    );
  }

  const seenTopics = new Set();
  for (const rawTopic of topics) {
    const resolvedTopic = resolveCanonicalTopic(rawTopic);
    if (!resolvedTopic) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "topics must contain only active canonical taxonomy values",
        { field: "topics", value: rawTopic },
      );
    }
    seenTopics.add(resolvedTopic.slug);
  }

  if (seenTopics.size === 0) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "at least one active canonical topic is required",
      { field: "topics" },
    );
  }

  if (typeof region !== "string" || region.trim().length === 0) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "region is required and must be non-empty",
      { field: "region" },
    );
  }

  return {
    category: resolvedCategory.slug,
    topics: [...seenTopics],
    // Region is user-facing display text. Only regionKey is normalized.
    region,
  };
}

/**
 * createKnowledge(actorContext, payload)
 *
 * payload: { title, body, category, topics, region }.
 * Category and Topics must be ACTIVE canonical taxonomy slugs and Region must
 * be non-empty. Region remains a display value and regionKey is derived server-side.
 * Lifecycle, author, reviewHistory, and derived fields are server-owned.
 */
export async function createKnowledge(actorContext, payload) {
  requireActor(actorContext);

  const category = resolveCanonicalCategory(payload?.category);
  if (!category) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "category must be an active canonical taxonomy value",
      { field: "category" },
    );
  }

  if (!Array.isArray(payload?.topics)) {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "topics must be a required array of canonical taxonomy slugs",
      { field: "topics" },
    );
  }

  const rawTopics = payload.topics;
  const topics = [];
  const seenTopics = new Set();
  for (const rawTopic of rawTopics) {
    const topic = resolveCanonicalTopic(rawTopic);
    if (!topic) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "topics must contain only active canonical taxonomy values",
        { field: "topics", value: rawTopic },
      );
    }
    if (!seenTopics.has(topic.slug)) {
      seenTopics.add(topic.slug);
      topics.push(topic.slug);
    }
  }

  const region = typeof payload?.region === "string" ? payload.region : "";
  const completeMetadata = assertCompletePublicKnowledgeMetadata({
    category: category.slug,
    topics,
    region,
  });
  const regionKey = normalizeRegionKey(completeMetadata.region);

  try {
    const knowledge = await Knowledge.create({
      title: payload.title,
      body: payload.body,
      region: completeMetadata.region,
      regionKey,
      category: completeMetadata.category,
      topics: completeMetadata.topics,
      author: actorContext.id,
      status: "draft",
      reviewHistory: [],
    });
    return knowledge;
  } catch (err) {
    throw wrapMongooseValidationError(err);
  }
}

/**
 * submitForReview(actorContext, knowledgeId)
 *
 * draft -> pending_review, author-only, no reviewHistory entry appended
 * (submission is not a review decision).
 */
export async function submitForReview(actorContext, knowledgeId) {
  requireActor(actorContext);

  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId);
  } catch (err) {
    // Malformed knowledgeId -> raw Mongoose CastError, translated to the
    // same DomainError contract as every other failure mode. Once this
    // read succeeds (even with null), the id's shape is confirmed valid
    // for the rest of this function.
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }

  if (knowledge.status !== "draft") {
    // Described as a failed state precondition, not coupled to an
    // "invalid transition" specific error name — this is the same
    // INVALID_STATE code used everywhere a document isn't in the state
    // an operation requires, whether or not the concept of a "transition
    // graph" is even the right mental model for that operation.
    throw invalidState(
      `submitForReview requires status "draft", found "${knowledge.status}"`,
      { expected: "draft", actual: knowledge.status },
    );
  }

  if (String(knowledge.author) !== String(actorContext.id)) {
    throw forbidden(
      "only the author may submit a Knowledge article for review",
    );
  }

  assertCompletePublicKnowledgeMetadata({
    category: knowledge.category,
    topics: knowledge.topics,
    region: knowledge.region,
  });

  const updated = await Knowledge.findOneAndUpdate(
    { _id: knowledgeId, status: "draft" },
    { $set: { status: "pending_review" } },
    { new: true, runValidators: true },
  );

  if (updated) return updated;

  const stillExists = await Knowledge.exists({ _id: knowledgeId });
  if (!stillExists) {
    throw notFound(
      `Knowledge ${knowledgeId} was deleted before submission completed`,
    );
  }
  throw stateRace(
    `Knowledge ${knowledgeId} status changed before submission could be applied`,
    { expectedStatus: "draft", targetStatus: "pending_review" },
  );
}

/**
 * approve(actorContext, knowledgeId)
 *
 * pending_review -> approved. EXPERT only, actor !== author.
 */
export async function approve(actorContext, knowledgeId) {
  requireActor(actorContext);

  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId);
  } catch (err) {
    // Malformed knowledgeId -> raw Mongoose CastError, translated to the
    // same DomainError contract as every other failure mode. Once this
    // read succeeds (even with null), the id's shape is confirmed valid
    // for the rest of this function.
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }

  if (knowledge.status !== "pending_review") {
    throw invalidState(
      `approve requires status "pending_review", found "${knowledge.status}"`,
      { expected: "pending_review", actual: knowledge.status },
    );
  }

  requireRole(actorContext, "EXPERT");

  if (String(knowledge.author) === String(actorContext.id)) {
    throw forbidden("an author may not approve their own Knowledge submission");
  }

  assertCompletePublicKnowledgeMetadata({
    category: knowledge.category,
    topics: knowledge.topics,
    region: knowledge.region,
  });

  const now = new Date();
  const updated = await Knowledge.findOneAndUpdate(
    { _id: knowledgeId, status: "pending_review" },
    {
      $set: { status: "approved" },
      $push: {
        reviewHistory: {
          decision: "approved",
          reviewer: actorContext.id,
          timestamp: now,
        },
      },
    },
    { new: true, runValidators: true },
  );

  if (updated) return updated;

  const stillExists = await Knowledge.exists({ _id: knowledgeId });
  if (!stillExists) {
    throw notFound(
      `Knowledge ${knowledgeId} was deleted before approval completed`,
    );
  }
  throw stateRace(
    `Knowledge ${knowledgeId} status changed before approval could be applied`,
    { expectedStatus: "pending_review", targetStatus: "approved" },
  );
}

/**
 * reject(actorContext, knowledgeId, feedback)
 *
 * pending_review -> rejected. EXPERT only, actor !== author, feedback
 * required and non-empty.
 */
export async function reject(actorContext, knowledgeId, feedback) {
  requireActor(actorContext);

  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId);
  } catch (err) {
    // Malformed knowledgeId -> raw Mongoose CastError, translated to the
    // same DomainError contract as every other failure mode. Once this
    // read succeeds (even with null), the id's shape is confirmed valid
    // for the rest of this function.
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }

  if (knowledge.status !== "pending_review") {
    throw invalidState(
      `reject requires status "pending_review", found "${knowledge.status}"`,
      { expected: "pending_review", actual: knowledge.status },
    );
  }

  requireRole(actorContext, "EXPERT");

  if (String(knowledge.author) === String(actorContext.id)) {
    throw forbidden("an author may not reject their own Knowledge submission");
  }

  // Feedback is a domain precondition, checked in application code before
  // the write is even attempted — not left solely to Zod (API layer,
  // doesn't exist yet) or the Mongoose subdocument validator (defense in
  // depth, per Knowledge.js's own comment on this exact check).
  if (typeof feedback !== "string" || feedback.trim().length === 0) {
    throw invalidState("rejection requires non-empty feedback", { feedback });
  }

  const now = new Date();
  const updated = await Knowledge.findOneAndUpdate(
    { _id: knowledgeId, status: "pending_review" },
    {
      $set: { status: "rejected" },
      $push: {
        reviewHistory: {
          decision: "rejected",
          reviewer: actorContext.id,
          feedback,
          timestamp: now,
        },
      },
    },
    { new: true, runValidators: true },
  );

  if (updated) return updated;

  const stillExists = await Knowledge.exists({ _id: knowledgeId });
  if (!stillExists) {
    throw notFound(
      `Knowledge ${knowledgeId} was deleted before rejection completed`,
    );
  }
  throw stateRace(
    `Knowledge ${knowledgeId} status changed before rejection could be applied`,
    { expectedStatus: "pending_review", targetStatus: "rejected" },
  );
}

/**
 * revise(actorContext, knowledgeId, updatedContent)
 *
 * rejected -> draft, author-only. Optional title/body/category/topics/region
 * changes are applied after validating supplied taxonomy identities. Existing
 * taxonomy is retained when its field is omitted; a legacy record without a
 * Category must supply one. regionKey is recomputed from the resulting Region.
 * Author, reviewHistory, status, and derived fields remain server-owned.
 */
export async function revise(actorContext, knowledgeId, updatedContent) {
  requireActor(actorContext);

  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId);
  } catch (err) {
    // A malformed id is translated to the shared validation contract.
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge) throw notFound(`Knowledge ${knowledgeId} not found`);

  if (knowledge.status !== "rejected") {
    throw invalidState(
      `revise requires status "rejected", found "${knowledge.status}"`,
      { expected: "rejected", actual: knowledge.status },
    );
  }

  if (String(knowledge.author) !== String(actorContext.id)) {
    throw forbidden("only the author may revise a rejected Knowledge submission");
  }

  const content = updatedContent ?? {};
  const allowedFields = {};

  if (typeof content.title === "string") allowedFields.title = content.title;
  if (typeof content.body === "string") allowedFields.body = content.body;

  let categorySlug;
  if (Object.prototype.hasOwnProperty.call(content, "category")) {
    const category = resolveCanonicalCategory(content.category);
    if (!category) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "category must be an active canonical taxonomy value",
        { field: "category" },
      );
    }
    categorySlug = category.slug;
  } else if (knowledge.category !== undefined && knowledge.category !== null) {
    const existingCategory = resolveCanonicalCategory(knowledge.category);
    if (!existingCategory) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "existing Knowledge category is not an active canonical taxonomy value; provide a valid category",
        { field: "category", existingValue: knowledge.category },
      );
    }
    categorySlug = existingCategory.slug;
  } else {
    throw new DomainError(
      DomainErrorCode.VALIDATION_FAILED,
      "category is required when revising a legacy Knowledge record without one",
      { field: "category" },
    );
  }
  allowedFields.category = categorySlug;

  let topics;
  if (Object.prototype.hasOwnProperty.call(content, "topics")) {
    if (!Array.isArray(content.topics)) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "topics must be an array of canonical taxonomy slugs",
        { field: "topics" },
      );
    }

    const seenTopics = new Set();
    topics = [];
    for (const rawTopic of content.topics) {
      const topic = resolveCanonicalTopic(rawTopic);
      if (!topic) {
        throw new DomainError(
          DomainErrorCode.VALIDATION_FAILED,
          "topics must contain only active canonical taxonomy values",
          { field: "topics", value: rawTopic },
        );
      }
      if (!seenTopics.has(topic.slug)) {
        seenTopics.add(topic.slug);
        topics.push(topic.slug);
      }
    }
  } else {
    topics = Array.isArray(knowledge.topics) ? [...knowledge.topics] : [];
    if (topics.length === 0) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "topics are required when revising a legacy Knowledge record without them",
        { field: "topics" },
      );
    }
  }

  const region = typeof content.region === "string" ? content.region : (knowledge.region ?? "");
  const completeMetadata = assertCompletePublicKnowledgeMetadata({
    category: categorySlug,
    topics,
    region,
  });
  allowedFields.category = completeMetadata.category;
  allowedFields.topics = completeMetadata.topics;
  allowedFields.region = completeMetadata.region;
  allowedFields.regionKey = normalizeRegionKey(completeMetadata.region);

  // Protect exactly the state this revision was based on. Comparing array
  // values in the MongoDB filter prevents a delayed save from replacing a
  // concurrent taxonomy update made after the initial read.
  const observedFilter = {
    _id: knowledgeId,
    status: "rejected",
    category:
      knowledge.category === undefined
        ? { $exists: false }
        : knowledge.category,
    topics: Array.isArray(knowledge.topics) ? knowledge.topics : [],
    region: knowledge.region ?? "",
  };

  let updated;
  try {
    updated = await Knowledge.findOneAndUpdate(
      observedFilter,
      { $set: { ...allowedFields, status: "draft" } },
      { new: true, runValidators: true },
    );
  } catch (err) {
    throw wrapMongooseValidationError(err);
  }

  if (updated) return updated;

  const stillExists = await Knowledge.exists({ _id: knowledgeId });
  if (!stillExists) {
    throw notFound(
      `Knowledge ${knowledgeId} was deleted before revision completed`,
    );
  }
  throw stateRace(
    `Knowledge ${knowledgeId} changed before revision could be applied`,
    {
      expectedStatus: "rejected",
      targetStatus: "draft",
      expectedCategory: knowledge.category ?? null,
      expectedTopics: Array.isArray(knowledge.topics) ? knowledge.topics : [],
      expectedRegion: knowledge.region ?? "",
    },
  );
}

/**
 * listApprovedKnowledge({page, limit}) — public, Issue #48.
 *
 * The status filter is unconditional and never caller-controlled —
 * this function only ever returns status: "approved" documents,
 * regardless of what a caller might otherwise request. This is the
 * concrete mechanism behind Issue #48's "do not expose private/draft
 * Knowledge" constraint: there is no code path in this function that
 * can return a draft/pending_review/rejected article, not a filter
 * that merely defaults to approved. No requireActor() call — genuinely
 * anonymous-accessible, matching Learn's public read boundary.
 */

/**
 * Resolve the public Learn query into a MongoDB filter.
 *
 * Query semantics are locked by ADR-0011:
 * approved AND category AND topic facet AND region facet AND search.
 * Topic/Region arrays are OR within their own facet. Category is single-select.
 *
 * Region values are already canonical normalized keys at the API boundary.
 * The service repeats the canonical taxonomy check so direct service callers
 * cannot bypass the public query contract.
 */
export function buildApprovedKnowledgeFilter({ q, category, topic = [], region = [] } = {}) {
  const filter = {
    status: "approved",
    category: { $in: getActiveCategories().map(({ slug }) => slug) },
    topics: { $in: getActiveTopics().map(({ slug }) => slug) },
    regionKey: { $nin: ["", null] },
    region: { $type: "string", $regex: "\\S" },
  };

  if (category !== undefined) {
    const resolvedCategory = getAssignableCategory(category);
    if (!resolvedCategory || resolvedCategory.slug !== category) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "category must be an active canonical taxonomy slug",
        { field: "category", value: category },
      );
    }
    filter.category = category;
  }

  const topics = Array.isArray(topic) ? topic : [];
  if (topics.length > 0) {
    for (const value of topics) {
      const resolvedTopic = getAssignableTopic(value);
      if (!resolvedTopic || resolvedTopic.slug !== value) {
        throw new DomainError(
          DomainErrorCode.VALIDATION_FAILED,
          "topic must contain only active canonical taxonomy slugs",
          { field: "topic", value },
        );
      }
    }
    filter.topics = { $in: [...new Set(topics)] };
  }

  const regions = Array.isArray(region) ? region : [];
  if (regions.length > 0) {
    filter.regionKey = { $in: [...new Set(regions)] };
  }

  if (q !== undefined) {
    const search = typeof q === "string" ? q.trim() : "";
    if (!search) {
      throw new DomainError(
        DomainErrorCode.VALIDATION_FAILED,
        "search must not be empty",
        { field: "q" },
      );
    }
    filter.$text = {
      $search: search,
      $caseSensitive: false,
      $diacriticSensitive: false,
    };
  }

  return filter;
}

/**
 * listApprovedKnowledge(query) — public Learn discovery, Issue #232.
 *
 * Search uses MongoDB's built-in title/body text index. This is deliberately
 * bounded to the current self-managed MongoDB deployment rather than
 * introducing an Atlas-only dependency. MongoDB text search is token-based,
 * case-insensitive, and supports quoted exact phrases; relevance is sorted
 * first when search is present, followed by updatedAt/_id deterministic
 * tie-breakers.
 *
 * The status predicate is unconditional and caller-controlled status is never
 * accepted. Metadata facets and search are all part of the same MongoDB query.
 */
/** Keep pagination ordering identical for the service and plan benchmark. */
export function buildApprovedKnowledgeSort({ q } = {}) {
  return q !== undefined
    ? { score: { $meta: "textScore" }, updatedAt: -1, _id: 1 }
    : { updatedAt: -1, _id: 1 };
}

export async function listApprovedKnowledge({
  page = 1,
  limit = 20,
  q,
  category,
  topic = [],
  region = [],
} = {}) {
  const filter = buildApprovedKnowledgeFilter({ q, category, topic, region });
  const skip = (page - 1) * limit;

  const baseQuery = Knowledge.find(filter).populate("author", PUBLIC_ACTOR_FIELDS);
  const query = baseQuery.sort(buildApprovedKnowledgeSort({ q }));

  const [items, total] = await Promise.all([
    query.skip(skip).limit(limit),
    Knowledge.countDocuments(filter),
  ]);

  return {
    items,
    page,
    limit,
    total,
    totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
  };
}

/**
 * Compare values by Unicode code point, not locale collation or UTF-16 code
 * unit order. This is the LRN-L6 lexical contract.
 */
function compareCodePointStrings(a, b) {
  const left = Array.from(a, (character) => character.codePointAt(0));
  const right = Array.from(b, (character) => character.codePointAt(0));
  const length = Math.min(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}

function compareUtf8Bytes(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  const length = Math.min(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}

function compareRegionDisplayLabels(a, b) {
  const normalizedComparison = compareCodePointStrings(
    normalizeRegionDisplayVariant(a),
    normalizeRegionDisplayVariant(b),
  );
  return normalizedComparison || compareUtf8Bytes(a, b);
}

export function selectRegionDisplayLabel({ key, labels, aliases = REGION_ALIASES }) {
  const explicitAliases = Object.entries(aliases)
    .filter(([, canonicalKey]) => canonicalKey === key)
    .map(([alias]) => alias);

  if (explicitAliases.length > 0) {
    return [...explicitAliases].sort(compareRegionDisplayLabels)[0];
  }
  return [...new Set(labels)].sort(compareRegionDisplayLabels)[0] ?? key;
}

/**
 * getKnowledgeTaxonomyMetadata() — public, read-only taxonomy contract,
 * Issue #233.
 *
 * Category/Topic terms come only from the application-owned vocabulary.
 * Region options come from approved articles and are deduplicated by the
 * canonical regionKey. No runtime taxonomy mutation is exposed.
 */
export async function getKnowledgeTaxonomyMetadata() {
  const approvedRegions = await Knowledge.find({
    status: "approved",
    category: { $in: getActiveCategories().map(({ slug }) => slug) },
    topics: { $in: getActiveTopics().map(({ slug }) => slug) },
    regionKey: { $exists: true, $nin: ["", null] },
    region: { $type: "string", $regex: "\\S" },
  })
    .select("region regionKey")
    .lean();

  const regionGroups = new Map();
  for (const article of approvedRegions) {
    const key = article.regionKey;
    if (!key) continue;
    const labels = regionGroups.get(key) ?? [];
    if (typeof article.region === "string" && normalizeRegionBase(article.region).length > 0) {
      labels.push(article.region);
    }
    regionGroups.set(key, labels);
  }

  const regions = [...regionGroups.entries()]
    .map(([key, labels]) => ({
      key,
      displayName: selectRegionDisplayLabel({ key, labels }),
    }))
    .sort((a, b) => compareCodePointStrings(a.key, b.key));

  return {
    categories: getActiveCategories().map(({ slug, displayName }) => ({ slug, displayName })),
    topics: getActiveTopics().map(({ slug, displayName }) => ({ slug, displayName })),
    regions,
    query: {
      search: "q",
      category: "category",
      topic: "topic",
      region: "region",
      pagination: { page: "page", limit: "limit" },
      repeatedValues: "topic=slug&topic=slug&region=key&region=key",
    },
  };
}

const RELATED_KNOWLEDGE_DEFAULT_LIMIT = 5;
const RELATED_KNOWLEDGE_MAX_LIMIT = 20;

function getActiveTaxonomySlugs() {
  return {
    categories: getActiveCategories().map(({ slug }) => slug),
    topics: getActiveTopics().map(({ slug }) => slug),
  };
}

/**
 * Build the deterministic related-Knowledge aggregation pipeline.
 *
 * Eligibility is reduced before score computation so MongoDB can use the
 * approved Category/Topic indexes. Scoring then happens entirely from
 * persisted canonical taxonomy identities and regionKey values.
 */
export function buildRelatedKnowledgePipeline(source, limit = RELATED_KNOWLEDGE_DEFAULT_LIMIT) {
  const { categories: activeCategories, topics: activeTopics } = getActiveTaxonomySlugs();
  const sourceCategory =
    typeof source?.category === "string" && activeCategories.includes(source.category)
      ? source.category
      : null;
  const sourceTopics = Array.isArray(source?.topics)
    ? [...new Set(source.topics.filter((topic) => activeTopics.includes(topic)))]
    : [];
  const sourceRegionKey =
    typeof source?.regionKey === "string" && source.regionKey.length > 0
      ? source.regionKey
      : null;

  const categoryScore = sourceCategory
    ? { $cond: [{ $eq: ["$category", sourceCategory] }, 4, 0] }
    : 0;
  const topicScore = sourceTopics.length
    ? {
        $min: [
          6,
          {
            $multiply: [
              2,
              { $size: { $setIntersection: [{ $ifNull: ["$topics", []] }, sourceTopics] } },
            ],
          },
        ],
      }
    : 0;
  const regionScore = sourceRegionKey
    ? { $cond: [{ $eq: ["$regionKey", sourceRegionKey] }, 1, 0] }
    : 0;

  return [
    {
      $match: {
        status: "approved",
        _id: { $ne: source._id },
        category: { $in: activeCategories },
        topics: { $in: activeTopics },
        regionKey: { $nin: ["", null] },
        region: { $type: "string", $regex: "\\S" },
      },
    },
    {
      $set: {
        relatedScore: { $add: [categoryScore, topicScore, regionScore] },
      },
    },
    { $match: { relatedScore: { $gt: 0 } } },
    { $sort: { relatedScore: -1, updatedAt: -1, _id: 1 } },
    { $limit: limit },
    { $project: { relatedScore: 0 } },
  ];
}

/**
 * getRelatedKnowledge(knowledgeId, {limit}) — public, deterministic related
 * Knowledge query, Issue #237.
 *
 * The source must itself be approved. Candidate eligibility, scoring,
 * ordering, and the result bound are owned entirely by this service.
 */
export async function getRelatedKnowledge(
  knowledgeId,
  { limit = RELATED_KNOWLEDGE_DEFAULT_LIMIT } = {},
) {
  let source;
  try {
    source = await Knowledge.findOne({ _id: knowledgeId, status: "approved" })
      .select("_id category topics regionKey")
      .lean();
  } catch (err) {
    throw wrapMongooseValidationError(err);
  }

  if (!source) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }

  const boundedLimit = Math.min(
    RELATED_KNOWLEDGE_MAX_LIMIT,
    Math.max(1, Number.isInteger(limit) ? limit : RELATED_KNOWLEDGE_DEFAULT_LIMIT),
  );

  const related = await Knowledge.aggregate(
    buildRelatedKnowledgePipeline(source, boundedLimit),
  );

  await Knowledge.populate(related, {
    path: "author",
    select: PUBLIC_ACTOR_FIELDS,
  });

  return related;
}

/**
 * getApprovedKnowledgeById(knowledgeId) — public, Issue #48.
 *
 * Returns NOT_FOUND — never FORBIDDEN — for a real Knowledge document
 * that exists but isn't approved. Deliberately: distinguishing "this
 * doesn't exist" from "this exists but you can't see it" would confirm
 * to an anonymous caller that a specific draft/pending_review/rejected
 * article exists at all, which is exactly the kind of unauthorized
 * disclosure Issue #48's constraints forbid — a uniform 404 leaks
 * nothing about non-public content's existence or state.
 */
export async function getApprovedKnowledgeById(knowledgeId) {
  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId).populate(
      "author",
      PUBLIC_ACTOR_FIELDS,
    );
  } catch (err) {
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge || knowledge.status !== "approved" || !hasCompletePublicKnowledgeMetadata(knowledge)) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }
  return knowledge;
}

// ---------------------------------------------------------------------
// Authenticated workflow reads (Issue #74)
//
// Read-only. No lifecycle state, role, permission, or schema field is
// added; authorization reuses requireActor / requireRole exactly as the
// write operations do. Public reads above are unchanged.
// ---------------------------------------------------------------------

function paginated(items, { page, limit, total }) {
  return {
    items,
    page,
    limit,
    total,
    totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
  };
}

/**
 * listMyKnowledge(actorContext, {page, limit, status}) — the caller's own
 * Knowledge in every status.
 *
 * The owner filter comes exclusively from `actorContext.id`; no
 * caller-supplied author is ever accepted. Items are summaries (no
 * `body`, no `reviewHistory`) — the full article is the workflow detail
 * read's job. Newest-touched first; `_id` breaks ties so pages are stable.
 */
export async function listMyKnowledge(actorContext, { page = 1, limit = 20, status } = {}) {
  requireActor(actorContext);

  const filter = { author: actorContext.id };
  if (status) filter.status = status;

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    Knowledge.find(filter)
      .select("-body -reviewHistory")
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate("author", PUBLIC_ACTOR_FIELDS)
      .lean(),
    Knowledge.countDocuments(filter),
  ]);

  return paginated(items.map(toWorkflowKnowledgeSummaryDTO), { page, limit, total });
}

/**
 * listReviewQueue(actorContext, {page, limit}) — Knowledge awaiting review.
 *
 * EXPERT only, via the same requireRole call as approve/reject (AUTH-L2:
 * exact single role, ADMIN excluded). The caller's own submissions are
 * excluded: approve/reject already forbid reviewer === author, so listing
 * them would only produce items whose every action fails. This follows
 * from that existing invariant; it is not a new rule.
 *
 * Ordering is oldest-first on `updatedAt`. No `submittedAt` field exists
 * (and none is added): content is immutable while `pending_review`, so
 * `updatedAt` is the submission time for every article in this queue.
 */
export async function listReviewQueue(actorContext, { page = 1, limit = 20 } = {}) {
  requireActor(actorContext);
  requireRole(actorContext, "EXPERT");

  const filter = { status: "pending_review", author: { $ne: actorContext.id } };

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    Knowledge.find(filter)
      .select("-body -reviewHistory")
      .sort({ updatedAt: 1, _id: 1 })
      .skip(skip)
      .limit(limit)
      .populate("author", PUBLIC_ACTOR_FIELDS)
      .lean(),
    Knowledge.countDocuments(filter),
  ]);

  return paginated(items.map(toWorkflowKnowledgeSummaryDTO), { page, limit, total });
}

/**
 * getKnowledgeForWorkflow(actorContext, knowledgeId) — one article in
 * full, in any status, for the author / reviewer workflow.
 *
 * Readable iff the caller is the article's author, or the caller is an
 * EXPERT and the article is `pending_review`. Every other case —
 * including a document that doesn't exist — is the same NOT_FOUND
 * (never FORBIDDEN), for the reason getApprovedKnowledgeById documents:
 * a distinguishing error would confirm that a specific non-public
 * article exists.
 *
 * Authorization is decided on the raw (unpopulated) document; population
 * happens only after access is granted.
 */
export async function getKnowledgeForWorkflow(actorContext, knowledgeId) {
  requireActor(actorContext);

  let knowledge;
  try {
    knowledge = await Knowledge.findById(knowledgeId).lean();
  } catch (err) {
    throw wrapMongooseValidationError(err);
  }
  if (!knowledge) throw notFound(`Knowledge ${knowledgeId} not found`);

  const isAuthor = String(knowledge.author) === String(actorContext.id);
  const isReviewerOfPending =
    actorContext.role === "EXPERT" && knowledge.status === "pending_review";
  if (!isAuthor && !isReviewerOfPending) {
    throw notFound(`Knowledge ${knowledgeId} not found`);
  }

  await Knowledge.populate(knowledge, [
    { path: "author", select: PUBLIC_ACTOR_FIELDS },
    { path: "reviewHistory.reviewer", select: PUBLIC_ACTOR_FIELDS },
  ]);
  return toWorkflowKnowledgeDTO(knowledge);
}
