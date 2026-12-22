import { expect, test } from "@playwright/test";

import fixtures from "./fixtures.json";

/**
 * Issue detail responsive composition (#330). Anonymous, real backend, no mocks.
 * Asserts structure and geometry only (no pixel baselines): one column below
 * `lg` with the state/actions rail above the main column, two columns at
 * `lg` with the rail to the right, no horizontal overflow at any width, and the
 * Discussion deep link landing on its heading.
 */
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, twoColumn: true },
  { name: "tablet", width: 768, height: 1024, twoColumn: false },
  { name: "mobile", width: 375, height: 812, twoColumn: false },
  { name: "narrow mobile", width: 320, height: 640, twoColumn: false },
] as const;

for (const vp of VIEWPORTS) {
  test.describe(`issue detail @ ${vp.width}px (${vp.name})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("composition, reading order and no horizontal overflow", async ({ page }) => {
      await page.goto("/explore");
      await page.getByRole("link", { name: fixtures.issueTitle }).click();
      await expect(page).toHaveURL(/\/explore\/[0-9a-f]{24}$/);

      await expect(page.getByRole("heading", { level: 1, name: fixtures.issueTitle })).toBeVisible();
      await expect(page.getByRole("list", { name: "Issue lifecycle" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Progress" })).toBeVisible();
      await expect(page.getByRole("heading", { level: 2, name: "Discussion" })).toBeVisible();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      const rail = await page.locator('[data-slot="issue-rail"]').boundingBox();
      const main = await page.locator('[data-slot="issue-main"]').boundingBox();
      expect(rail && main).toBeTruthy();
      if (vp.twoColumn) {
        expect(rail!.x).toBeGreaterThanOrEqual(main!.x + main!.width - 1); // rail is right of the main column
        expect(Math.abs(rail!.y - main!.y)).toBeLessThan(2); // both start on the same row
        expect(rail!.width).toBeLessThanOrEqual(22 * 16 + 1); // bounded ~22rem
      } else {
        expect(Math.abs(rail!.x - main!.x)).toBeLessThan(2); // one column
        expect(rail!.y + rail!.height).toBeLessThanOrEqual(main!.y + 1); // state/actions read before the report
      }

      // Compact map below sm (h-48 = 192px), larger from sm (h-64 = 256px); the seeded description is short:
      // it must not gain a disclosure control.
      const map = await page.getByRole("region", { name: "Map showing this issue's location" }).boundingBox();
      expect(Math.round(map!.height)).toBe(vp.width < 640 ? 192 : 256);
      await expect(page.getByText("Show full description")).toHaveCount(0);

      // Discussion is after the trail, in the main column.
      const timeline = await page.getByRole("region", { name: "Timeline" }).boundingBox();
      const discussion = await page.getByRole("heading", { level: 2, name: "Discussion" }).boundingBox();
      expect(discussion!.y).toBeGreaterThan(timeline!.y);
    });

    test("Skip to discussion: keyboard focus reveals it; Enter moves focus and scroll to the Discussion heading", async ({
      page,
    }) => {
      await page.goto("/explore");
      await page.getByRole("link", { name: fixtures.issueTitle }).click();
      await expect(page).toHaveURL(/\/explore\/[0-9a-f]{24}$/);
      await expect(page.getByRole("heading", { level: 1, name: fixtures.issueTitle })).toBeVisible();

      const skip = page.getByRole("link", { name: "Skip to discussion" });
      await skip.focus();
      await expect(skip).toBeFocused();
      const box = await skip.boundingBox();
      expect(box!.width).toBeGreaterThan(40); // revealed on focus (not the 1px sr-only box)
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { level: 2, name: "Discussion" })).toBeInViewport();
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("discussion-heading");
    });

    test("Discussion deep link lands on its heading", async ({ page }) => {
      await page.goto("/explore");
      await page.getByRole("link", { name: fixtures.issueTitle }).click();
      await expect(page).toHaveURL(/\/explore\/[0-9a-f]{24}$/);
      // The soft navigation commits the URL while loading.tsx is still showing; wait for the real page.
      await expect(page.getByRole("heading", { level: 1, name: fixtures.issueTitle })).toBeVisible();
      const issueUrl = page.url();

      // A shared link is a cold document load, not a same-document hash change.
      await page.goto("about:blank");
      await page.goto(`${issueUrl}#discussion-heading`);
      await expect(page.getByRole("heading", { level: 1, name: fixtures.issueTitle })).toBeVisible();
      const heading = page.getByRole("heading", { level: 2, name: "Discussion" });
      try {
        await expect(heading).toBeInViewport();
      } catch (error) {
        // The page streams and scroll is timing-sensitive: report where the heading actually is.
        const where = await page.evaluate(() => ({
          scrollY: Math.round(window.scrollY),
          headingTop: Math.round(document.getElementById("discussion-heading")?.getBoundingClientRect().top ?? NaN),
          viewportHeight: window.innerHeight,
          documentHeight: document.documentElement.scrollHeight,
        }));
        throw new Error(`${(error as Error).message}\nscroll diagnostics: ${JSON.stringify(where)}`);
      }
    });
  });
}
