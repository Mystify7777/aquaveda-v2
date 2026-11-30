import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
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

const DEFAULT_TOTAL = 10_000;
const PAGE_SIZE = 20;
const WARMUP_RUNS = 3;
const MEASURED_RUNS = 15;
const BENCHMARK_DATABASE_SUFFIX = "_knowledge_benchmark";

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
  const sorted = [...values].sort((a, b) => a - b);
  return percentile(sorted, 0.5);
}

function p95(values) {
  return percentile([...values].sort((a, b) => a - b), 0.95);
}

function pickCategory(index) {
  return CATEGORY_SLUGS[index % CATEGORY_SLUGS.length];
}

function pickTopics(index) {
  const first = TOPIC_SLUGS[index % TOPIC_SLUGS.length];
  const second =
    index % 5 === 0
      ? TOPIC_SLUGS[(index + 3) % TOPIC_SLUGS.length]
      : TOPIC_SLUGS[(index + 7) % TOPIC_SLUGS.length];

  return first === second ? [first] : [first, second];
}

function pickRegion(index) {
  return REGIONS[index % REGIONS.length];
}

function buildArticle(index) {
  const category = pickCategory(index);
  const topics = pickTopics(index);
  const region = pickRegion(index);

  const searchTerms =
    index % 5 === 0
      ? "rainwater harvesting"
      : index % 7 === 0
        ? "water treatment"
        : index % 11 === 0
          ? "groundwater recharge"
          : "community water management";

  const body = [
    `Knowledge benchmark article ${index} covers ${category} practices in ${region}.`,
    `This representative article discusses ${topics.join(", ")} and practical water management.`,
    `The benchmark corpus uses realistic prose around ${searchTerms}, irrigation, conservation,`,
    "water quality, distribution, reuse, rainfall, local governance, and community practice.",
    "Field observations and implementation notes are included so the document shape resembles",
    "normal Learn content rather than a collection of tiny synthetic key-value records.",
  ].join(" ");

  const status = STATUS_DISTRIBUTION.find(
    ([, cumulative], position) => {
      const threshold = STATUS_DISTRIBUTION
        .slice(0, position + 1)
        .reduce((sum, [, share]) => sum + share, 0);
      return (index % 100) / 100 < threshold;
    },
  )?.[0] ?? "approved";

  return {
    _id: new mongoose.Types.ObjectId(),
    title: `${searchTerms}: ${category} field guidance ${index}`,
    body,
    region: region.replace(/(^| )\\w/g, (match) => match.toUpperCase()),
    regionKey: region,
    category,
    topics,
    status,
    author: new mongoose.Types.ObjectId("000000000000000000000001"),
    reviewHistory: [],
    createdAt: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
    updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000),
  };
}

function assertBenchmarkDatabase(uri) {
  const databaseName = new URL(uri.replace(/^mongodb\\+srv:/, "https:").replace(/^mongodb:/, "http:")).pathname.slice(1);
  if (!databaseName.endsWith(BENCHMARK_DATABASE_SUFFIX)) {
    throw new Error(
      `Refusing benchmark writes: database name must end with ${BENCHMARK_DATABASE_SUFFIX}, received "${databaseName || "<empty>"}"`,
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

  await Knowledge.syncIndexes();
  return {
    totalKnowledge: await Knowledge.countDocuments({}),
    approvedKnowledge: await Knowledge.countDocuments({ status: "approved" }),
  };
}

async function explainFind(name, queryOptions) {
  const filter = buildApprovedKnowledgeFilter(queryOptions);
  const sort = buildApprovedKnowledgeSort(queryOptions);
  const latencies = [];

  let representative;

  for (let run = 0; run < WARMUP_RUNS + MEASURED_RUNS; run += 1) {
    const startedAt = performance.now();
    const explanation = await Knowledge.find(filter)
      .sort(sort)
      .skip(0)
      .limit(PAGE_SIZE)
      .explain("executionStats");
    const elapsedMs = performance.now() - startedAt;

    if (run >= WARMUP_RUNS) {
      latencies.push(elapsedMs);
      if (!representative) representative = explanation;
    }
  }

  const stats = representative.executionStats;
  return {
    name,
    latencyMs: {
      median: Number(median(latencies).toFixed(3)),
      p95: Number(p95(latencies).toFixed(3)),
      samples: MEASURED_RUNS,
    },
    nReturned: stats.nReturned,
    totalKeysExamined: stats.totalKeysExamined,
    totalDocsExamined: stats.totalDocsExamined,
    winningPlan: summarizePlan(representative.queryPlanner?.winningPlan),
    query: { filter, sort, skip: 0, limit: PAGE_SIZE },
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

async function explainRelated(source) {
  const pipeline = buildRelatedKnowledgePipeline(source, PAGE_SIZE);
  const latencies = [];
  let representative;

  for (let run = 0; run < WARMUP_RUNS + MEASURED_RUNS; run += 1) {
    const startedAt = performance.now();
    const explanation = await Knowledge.aggregate(pipeline).explain("executionStats");
    const elapsedMs = performance.now() - startedAt;

    if (run >= WARMUP_RUNS) {
      latencies.push(elapsedMs);
      if (!representative) representative = explanation;
    }
  }

  const stats = representative.executionStats;
  return {
    name: "related-knowledge",
    latencyMs: {
      median: Number(median(latencies).toFixed(3)),
      p95: Number(p95(latencies).toFixed(3)),
      samples: MEASURED_RUNS,
    },
    nReturned: stats.nReturned,
    totalKeysExamined: stats.totalKeysExamined,
    totalDocsExamined: stats.totalDocsExamined,
    winningPlan: summarizePlan(representative.queryPlanner?.winningPlan),
    sourceId: String(source._id),
    query: { pipeline, limit: PAGE_SIZE },
  };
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
assertBenchmarkDatabase(uri);

try {
  await connectDB({ uri, redactErrors: true });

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
    results.push(await explainFind(scenario.name, scenario.options));
  }

  const activeCategories = getActiveCategories().map(({ slug }) => slug);
  const activeTopics = getActiveTopics().map(({ slug }) => slug);
  const relatedSource = await Knowledge.findOne({
    status: "approved",
    $or: [
      { category: { $in: activeCategories } },
      { topics: { $in: activeTopics } },
    ],
  })
    .select("_id category topics regionKey")
    .lean();

  const related = relatedSource ? await explainRelated(relatedSource) : null;

  console.log(
    JSON.stringify(
      {
        benchmark: {
          generatedBy: "server/scripts/benchmark-knowledge-discovery.js",
          totalRequested: total,
          warmupRuns: WARMUP_RUNS,
          measuredRuns: MEASURED_RUNS,
          pageSize: PAGE_SIZE,
          fixture: {
            totalKnowledge: dataset.totalKnowledge,
            approvedKnowledge: dataset.approvedKnowledge,
            statusDistribution: STATUS_DISTRIBUTION,
            categoryCount: CATEGORY_SLUGS.length,
            topicCount: TOPIC_SLUGS.length,
            regionCount: REGIONS.length,
            searchTerms: ["rainwater", "water treatment", "groundwater recharge", "community water management"],
          },
        },
        results,
        related,
        interpretation: {
          approvedOnly: results.every((result) => result.query.filter.status === "approved"),
          noCollectionScan: results.every((result) => !result.winningPlan.hasCollectionScan),
          noBlockingSort: results.every(
            (result) => result.winningPlan.blockingSortStages.length === 0,
          ),
          planEvidenceAndLatencyEvidenceAreSeparate: true,
          revisitWhen:
            "Revisit the current text-index strategy when representative production-scale latency, examined-document ratios, index storage, or write cost becomes materially worse for the application workload.",
        },
      },
      null,
      2,
    ),
  );
} finally {
  await disconnectDB();
}
