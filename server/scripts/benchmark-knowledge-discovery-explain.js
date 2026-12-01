function isExecutionStats(value) {
  return (
    value &&
    typeof value === "object" &&
    Number.isFinite(value.nReturned) &&
    Number.isFinite(value.totalKeysExamined) &&
    Number.isFinite(value.totalDocsExamined)
  );
}

function findExecutionStats(value, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);

  if (isExecutionStats(value)) return value;

  for (const child of Object.values(value)) {
    const found = findExecutionStats(child, seen);
    if (found) return found;
  }

  return null;
}

function findWinningPlan(value, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);

  if (value.queryPlanner?.winningPlan) {
    return value.queryPlanner.winningPlan;
  }

  for (const child of Object.values(value)) {
    const found = findWinningPlan(child, seen);
    if (found) return found;
  }

  return null;
}

/**
 * MongoDB aggregation explains expose execution statistics inside the
 * aggregation explain stage tree, commonly stages[0].$cursor.executionStats
 * for a non-sharded collection. They are not guaranteed to exist at
 * explanation.executionStats like a find() explain.
 */
export function extractAggregationExplain(explanation) {
  const executionStats = findExecutionStats(explanation);
  if (!executionStats) {
    throw new Error(
      "Aggregation explain did not contain executionStats with nReturned, totalKeysExamined, and totalDocsExamined",
    );
  }

  return {
    executionStats,
    winningPlan: findWinningPlan(explanation),
  };
}
