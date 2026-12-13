import * as Fs from "node:fs/promises";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema } from "../helpers/decode";
import { waitForWarmWorkspace } from "../helpers/offline";

const env = loadE2EEnvironment();
// Alza.cz a.s., the live ARES record the contacts lane also reads.
const ARES_ICO = "27082440";
// Fails the IČO checksum, so W19 must reject it before calling ARES.
const INVALID_ICO = "12345678";
const aresSupplierPattern = /alza/i;
const newExpenseUrlPattern = /\/expenses\/new(?:\?|$)/;
const vatMismatchPattern = /VAT breakdown sum differs from total by/;
const editModePattern = /[?&]mode=edit/;
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly page: Page;
}

interface ExpenseFixture {
  readonly supplier: string;
  readonly number: string;
  readonly category: string;
  readonly status?: "complete" | "incomplete";
}

/** Every test owns a workspace and a browser context so the journeys run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Expenses ${lane} ${env.runId}`,
    taxRegime: "vat_payer",
  });
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  try {
    await run({ user, ws, page });
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

const today = (): string => new Date().toISOString().slice(0, 10);

const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const heading = (page: Page): Locator => page.locator("#main h1");
const main = (page: Page): Locator => page.locator("#main");

const expectToast = async (page: Page, text: string | RegExp) => {
  await expect(page.getByText(text).first()).toBeVisible();
};

const expectBadge = async (page: Page, label: string) => {
  await expect(main(page).getByText(label, { exact: true }).first()).toBeVisible();
};

/** Matches a formatted amount whatever the locale's grouping and decimal separators. */
const moneyPattern = (whole: string, cents: string): RegExp =>
  new RegExp(`${whole.replace(/\B(?=(\d{3})+(?!\d))/g, "[\\s,.\\u00a0\\u202f]?")}[.,]${cents}`);

const listPath = (ws: BootstrappedWorkspace): string => `/w/${ws.slug}/expenses`;

const expensePath = (slug: string): RegExp =>
  new RegExp(`^/w/${slug}/expenses/(?!new$|capture$)([^/]+)$`);

/** Waits until the browser shows a saved expense (view or edit) and returns its id. */
const currentExpenseId = async (page: Page, slug: string): Promise<string> => {
  const pattern = expensePath(slug);
  await page.waitForURL((url) => pattern.test(url.pathname));
  const id = pattern.exec(new URL(page.url()).pathname)?.[1];
  expect(id, `expense id in ${page.url()}`).toBeDefined();
  return id ?? "";
};

const saveExpense = async (page: Page) => {
  await page.locator("#exp-supplier-name").blur();
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

/** The attachment viewer toolbar: the innermost element holding both Download and Zoom in. */
const viewerToolbar = (page: Page): Locator =>
  main(page)
    .locator("div")
    .filter({ has: page.getByRole("button", { name: "Download", exact: true }) })
    .filter({ has: page.getByRole("button", { name: "Zoom in", exact: true }) })
    .last();

/** The viewer header: the selected attachment's name next to its toolbar. */
const selectedAttachment = (page: Page): Locator => viewerToolbar(page).locator("..");

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The value cell of a W19 detail row, found by its exact label. */
const detailValue = (page: Page, label: string): Locator =>
  main(page)
    .locator("dt", { hasText: new RegExp(`^${escapeRegExp(label)}$`) })
    .locator("xpath=following-sibling::dd[1]");

/** Rows of the loaded list; the loading skeleton is a separate table without the caption. */
const listRows = (page: Page): Locator =>
  main(page).getByRole("table", { name: "Expenses", exact: true }).locator("tbody tr");

/** Fails unless the browser actually decoded the attachment image it was served. */
const expectImageLoaded = async (image: Locator) => {
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((node) => (node instanceof HTMLImageElement ? node.naturalWidth : 0)),
    )
    .toBeGreaterThan(0);
};
const rowFor = (page: Page, text: string): Locator => listRows(page).filter({ hasText: text });

const chip = (page: Page, name: string): Locator =>
  main(page).getByRole("button", { name, exact: true });

/** Prerequisite or fixture only: a recorded CZK expense (2,420.00 incl. 21 % VAT) to start a journey from. */
const seedExpense = async ({ user, ws }: Session, fixture: ExpenseFixture): Promise<string> => {
  const day = today();
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/expenses`, {
    data: {
      status: fixture.status ?? "complete",
      supplier: { manual: { name: fixture.supplier } },
      supplierDocumentNumber: fixture.number,
      issuedOn: day,
      taxableSupplyOn: day,
      dueOn: day,
      currency: "CZK",
      category: fixture.category,
      total: "2420.00",
      vat: [{ treatment: "standard", base: "2000.00", vat: "420.00" }],
    },
  });
  expect(res.ok(), `seed expense failed (${res.status()}): ${await res.text()}`).toBe(true);
  return (await decodeJson(res, IdSchema)).id;
};

/** Fixture only: settles a seeded expense so the Paid filter has something to show. */
const seedPayment = async ({ user, ws }: Session, expenseId: string, amount: string) => {
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
    data: {
      target: { expense: expenseId },
      amount: { amount, currency: "CZK" },
      paidOn: today(),
      method: "bank_transfer",
    },
  });
  expect(res.ok(), `seed payment failed (${res.status()}): ${await res.text()}`).toBe(true);
};

const openExpense = async (page: Page, ws: BootstrappedWorkspace, id: string) => {
  await page.goto(`${listPath(ws)}/${id}`, { waitUntil: "domcontentloaded" });
  await expect(main(page).getByRole("link", { name: "Edit", exact: true })).toBeVisible();
};

/** Uploads through the real W19 "Add files" input and waits for the viewer to show the file. */
const addAttachment = async (
  page: Page,
  file: { readonly name: string; readonly mimeType: string; readonly buffer: Buffer },
) => {
  await page.getByTestId("expense-detail-file-input").setInputFiles(file);
  await expect(selectedAttachment(page)).toContainText(file.name);
};

const fillVatRow = async (
  page: Page,
  index: number,
  row: { readonly treatment: string; readonly base: string; readonly vat: string },
) => {
  await selectUiOption(page.locator(`#exp-vat-tr-${index}`), row.treatment);
  await page.locator(`#exp-vat-base-${index}`).fill(row.base);
  await page.locator(`#exp-vat-tax-${index}`).fill(row.vat);
};

test.describe("Group 5: Expenses, attachments & payments", () => {
  test("5.1 record an expense in W19: invalid IČO guard, live ARES supplier, two VAT rates", async ({
    browser,
  }) => {
    await withSession(browser, "record", async ({ ws, page }) => {
      const docNumber = `EXP-${env.runId}-01`;
      let aresRequests = 0;
      page.on("request", (request) => {
        if (request.url().includes("/contacts/from-ico")) aresRequests += 1;
      });

      await test.step("5.1 open W19 from the empty Expenses list", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(main(page).getByText("No expenses yet", { exact: true })).toBeVisible();
        await main(page).getByRole("link", { name: "New expense", exact: true }).first().click();
        await page.waitForURL((url) => url.pathname === `${listPath(ws)}/new`);
        await expect(heading(page)).toHaveText("New expense");
        await expect(page.locator("#exp-issued-on")).toHaveValue(today());
      });

      await test.step("5.1 an invalid IČO is rejected before any ARES request", async () => {
        await page.locator("#exp-supplier-ico").fill(INVALID_ICO);
        await page.getByRole("button", { name: "ARES lookup", exact: true }).click();
        await expect(main(page).getByText("Enter a valid 8-digit Czech IČO.")).toBeVisible();
        expect(aresRequests).toBe(0);
      });

      await test.step("5.1 live ARES lookup fills the supplier", async () => {
        await page.locator("#exp-supplier-ico").fill(ARES_ICO);
        await page.getByRole("button", { name: "ARES lookup", exact: true }).click();
        await expectToast(page, "Supplier loaded from ARES.");
        expect(aresRequests).toBe(1);
        await expect(page.locator("#exp-supplier-name")).toHaveValue(aresSupplierPattern);
        await expect(page.locator("#exp-supplier-dic")).toHaveValue(`CZ${ARES_ICO}`);
        await expect(main(page).getByText("Enter a valid 8-digit Czech IČO.")).toBeHidden();
      });

      await test.step("5.1 amounts per VAT rate, category, tags; a VAT mismatch blocks save", async () => {
        await page.locator("#exp-doc-number").fill(docNumber);
        await page.locator("#exp-due-on").fill(today());
        await page.locator("#exp-total").fill("3500.00");
        await fillVatRow(page, 0, { treatment: "standard", base: "2000.00", vat: "420.00" });
        await page.getByRole("button", { name: "Add VAT rate", exact: true }).click();
        await fillVatRow(page, 1, { treatment: "reduced", base: "1000.00", vat: "120.00" });
        await page.locator("#exp-category").fill("software");
        await page.locator("#exp-tags").fill("cloud, q4");
        await page.locator("#exp-note").fill(`Recorded in W19 ${env.runId}`);
        await expect(page.getByRole("radio", { name: "Complete expense" })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        await page.locator("#exp-supplier-name").blur();
        await expect(page.getByTestId("autosave-status")).toHaveAttribute(
          "data-autosave",
          "ValidationError",
          { timeout: 10_000 },
        );
        await expect(main(page).getByText(vatMismatchPattern)).toBeVisible();
        await expect(page).toHaveURL(newExpenseUrlPattern);
        await page.locator("#exp-total").fill("3540.00");
        await saveExpense(page);
      });

      await test.step("5.1 the saved expense opens in view mode with every field", async () => {
        await currentExpenseId(page, ws.slug);
        await expect(page).toHaveURL(editModePattern);
        await page.goto(new URL(page.url()).pathname, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText(aresSupplierPattern);
        await expectBadge(page, "Complete");
        await expectBadge(page, "Unpaid");
        await expect(main(page)).toContainText(ARES_ICO);
        await expect(detailValue(page, "Supplier document number")).toHaveText(docNumber);
        await expect(detailValue(page, "Total incl. VAT")).toHaveText(moneyPattern("3540", "00"));
        await expect(detailValue(page, "Deductible VAT")).toHaveText(moneyPattern("540", "00"));
        await expect(detailValue(page, "Category")).toHaveText("software");
        await expect(detailValue(page, "Tags")).toHaveText("cloud, q4");
        await expect(detailValue(page, "Note")).toHaveText(`Recorded in W19 ${env.runId}`);
        await expect(main(page)).toContainText("No attachments linked to this expense yet.");
      });

      await test.step("5.1 the Expenses list shows the recorded expense", async () => {
        await main(page).getByRole("link", { name: "Back to expenses", exact: true }).click();
        await page.waitForURL((url) => url.pathname === listPath(ws));
        await expect(listRows(page)).toHaveCount(1);
        const row = rowFor(page, docNumber);
        await expect(row).toContainText(aresSupplierPattern);
        await expect(row).toContainText("software");
        await expect(row).toContainText("Unpaid");
        await expect(row).toContainText(moneyPattern("3540", "00"));
      });
    });
  });

  test("5.2 capture receipts on the web, then complete the incomplete expense", async ({
    browser,
  }) => {
    await withSession(browser, "capture", async ({ ws, page }) => {
      const photoName = `receipt-${env.runId}.png`;
      const pdfName = `invoice-${env.runId}.pdf`;
      const supplier = `Northwind Traders GmbH ${env.runId}`;

      await test.step("5.2 Snap / Upload queues a photo and creates an incomplete expense", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await main(page).getByRole("link", { name: "Snap / Upload", exact: true }).click();
        await page.waitForURL((url) => url.pathname === `${listPath(ws)}/capture`);
        await expect(main(page).getByText("No files selected yet.")).toBeVisible();
        await page
          .getByTestId("expense-capture-empty-file-input")
          .setInputFiles({ name: photoName, mimeType: "image/png", buffer: PNG_BYTES });
        const job = main(page).locator('[data-entity-row="true"]').filter({ hasText: photoName });
        await expect(job.getByText("Done", { exact: true })).toBeVisible({ timeout: 30_000 });
        await job.getByRole("link", { name: "Open", exact: true }).click();
        await currentExpenseId(page, ws.slug);
        await expect(page.getByRole("radio", { name: "Save as incomplete" })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        await expectImageLoaded(main(page).getByRole("img", { name: photoName }));
      });

      await test.step("5.2 a PDF chosen in the Expenses list dropzone opens its incomplete expense", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(rowFor(page, "Incomplete")).toHaveCount(1);
        await page
          .getByTestId("expense-capture-file-input")
          .setInputFiles({ name: pdfName, mimeType: "application/pdf", buffer: PDF_BYTES });
        await currentExpenseId(page, ws.slug);
        await expect(page).toHaveURL(editModePattern);
        await expect(selectedAttachment(page)).toContainText(pdfName);
      });

      await test.step("5.1 foreign supplier without IČO completes the captured expense", async () => {
        await page.locator("#exp-supplier-name").fill(supplier);
        await page.locator("#exp-doc-number").fill(`NW-${env.runId}`);
        await page.locator("#exp-issued-on").fill(today());
        await page.locator("#exp-total").fill("1210.00");
        await page.getByRole("button", { name: "Add VAT rate", exact: true }).click();
        await fillVatRow(page, 0, { treatment: "standard", base: "1000.00", vat: "210.00" });
        await page.getByRole("radio", { name: "Complete expense" }).click();
        await saveExpense(page);
        await expect(page).toHaveURL(editModePattern);
        await page.goto(new URL(page.url()).pathname, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText(supplier);
        await expectBadge(page, "Complete");
        await expect(main(page)).toContainText(moneyPattern("1210", "00"));
        await expect(selectedAttachment(page)).toContainText(pdfName);
      });

      await test.step("5.2 the list counts one incomplete capture and the completed one", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(chip(page, "All (2)")).toBeVisible();
        await expect(chip(page, "Incomplete (1)")).toBeVisible();
        await expect(rowFor(page, supplier)).toContainText("1 📎");
      });
    });
  });

  test("5.3 manage attachments with the W19 file input, download, detach, edit and delete", async ({
    browser,
  }) => {
    await withSession(browser, "attachments", async (session) => {
      const { ws, page } = session;
      const docNumber = `ATT-${env.runId}`;
      const pdfName = `receipt-${env.runId}.pdf`;
      const photoName = `photo-${env.runId}.png`;
      // Prerequisite only: the journey under test manages files on an already recorded expense.
      const expenseId = await seedExpense(session, {
        supplier: `Attachment Supplier ${env.runId}`,
        number: docNumber,
        category: "office",
      });

      await test.step("5.3 add a PDF and a photo through the real file input", async () => {
        await openExpense(page, ws, expenseId);
        await expect(main(page)).toContainText("No attachments linked to this expense yet.");
        await addAttachment(page, {
          name: pdfName,
          mimeType: "application/pdf",
          buffer: PDF_BYTES,
        });
        await expectToast(page, "Attachment added.");
        await addAttachment(page, { name: photoName, mimeType: "image/png", buffer: PNG_BYTES });
        await expectImageLoaded(main(page).getByRole("img", { name: photoName }));
        const photoPill = main(page).getByRole("button").filter({ hasText: photoName });
        await expect(photoPill).toHaveAttribute("aria-current", "true");
      });

      await test.step("5.3 download returns the uploaded PDF bytes", async () => {
        await main(page).getByRole("button").filter({ hasText: pdfName }).click();
        await expect(selectedAttachment(page)).toContainText(pdfName);
        const downloadPromise = page.waitForEvent("download");
        await viewerToolbar(page).getByRole("button", { name: "Download", exact: true }).click();
        const download = await downloadPromise;
        expect(await download.failure()).toBeNull();
        expect(download.suggestedFilename()).toBe(pdfName);
        const bytes = await Fs.readFile(await download.path());
        expect(bytes.equals(PDF_BYTES)).toBe(true);
      });

      await test.step("5.3 detach the PDF after confirming", async () => {
        await viewerToolbar(page).getByRole("button", { name: "Remove", exact: true }).click();
        const dialog = page.locator("#expense-detach-dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText("Remove this attachment?");
        await dialog.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expectToast(page, "Attachment removed.");
        await expect(main(page).getByText(pdfName)).toHaveCount(0);
        await expect(selectedAttachment(page)).toContainText(photoName);
      });

      await test.step("5.3 edit fields in W19 keeps the remaining attachment", async () => {
        await main(page).getByRole("link", { name: "Edit", exact: true }).click();
        await expect(page).toHaveURL(editModePattern);
        await expect(page.locator("#exp-doc-number")).toHaveValue(docNumber);
        await page.locator("#exp-category").fill("hosting");
        await page.locator("#exp-note").fill(`Receipt checked ${env.runId}`);
        await saveExpense(page);
        await expect(page).toHaveURL(editModePattern);
        await page.goto(new URL(page.url()).pathname, { waitUntil: "domcontentloaded" });
        await expect(detailValue(page, "Category")).toHaveText("hosting");
        await expect(detailValue(page, "Note")).toHaveText(`Receipt checked ${env.runId}`);
        await expect(selectedAttachment(page)).toContainText(photoName);
      });

      await test.step("5.3 deleting the expense needs confirmation", async () => {
        await main(page).getByRole("button", { name: "Delete", exact: true }).click();
        const dialog = page.locator("#expense-remove-dialog");
        await expect(dialog).toContainText("Delete this expense?");
        await expect(dialog).toContainText("The expense and its attachments will be deleted.");
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(dialog).toBeHidden();
        await main(page).getByRole("button", { name: "Delete", exact: true }).click();
        await dialog.getByRole("button", { name: "Delete", exact: true }).click();
        await page.waitForURL((url) => url.pathname === listPath(ws));
        await expect(main(page).getByText("No expenses yet", { exact: true })).toBeVisible();
      });
    });
  });

  test("5.4 W09 partial payment, Mark as paid with the remaining amount, remove a payment", async ({
    browser,
  }) => {
    await withSession(browser, "payments", async (session) => {
      const { ws, page } = session;
      const supplier = `Payment Supplier ${env.runId}`;
      // Prerequisite only: payments are recorded against an already recorded expense.
      const expenseId = await seedExpense(session, {
        supplier,
        number: `PAY-${env.runId}`,
        category: "services",
      });
      const dialog = page.locator("#expense-payment-dialog");
      const payments = main(page)
        .getByRole("table", { name: "Expense payments", exact: true })
        .locator("tbody tr");

      await test.step("5.4 record a partial cash payment", async () => {
        await openExpense(page, ws, expenseId);
        await expectBadge(page, "Unpaid");
        await expect(main(page)).toContainText("No payments recorded yet.");
        await main(page)
          .getByRole("button", { name: "Record partial payment", exact: true })
          .click();
        await expect(dialog).toContainText("Record expense payment");
        await expect(dialog.locator("#pay-amount")).toHaveValue("");
        await expect(dialog.locator("#pay-date")).toHaveValue(today());
        await dialog.locator("#pay-amount").fill("1000.00");
        await selectUiOption(dialog.locator("#pay-method"), "cash");
        await dialog.locator("#pay-note").fill("Petty cash");
        await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expectToast(page, "Payment recorded.");
        await expectBadge(page, "Partially paid");
        await expect(payments).toHaveCount(1);
        await expect(payments.first()).toContainText("Cash");
        await expect(payments.first()).toContainText(moneyPattern("1000", "00"));
      });

      await test.step("5.4 Mark as paid prefills the remaining amount and today", async () => {
        await main(page).getByRole("button", { name: "Mark as paid", exact: true }).click();
        await expect(dialog.locator("#pay-amount")).toHaveValue("1420.00");
        await expect(dialog.locator("#pay-date")).toHaveValue(today());
        await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expectBadge(page, "Paid");
        await expect(main(page).getByText("Partially paid", { exact: true })).toHaveCount(0);
        await expect(payments).toHaveCount(2);
        await expect(
          main(page).getByRole("button", { name: "Mark as paid", exact: true }),
        ).toBeHidden();
      });

      await test.step("5.4 removing a payment with a reason reopens the balance", async () => {
        await payments
          .filter({ hasText: "Cash" })
          .getByRole("button", { name: "Remove", exact: true })
          .click();
        const removeDialog = page.locator("#expense-remove-payment-dialog");
        await expect(removeDialog).toContainText("Remove payment?");
        await removeDialog.locator("#pay-remove-reason").fill("Duplicate cash entry");
        await removeDialog.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(removeDialog).toBeHidden();
        await expectToast(page, "Payment removed.");
        await expectBadge(page, "Partially paid");
        await expect(payments).toHaveCount(1);
        await expect(payments.first()).toContainText(moneyPattern("1420", "00"));
        await main(page).getByRole("button", { name: "Mark as paid", exact: true }).click();
        await expect(dialog.locator("#pay-amount")).toHaveValue("1000.00");
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(dialog).toBeHidden();
      });

      await test.step("5.4 the list shows the settlement", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(rowFor(page, supplier)).toContainText("Partially paid");
      });
    });
  });

  test("5.5 browse and filter Expenses: status chips, search and deep links", async ({
    browser,
  }) => {
    await withSession(browser, "filters", async (session) => {
      const { ws, page } = session;
      const alpha = `Alpha Hosting ${env.runId}`;
      const beta = `Beta Print ${env.runId}`;
      const gamma = `Gamma Travel ${env.runId}`;
      const alphaNumber = `FLT-A-${env.runId}`;

      await test.step("5.5 empty state before any expense exists", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(main(page).getByText("No expenses yet", { exact: true })).toBeVisible();
        await expect(chip(page, "All (0)")).toHaveAttribute("aria-pressed", "true");
      });

      // Fixture only: three expenses in distinct states give every filter something to show.
      const [, , gammaId] = await Promise.all([
        seedExpense(session, { supplier: alpha, number: alphaNumber, category: "hosting" }),
        seedExpense(session, {
          supplier: beta,
          number: `FLT-B-${env.runId}`,
          category: "stationery",
          status: "incomplete",
        }),
        seedExpense(session, { supplier: gamma, number: `FLT-C-${env.runId}`, category: "travel" }),
      ]);
      await seedPayment(session, gammaId, "2420.00");

      await test.step("5.5 status chips filter the list", async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(listRows(page)).toHaveCount(3);
        await expect(chip(page, "All (3)")).toHaveAttribute("aria-pressed", "true");

        await chip(page, "Incomplete (1)").click();
        await expect(chip(page, "Incomplete (1)")).toHaveAttribute("aria-pressed", "true");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, beta)).toContainText("Incomplete");

        await chip(page, "Unpaid").click();
        await expect(chip(page, "Unpaid")).toHaveAttribute("aria-pressed", "true");
        await expect(listRows(page)).toHaveCount(2);
        await expect(rowFor(page, alpha)).toBeVisible();
        await expect(rowFor(page, beta)).toBeVisible();

        await chip(page, "Paid").click();
        await expect(chip(page, "Paid")).toHaveAttribute("aria-pressed", "true");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, gamma)).toContainText("Paid");
      });

      await test.step("5.5 search matches supplier, number and category", async () => {
        await chip(page, "All (3)").click();
        const search = main(page).getByRole("searchbox", {
          name: "Search by supplier, number or note",
        });
        await search.fill("gamma travel");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, gamma)).toBeVisible();
        await search.fill(alphaNumber);
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, alpha)).toBeVisible();
        await search.fill("stationery");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, beta)).toBeVisible();
        await search.fill(`no-such-expense-${env.runId}`);
        await expect(main(page).getByText("No expenses yet", { exact: true })).toBeVisible();
      });

      await test.step("5.5 deep links preselect the Incomplete chip and the search", async () => {
        await page.goto(`${listPath(ws)}?incomplete=true`, { waitUntil: "domcontentloaded" });
        await expect(chip(page, "Incomplete (1)")).toHaveAttribute("aria-pressed", "true");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, beta)).toBeVisible();

        await page.goto(`${listPath(ws)}?text=Gamma`, { waitUntil: "domcontentloaded" });
        await expect(
          main(page).getByRole("searchbox", { name: "Search by supplier, number or note" }),
        ).toHaveValue("Gamma");
        await expect(listRows(page)).toHaveCount(1);
        await expect(rowFor(page, gamma)).toBeVisible();
      });

      await test.step("5.5 a row opens its expense; incomplete ones open in W19", async () => {
        await page.goto(listPath(ws), { waitUntil: "domcontentloaded" });
        await expect(rowFor(page, beta).getByRole("link")).toHaveAttribute("href", editModePattern);
        await rowFor(page, alpha).getByRole("link", { name: alpha }).click();
        await currentExpenseId(page, ws.slug);
        await expect(heading(page)).toHaveText(alpha);
        await expect(main(page)).toContainText(alphaNumber);
      });
    });
  });
});

test("offline journey automatically replays an expense edit", async ({ browser }) => {
  await withSession(browser, "offline-edit", async (session) => {
    const { user, ws, page } = session;
    const id = await seedExpense(session, {
      supplier: "Office supplier",
      number: `OFF-${env.runId}`,
      category: "office",
    });
    const category = async () => {
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/expenses/${id}`);
      expect(response.ok()).toBe(true);
      return (await decodeJson(response, Schema.Struct({ category: Schema.String }))).category;
    };
    await openExpense(page, ws, id);
    await waitForWarmWorkspace(page, { workspaceId: ws.id, expenseId: id });
    await main(page).getByRole("link", { name: "Edit", exact: true }).click();
    const input = page.locator("#exp-category");
    await expect(input).toHaveValue("office");
    await page.context().setOffline(true);
    await input.fill("hosting");
    await input.blur();
    const pending = page.getByText("Waiting to sync", { exact: true }).first();
    await expect(pending).toBeVisible();
    expect(await category()).toBe("office");
    await page.context().setOffline(false);
    await expect.poll(category, { timeout: 45000 }).toBe("hosting");
    await expect(pending).toBeHidden();
    await openExpense(page, ws, id);
    await expect(detailValue(page, "Category")).toHaveText("hosting");
  });
});

test("offline journey replays a PWA receipt with its original bytes", async ({ browser }) => {
  await withSession(browser, "offline", async ({ user, ws, page }) => {
    const base = `/api/v1/workspaces/${ws.id}/expenses`;
    const list = async () => {
      const response = await user.api.get(base);
      expect(response.ok()).toBe(true);
      return (await decodeJson(response, Schema.Struct({ items: Schema.Array(IdSchema) }))).items;
    };
    await page.goto(`/app/w/${ws.slug}/expenses/capture`);
    const pick = page.getByTestId("capture-file-btn");
    await expect(pick).toBeVisible();
    await waitForWarmWorkspace(page, { workspaceId: ws.id });
    await page.context().setOffline(true);
    const chooser = page.waitForEvent("filechooser");
    await pick.click();
    await (await chooser).setFiles({
      name: "offline.pdf",
      mimeType: "application/pdf",
      buffer: PDF_BYTES,
    });
    await expect(page.getByText("offline.pdf", { exact: true })).toBeVisible();
    const upload = page.getByTestId("capture-upload-btn");
    await upload.click();
    await expect(upload).toContainText("Try again");
    expect(await list()).toHaveLength(0);
    await page.context().setOffline(false);
    await expect.poll(list, { timeout: 45000 }).toHaveLength(1);
    const [expense] = await list();
    if (!expense) throw new Error("Missing replayed expense");
    const detail = `${base}/${expense.id}`;
    const attachments = async () => {
      const response = await user.api.get(detail);
      expect(response.ok()).toBe(true);
      return (await decodeJson(response, Schema.Struct({ attachments: Schema.Array(IdSchema) })))
        .attachments;
    };
    await expect.poll(attachments).toHaveLength(1);
    const [attachment] = await attachments();
    if (!attachment) throw new Error("Missing receipt");
    const download = await user.api.get(`${detail}/attachments/${attachment.id}`);
    expect(download.ok()).toBe(true);
    expect(await download.body()).toEqual(PDF_BYTES);
    expect(await list()).toHaveLength(1);
  });
});
