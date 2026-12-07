import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";

const env = loadE2EEnvironment();

test.describe("Czech locale pass", () => {
  test("renders the signed-out landing page in Czech by default", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.baseUrl, locale: "cs-CZ" });
    const page = await ctx.newPage();

    try {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", "cs");
      await expect(page.locator(".kb-root")).toHaveAttribute("lang", "cs");
    } finally {
      await ctx.close();
    }
  });
});
