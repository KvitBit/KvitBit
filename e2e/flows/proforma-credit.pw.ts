import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedContact,
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, ItemsListSchema } from "../helpers/decode";
import { openDocumentMenu } from "../helpers/document-menu";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";

const env = loadE2EEnvironment();
const draftWatermarkPattern = /NÁVRH|DRAFT/;
const pdfHrefPattern = /\/api\/v1\/workspaces\/[^/]+\/documents\/[^/]+\/pdf$/;
const paymentTaxDocumentToastPattern = /Payment recorded and payment tax document (\S+) issued\./;

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly contact: BootstrappedContact;
  readonly page: Page;
}

/** Every test owns a workspace, a contact and a browser context so the cases run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Proforma ${lane} s.r.o. ${env.runId}`,
    taxRegime: "vat_payer",
  });
  const contact = await bootstrapContact(user, ws.id, env, `proforma-credit-${lane}`, "client");
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  try {
    await run({ user, ws, contact, page });
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const heading = (page: Page): Locator => page.locator("#main h1");

const trimmedText = async (locator: Locator): Promise<string> =>
  ((await locator.textContent()) ?? "").trim();

const expectToast = async (page: Page, text: string | RegExp): Promise<string> => {
  const toast = page.getByText(text).first();
  await expect(toast).toBeVisible();
  return trimmedText(toast);
};

const documentPath = (slug: string): RegExp => new RegExp(`^/w/${slug}/documents/(?!new$)([^/]+)$`);

/** Waits for a document detail page (optionally leaving a prior document id) and returns its id. */
const currentDocumentId = async (page: Page, slug: string, excludeId?: string): Promise<string> => {
  const pattern = documentPath(slug);
  await page.waitForURL((url) => {
    const match = pattern.exec(url.pathname);
    return match !== null && match[1] !== excludeId;
  });
  const id = pattern.exec(new URL(page.url()).pathname)?.[1];
  expect(id, `document id in ${page.url()}`).toBeDefined();
  return id ?? "";
};

/** Reads the PDF behind the detail page's "Download PDF" link, as the browser would request it. */
const downloadLinkPdfText = async (page: Page): Promise<string> => {
  await openDocumentMenu(page);
  const link = page.getByRole("menuitem", { name: "Download PDF" });
  await expect(link).toHaveAttribute("target", "_blank");
  const href = await link.getAttribute("href");
  expect(href).toMatch(pdfHrefPattern);
  await page.keyboard.press("Escape");
  const res = await page.request.get(href ?? "");
  expect(res.ok(), `PDF ${href} failed (${res.status()})`).toBe(true);
  const { text } = extractPdfText(await res.body());
  expect(text.length).toBeGreaterThan(0);
  return normalizeSpaces(text);
};

const expectIssuedPdf = (text: string, number: string) => {
  expect(text).toContain(number);
  expect(text).not.toMatch(draftWatermarkPattern);
};

const createProformaDraft = async (page: Page, session: Pick<Session, "ws" | "contact">) => {
  await page.goto(`/w/${session.ws.slug}/documents/new/proforma`, {
    waitUntil: "domcontentloaded",
  });
  await selectUiOption(page.locator("#editor-contact"), session.contact.id);
  await page.locator('[id^="line-desc-"]').first().fill("Advance consulting");
  await page.locator('[id^="line-qty-"]').first().fill("1");
  await page.locator('[id^="line-unit-"]').first().fill("ks");
  await page.locator('[id^="line-price-"]').first().fill("10000.00");
  await selectUiOption(page.locator('[id^="line-vat-"]').first(), "standard");
  await expect(page.locator("#main").getByRole("status")).toContainText(draftSavedPattern, {
    timeout: 10_000,
  });
  const res = await page.request.get(`/api/v1/workspaces/${session.ws.id}/documents?status=draft`);
  expect(res.ok(), await res.text()).toBe(true);
  const id = (await decodeJson(res, ItemsListSchema)).items?.[0]?.id ?? "";
  expect(id, "autosaved proforma draft id").not.toBe("");
  await page.goto(`/w/${session.ws.slug}/documents/${id}`, { waitUntil: "domcontentloaded" });
  await expect(heading(page)).toHaveText("Draft document");
  return id;
};

const draftSavedPattern = /Draft saved|Koncept uložen/;

const issueDraftViaDialog = async (page: Page): Promise<string> => {
  await page.getByTestId("document-action-issue").click();
  const dialog = page.locator("#dlg-issue");
  await expect(dialog).toBeVisible();
  await page.getByTestId("document-issue-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("document-action-issue")).toHaveCount(0);
  await expect(heading(page)).not.toHaveText("Draft document");
  return await trimmedText(heading(page));
};

test.describe("Group 3 (3.8–3.9): Proforma -> Payment Tax Document -> Final Invoice -> Credit Note", () => {
  test("3.8 proforma, payment, auto-issued payment tax document and final invoice in the UI", async ({
    browser,
  }) => {
    await withSession(browser, "advance", async (session) => {
      const { ws, page } = session;
      let proformaId = "";
      let proformaNumber = "";
      let ptdNumber = "";

      await test.step("3.8 create a proforma in W05 and issue it through W07", async () => {
        proformaId = await createProformaDraft(page, session);
        proformaNumber = await issueDraftViaDialog(page);
        await expectToast(page, "Document issued.");
      });

      await test.step("3.8 record the deposit in W09 and see the payment tax document toast", async () => {
        await page.getByTestId("document-action-payment").click();
        const dialog = page.locator("#dlg-payment");
        await expect(dialog).toBeVisible();
        await page.locator("#pay-amount").fill("12100.00");
        const paidOn = page.locator("#pay-date");
        await paidOn.fill(await paidOn.inputValue());
        await selectUiOption(page.locator("#pay-method"), "bank_transfer");
        await page.locator("#pay-note").fill("Deposit received by bank transfer");
        await page.getByTestId("document-payment-submit").click();
        await expect(dialog).toBeHidden();

        const toast = await expectToast(page, paymentTaxDocumentToastPattern);
        ptdNumber = paymentTaxDocumentToastPattern.exec(toast)?.[1] ?? "";
        expect(ptdNumber).not.toBe("");
      });

      await test.step("3.8 the payment tax document is linked from the proforma and opens", async () => {
        const related = page.locator("#main a[href*='/documents/']").filter({ hasText: ptdNumber });
        await expect(related).toBeVisible();
        await related.click();
        await expect(heading(page)).toHaveText(ptdNumber);
        const ptdId = await currentDocumentId(page, ws.slug, proformaId);
        expect(ptdId).not.toBe(proformaId);
        expectIssuedPdf(await downloadLinkPdfText(page), ptdNumber);
      });

      await test.step("3.8 issue the final invoice in W10 and deep-check its PDF", async () => {
        await page.goto(`/w/${ws.slug}/documents/${proformaId}`, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText(proformaNumber);
        await page.getByTestId("document-action-final").click();
        const dialog = page.locator("#dlg-final");
        await expect(dialog).toBeVisible();
        await page.getByTestId("document-final-submit").click();

        const finalId = await currentDocumentId(page, ws.slug, proformaId);
        expect(finalId).not.toBe(proformaId);
        await expect(heading(page)).not.toHaveText(proformaNumber);
        const finalNumber = await trimmedText(heading(page));
        expect(finalNumber).not.toBe("");
        expectIssuedPdf(await downloadLinkPdfText(page), finalNumber);
      });
    });
  });

  test("3.9 credit note against an issued invoice through W11 with a deep PDF check", async ({
    browser,
  }) => {
    await withSession(browser, "credit", async (session) => {
      const { user, ws, contact, page } = session;
      // Prerequisite only: the journey under test starts from an already issued invoice.
      const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        unitPrice: "10000.00",
        vatRate: "21",
      });

      await page.goto(`/w/${ws.slug}/documents/${invoice.id}`, { waitUntil: "domcontentloaded" });
      await expect(heading(page)).toHaveText(invoice.number);
      await openDocumentMenu(page);
      await page.getByTestId("document-action-correct").click();
      const dialog = page.locator("#dlg-correct");
      await expect(dialog).toBeVisible();
      await page.locator("#credit-reason").fill("Post-delivery discount agreed");
      // Editing the reason starts a debounced preview that changes the dialog layout.
      await expect(dialog.getByLabel("Server preview")).toContainText("-CZK 12,100.00");
      const submit = dialog.getByTestId("document-correct-submit");
      await expect(submit).toBeEnabled();
      await submit.click();

      const creditId = await currentDocumentId(page, ws.slug, invoice.id);
      expect(creditId).not.toBe(invoice.id);
      await expect(heading(page)).not.toHaveText(invoice.number);
      const creditNumber = await trimmedText(heading(page));
      expect(creditNumber).not.toBe("");

      const text = await downloadLinkPdfText(page);
      expectIssuedPdf(text, creditNumber);
      expect(text).toContain("12,100.00 CZK");
    });
  });
});
