import { expect, type Locator, test } from "@playwright/test";

const workspace = "/w/novak-design";
const contactPath = `${workspace}/contacts`;
const browserTest = globalThis.Bun === undefined ? test : undefined;

browserTest?.use({ locale: "en" });

for (const [section, mode] of [
  ["contacts", "dark"],
  ["documents", "light"],
  ["expenses", "dark"],
] as const) {
  browserTest?.(
    `opens ${section} from a non-link cell in ${mode} mode`,
    async ({ page, isMobile }) => {
      await page.emulateMedia({ colorScheme: mode });
      await page.goto(`${workspace}/${section}`);
      const row = page
        .getByRole("row")
        .filter({ has: page.locator("a[data-row-primary]") })
        .first();
      const link = row.locator("a[data-row-primary]");
      const destination = await link.getAttribute("href");
      if (destination === null) throw new Error("Missing row destination");
      const cell = row.getByRole("cell").nth(1);
      await expect(cell).toHaveCSS("cursor", "pointer");
      if (isMobile) await cell.tap();
      else await cell.click();
      await expect(page).toHaveURL(destination);
      await page.goBack();
      await expect(page).toHaveURL(`${workspace}/${section}`);
      await link.focus();
      await expect(link).toBeFocused();
      await link.press("Enter");
      await expect(page).toHaveURL(destination);
    },
  );
}

for (const [description, gesture] of [
  ["modifier", { modifiers: ["ControlOrMeta"] }],
  ["middle", { button: "middle" }],
] satisfies [string, NonNullable<Parameters<Locator["click"]>[0]>][]) {
  browserTest?.(
    `opens contact row in a new tab with ${description} click @desktop`,
    async ({ page, context }) => {
      await page.goto(contactPath);
      const row = page
        .getByRole("row")
        .filter({ has: page.locator("a[data-row-primary]") })
        .first();
      const destination = await row.locator("a[data-row-primary]").getAttribute("href");
      if (destination === null) throw new Error("Missing contact destination");
      const opened = context.waitForEvent("page");
      await row
        .getByRole("cell")
        .nth(1)
        .click({ ...gesture });
      const tab = await opened;
      await expect(tab).toHaveURL(destination);
      await tab.close();
      await expect(page).toHaveURL(contactPath);
    },
  );
}

browserTest?.("selects contact text without opening the row @desktop", async ({ page }) => {
  await page.goto(contactPath);
  const row = page
    .getByRole("row")
    .filter({ has: page.locator("a[data-row-primary]") })
    .first();
  const text = row.getByRole("cell").nth(3).locator("span");
  await text.scrollIntoViewIfNeeded();
  const box = await text.boundingBox();
  if (box === null) throw new Error("Missing contact location");
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).not.toBe("");
  await expect(page).toHaveURL(contactPath);
});

browserTest?.(
  "keeps the receivables payment link independent of row navigation",
  async ({ page }) => {
    await page.goto(`${workspace}/reports/receivables?period=2026`);
    const row = page.getByRole("row").filter({ hasText: "2026-0042" });
    const primary = row.locator("a[data-row-primary]");
    const payment = row.getByRole("link", { name: "Record payment", exact: true });
    const previewHref = await primary.getAttribute("href");
    const paymentHref = await payment.getAttribute("href");
    if (previewHref === null || paymentHref === null)
      throw new Error("Missing report destinations");
    expect(paymentHref).not.toBe(previewHref);
    await payment.click();
    await expect(page).toHaveURL(paymentHref);
  },
);

browserTest?.("opens the Price List editor from a non-button cell", async ({ page }) => {
  await page.goto(`${workspace}/price-list`);
  const row = page.getByRole("row").filter({ hasText: "UX & produktový design" });
  await row.getByRole("cell").nth(1).click();
  await expect(page.getByRole("heading", { name: "Edit item" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Item", exact: true })).toHaveValue(
    "UX & produktový design",
  );
});
