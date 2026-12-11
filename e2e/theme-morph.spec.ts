import { expect, test } from "@playwright/test";

test.describe("atmospheric theme morph (#308)", () => {
  test("interpolates semantic colors in both directions", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    const toggle = page.getByRole("button", { name: "Switch to dark theme" });
    await expect(toggle).toBeVisible();

    const lightBackground = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );

    await toggle.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    const transitionStyle = await page.evaluate(() => ({
      properties: getComputedStyle(document.body).transitionProperty,
      durations: getComputedStyle(document.body).transitionDuration,
    }));
    expect(transitionStyle.properties).toContain("background-color");
    expect(transitionStyle.durations).toContain("550ms");
    await expect.poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
    ).not.toBe(lightBackground);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("dark");

    await page.waitForTimeout(150);
    const darkIntermediate = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(darkIntermediate).not.toBe(lightBackground);
    expect(darkIntermediate).not.toBe("rgb(11, 21, 32)");

    await expect.poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      { timeout: 1_500 },
    ).toBe("rgb(11, 21, 32)");

    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect.poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      { timeout: 1_500 },
    ).toBe(lightBackground);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
  });

  test("retargets an in-progress morph when toggled rapidly", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await page.getByRole("button", { name: "Switch to light theme" }).click();

    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(page.getByRole("button", { name: "Switch to dark theme" })).toBeVisible();
    await expect.poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
      { timeout: 1_500 },
    ).toBe("rgb(246, 248, 247)");
  });

  test("disables the morph for reduced-motion preferences", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto("/");

    const duration = await page.evaluate(
      () => getComputedStyle(document.body).transitionDuration,
    );
    const durationsMs = duration.split(",").map((value) => {
      const normalized = value.trim();
      return normalized.endsWith("ms")
        ? Number.parseFloat(normalized)
        : Number.parseFloat(normalized) * 1_000;
    });
    expect(Math.max(...durationsMs)).toBeLessThanOrEqual(0.01);

    await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect.poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
    ).toBe("rgb(11, 21, 32)");
  });
});
