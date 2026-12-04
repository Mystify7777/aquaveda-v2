import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { connectDB, disconnectDB } from "../src/config/db.js";
import { Knowledge } from "../src/models/Knowledge.js";
import {
  buildIncompleteApprovedKnowledgeAuditRecord,
  buildIncompleteApprovedKnowledgeDemotionOperation,
  hasCompletePublicKnowledgeMetadata,
} from "../src/domain/knowledge-migration.js";

const BATCH_SIZE = 500;
const DEFAULT_REPORT_FILE = "knowledge-public-metadata-migration-report.jsonl";

async function assertReportDestinationIsUnused(destination, io) {
  try {
    await io.stat(destination);
    throw new Error(
      `Refusing to overwrite existing migration report: ${destination}. Choose a new --report path.`,
    );
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

export async function remediateIncompleteApprovedKnowledge({
  apply = false,
  reportFile = null,
  io = { appendFile, mkdir, rename, rm, stat },
  collection = Knowledge.collection,
  clock = () => new Date(),
} = {}) {
  if (apply && !reportFile) {
    throw new Error("Applying metadata remediation requires an explicit audit report path.");
  }

  const summary = {
    candidates: 0,
    complete: 0,
    incomplete: 0,
    matchedForDemotion: 0,
    demoted: 0,
    conflicted: 0,
    applied: apply,
    migrationTimestamp: clock(),
  };
  const destinationReportFile = reportFile ? resolve(reportFile) : null;
  const temporaryReportFile = destinationReportFile
    ? `${destinationReportFile}.tmp-${process.pid}`
    : null;
  const operations = [];
  const auditRecords = [];
  let temporaryReportCreated = false;
  let reportPublished = false;

  if (destinationReportFile) {
    await io.mkdir(dirname(destinationReportFile), { recursive: true });
    await assertReportDestinationIsUnused(destinationReportFile, io);
    await io.rm(temporaryReportFile, { force: true });
    await io.appendFile(temporaryReportFile, "");
    temporaryReportCreated = true;
  }

  const appendAuditBatch = async (records) => {
    if (!temporaryReportFile || records.length === 0) return;
    await io.appendFile(
      temporaryReportFile,
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    );
  };

  try {
    const cursor = collection.find(
      { status: "approved" },
      {
        projection: {
          _id: 1,
          title: 1,
          category: 1,
          topics: 1,
          region: 1,
          regionKey: 1,
          updatedAt: 1,
          reviewHistory: 1,
        },
      },
    ).sort({ _id: 1 });

    let batchRecords = [];
    for await (const document of cursor) {
      summary.candidates += 1;

      if (hasCompletePublicKnowledgeMetadata(document)) {
        summary.complete += 1;
        continue;
      }

      summary.incomplete += 1;
      const auditRecord = buildIncompleteApprovedKnowledgeAuditRecord(
        document,
        summary.migrationTimestamp,
      );
      auditRecord.action = apply ? "demote" : "would-demote";
      auditRecords.push(auditRecord);
      batchRecords.push(auditRecord);

      if (apply) {
        operations.push(
          buildIncompleteApprovedKnowledgeDemotionOperation(
            document,
            summary.migrationTimestamp,
          ),
        );
      }

      if (batchRecords.length >= BATCH_SIZE) {
        await appendAuditBatch(batchRecords);
        batchRecords = [];
      }

      if (apply && operations.length >= BATCH_SIZE) {
        const result = await collection.bulkWrite(operations, {
          ordered: true,
        });
        summary.matchedForDemotion += result.matchedCount;
        summary.demoted += result.modifiedCount;
        summary.conflicted += operations.length - result.matchedCount;
        operations.length = 0;
      }
    }

    await appendAuditBatch(batchRecords);

    if (apply && operations.length > 0) {
      const result = await collection.bulkWrite(operations, {
        ordered: true,
      });
      summary.matchedForDemotion += result.matchedCount;
      summary.demoted += result.modifiedCount;
      summary.conflicted += operations.length - result.matchedCount;
      operations.length = 0;
    }

    if (temporaryReportFile) {
      await io.appendFile(
        temporaryReportFile,
        JSON.stringify({
          type: "migration-summary",
          ...summary,
        }) + "\n",
      );
      await io.rename(temporaryReportFile, destinationReportFile);
      reportPublished = true;
      temporaryReportCreated = false;
    }

    return {
      ...summary,
      reportFile: reportPublished ? destinationReportFile : null,
    };
  } catch (error) {
    // Keep operator evidence if the database write partially succeeded.
    // The normal report path remains untouched; failure output is published
    // beside it so a retry cannot overwrite or obscure the earlier run.
    if (temporaryReportFile && temporaryReportCreated) {
      const failedReport = `${destinationReportFile}.failed-${summary.migrationTimestamp.getTime()}`;
      try {
        const failedContents = [
          ...auditRecords.map((record) => JSON.stringify(record)),
          JSON.stringify({
            type: "migration-failure",
            error: error?.name ?? "Error",
            matchedForDemotion: summary.matchedForDemotion,
            demoted: summary.demoted,
            conflicted: summary.conflicted,
            attemptedCandidates: auditRecords.length,
            applied: apply,
            migrationTimestamp: summary.migrationTimestamp,
          }),
        ].join("\n") + "\n";
        await io.rm(temporaryReportFile, { force: true });
        await io.appendFile(temporaryReportFile, failedContents);
        await io.rename(temporaryReportFile, failedReport);
        temporaryReportCreated = false;
      } catch {
        // Do not mask the migration error. The finally block removes only
        // an unpublishable temp file; any existing audit report is retained.
      }
    }
    throw error;
  } finally {
    if (temporaryReportFile && temporaryReportCreated) {
      await io.rm(temporaryReportFile, { force: true });
    }
  }
}

function printReport(report) {
  console.log(JSON.stringify(report, null, 2));
  if (report.reportFile) {
    console.log(`[knowledge-public-metadata-migration] audit report: ${report.reportFile}`);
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
    const report = await remediateIncompleteApprovedKnowledge({
      apply,
      reportFile,
    });
    printReport(report);
  } finally {
    await disconnectDB();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(
      `[knowledge-public-metadata-migration] failed: ${err?.name ?? "Error"}: ${err?.message ?? "unknown"}`,
    );
    process.exitCode = 1;
  });
}
