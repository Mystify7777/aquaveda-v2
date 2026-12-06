import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  getRequiredEnv,
  getAccessSecret,
  getRefreshSecret,
  parseDurationToMs,
  DEFAULT_ACCESS_TOKEN_EXPIRES,
  validateAuthConfig,
  validateStartupConfig,
  isSameMongoDatabase,
  assertTestDatabaseSeparation,
  resolveCookieSameSite,
  resolveCookieDomain,
  resolveTrustedProxyHops,
  resolveSelfGrantThreshold,
  resolveFrontendBaseUrl,
} from "../src/config/env.js";

const VALID_ACCESS_SECRET = "secure-random-access-secret-32-chars-long";
const VALID_REFRESH_SECRET = "secure-random-refresh-secret-32-chars-long";
const VALID_RECOVERY_SECRET = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");

function baseValidEnv(overrides = {}) {
  return {
    MONGO_URI: "mongodb://127.0.0.1:27017/aquaveda_v2_dev",
    JWT_ACCESS_SECRET: VALID_ACCESS_SECRET,
    JWT_REFRESH_SECRET: VALID_REFRESH_SECRET,
    SESSION_RECOVERY_SECRET: VALID_RECOVERY_SECRET,
    JWT_ACCESS_EXPIRES: "15m",
    JWT_REFRESH_EXPIRES: "7d",
    COOKIE_SAME_SITE: "none",
    ALLOWED_ORIGINS: "http://localhost:3000",
    ...overrides,
  };
}

describe("src/config/env.js — getRequiredEnv", () => {
  it("returns the variable value when present", () => {
    const val = getRequiredEnv("TEST_VAR", { TEST_VAR: "hello" });
    assert.equal(val, "hello");
  });

  it("throws clear startup error when variable is missing or empty", () => {
    assert.throws(
      () => getRequiredEnv("MISSING_VAR", {}),
      /Missing required environment variable: MISSING_VAR/
    );
    assert.throws(
      () => getRequiredEnv("EMPTY_VAR", { EMPTY_VAR: "" }),
      /Missing required environment variable: EMPTY_VAR/
    );
  });
});

describe("src/config/env.js — secret separation", () => {
  it("returns access and refresh secrets when both are set and distinct", () => {
    const env = baseValidEnv();
    assert.equal(getAccessSecret(env), VALID_ACCESS_SECRET);
    assert.equal(getRefreshSecret(env), VALID_REFRESH_SECRET);
  });

  it("throws if access secret is missing", () => {
    const env = baseValidEnv({ JWT_ACCESS_SECRET: undefined });
    assert.throws(
      () => getAccessSecret(env),
      /Missing required environment variable: JWT_ACCESS_SECRET/
    );
  });

  it("throws if refresh secret is missing", () => {
    const env = baseValidEnv({ JWT_REFRESH_SECRET: undefined });
    assert.throws(
      () => getRefreshSecret(env),
      /Missing required environment variable: JWT_REFRESH_SECRET/
    );
  });

  it("strictly refuses identical access and refresh secrets (key separation invariant)", () => {
    const sharedSecret = "shared-identical-secret-value-32-characters";
    const env = baseValidEnv({
      JWT_ACCESS_SECRET: sharedSecret,
      JWT_REFRESH_SECRET: sharedSecret,
    });

    assert.throws(
      () => getAccessSecret(env),
      /Configuration security violation: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct secrets/
    );
    assert.throws(
      () => getRefreshSecret(env),
      /Configuration security violation: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct secrets/
    );
  });
});

describe("access-token refresh scheduling invariant", () => {
  it("keeps the client refresh schedule anchored to the server's 15-minute default", () => {
    assert.equal(parseDurationToMs(DEFAULT_ACCESS_TOKEN_EXPIRES), 15 * 60_000);
  });
});

describe("src/config/env.js — parseDurationToMs", () => {
  it("parses valid duration units correctly", () => {
    assert.equal(parseDurationToMs("10s"), 10_000);
    assert.equal(parseDurationToMs("15m"), 15 * 60_000);
    assert.equal(parseDurationToMs("2h"), 2 * 3_600_000);
    assert.equal(parseDurationToMs("7d"), 7 * 86_400_000);
  });

  it("rejects non-string inputs", () => {
    assert.throws(() => parseDurationToMs(null), /Unrecognized duration format/);
    assert.throws(() => parseDurationToMs(123), /Unrecognized duration format/);
  });

  it("rejects invalid duration formats", () => {
    assert.throws(() => parseDurationToMs(""), /Unrecognized duration format/);
    assert.throws(() => parseDurationToMs("15"), /Unrecognized duration format/);
    assert.throws(() => parseDurationToMs("15w"), /Unrecognized duration format/);
    assert.throws(() => parseDurationToMs("15 mins"), /Unrecognized duration format/);
    assert.throws(() => parseDurationToMs("-5m"), /Unrecognized duration format/);
  });

  it("rejects zero duration", () => {
    assert.throws(
      () => parseDurationToMs("0s"),
      /Invalid duration: "0s". Duration must be greater than zero/
    );
    assert.throws(
      () => parseDurationToMs("0m"),
      /Invalid duration: "0m". Duration must be greater than zero/
    );
  });
});

describe("src/config/env.js — validateAuthConfig & validateStartupConfig", () => {
  it("accepts a completely valid configuration", () => {
    const env = baseValidEnv();
    assert.equal(validateAuthConfig(env), true);
    assert.equal(validateStartupConfig(env), true);
  });

  it("fails startup validation if MONGO_URI is missing", () => {
    const env = baseValidEnv({ MONGO_URI: "" });
    assert.throws(
      () => validateStartupConfig(env),
      /Missing required environment variable: MONGO_URI/
    );
  });

  it("fails if access token lifetime is greater than or equal to refresh token lifetime", () => {
    // Equal lifetimes
    assert.throws(
      () => validateAuthConfig(baseValidEnv({ JWT_ACCESS_EXPIRES: "7d", JWT_REFRESH_EXPIRES: "7d" })),
      /JWT_ACCESS_EXPIRES \("7d"\) must be strictly shorter than JWT_REFRESH_EXPIRES \("7d"\)/
    );

    // Inverted lifetimes (access longer than refresh)
    assert.throws(
      () => validateAuthConfig(baseValidEnv({ JWT_ACCESS_EXPIRES: "14d", JWT_REFRESH_EXPIRES: "7d" })),
      /JWT_ACCESS_EXPIRES \("14d"\) must be strictly shorter than JWT_REFRESH_EXPIRES \("7d"\)/
    );
  });

  it("locks access-token expiry to the client refresh scheduler invariant", () => {
    assert.throws(
      () => validateAuthConfig(baseValidEnv({ JWT_ACCESS_EXPIRES: "10m", JWT_REFRESH_EXPIRES: "30d" })),
      /JWT_ACCESS_EXPIRES is locked to 15m/,
    );
  });

  it("validates cookie SameSite and Domain attributes", () => {
    assert.throws(
      () => validateAuthConfig(baseValidEnv({ COOKIE_SAME_SITE: "invalid" })),
      /Invalid COOKIE_SAME_SITE value/
    );
    assert.throws(
      () => validateAuthConfig(baseValidEnv({ COOKIE_DOMAIN: "invalid domain with spaces" })),
      /Invalid COOKIE_DOMAIN value/
    );
  });
});

describe("src/config/env.js — production security requirements", () => {
  const prodBase = (overrides = {}) =>
    baseValidEnv({
      NODE_ENV: "production",
      JWT_ACCESS_SECRET: "valid-production-access-auth-key-abcdefghijklmn",
      JWT_REFRESH_SECRET: "valid-production-refresh-auth-key-abcdefghijklmn",
      ALLOWED_ORIGINS: "https://app.aquaveda.org",
      ...overrides,
    });

  it("passes when production configuration satisfies all requirements", () => {
    assert.equal(validateAuthConfig(prodBase()), true);
  });

  it("refuses secrets shorter than 32 characters in production", () => {
    assert.throws(
      () => validateAuthConfig(prodBase({ JWT_ACCESS_SECRET: "short-secret" })),
      /Production security violation: JWT_ACCESS_SECRET must be at least 32 characters long/
    );
    assert.throws(
      () => validateAuthConfig(prodBase({ JWT_REFRESH_SECRET: "short-secret" })),
      /Production security violation: JWT_REFRESH_SECRET must be at least 32 characters long/
    );
  });

  it("refuses placeholder or predictable pattern secrets in production", () => {
    assert.throws(
      () =>
        validateAuthConfig(
          prodBase({
            JWT_ACCESS_SECRET: "test-access-secret-placeholder-for-tests-32-chars",
          })
        ),
      /Production security violation: JWT secrets must not contain predictable placeholder pattern "test-"/
    );

    assert.throws(
      () =>
        validateAuthConfig(
          prodBase({
            JWT_REFRESH_SECRET: "my-production-secret-password-longer-than-32-chars",
          })
        ),
      /Production security violation: JWT secrets must not contain predictable placeholder pattern "secret"/
    );
  });

  it("refuses missing or empty ALLOWED_ORIGINS in production", () => {
    assert.throws(
      () => validateAuthConfig(prodBase({ ALLOWED_ORIGINS: "" })),
      /Production configuration error: ALLOWED_ORIGINS must be set in production/
    );
  });

  it("refuses wildcard '*' in ALLOWED_ORIGINS in production", () => {
    assert.throws(
      () => validateAuthConfig(prodBase({ ALLOWED_ORIGINS: "*" })),
      /Production security violation: ALLOWED_ORIGINS must not contain wildcard '\*'/
    );
    assert.throws(
      () => validateAuthConfig(prodBase({ ALLOWED_ORIGINS: "https://app.aquaveda.org, *" })),
      /Production security violation: ALLOWED_ORIGINS must not contain wildcard '\*'/
    );
  });
});

describe("src/config/env.js — database separation guards", () => {
  it("isSameMongoDatabase identifies identical URIs", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://127.0.0.1:27017/aquaveda_v2",
        "mongodb://127.0.0.1:27017/aquaveda_v2"
      ),
      true
    );
  });

  it("isSameMongoDatabase identifies loopback aliases targeting the same database", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://localhost:27017/aquaveda_v2",
        "mongodb://127.0.0.1:27017/aquaveda_v2"
      ),
      true
    );
    assert.equal(
      isSameMongoDatabase(
        "mongodb://[::1]:27017/aquaveda_v2",
        "mongodb://localhost:27017/aquaveda_v2"
      ),
      true
    );
  });

  it("isSameMongoDatabase normalizes default port 27017", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://localhost/aquaveda_v2",
        "mongodb://127.0.0.1:27017/aquaveda_v2"
      ),
      true
    );
  });

  it("isSameMongoDatabase ignores query parameters and trailing slashes", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://localhost:27017/aquaveda_v2?retryWrites=true&w=majority",
        "mongodb://127.0.0.1:27017/aquaveda_v2/"
      ),
      true
    );
  });

  it("isSameMongoDatabase distinguishes different database names on same host", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://127.0.0.1:27017/aquaveda_v2_dev",
        "mongodb://127.0.0.1:27017/aquaveda_v2_test"
      ),
      false
    );
  });

  it("isSameMongoDatabase distinguishes different ports", () => {
    assert.equal(
      isSameMongoDatabase(
        "mongodb://127.0.0.1:27017/aquaveda_v2",
        "mongodb://127.0.0.1:27018/aquaveda_v2"
      ),
      false
    );
  });

  it("assertTestDatabaseSeparation refuses identical verbatim URIs", () => {
    assert.throws(
      () =>
        assertTestDatabaseSeparation(
          "mongodb://127.0.0.1:27017/aquaveda_v2",
          "mongodb://127.0.0.1:27017/aquaveda_v2"
        ),
      /TEST_MONGO_URI must not be the same as MONGO_URI — refusing to run tests against the development database/
    );
  });

  it("assertTestDatabaseSeparation refuses loopback alias reuse (localhost vs 127.0.0.1)", () => {
    assert.throws(
      () =>
        assertTestDatabaseSeparation(
          "mongodb://127.0.0.1:27017/aquaveda_v2",
          "mongodb://localhost:27017/aquaveda_v2"
        ),
      /TEST_MONGO_URI must not target the same database as MONGO_URI/
    );
  });

  it("assertTestDatabaseSeparation refuses databases ending in _dev", () => {
    assert.throws(
      () =>
        assertTestDatabaseSeparation(
          "mongodb://127.0.0.1:27017/aquaveda_v2_dev",
          "mongodb://127.0.0.1:27017/other_db"
        ),
      /TEST_MONGO_URI database "aquaveda_v2_dev" ends with "_dev" — refusing to run tests against a development database/
    );
  });

  it("assertTestDatabaseSeparation accepts distinct test and development databases", () => {
    assert.doesNotThrow(() =>
      assertTestDatabaseSeparation(
        "mongodb://127.0.0.1:27017/aquaveda_v2_test",
        "mongodb://127.0.0.1:27017/aquaveda_v2_dev"
      )
    );
  });
});

describe("src/config/env.js — TRUSTED_PROXY_HOPS (Issue #27)", () => {
  it("unset/blank outside production means 0: no forwarded header is trusted", () => {
    assert.equal(resolveTrustedProxyHops({}), 0);
    assert.equal(resolveTrustedProxyHops({ NODE_ENV: "development", TRUSTED_PROXY_HOPS: "  " }), 0);
  });

  it("parses an explicit integer hop count (0 means 'no proxy', allowed in production)", () => {
    assert.equal(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: "1" }), 1);
    assert.equal(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: "3" }), 3);
    assert.equal(resolveTrustedProxyHops({ NODE_ENV: "production", TRUSTED_PROXY_HOPS: "0" }), 0);
  });

  it("rejects values that are not a small non-negative integer", () => {
    for (const bad of ["-1", "1.5", "abc", "true", "11", "1e1", "0x1"]) {
      assert.throws(() => resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: bad }), /TRUSTED_PROXY_HOPS/, bad);
    }
  });

  it("production requires an explicit decision: unset fails startup validation", () => {
    const prod = baseValidEnv({
      NODE_ENV: "production",
      FRONTEND_BASE_URL: "https://app.example.com",
      JWT_ACCESS_SECRET: "valid-production-access-auth-key-abcdefghijklmn",
      JWT_REFRESH_SECRET: "valid-production-refresh-auth-key-abcdefghijklmn",
    });
    assert.throws(() => validateStartupConfig(prod), /TRUSTED_PROXY_HOPS/);
    assert.doesNotThrow(() => validateStartupConfig({ ...prod, TRUSTED_PROXY_HOPS: "1" }));
    assert.doesNotThrow(() => validateStartupConfig({ ...prod, TRUSTED_PROXY_HOPS: "0" }));
  });

  it("development/test startup does not require it", () => {
    assert.doesNotThrow(() => validateStartupConfig(baseValidEnv()));
  });
});

describe("src/config/env.js — SELF_GRANT_EXPERT_THRESHOLD (ADR-0007)", () => {
  it("unset or blank means the default of 5", () => {
    assert.equal(resolveSelfGrantThreshold({}), 5);
    assert.equal(resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: "   " }), 5);
  });

  it("parses an explicit integer; 0 disables self-grant", () => {
    assert.equal(resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: "0" }), 0);
    assert.equal(resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: "3" }), 3);
    assert.equal(resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: " 12 " }), 12);
    assert.equal(resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: "1000" }), 1000);
  });

  it("rejects negative, fractional, non-numeric, exponent/hex and absurd values", () => {
    for (const bad of ["-1", "1.5", "abc", "true", "1e2", "0x5", "1001", "99999999"]) {
      assert.throws(() => resolveSelfGrantThreshold({ SELF_GRANT_EXPERT_THRESHOLD: bad }), /SELF_GRANT_EXPERT_THRESHOLD/, bad);
    }
  });

  it("startup validation fails fast on a malformed value (any environment) and accepts a valid or absent one", () => {
    const base = baseValidEnv();
    assert.doesNotThrow(() => validateStartupConfig(base));
    assert.doesNotThrow(() => validateStartupConfig({ ...base, SELF_GRANT_EXPERT_THRESHOLD: "0" }));
    assert.throws(() => validateStartupConfig({ ...base, SELF_GRANT_EXPERT_THRESHOLD: "-3" }), /SELF_GRANT_EXPERT_THRESHOLD/);
    const prod = baseValidEnv({
      NODE_ENV: "production",
      TRUSTED_PROXY_HOPS: "1",
      FRONTEND_BASE_URL: "https://app.example.com",
      JWT_ACCESS_SECRET: "valid-production-access-auth-key-abcdefghijklmn",
      JWT_REFRESH_SECRET: "valid-production-refresh-auth-key-abcdefghijklmn",
    });
    assert.doesNotThrow(() => validateStartupConfig(prod), "unset is fine in production (a policy default, not a deployment prerequisite)");
    assert.throws(() => validateStartupConfig({ ...prod, SELF_GRANT_EXPERT_THRESHOLD: "x" }), /SELF_GRANT_EXPERT_THRESHOLD/);
  });
});

describe("src/config/env.js — resolveFrontendBaseUrl (password-reset link origin)", () => {
  it("accepts a valid https URL and returns the bare origin", () => {
    assert.equal(resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com" }), "https://app.example.com");
    assert.equal(resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com/" }), "https://app.example.com");
    assert.equal(resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com:4000" }), "https://app.example.com:4000");
  });

  it("accepts a plain-http URL in non-production (e.g. localhost dev server)", () => {
    assert.equal(
      resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "http://localhost:3000" }),
      "http://localhost:3000"
    );
  });

  it("throws when FRONTEND_BASE_URL is absent or blank", () => {
    assert.throws(() => resolveFrontendBaseUrl({}), /FRONTEND_BASE_URL/);
    assert.throws(() => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "   " }), /FRONTEND_BASE_URL/);
  });

  it("throws when the value is not a valid absolute URL", () => {
    assert.throws(() => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "not-a-url" }), /FRONTEND_BASE_URL/);
    assert.throws(() => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "ftp://app.example.com" }), /FRONTEND_BASE_URL/);
  });

  it("throws when the URL carries a non-root path (would produce double-path reset links)", () => {
    assert.throws(
      () => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com/app" }),
      /no path component/
    );
    assert.throws(
      () => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com/app/" }),
      /no path component/
    );
  });

  it("throws when the URL contains a query string or fragment", () => {
    assert.throws(
      () => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com?foo=1" }),
      /FRONTEND_BASE_URL/
    );
    assert.throws(
      () => resolveFrontendBaseUrl({ FRONTEND_BASE_URL: "https://app.example.com#section" }),
      /FRONTEND_BASE_URL/
    );
  });

  it("production: rejects http and loopback addresses", () => {
    const env = { NODE_ENV: "production" };
    assert.throws(
      () => resolveFrontendBaseUrl({ ...env, FRONTEND_BASE_URL: "http://app.example.com" }),
      /https in production/
    );
    assert.throws(
      () => resolveFrontendBaseUrl({ ...env, FRONTEND_BASE_URL: "https://localhost:3000" }),
      /loopback/
    );
    assert.throws(
      () => resolveFrontendBaseUrl({ ...env, FRONTEND_BASE_URL: "https://127.0.0.1" }),
      /loopback/
    );
  });

  it("production: accepts a valid https non-loopback origin", () => {
    assert.doesNotThrow(() =>
      resolveFrontendBaseUrl({ NODE_ENV: "production", FRONTEND_BASE_URL: "https://app.example.com" })
    );
  });

  it("validateStartupConfig: production without FRONTEND_BASE_URL fails fast", () => {
    const prod = baseValidEnv({
      NODE_ENV: "production",
      TRUSTED_PROXY_HOPS: "1",
      JWT_ACCESS_SECRET: "valid-production-access-auth-key-abcdefghijklmn",
      JWT_REFRESH_SECRET: "valid-production-refresh-auth-key-abcdefghijklmn",
    });
    assert.throws(() => validateStartupConfig(prod), /FRONTEND_BASE_URL/);
    assert.doesNotThrow(() =>
      validateStartupConfig({ ...prod, FRONTEND_BASE_URL: "https://app.example.com" })
    );
  });

  it("validateStartupConfig: dev/test without FRONTEND_BASE_URL is accepted", () => {
    assert.doesNotThrow(() => validateStartupConfig(baseValidEnv()));
  });

  it("validateStartupConfig: a malformed FRONTEND_BASE_URL always fails even in dev", () => {
    assert.throws(
      () => validateStartupConfig(baseValidEnv({ FRONTEND_BASE_URL: "not-a-url" })),
      /FRONTEND_BASE_URL/
    );
  });
});
