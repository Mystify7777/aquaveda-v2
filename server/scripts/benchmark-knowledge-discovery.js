import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import mongoose from "mongoose";

import { connectDB, disconnectDB } from "../src/config/db.js";
import { Knowledge } from "../src/models/Knowledge.js";
import {
  buildApprovedKnowledgeFilter,
  buildApprovedKnowledgeSort,
  buildRelatedKnowledgePipeline,
} from "../src/services/knowledge.service.js";
import {
  getActiveCategories,
  getActiveTopics,
} from "../src/domain/knowledge-taxonomy.js";
import { extractAggregationExplain } from "./benchmark-knowledge-discovery-explain.js";

const DEFAULT_TOTAL = 10_000;
const PAGE_SIZE = 20;
const WARMUP_RUNS = 3;
const MEASURED_RUNS = 30;
const BENCHMARK_DATABASE_SUFFIX = "_knowledge_benchmark";
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "mongo"]);

const CATEGORY_SLUGS = getActiveCategories().map(({ slug }) => slug);
const TOPIC_SLUGS = getActiveTopics().map(({ slug }) => slug);
const REGIONS = [
  "bihar",
  "jharkhand",
  "uttar pradesh",
  "west bengal",
  "odisha",
  "assam",
  "madhya pradesh",
  "rajasthan",
];

const STATUS_DISTRIBUTION = [
  ["approved", 0.70],
  ["draft", 0.10],
  ["pending_review", 0.10],
  ["rejected", 0.10],
];

function percentile(sortedValues, p) {
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(sortedValues.length * p) - 1),
  );
  return sortedValues[index];
}

function median(values) {
  return percentile([...values].sort((a, b) => a - b), 0.5);
}

function p95(values) {
  return percentile([...values].sort((a, b) => a - b), 0.95);
}

/**
 * Small deterministic PRNG. This gives the fixture reproducible variation
 * without introducing a synthetic-content framework.
 */
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pickCategory(index, rng) {
  const primary = CATEGORY_SLUGS[index % CATEGORY_SLUGS.length];
  if (rng() < 0.25) {
    return CATEGORY_SLUGS[Math.floor(rng() * CATEGORY_SLUGS.length)];
  }
  return primary;
}

function pickTopics(index, rng) {
  const first = TOPIC_SLUGS[index % TOPIC_SLUGS.length];
  const second =
    rng() < 0.35
      ? TOPIC_SLUGS[Math.floor(rng() * TOPIC_SLUGS.length)]
      : TOPIC_SLUGS[(index + 7) % TOPIC_SLUGS.length];

  const topics = [...new Set([first, second])];
  if (rng() < 0.12) {
    topics.push(TOPIC_SLUGS[Math.floor(rng() * TOPIC_SLUGS.length)]);
  }
  return [...new Set(topics)];
}

function pickRegion(index, rng) {
  if (rng() < 0.25) {
    return REGIONS[Math.floor(rng() * REGIONS.length)];
  }
  return REGIONS[index % REGIONS.length];
}

function pickStatus(index) {
  const bucket = index % 100;
  if (bucket < 70) return "approved";
  if (bucket < 80) return "draft";
  if (bucket < 90) return "pending_review";
  return "rejected";
}

function buildArticle(index) {
  const rng = createRng(0xa9a0000 ^ index);
  const category = pickCategory(index, rng);
  const topics = pickTopics(index, rng);
  const region = pickRegion(index, rng);

  const searchTerms =
    index % 5 === 0
      ? "rainwater harvesting"
      : index % 7 === 0
        ? "water treatment"
        : index % 11 === 0
          ? "groundwater recharge"
          : index % 13 === 0
            ? "community water management"
            : "water conservation";

  const targetLength = 300 + Math.floor(rng() * 1_100);
  const base = [
    `Knowledge benchmark article ${index} covers ${category} practices in ${region}.`,
    `This representative article discusses ${topics.join(", ")} and practical water management.`,
    `The benchmark corpus includes evidence around ${searchTerms}, irrigation, conservation,`,
    "water quality, distribution, reuse, rainfall, local governance, and community practice.",
    "Field observations and implementation notes are included so the document shape resembles",
    "normal Learn content rather than a collection of tiny synthetic key-value records.",
  ].join(" ");

  let body = base;
  const filler =
    " Implementation context, field observations, maintenance considerations, seasonal variation, and community outcomes are included for realistic document-size variation.";
  while (body.length < targetLength) body += filler;

  return {
    _id: new mongoose.Types.ObjectId(),
    title: `${searchTerms}: ${category} field guidance ${index}`,
    body: body.slice(0, targetLength),
    region: region.replace(/(^| )\w/g, (match) => match.toUpperCase()),
    regionKey: region,
    category,
    topics,
    status: pickStatus(index),
    author: new mongoose.Types.ObjectId("000000000000000000000001"),
    reviewHistory: [],
    createdAt: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
    updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000),
  };
}

function parseMongoUri(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error("KNOWLEDGE_BENCHMARK_URI must be a valid MongoDB URI");
  }

  if (!["mongodb:", "mongodb+srv:"].includes(parsed.protocol)) {
    throw new Error("KNOWLEDGE_BENCHMARK_URI must use mongodb: or mongodb+srv:");
  }

  if (parsed.username || parsed.password) {
    throw new Error("KNOWLEDGE_BENCHMARK_URI must not contain credentials");
  }

  if (parsed.protocol === "mongodb+srv:") {
    throw new Error("KNOWLEDGE_BENCHMARK_URI must use a directly addressable benchmark host");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const databaseName = parsed.pathname.slice(1);

  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(
      `Refusing benchmark writes: host "${host}" is not an allowed benchmark host`,
    );
  }

  if (!databaseName.endsWith(BENCHMARK_DATABASE_SUFFIX)) {
    throw new Error(
      `Refusing benchmark writes: database name must end with ${BENCHMARK_DATABASE_SUFFIX}, received "${databaseName || "<empty>"}"`,
    );
  }

  return { host, databaseName };
}

function assertResolvedBenchmarkDatabase(expectedDatabaseName) {
  const resolvedDatabaseName = mongoose.connection.db?.databaseName;
  if (resolvedDatabaseName !== expectedDatabaseName) {
    throw new Error(
      `Refusing benchmark writes: resolved database "${resolvedDatabaseName || "<unknown>"}" does not match validated database "${expectedDatabaseName}"`,
    );
  }
}

async function seedFixture(total) {
  await Knowledge.deleteMany({});
  const documents = Array.from({ length: total }, (_, index) => buildArticle(index));

  for (let offset = 0; offset < documents.length; offset += 1_000) {
    await Knowledge.insertMany(documents.slice(offset, offset + 1_000), {
      ordered: false,
    });
  }

  // createIndexes() only creates missing schema indexes. Unlike syncIndexes(),
  // it does not drop indexes that happen to exist on the dedicated database.
  await Knowledge.createIndexes();

  const [totalKnowledge, statusCounts, categoryCount, topicValues, regionCount, multiTopicCount, bodyLengths] =
    await Promise.all([
      Knowledge.countDocuments({}),
      Knowledge.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Knowledge.distinct("category"),
      Knowledge.distinct("topics"),
      Knowledge.distinct("regionKey"),
      Knowledge.countDocuments({ "topics.1": { $exists: true } }),
      Knowledge.aggregate([
        { $project: { length: { $strLenCP: "$body" } } },
        {
          $group: {
            _id: null,
            min: { $min: "$length" },
            max: { $max: "$length" },
            median: { $percentile: { input: "$length", p: [0.5], method: "approximate" } },
          },
        },
      ]),
    ]);

  const countsByStatus = Object.fromEntries(
    statusCounts.map(({ _id, count }) => [_id, count]),
  );
  const bodyStats = bodyLengths[0] ?? { min: 0, max: 0, median: 0 };

  const expectedStatuses = Object.fromEntries(
    STATUS_DISTRIBUTION.map(([status, share]) => [status, Math.round(total * share)]),
  );

  for (const [status, expected] of Object.entries(expectedStatuses)) {
    if (countsByStatus[status] !== expected) {
      throw new Error(
        `Fixture status distribution mismatch for ${status}: expected ${expected}, got ${countsByStatus[status] ?? 0}`,
      );
    }
  }

  if (categoryCount.length !== CATEGORY_SLUGS.length) {
    throw new Error(
      `Fixture category coverage mismatch: expected ${CATEGORY_SLUGS.length}, got ${categoryCount.length}`,
    );
  }

  if (topicValues.length !== TOPIC_SLUGS.length) {
    throw new Error(
      `Fixture topic coverage mismatch: expected ${TOPIC_SLUGS.length}, got ${topicValues.length}`,
    );
  }

  if (regionCount.length !== REGIONS.length) {
    throw new Error(
      `Fixture region coverage mismatch: expected ${REGIONS.length}, got ${regionCount.length}`,
    );
  }

  return {
    totalKnowledge,
    statusCounts: countsByStatus,
    categoryCount: categoryCount.length,
    topicCount: topicValues.length,
    regionCount: regionCount.length,
    multiTopicCount,
    bodyLength: {
      min: bodyStats.min,
      median: Number((bodyStats.median?.[0] ?? 0).toFixed(1)),
      max: bodyStats.max,
    },
  };
}

function summarizePlan(plan) {
  const stages = [];
  const indexes = new Set();
  const blockingSortStages = new Set();

  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.stage) stages.push(node.stage);
    if (node.indexName) indexes.add(node.indexName);
    if (node.stage === "SORT" || node.stage === "SORT_MERGE") {
      blockingSortStages.add(node.stage);
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (value && typeof value === "object") {
        visit(value);
      }
    }
  }

  visit(plan);

  return {
    stages: [...new Set(stages)],
    indexes: [...indexes],
    blockingSortStages: [...blockingSortStages],
    hasCollectionScan: stages.includes("COLLSCAN"),
  };
}

async function getExplainFind(name, queryOptions) {
  const filter = buildApprovedKnowledgeFilter(queryOptions);
  const sort = buildApprovedKnowledgeSort(queryOptions);

  const explanation = await Knowledge.find(filter)
    .sort(sort)
    .skip(0)
    .limit(PAGE_SIZE)
    .explain("executionStats");

  const stats = explanation.executionStats;
  return {
    name,
    nReturned: stats.nReturned,
    totalKeysExamined: stats.totalKeysExamined,
    totalDocsExamined: stats.totalDocsExamined,
    winningPlan: summarizePlan(explanation.queryPlanner?.winningPlan),
    query: { filter, sort, skip: 0, limit: PAGE_SIZE },
  };
}

async function measureFind(name, queryOptions) {
  const filter = buildApprovedKnowledgeFilter(queryOptions);
  const sort = buildApprovedKnowledgeSort(queryOptions);
  const latencies = [];
  let consumedDocuments = 0;

  for (let run = 0; run < WARMUP_RUNS + MEASURED_RUNS; run += 1) {
    const startedAt = performance.now();
    const documents = await Knowledge.find(filter)
      .sort(sort)
      .skip(0)
      .limit(PAGE_SIZE)
      .lean()
      .exec();
    consumedDocuments += documents.length;
    const elapsedMs = performance.now() - startedAt;

    if (run >= WARMUP_RUNS) latencies.push(elapsedMs);
  }

  return {
    name,
    latencyMs: {
      median: Number(median(latencies).toFixed(3)),
      p95: Number(p95(latencies).toFixed(3)),
      samples: MEASURED_RUNS,
    },
    consumedDocuments,
  };
}

async function getExplainRelated(source) {
  const pipeline = buildRelatedKnowledgePipeline(source, PAGE_SIZE);
  const explanation = await Knowledge.aggregate(pipeline).explain("executionStats");
  const { executionStats: stats, winningPlan } = extractAggregationExplain(explanation);

  return {
    sourceId: String(source._id),
    sourceCategory: source.category,
    sourceTopics: source.topics,
    sourceRegionKey: source.regionKey,
    nReturned: stats.nReturned,
    totalKeysExamined: stats.totalKeysExamined,
    totalDocsExamined: stats.totalDocsExamined,
    winningPlan: summarizePlan(winningPlan),
    query: { pipeline, limit: PAGE_SIZE },
  };
}

async function measureRelated(source) {
  const pipeline = buildRelatedKnowledgePipeline(source, PAGE_SIZE);
  const latencies = [];
  let consumedDocuments = 0;

  for (let run = 0; run < WARMUP_RUNS + MEASURED_RUNS; run += 1) {
    const startedAt = performance.now();
    const documents = await Knowledge.aggregate(pipeline).exec();
    consumedDocuments += documents.length;
    const elapsedMs = performance.now() - startedAt;

    if (run >= WARMUP_RUNS) latencies.push(elapsedMs);
  }

  return {
    sourceId: String(source._id),
    sourceCategory: source.category,
    sourceTopics: source.topics,
    sourceRegionKey: source.regionKey,
    latencyMs: {
      median: Number(median(latencies).toFixed(3)),
      p95: Number(p95(latencies).toFixed(3)),
      samples: MEASURED_RUNS,
    },
    consumedDocuments,
  };
}

async function measureRelatedSources() {
  const sources = await Knowledge.find({ status: "approved" })
    .sort({ category: 1, regionKey: 1, _id: 1 })
    .select("_id category topics regionKey")
    .lean();

  const selected = [];
  const signatures = new Set();

  for (const source of sources) {
    const signature = JSON.stringify([
      source.category,
      [...(source.topics ?? [])].sort(),
      source.regionKey,
    ]);
    if (signatures.has(signature)) continue;
    signatures.add(signature);
    selected.push(source);
    if (selected.length === 5) break;
  }

  return selected;
}

const total = Number.parseInt(
  process.env.KNOWLEDGE_BENCHMARK_TOTAL ?? String(DEFAULT_TOTAL),
  10,
);
const uri = process.env.KNOWLEDGE_BENCHMARK_URI;

if (!Number.isInteger(total) || total < 1_000) {
  throw new Error("KNOWLEDGE_BENCHMARK_TOTAL must be an integer >= 1000");
}
if (!uri) {
  throw new Error("KNOWLEDGE_BENCHMARK_URI is required");
}

const { databaseName } = parseMongoUri(uri);

try {
  await connectDB({ uri, redactErrors: true });
  assertResolvedBenchmarkDatabase(databaseName);

  const dataset = await seedFixture(total);

  const scenarios = [
    {
      name: "selective-facets-category-topic-region",
      options: {
        category: "water_conservation",
        topic: ["rainwater_harvesting", "water_reuse"],
        region: ["bihar", "jharkhand"],
      },
    },
    {
      name: "broad-text-search",
      options: { q: "rainwater" },
    },
    {
      name: "combined-discovery-search-and-all-facets",
      options: {
        q: "rainwater",
        category: "water_conservation",
        topic: ["rainwater_harvesting", "water_reuse"],
        region: ["bihar", "jharkhand"],
      },
    },
    {
      name: "unfiltered-approved-pagination",
      options: {},
    },
  ];

  const results = [];
  for (const scenario of scenarios) {
    const plan = await getExplainFind(scenario.name, scenario.options);
    const latency = await measureFind(scenario.name, scenario.options);

    results.push({
      ...plan,
      latencyMs: latency.latencyMs,
      consumedDocuments: latency.consumedDocuments,
    });
  }

  const selectiveResult = results.find(
    ({ name }) => name === "selective-facets-category-topic-region",
  );
  if (!selectiveResult || selectiveResult.nReturned >= dataset.statusCounts.approved) {
    throw new Error(
      "Selective facet scenario did not return a meaningfully selective subset of approved Knowledge",
    );
  }

  const relatedSources = await measureRelatedSources();
  const related = [];
  for (const source of relatedSources) {
    const plan = await getExplainRelated(source);
    const latency = await measureRelated(source);
    related.push({
      ...plan,
      latencyMs: latency.latencyMs,
      consumedDocuments: latency.consumedDocuments,
    });
  }

  const planObservations = {
    noCollectionScan: [...results, ...related].every(
      (result) => !result.winningPlan.hasCollectionScan,
    ),
    noBlockingSort: [...results, ...related].every(
      (result) => result.winningPlan.blockingSortStages.length === 0,
    ),
  };

  const hardInvariants = {
    expectedTotal: dataset.totalKnowledge === total,
    approvedOnlyQueries: results.every(
      (result) => result.query.filter.status === "approved",
    ),
    selectiveScenarioIsSelective:
      selectiveResult.nReturned < dataset.statusCounts.approved,
    relatedSourcesCovered: related.length >= 3,
  };

  if (!Object.values(hardInvariants).every(Boolean)) {
    throw new Error(
      `Benchmark hard invariant failed: ${JSON.stringify(hardInvariants)}`,
    );
  }

  const benchmarkOutput = {
    benchmark: {
      generatedBy: "server/scripts/benchmark-knowledge-discovery.js",
      totalRequested: total,
      warmupRuns: WARMUP_RUNS,
      measuredRuns: MEASURED_RUNS,
      pageSize: PAGE_SIZE,
      fixture: {
        ...dataset,
        configuredStatusDistribution: STATUS_DISTRIBUTION,
        searchTerms: [
          "rainwater",
          "water treatment",
          "groundwater recharge",
          "community water management",
          "water conservation",
        ],
      },
    },
    results,
    related,
    hardInvariants,
    planObservations,
    interpretation: {
      latencyIsActualQueryExecution: true,
      planEvidenceAndLatencyEvidenceAreSeparate: true,
      p95Method:
        "nearest-rank percentile over 30 measured executions after 3 warm-up executions; use as benchmark evidence, not a production SLO",
      revisitWhen:
        "Revisit the current text-index strategy when representative production-scale latency, examined-document ratios, index storage, or write cost becomes materially worse for the application workload.",
    },
  };

  const serializedOutput = JSON.stringify(benchmarkOutput, null, 2);
  const outputPath = process.env.KNOWLEDGE_BENCHMARK_OUTPUT;

  if (outputPath) {
    await writeFile(outputPath, serializedOutput + "\n", "utf8");
  }

  console.log(serializedOutput);
} finally {
  await disconnectDB();
}
