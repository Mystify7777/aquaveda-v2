import { defineConfig, devices } from "@playwright/test";

import { WEB_ORIGIN } from "./e2e/env";

/**
 * Runs the existing real-browser auth and domain smoke tests against a running
 * Docker Compose stack. Compose owns MongoDB, Express, Next dev and the local
 * HTTPS proxy; Playwright only drives the host browser.
 */
export default defineConfig({
  testDir: "./e2e",
  // This PR validates the containerized authentication boundary only. The
  // broader public/governance suite is exercised by the regular CI workflow.
  testMatch: ["auth-boundary.spec.ts"],
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [[ "github" ], [ "html", { open: "never" }]] : "list",
  use: {
    baseURL: WEB_ORIGIN,
    ignoreHTTPSErrors: true, // Caddy's local CA is trusted explicitly in manual setup.
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium-compose", use: { ...devices["Desktop Chrome"] } }],
});
