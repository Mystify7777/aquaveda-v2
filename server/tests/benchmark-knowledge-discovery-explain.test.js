import test from "node:test";
import assert from "node:assert/strict";

import { extractAggregationExplain } from "../scripts/benchmark-knowledge-discovery-explain.js";

test("extracts execution stats from a representative MongoDB 7 aggregation explain", () => {
  const explanation = {
    explainVersion: "1",
    stages: [
      {
        $cursor: {
          queryPlanner: {
            namespace: "aquaveda_v2_knowledge_benchmark.knowledge",
            winningPlan: {
              stage: "FETCH",
              inputStage: {
                stage: "IXSCAN",
                keyPattern: { status: 1, category: 1, updatedAt: -1, _id: 1 },
                indexName: "status_1_category_1_updatedAt_-1__id_1",
              },
            },
          },
          executionStats: {
            executionSuccess: true,
            nReturned: 5,
            executionTimeMillis: 2,
            totalKeysExamined: 12,
            totalDocsExamined: 5,
          },
        },
      },
      {
        $match: { status: "approved" },
      },
    ],
  };

  const result = extractAggregationExplain(explanation);

  assert.deepEqual(result.executionStats, {
    executionSuccess: true,
    nReturned: 5,
    executionTimeMillis: 2,
    totalKeysExamined: 12,
    totalDocsExamined: 5,
  });
  assert.equal(result.winningPlan.stage, "FETCH");
  assert.equal(result.winningPlan.inputStage.stage, "IXSCAN");
  assert.equal(
    result.winningPlan.inputStage.indexName,
    "status_1_category_1_updatedAt_-1__id_1",
  );
});

test("rejects an aggregation explain without execution statistics", () => {
  assert.throws(
    () =>
      extractAggregationExplain({
        stages: [{ $match: { status: "approved" } }],
      }),
    /did not contain executionStats/,
  );
});
