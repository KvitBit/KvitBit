import { expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson } from "../helpers/decode";
import { waitForWarmWorkspace } from "../helpers/offline";

const mobileExpensesUrl = /\/app\/w\/[^/]+\/expenses/;
const env = loadE2EEnvironment();

const checkTarget = async (target: Locator, minimum = 44) => {
  await expect(target).toBeVisible();
  const bounds = await target.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(minimum);
  expect(bounds?.height).toBeGreaterThanOrEqual(minimum);
};

const checkWidth = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const checkMobileActions = async (page: Page, path: string, trigger: Locator) => {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await checkTarget(trigger);
  await checkWidth(page);
  await trigger.click();
  const payment = page.getByRole("button", { name: "Record payment", exact: true });
  await checkTarget(payment);
  await checkTarget(page.getByRole("button", { name: "Copy link", exact: true }));
  await payment.click();
  await expect(page.getByTestId("payment-amount-input")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);
};

const checkWebActions = async (page: Page, path: string, id: string, minimum: number) => {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const trigger = page.getByTestId(`document-row-actions-${id}`);
  await checkTarget(trigger, minimum);
  await checkWidth(page);
  await trigger.click();
  const payment = page.getByTestId(`document-row-payment-${id}`);
  await checkTarget(payment, minimum);
  await checkTarget(page.getByTestId(`document-row-share-${id}`), minimum);
  await payment.click();
  await expect(page.locator(`#document-quick-action-${id}`)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);
};

const checkCopy = async (
  page: Page,
  path: string,
  trigger: Locator,
  copy: Locator,
  url: string,
) => {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await trigger.click();
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await copy.click();
  await expect
    .poll(async () => (await page.evaluate(() => navigator.clipboard.readText())) === url)
    .toBe(true);
  expect(new URL(page.url()).pathname).toBe(path);
};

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

        await checkWidth(page);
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

  test("opens Contacts and invoice shortcuts without leaving the list for document detail", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, { name: `Invoice shortcuts ${env.runId}` });
    const ctx = await openSignedInContext(browser, env, user, {
      viewport: { width: 390, height: 844 },
    });
    const page = await ctx.newPage();

    try {
      const contact = await bootstrapContact(user, ws.id, env, "pwa-ui");
      const date = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        issueDate: date,
        dueDate: date,
      });
      const link = await user.api.put(
        `/api/v1/workspaces/${ws.id}/documents/${invoice.id}/share-link`,
      );
      expect(link.ok()).toBe(true);
      const { url } = await decodeJson(link, Schema.Struct({ url: Schema.String }));
      const home = `/w/${ws.slug}`;
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(env.baseUrl).origin,
      });

      await test.step("Contacts opens in one tap from the compact dashboard", async () => {
        await page.goto(`/app/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        const contacts = page.getByRole("button", { name: "Contacts", exact: true });
        await checkTarget(contacts);
        await contacts.click();
        await expect(page).toHaveURL(`/app/w/${ws.slug}/contacts`);
      });

      const settlement = async () => {
        const response = await user.api.get(`/api/v1/workspaces/${ws.id}/documents/${invoice.id}`);
        return (await decodeJson(response, Schema.Struct({ settlement: Schema.String })))
          .settlement;
      };

      await test.step("PWA invoice actions open in place", async () => {
        await checkMobileActions(
          page,
          `/app${home}`,
          page.getByTestId(`dashboard-quick-actions-${invoice.id}`),
        );
        await checkMobileActions(
          page,
          `/app${home}/documents`,
          page.getByTestId(`document-quick-actions-${invoice.id}`),
        );
        await page.getByTestId("payment-amount-input").fill("1000");
        await page.getByTestId("payment-modal-submit").click();
        await expect.poll(settlement).toBe("partially_paid");
        await expect(page.getByTestId("payment-amount-input")).toBeHidden();
        expect(new URL(page.url()).pathname).toBe(`/app${home}/documents`);
      });

      await test.step("both lists copy the existing link for this invoice", async () => {
        await checkCopy(
          page,
          `/app${home}/documents`,
          page.getByTestId(`document-quick-actions-${invoice.id}`),
          page.getByTestId("quick-action-copy-share-link"),
          url,
        );
        await checkCopy(
          page,
          `${home}/documents`,
          page.getByTestId(`document-row-actions-${invoice.id}`),
          page.getByTestId(`document-row-share-${invoice.id}`),
          url,
        );
      });

      await test.step("web invoice actions fit phone and desktop layouts", async () => {
        await checkWebActions(page, home, invoice.id, 44);
        await checkWebActions(page, `${home}/documents`, invoice.id, 44);
        await page.setViewportSize({ width: 1440, height: 900 });
        await checkWebActions(page, home, invoice.id, 32);
        await checkWebActions(page, `${home}/documents`, invoice.id, 32);
        await page
          .locator(`#document-quick-action-${invoice.id}`)
          .getByRole("button", { name: "Record payment", exact: true })
          .click();
        await expect.poll(settlement).toBe("paid");
        expect(new URL(page.url()).pathname).toBe(`${home}/documents`);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});

test("offline journey opens a warmed PWA contact and requires session restoration on restart", async ({
  browser,
}) => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, { name: `PWA offline ${env.runId}` });
  const ctx = await openSignedInContext(browser, env, user, {
    viewport: { width: 390, height: 844 },
  });
  try {
    const contact = await bootstrapContact(user, ws.id, env, "offline-pwa");
    const page = await ctx.newPage();
    await page.goto(`/app/w/${ws.slug}`);
    const contacts = page.getByRole("button", { name: "Contacts", exact: true });
    await expect(contacts).toBeVisible();
    await waitForWarmWorkspace(page, { workspaceId: ws.id, contactId: contact.id });
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    await contacts.click();
    const row = page.getByTestId(`contact-row-${contact.id}`);
    await expect(row).toBeVisible();
    await ctx.setOffline(true);
    await row.click();
    await expect(page.getByRole("heading", { name: contact.name, exact: true })).toBeVisible();
    // Receivables require a live report even though the contact itself is available.
    await expect(page.getByText("You are offline.", { exact: true }).first()).toBeVisible();
    const shell = await page.reload({ waitUntil: "domcontentloaded" });
    expect(shell?.fromServiceWorker()).toBe(true);
    await expect(page.getByTestId("sign-in-email")).toBeVisible();
    await expect(page.getByText(contact.name)).toHaveCount(0);
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
});
