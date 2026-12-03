import { appendFile, rename, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { connectDB, disconnectDB } from "../src/config/db.js";
import { Knowledge } from "../src/models/Knowledge.js";
import { hasCompletePublicKnowledgeMetadata } from "../src/domain/knowledge-migration.js";
import { getActiveCategories, getActiveTopics } from "../src/domain/knowledge-taxonomy.js";

const BATCH_SIZE = 500;
const DEFAULT_REPORT_FILE = "knowledge-public-metadata-migration-report.jsonl";

const ACTIVE_CATEGORIES = new Set(getActiveCategories().map(({ slug }) => slug));
const ACTIVE_TOPICS = new Set(getActiveTopics().map(({ slug }) => slug));

function missingMetadata(document) {
  const missing = [];
  if (typeof document.category !== "string" || !ACTIVE_CATEGORIES.has(document.category)) {
    missing.push("category");
  }
  if (
    !Array.isArray(document.topics) ||
    document.topics.length === 0 ||
    document.topics.some((topic) => typeof topic !== "string" || !ACTIVE_TOPICS.has(topic))
  ) {
    missing.push("topics");
  }
  if (typeof document.region !== "string" || document.region.trim().length === 0) {
    missing.push("region");
  }

  return missing;
}

export async function remediateIncompleteApprovedKnowledge({
  apply = false,
  reportFile = null,
} = {}) {
  const summary = {
    candidates: 0,
    complete: 0,
    incomplete: 0,
    demoted: 0,
    applied: apply,
  };
  const reportLines = [];
  const operations = [];
  const temporaryReportFile = reportFile ? `${reportFile}.tmp-${process.pid}` : null;

  if (temporaryReportFile) await rm(temporaryReportFile, { force: true });

  const cursor = Knowledge.collection.find(
    { status: "approved" },
    {
      projection: {
        _id: 1,
        title: 1,
        category: 1,
        topics: 1,
        region: 1,
        regionKey: 1,
      },
    },
  ).sort({ _id: 1 });

  for await (const document of cursor) {
    summary.candidates += 1;

    if (hasCompletePublicKnowledgeMetadata(document)) {
      summary.complete += 1;
      continue;
    }

    summary.incomplete += 1;
    const record = {
      id: String(document._id),
      title: document.title,
      status: "approved",
      missing: missingMetadata(document),
      existing: {
        category: document.category ?? null,
        topics: document.topics ?? null,
        region: document.region ?? null,
        regionKey: document.regionKey ?? null,
      },
      remediation: "approved -> draft; author must complete discovery metadata and resubmit",
    };

    if (reportFile) {
      reportLines.push(JSON.stringify(record));
      if (reportLines.length >= BATCH_SIZE) {
        await appendFile(temporaryReportFile, reportLines.join("\n") + "\n");
        reportLines.length = 0;
      }
    }

    if (apply) {
      operations.push({
        updateOne: {
          filter: { _id: document._id, status: "approved" },
          update: { $set: { status: "draft" } },
        },
      });

      if (operations.length >= BATCH_SIZE) {
        const result = await Knowledge.collection.bulkWrite(operations, { ordered: true });
        summary.demoted += result.modifiedCount;
        operations.length = 0;
      }
    }
  }

  if (reportFile && reportLines.length > 0) {
    await appendFile(temporaryReportFile, reportLines.join("\n") + "\n");
  }

  if (temporaryReportFile) await rename(temporaryReportFile, reportFile);

  if (apply && operations.length > 0) {
    const result = await Knowledge.collection.bulkWrite(operations, { ordered: true });
    summary.demoted += result.modifiedCount;
  }

  return { ...summary, reportFile };
}

function printReport(report) {
  console.log(JSON.stringify(report, null, 2));
  if (report.reportFile) {
    console.log(`[knowledge-public-metadata-migration] review report: ${report.reportFile}`);
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const reportIndex = process.argv.indexOf("--report");
  let reportFile = DEFAULT_REPORT_FILE;

  if (reportIndex >= 0 && process.argv[reportIndex + 1]) {
    reportFile = process.argv[reportIndex + 1];
  }

  await connectDB();
  try {
    const report = await remediateIncompleteApprovedKnowledge({ apply, reportFile });
    printReport(report);
  } finally {
    await disconnectDB();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(
      `[knowledge-public-metadata-migration] failed: ${err?.name ?? "Error"}`,
    );
    process.exitCode = 1;
  });
}
