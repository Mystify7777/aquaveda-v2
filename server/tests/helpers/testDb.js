import mongoose from "mongoose";
import { connectDB, disconnectDB } from "../../src/config/db.js";
import { assertTestDatabaseSeparation } from "../../src/config/env.js";
import { Issue } from "../../src/models/Issue.js";
import { Knowledge } from "../../src/models/Knowledge.js";
import { KnowledgeRevision } from "../../src/models/KnowledgeRevision.js";
import { Comment } from "../../src/models/Comment.js";
import { Project } from "../../src/models/Project.js";
import { User } from "../../src/models/User.js";
import { Session } from "../../src/models/Session.js";
import { PasswordResetCredential } from "../../src/models/PasswordResetCredential.js";
import { DiscussionReport } from "../../src/models/DiscussionReport.js";
import { GovernanceEvent } from "../../src/models/GovernanceEvent.js";

// Public test-only key for refresh-recovery coverage; deployments must provide their own.
process.env.SESSION_RECOVERY_SECRET ||= "EkTyViZCpZ3VCAOjeNk2fhdeWlKmreTXY096Bir+zRQ=";

/**
 * Test helper for service-layer tests.
 *
 * Deliberately uses a REAL MongoDB connection (via TEST_MONGO_URI, kept
 * separate from the application's MONGO_URI) rather than mocking
 * Mongoose or faking the conditional-update mechanism with an in-memory
 * boolean. The concurrency tests specifically depend on this — they only
 * mean something if MongoDB itself is serializing the conditional writes,
 * not a test double pretending to.
 *
 * connectDB() loads dotenv itself (see src/config/db.js), so no separate
 * env-loading step is needed here regardless of whether this file is
 * reached via `npm test` or any other entry point.
 *
 * TEST_MONGO_URI is required and must differ from MONGO_URI — tests must
 * never run against the development database. The configured MongoDB must
 * support transactions (replica set or sharded cluster). This is enforced
 * by the CI/local fallback setup below.
 *
 * When TEST_MONGO_URI is not set in the environment (e.g. a developer
 * without a local MongoDB installation), MongoMemoryReplSet is used as a
 * transparent substitute: it downloads a real mongod binary on first run
 * (cached in ~/.cache/mongodb-binaries) and starts a single-node replica set
 * in-process so transaction semantics are exercised locally.
 * TEST_MONGO_URI is then set to the ephemeral URI so the rest of this
 * module's logic is unchanged — no test file needs to know or care.
 */

/** Holds the MongoMemoryServer instance when we started it ourselves. */
let _memoryServer = null;

export async function setupTestDb() {
  if (!process.env.TEST_MONGO_URI) {
    // No real MongoDB configured — start an in-process one.
    // Dynamic import keeps the dev-only package out of the production
    // bundle; mongodb-memory-server is listed in devDependencies only.
    const { MongoMemoryReplSet } = await import("mongodb-memory-server");
    _memoryServer = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
    });
    process.env.TEST_MONGO_URI = _memoryServer.getUri();
  }

  assertTestDatabaseSeparation(process.env.TEST_MONGO_URI, process.env.MONGO_URI);

  await connectDB({ envVar: "TEST_MONGO_URI" });
}

export async function teardownTestDb() {
  await disconnectDB();

  if (_memoryServer) {
    await _memoryServer.stop();
    _memoryServer = null;
    // Remove the injected env var so it doesn't leak if the process is reused.
    delete process.env.TEST_MONGO_URI;
  }
}

export async function clearCollections() {
  await Promise.all([
    Issue.deleteMany({}),
    Knowledge.deleteMany({}),
    KnowledgeRevision.deleteMany({}),
    Comment.deleteMany({}),
    Project.deleteMany({}),
    User.deleteMany({}),
    Session.deleteMany({}),
    PasswordResetCredential.deleteMany({}),
    DiscussionReport.deleteMany({}),
    // GovernanceEvent is append-only: Mongoose deleteMany is rejected by design,
    // so test cleanup uses the raw driver. Test-only; no application path does this.
    GovernanceEvent.collection.deleteMany({}),
  ]);
}

/**
 * A plain actorContext fixture. Services never query the User collection
 * (confirmed by inspection — none of the four service files import
 * User), so this does not need to correspond to a real User document.
 */
export function fakeActor(role = "USER") {
  return { id: new mongoose.Types.ObjectId().toString(), role };
}

export function fakeObjectId() {
  return new mongoose.Types.ObjectId().toString();
}

export const validPoint = (coords = [77.5, 12.9]) => ({
  type: "Point",
  coordinates: coords,
});
