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
      properties: getComputedStyle(document.documentElement).transitionProperty,
      durations: getComputedStyle(document.documentElement).transitionDuration,
    }));
    expect(transitionStyle.properties).toContain("--background");
    expect(transitionStyle.durations).toContain("0.55s");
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

  test("preserves component-owned non-color transitions during the theme morph", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      const style = document.createElement("style");
      style.textContent = "[data-testid='transition-regression'] { transition: opacity 400ms linear; }";
      document.head.append(style);
    });
    await page.goto("/");
    await page.evaluate(() => {
      const component = document.createElement("div");
      component.dataset.testid = "transition-regression";
      component.style.opacity = "1";
      document.body.append(component);
    });

    const component = page.locator('[data-testid="transition-regression"]');
    await expect(component).toBeAttached();

    const before = await component.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        property: style.transitionProperty,
        duration: style.transitionDuration,
      };
    });
    expect(before.property).toContain("opacity");
    expect(before.duration).toContain("0.4s");

    await page.getByRole("button", { name: "Switch to dark theme" }).click();

    const after = await component.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        property: style.transitionProperty,
        duration: style.transitionDuration,
      };
    });
    expect(after).toEqual(before);

    await component.evaluate((element) => {
      element.style.opacity = "0";
    });
    await expect.poll(() =>
      component.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity)),
    ).toBeLessThan(0.9);
    await expect.poll(() =>
      component.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity)),
      { timeout: 1_000 },
    ).toBe(0);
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
      () => getComputedStyle(document.documentElement).transitionDuration,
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
