import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { remediateIncompleteApprovedKnowledge } from "../scripts/migrate-knowledge-public-metadata.js";

import {
  buildKnowledgeMigrationPatch,
  buildIncompleteApprovedKnowledgeAuditRecord,
  buildIncompleteApprovedKnowledgeDemotionOperation,
  classifyKnowledgeDocument,
  getIncompletePublicKnowledgeMetadataFields,
  hasCompletePublicKnowledgeMetadata,
  MIGRATION_CATEGORY_RULES,
  MIGRATION_TOPIC_RULES,
  PERSISTED_CATEGORY_REWRITES,
  PERSISTED_TOPIC_REWRITES,
  validatePersistedRewriteMap,
} from "../src/domain/knowledge-migration.js";

test("migration classification is deterministic and produces valid taxonomy identities", () => {
  const input = {
    title: "Rainwater harvesting for efficient irrigation",
    body: "Community farmers use drip irrigation to conserve water.",
  };

  const first = classifyKnowledgeDocument(input);
  const second = classifyKnowledgeDocument(input);

  assert.deepEqual(first, second);
  assert.equal(first.category, "agriculture_irrigation");
  assert.deepEqual(first.topics, [
    "efficient_irrigation",
    "rainwater_harvesting",
  ]);
});

test("Issue #282 public metadata invariant accepts only complete active metadata", () => {
  assert.equal(
    hasCompletePublicKnowledgeMetadata({
      category: "other",
      topics: ["water_reuse"],
      region: "Bihar",
    }),
    true,
  );
  assert.equal(
    hasCompletePublicKnowledgeMetadata({
      category: "other",
      topics: [],
      region: "Bihar",
    }),
    false,
  );
  assert.equal(
    hasCompletePublicKnowledgeMetadata({
      category: "other",
      topics: ["water_reuse"],
      region: "   ",
    }),
    false,
  );
  assert.equal(
    hasCompletePublicKnowledgeMetadata({
      category: "retired-category",
      topics: ["water_reuse"],
      region: "Bihar",
    }),
    false,
  );
});

test("Issue #282 audit records preserve review history and expose previous approval evidence", () => {
  const migratedAt = new Date("2026-12-03T08:00:00.000Z");
  const document = {
    _id: "legacy-1",
    title: "Legacy water article",
    status: "approved",
    category: "other",
    topics: [],
    region: "   ",
    regionKey: "",
    updatedAt: new Date("2026-11-20T08:00:00.000Z"),
    reviewHistory: [
      {
        decision: "rejected",
        reviewer: "reviewer-1",
        timestamp: new Date("2026-11-10T08:00:00.000Z"),
      },
      {
        decision: "approved",
        reviewer: "reviewer-2",
        timestamp: new Date("2026-11-20T08:00:00.000Z"),
      },
    ],
  };

  const audit = buildIncompleteApprovedKnowledgeAuditRecord(document, migratedAt);
  assert.deepEqual(audit.missing, ["topics", "region"]);
  assert.equal(audit.statusBefore, "approved");
  assert.equal(audit.statusAfter, "draft");
  assert.equal(audit.lastApprovalTimestamp, document.reviewHistory[1].timestamp);
  assert.equal(audit.previousUpdatedAt, document.updatedAt);
  assert.equal(audit.reviewHistoryLength, 2);
  assert.equal(audit.reviewHistoryPreserved, true);
  assert.equal(audit.migratedAt, migratedAt);
  assert.deepEqual(document.reviewHistory, [
    {
      decision: "rejected",
      reviewer: "reviewer-1",
      timestamp: new Date("2026-11-10T08:00:00.000Z"),
    },
    {
      decision: "approved",
      reviewer: "reviewer-2",
      timestamp: new Date("2026-11-20T08:00:00.000Z"),
    },
  ]);
});

test("Issue #282 demotion is compare-and-set and updates updatedAt without fabricating review history", () => {
  const migratedAt = new Date("2026-12-03T08:00:00.000Z");
  const previousUpdatedAt = new Date("2026-11-20T08:00:00.000Z");
  const document = {
    _id: "legacy-2",
    status: "approved",
    updatedAt: previousUpdatedAt,
  };

  const operation = buildIncompleteApprovedKnowledgeDemotionOperation(document, migratedAt);
  assert.deepEqual(operation.updateOne.filter, {
    _id: "legacy-2",
    status: "approved",
    updatedAt: previousUpdatedAt,
  });
  assert.deepEqual(operation.updateOne.update, {
    $set: {
      status: "draft",
      updatedAt: migratedAt,
    },
  });

  const withoutUpdatedAt = buildIncompleteApprovedKnowledgeDemotionOperation(
    { _id: "legacy-3", status: "approved" },
    migratedAt,
  );
  assert.deepEqual(withoutUpdatedAt.updateOne.filter, {
    _id: "legacy-3",
    status: "approved",
    updatedAt: { $exists: false },
  });
});

test("Issue #282 completeness report and boolean predicate use the same missing-field definition", () => {
  const document = {
    category: "other",
    topics: ["water_reuse", "retired_topic"],
    region: "Bihar",
  };
  assert.deepEqual(getIncompletePublicKnowledgeMetadataFields(document), ["topics"]);
  assert.equal(hasCompletePublicKnowledgeMetadata(document), false);
});

test("Issue #282 dry-run writes an atomic audit report without database mutations", async () => {
  const reportFile = join(tmpdir(), "aquaveda-knowledge-metadata-dry-run-test.jsonl");
  const files = new Map();
  const calls = [];
  const io = {
    mkdir: async (...args) => calls.push(["mkdir", ...args]),
    stat: async (path) => {
      if (files.has(path)) return {};
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    rm: async (path) => {
      calls.push(["rm", path]);
      files.delete(path);
    },
    appendFile: async (path, content) => {
      calls.push(["appendFile", path]);
      files.set(path, (files.get(path) ?? "") + content);
    },
    rename: async (from, to) => {
      calls.push(["rename", from, to]);
      files.set(to, files.get(from));
      files.delete(from);
    },
  };
  const document = {
    _id: "dry-1",
    title: "Legacy",
    status: "approved",
    category: "other",
    topics: [],
    region: "",
    regionKey: "",
    updatedAt: new Date("2026-11-01T00:00:00.000Z"),
    reviewHistory: [],
  };
  let writes = 0;
  const collection = {
    find: () => ({
      sort: () => ({
        async *[Symbol.asyncIterator]() {
          yield document;
        },
      }),
    }),
    bulkWrite: async () => { writes += 1; return { matchedCount: 0, modifiedCount: 0 }; },
  };

  const report = await remediateIncompleteApprovedKnowledge({
    reportFile,
    collection,
    io,
    clock: () => new Date("2026-12-03T08:00:00.000Z"),
  });

  assert.equal(report.candidates, 1);
  assert.equal(report.incomplete, 1);
  assert.equal(report.demoted, 0);
  assert.equal(writes, 0);
  assert.equal(report.reportFile, reportFile);
  assert.equal(files.has(reportFile), true);
  assert.equal([...files.keys()].some((path) => path.includes(".tmp-")), false);
  assert.match(files.get(reportFile), /would-demote/);
});

test("Issue #282 refuses an existing report and keeps its contents intact", async () => {
  const reportFile = join(tmpdir(), "aquaveda-knowledge-metadata-existing-report.jsonl");
  const files = new Map([[reportFile, "operator evidence\n"]]);
  const io = {
    mkdir: async () => {},
    stat: async (path) => {
      if (files.has(path)) return {};
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    rm: async (path) => files.delete(path),
    appendFile: async (path, content) => files.set(path, (files.get(path) ?? "") + content),
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  };
  let queried = false;
  const collection = {
    find: () => { queried = true; throw new Error("must not scan after report conflict"); },
    bulkWrite: async () => { throw new Error("must not write"); },
  };

  await assert.rejects(
    () => remediateIncompleteApprovedKnowledge({ reportFile, collection, io }),
    /Refusing to overwrite existing migration report/,
  );
  assert.equal(queried, false);
  assert.equal(files.get(reportFile), "operator evidence\n");
  assert.equal([...files.keys()].some((path) => path.includes(".tmp-")), false);
});

test("Issue #282 handles a report initialization failure without leaving a temp file", async () => {
  const reportFile = join(tmpdir(), "aquaveda-knowledge-metadata-init-failure.jsonl");
  const temporaryFile = `${reportFile}.tmp-${process.pid}`;
  const files = new Map();
  const io = {
    mkdir: async () => {},
    stat: async (path) => {
      if (files.has(path)) return {};
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    rm: async (path) => files.delete(path),
    appendFile: async (path) => {
      if (path === temporaryFile) throw new Error("simulated report initialization failure");
    },
    rename: async () => { throw new Error("must not publish"); },
  };
  const collection = {
    find: () => { throw new Error("must not query after report initialization failure"); },
    bulkWrite: async () => { throw new Error("must not write"); },
  };

  await assert.rejects(
    () => remediateIncompleteApprovedKnowledge({ reportFile, collection, io }),
    /simulated report initialization failure/,
  );
  assert.equal(files.has(reportFile), false);
  assert.equal(files.has(temporaryFile), false);
});

test("Issue #282 partial migration publishes a failure audit and removes its temp file", async () => {
  const reportFile = join(tmpdir(), "aquaveda-knowledge-metadata-failing-report.jsonl");
  const files = new Map();
  const io = {
    mkdir: async () => {},
    stat: async (path) => {
      if (files.has(path)) return {};
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    rm: async (path) => files.delete(path),
    appendFile: async (path, content) => files.set(path, (files.get(path) ?? "") + content),
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  };
  const documents = Array.from({ length: 500 }, (_, index) => ({
    _id: `partial-${index}`,
    title: `Legacy ${index}`,
    status: "approved",
    category: "other",
    topics: [],
    region: "",
    regionKey: "",
    updatedAt: new Date("2026-11-01T00:00:00.000Z"),
    reviewHistory: [],
  }));
  let bulkCalls = 0;
  const collection = {
    find: () => ({
      sort: () => ({
        async *[Symbol.asyncIterator]() {
          for (const document of documents) yield document;
        },
      }),
    }),
    bulkWrite: async () => {
      bulkCalls += 1;
      throw new Error("simulated bulk failure");
    },
  };

  await assert.rejects(
    () => remediateIncompleteApprovedKnowledge({
      apply: true,
      reportFile,
      collection,
      io,
      clock: () => new Date("2026-12-03T08:00:00.000Z"),
    }),
    /simulated bulk failure/,
  );
  assert.equal(bulkCalls, 1);
  assert.equal(files.has(reportFile), false);
  const failedPath = [...files.keys()].find((path) => path.endsWith(".failed-1796284800000"));
  assert.ok(failedPath);
  const failedContents = files.get(failedPath);
  assert.match(failedContents, /"id":"partial-0"/);
  assert.match(failedContents, /"id":"partial-499"/);
  assert.match(failedContents, /"type":"migration-failure"/);
  assert.match(failedContents, /"attemptedCandidates":500/);
  assert.equal([...files.keys()].some((path) => path.includes(".tmp-")), false);
});

test("classification covers every active Category with representative vectors", () => {
  const cases = [
    ["water_conservation", "Water conservation and water saving practices"],
    ["water_supply", "Municipal water supply and piped distribution"],
    ["water_quality", "Water quality monitoring and contamination testing"],
    ["groundwater", "Groundwater levels and aquifer recharge"],
    ["wastewater_sanitation", "Wastewater treatment and sanitation"],
    ["agriculture_irrigation", "Agriculture crops and irrigation"],
    ["flood_drainage", "Flooding and drainage during storms"],
    ["water_governance", "Water policy, regulation and water rights"],
    ["community_practice", "Village community water awareness practices"],
    ["other", "AquaVeda field notes with general water knowledge"],
  ];

  for (const [expected, text] of cases) {
    assert.equal(classifyKnowledgeDocument({ title: text }).category, expected, expected);
  }
});

test("classification covers every active Topic with representative vectors", () => {
  const cases = [
    ["water_reuse", "Water reuse and recycled water"],
    ["efficient_irrigation", "Efficient irrigation with drip irrigation"],
    ["rainwater_harvesting", "Rainwater harvesting and collection"],
    ["sustainable_water_management", "Sustainable water management"],
    ["groundwater_recharge", "Groundwater recharge through an aquifer recharge well"],
    ["water_quality_monitoring", "Water quality monitoring and water testing"],
    ["water_treatment", "Water treatment using filtration and chlorination"],
    ["wastewater_reuse", "Wastewater reuse of treated wastewater"],
    ["sanitation", "Sanitation with septic and toilet facilities"],
    ["stormwater_management", "Stormwater management and urban drainage"],
    ["water_distribution_networks", "Water distribution network and piped distribution"],
    ["water_rights", "Water rights and water entitlement"],
    ["community_water_management", "Community water management in a village"],
    ["drought_management", "Drought management and drought resilience"],
  ];

  for (const [expected, text] of cases) {
    assert.ok(
      classifyKnowledgeDocument({ title: text }).topics.includes(expected),
      expected,
    );
  }
});

test("overlap uses deterministic Category precedence rather than declaration order", () => {
  const result = classifyKnowledgeDocument({
    title: "Rainwater harvesting for efficient irrigation",
    body: "Farmers use drip irrigation to conserve water.",
  });

  assert.equal(result.category, "agriculture_irrigation");
  assert.deepEqual(result.topics, [
    "efficient_irrigation",
    "rainwater_harvesting",
  ]);
});

test("migration falls back to the canonical Other category instead of leaving a record unclassified", () => {
  const result = classifyKnowledgeDocument({
    title: "AquaVeda field notes",
    body: "General water knowledge with no narrower migration signal.",
  });

  assert.equal(result.category, "other");
  assert.deepEqual(result.topics, []);
});

test("migration patch fills independent missing fields even when another taxonomy field is invalid", () => {
  const result = buildKnowledgeMigrationPatch({
    _id: "article-1",
    title: "Groundwater recharge",
    body: "Aquifer recharge through a recharge well.",
    region: "  Bihar\u00A0 ",
    category: "retired_or_unknown_category",
    topics: ["groundwater_recharge", "retired_or_unknown_topic"],
    regionKey: null,
  });

  assert.deepEqual(result.set, {
    regionKey: "bihar",
  });
  assert.deepEqual(result.issues, [
    {
      field: "category",
      value: "retired_or_unknown_category",
      reason: "unknown-or-retired",
    },
    {
      field: "topics",
      value: ["retired_or_unknown_topic"],
      reason: "unknown-or-retired",
    },
  ]);
});

test("migration rewrites explicitly mapped persisted identities and remains idempotent", () => {
  assert.deepEqual(PERSISTED_CATEGORY_REWRITES, {});
  assert.deepEqual(PERSISTED_TOPIC_REWRITES, {});

  const rewriteOptions = {
    categoryRewrites: { legacy_quality: "water_quality" },
    topicRewrites: { legacy_treatment: "water_treatment" },
  };

  const result = buildKnowledgeMigrationPatch(
    {
      category: "legacy_quality",
      topics: ["legacy_treatment", "water_quality_monitoring"],
      region: "Bihar",
      regionKey: null,
      title: "Water treatment",
      body: "Filtration",
    },
    rewriteOptions,
  );

  assert.deepEqual(result.set, {
    category: "water_quality",
    topics: ["water_treatment", "water_quality_monitoring"],
    regionKey: "bihar",
  });
  assert.deepEqual(result.rewrites, [
    { field: "category", from: "legacy_quality", to: "water_quality" },
    { field: "topics", from: "legacy_treatment", to: "water_treatment" },
  ]);
  assert.deepEqual(result.issues, []);

  const rerun = buildKnowledgeMigrationPatch(
    {
      category: "water_quality",
      topics: ["water_treatment", "water_quality_monitoring"],
      region: "Bihar",
      regionKey: "bihar",
      title: "Water treatment",
      body: "Filtration",
    },
    rewriteOptions,
  );

  assert.deepEqual(rerun.set, {});
  assert.deepEqual(rerun.rewrites, []);
  assert.deepEqual(rerun.issues, []);
});

test("persisted rewrite validation rejects inactive targets, active sources, and chains", () => {
  assert.throws(
    () => validatePersistedRewriteMap(
      { legacy: "missing" },
      new Set(["water_quality"]),
      "Category",
    ),
    /target is not ACTIVE/,
  );
  assert.throws(
    () => validatePersistedRewriteMap(
      { water_quality: "other" },
      new Set(["water_quality", "other"]),
      "Category",
    ),
    /cannot be a rewrite source/,
  );
  assert.throws(
    () => validatePersistedRewriteMap(
      { legacy: "middle", middle: "water_quality" },
      new Set(["middle", "water_quality"]),
      "Category",
    ),
    /chain\/cycle/,
  );
});

test("rewrite registry is explicit source-controlled infrastructure", () => {
  assert.ok(Object.isFrozen(PERSISTED_CATEGORY_REWRITES));
  assert.ok(Object.isFrozen(PERSISTED_TOPIC_REWRITES));
  assert.equal(MIGRATION_CATEGORY_RULES.length, 9);
  assert.equal(MIGRATION_TOPIC_RULES.length, 14);
});

test("migration does not overwrite already-populated canonical metadata", () => {
  const result = buildKnowledgeMigrationPatch({
    title: "Water quality monitoring",
    body: "Monitor water quality.",
    region: "Bihar",
    regionKey: "bihar",
    category: "water_quality",
    topics: ["water_quality_monitoring"],
  });

  assert.deepEqual(result.set, {});
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.rewrites, []);
});
