import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { API_ORIGIN } from "./env";

const PROTECTED_PAGES = [
  ["/learn/new", "New knowledge draft"],
  ["/learn/mine", "My articles"],
] as const;

test.describe("authenticated route boundary", () => {

  test("cross-origin cookie session is accepted on login and cleared on logout", async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const email = `e2e-cookie-${randomUUID()}@example.test`;
    const password = "e2e-Passw0rd!-long-enough";

    await page.goto("/auth/register");
    await page.getByLabel("Name").fill("E2E Cookie User");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/$/);

    const cookiesAfterRegister = await context.cookies(API_ORIGIN);
    const authPathCookiesAfterRegister = await context.cookies(`${API_ORIGIN}/api/v1/auth/refresh`);
    expect(cookiesAfterRegister.some((cookie) => cookie.name === "access_token")).toBeTruthy();
    expect(authPathCookiesAfterRegister.some((cookie) => cookie.name === "refresh_token")).toBeTruthy();


    // Exercise the actual refresh endpoint over the browser's cross-origin,
    // credentialed connection. This must work with the configured HttpOnly
    // Secure cookies, not just prove that the browser stored their names.
    const refreshResult = await page.evaluate(async (apiOrigin) => {
      const response = await fetch(`${apiOrigin}/api/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      return { status: response.status, body: await response.json() };
    }, API_ORIGIN);
    expect(refreshResult.status).toBe(200);
    expect(refreshResult.body.success).toBe(true);

    await page.getByRole("button", { name: "Sign out" }).first().click();

    await page.goto("/auth/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();

    const oldCookieProbe = await page.evaluate(async (apiOrigin) => {
      const response = await fetch(`${apiOrigin}/api/v1/auth/me`, {
        credentials: "include",
      });
      return { status: response.status, body: await response.json() };
    }, API_ORIGIN);
    expect(oldCookieProbe.status).toBe(200);
    expect(oldCookieProbe.body.data.user).toBeNull();

    await page.goto("/learn/new");
    await expect(page.getByText("Sign in to continue with this contribution.")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "New knowledge draft" })).toHaveCount(0);

    const cookiesAfterLogout = await context.cookies(API_ORIGIN);
    const authPathCookiesAfterLogout = await context.cookies(`${API_ORIGIN}/api/v1/auth/refresh`);
    expect(cookiesAfterLogout.some((cookie) => cookie.name === "access_token")).toBeFalsy();
    expect(authPathCookiesAfterLogout.some((cookie) => cookie.name === "refresh_token")).toBeFalsy();
    await context.close();
  });


  test("anonymous users are gated on canonical protected URLs", async ({ page }) => {
    for (const [path, heading] of PROTECTED_PAGES) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: heading })).toHaveCount(0);
    }
  });

  test("/protected/* and the route-group segment are not URLs", async ({ page }) => {
    for (const path of ["/protected/learn/new", "/(protected)/learn/new"]) {
      const response = await page.goto(path);
      expect(response?.status()).toBe(404);
    }
  });

  test("canonical auth pages render", async ({ page }) => {
    await page.goto("/auth/login");
    await expect(page.getByText("Welcome back")).toBeVisible();
    await page.goto("/auth/register");
    await expect(page.getByText("Create your account")).toBeVisible();
  });

  test("register -> protected pages -> sign out -> login restores access", async ({ page }) => {
    const email = `e2e-${randomUUID()}@example.test`;
    const password = "e2e-Passw0rd!-long-enough";

    await page.goto("/auth/register");
    await page.getByLabel("Name").fill("E2E Browser User");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Signed-in role").first()).toHaveText("USER");

    for (const [path, heading] of PROTECTED_PAGES) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    }

    // Verify sign-out and the anonymous boundary on a fresh browser context.
    await page.getByRole("button", { name: "Sign out" }).first().click();
    const anonymousContext = await page.context().browser().newContext();
    const anonymousPage = await anonymousContext.newPage();
    await anonymousPage.goto("/learn/new");
    await expect(anonymousPage.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
    await anonymousContext.close();

    // Re-authenticate in the original context to verify the login path.
    await page.goto("/auth/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto("/learn/new");
    await expect(page.getByRole("heading", { level: 1, name: "New knowledge draft" })).toBeVisible();
  });
});
