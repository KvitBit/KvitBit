import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import { bootstrapWorkspace, loadSharedUser, openSignedInContext } from "../helpers/bootstrap";

const mobileExpensesUrl = /\/app\/w\/[^/]+\/expenses/;
const env = loadE2EEnvironment();

test.describe("Mobile PWA (/app/) & responsive UI/theme checks", () => {
  test("serves /app/ PWA manifest & shell, responsive bottom-nav layout, and theme/style persistence", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Mobile Studio ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const ctx = await openSignedInContext(browser, env, user, {
      viewport: { width: 390, height: 844 },
    });
    const page = await ctx.newPage();

    try {
      await test.step("Expo PWA mount at /app/ and manifest respond cleanly", async () => {
        const manifestRes = await ctx.request.get("/app/manifest.webmanifest");
        expect(manifestRes.ok()).toBe(true);

        await page.goto("/app/", { waitUntil: "domcontentloaded" });
        const expenses = page.getByRole("tab", { name: "Expenses" });
        await expect(expenses).toBeVisible();
        await expenses.click();
        await expect(page).toHaveURL(mobileExpensesUrl);
        await expect(page.getByRole("button", { name: "Capture receipt" }).first()).toBeVisible();
      });

      await test.step("mobile workspace shell renders sticky bottom-nav with zero horizontal overflow", async () => {
        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator('[data-slot="bottom-nav"]')).toBeVisible();

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(1);
      });

      await test.step("appearance style (Elegant / Cozy) persists across reload", async () => {
        await page.goto("/account/appearance", { waitUntil: "domcontentloaded" });
        const root = page.locator(".kb-root");
        const cozy = page.getByRole("radio", { name: "Cozy", exact: true });
        await expect(cozy).toBeVisible();
        await cozy.click();
        await expect(root).toHaveAttribute("data-style", "cozy");
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(root).toHaveAttribute("data-style", "cozy");
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
