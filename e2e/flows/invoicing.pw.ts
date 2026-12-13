import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedContact,
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdNumberSchema, ItemsListSchema } from "../helpers/decode";
import { openDocumentMenu } from "../helpers/document-menu";
import { MailpitClient } from "../helpers/mailpit";
import { waitForWarmWorkspace } from "../helpers/offline";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";

const env = loadE2EEnvironment();
const invoiceNumberPattern = /^\d{4}-\d{4}$/;
const draftWatermarkPattern = /NÁVRH|DRAFT/;
const cnbFixingPattern = /CNB fixing of .+?: 1 EUR = \d+\.\d{3} CZK/;
// The editor trims trailing zeros ("24.4 CZK"); the PDF always prints at least three decimals.
const cnbEditorNotePattern = /CNB rate on .+: 1 EUR = \d+(?:\.\d+)? CZK/;

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly contact: BootstrappedContact;
  readonly page: Page;
}

interface LineInput {
  readonly description: string;
  readonly quantity: string;
  readonly unit: string;
  readonly unitPrice: string;
}

/** Every test owns a workspace, a contact and a browser context so the cases run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Invoicing ${lane} ${env.runId}`,
    taxRegime: "vat_payer",
  });
  const contact = await bootstrapContact(user, ws.id, env, `invoicing-${lane}`, "buyer");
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

const expectToast = async (page: Page, text: string | RegExp) => {
  await expect(page.getByText(text).first()).toBeVisible();
};

const documentPath = (slug: string): RegExp => new RegExp(`^/w/${slug}/documents/(?!new$)([^/]+)$`);

/** Waits for the detail page of a document the browser was just navigated to and returns its id. */
const currentDocumentId = async (page: Page, slug: string): Promise<string> => {
  const pattern = documentPath(slug);
  await page.waitForURL((url) => pattern.test(url.pathname));
  const id = pattern.exec(new URL(page.url()).pathname)?.[1];
  expect(id, `document id in ${page.url()}`).toBeDefined();
  return id ?? "";
};

const pdfUrl = (ws: BootstrappedWorkspace, documentId: string): string =>
  `/api/v1/workspaces/${ws.id}/documents/${documentId}/pdf`;

const fetchPdfText = async (page: Page, url: string): Promise<string> => {
  const res = await page.request.get(url);
  expect(res.ok(), `PDF ${url} failed (${res.status()})`).toBe(true);
  const { text } = extractPdfText(await res.body());
  expect(text.length).toBeGreaterThan(0);
  return normalizeSpaces(text);
};

/** Fills the W05 editor like a user: contact, optional currency, one line and an optional note. */
const fillNewInvoice = async (
  page: Page,
  session: Pick<Session, "ws" | "contact">,
  options: { readonly line: LineInput; readonly note?: string; readonly currency?: string },
) => {
  await page.goto(`/w/${session.ws.slug}/documents/new/invoice`, { waitUntil: "domcontentloaded" });
  await selectUiOption(page.locator("#editor-contact"), session.contact.id);
  if (options.currency !== undefined) {
    await selectUiOption(page.locator("#editor-currency"), options.currency);
  }
  await page.locator('[id^="line-desc-"]').first().fill(options.line.description);
  await page.locator('[id^="line-qty-"]').first().fill(options.line.quantity);
  await page.locator('[id^="line-unit-"]').first().fill(options.line.unit);
  await page.locator('[id^="line-price-"]').first().fill(options.line.unitPrice);
  await selectUiOption(page.locator('[id^="line-vat-"]').first(), "standard");
  if (options.note !== undefined) {
    await page.locator("#editor-note").fill(options.note);
  }
};

const draftSavedPattern = /Draft saved|Koncept uložen/;

const saveDraft = async (page: Page, ws: BootstrappedWorkspace): Promise<string> => {
  await expect(page.locator("#main").getByRole("status")).toContainText(draftSavedPattern, {
    timeout: 10_000,
  });
  const res = await page.request.get(`/api/v1/workspaces/${ws.id}/documents?status=draft`);
  expect(res.ok(), await res.text()).toBe(true);
  const id = (await decodeJson(res, ItemsListSchema)).items?.[0]?.id ?? "";
  expect(id, "autosaved draft id").not.toBe("");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  expect(await currentDocumentId(page, ws.slug)).toBe(id);
  await expect(heading(page)).toHaveText("Draft document");
  return id;
};

/** Prerequisite only: the journeys under test (edit, lock, duplicate) start from an issued invoice. */
const issueInvoiceViaApi = async (
  { user, ws, contact }: Pick<Session, "user" | "ws" | "contact">,
  options: { readonly description: string; readonly note?: string },
) => {
  const today = new Date().toISOString().slice(0, 10);
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/documents/issue`, {
    data: {
      input: {
        kind: "invoice",
        contact: contact.id,
        currency: "CZK",
        language: "en",
        issuedOn: today,
        taxableSupplyOn: today,
        due: { on: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) },
        paymentMethod: "bank_transfer",
        note: options.note,
        lines: [
          {
            description: options.description,
            quantity: "1",
            unit: "ks",
            unitPrice: "1000.00",
            vat: "standard",
          },
        ],
      },
    },
  });
  expect(res.ok(), `issue prerequisite failed: ${await res.text()}`).toBe(true);
  const issued = await decodeJson(res, IdNumberSchema);
  expect(issued.number).toMatch(invoiceNumberPattern);
  return issued;
};

const openDocument = async (page: Page, slug: string, id: string, tab?: string) => {
  const query = tab === undefined ? "" : `?tab=${tab}`;
  await page.goto(`/w/${slug}/documents/${id}${query}`, { waitUntil: "domcontentloaded" });
};

const listedDocumentIds = async (page: Page, ws: BootstrappedWorkspace) => {
  const res = await page.request.get(`/api/v1/workspaces/${ws.id}/documents`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await decodeJson(res, ItemsListSchema)).items?.map((item) => item.id) ?? [];
};

test.describe("Group 3: Composable invoicing lifecycle, email PDF delivery & EUR FX", () => {
  test("3.1–3.3, 3.10, E05 create draft, deep-check draft PDF, issue, download issued PDF and email it", async ({
    browser,
  }) => {
    await withSession(browser, "send", async (session) => {
      const { ws, contact, page } = session;
      const mailpit = new MailpitClient(env);
      let invoiceId = "";
      let invoiceNumber = "";

      await test.step("3.1 create a draft in the W05 editor", async () => {
        await fillNewInvoice(page, session, {
          line: {
            description: "Architecture consulting",
            quantity: "2",
            unit: "hod",
            unitPrice: "2500.00",
          },
          note: "Thanks for your business",
        });
        invoiceId = await saveDraft(page, ws);
      });

      await test.step("3.1 draft PDF carries text and the draft watermark", async () => {
        // The detail page has no PDF link for drafts, so the signed-in session fetches the endpoint.
        const text = await fetchPdfText(page, pdfUrl(ws, invoiceId));
        expect(text).toMatch(draftWatermarkPattern);
        expect(text).toContain("5,000.00 CZK");
      });

      await test.step("3.2 issue the draft through the W07 dialog", async () => {
        await page.getByTestId("document-action-issue").click();
        const dialog = page.locator("#dlg-issue");
        await expect(dialog).toBeVisible();
        await page.getByTestId("document-issue-submit").click();
        await expect(dialog).toBeHidden();
        await expectToast(page, "Document issued.");
        await expect(heading(page)).toHaveText(invoiceNumberPattern);
        invoiceNumber = await trimmedText(heading(page));
        await expect(page.getByTestId("document-action-issue")).toHaveCount(0);
      });

      await test.step("3.10 the issued PDF link serves a PDF with number, VAT buckets and no watermark", async () => {
        await openDocumentMenu(page);
        const link = page.getByRole("menuitem", { name: "Download PDF" });
        await expect(link).toHaveAttribute("href", pdfUrl(ws, invoiceId));
        await expect(link).toHaveAttribute("target", "_blank");
        await page.keyboard.press("Escape");
        const text = await fetchPdfText(page, pdfUrl(ws, invoiceId));
        expect(text).toContain(invoiceNumber);
        for (const part of ["21%", "5,000.00 CZK", "1,050.00 CZK", "6,050.00 CZK"]) {
          expect(text).toContain(part);
        }
        expect(text).not.toMatch(draftWatermarkPattern);
      });

      await test.step("3.3 send via the W08 dialog and verify the E05 email PDF attachment", async () => {
        await page.getByTestId("document-action-send").click();
        const dialog = page.locator("#dlg-send");
        await expect(dialog).toBeVisible();
        await page.getByTestId("document-send-submit").click();
        await expect(dialog).toBeHidden();
        await expectToast(page, "Email queued for delivery.");

        const delivered = await mailpit.waitForMessage({
          to: contact.email,
          subjectIncludes: invoiceNumber,
          timeoutMs: 60_000,
        });
        const pdfPart = delivered.Attachments.find((a) => a.FileName.endsWith(".pdf"));
        expect(pdfPart, "expected PDF attachment on E05 invoice email").toBeDefined();
        const attachment =
          pdfPart === undefined
            ? Buffer.alloc(0)
            : await mailpit.downloadAttachment(delivered.ID, pdfPart.PartID);
        const text = normalizeSpaces(extractPdfText(attachment).text);
        expect(text.length).toBeGreaterThan(0);
        expect(text).toContain(invoiceNumber);
        for (const part of ["21%", "5,000.00 CZK", "1,050.00 CZK", "6,050.00 CZK"]) {
          expect(text).toContain(part);
        }
        expect(text).not.toMatch(draftWatermarkPattern);
      });
    });
  });

  test("3.4, 3.6 edit an issued invoice in the UI and read the field diff in the History tab", async ({
    browser,
  }) => {
    await withSession(browser, "edit", async (session) => {
      const { ws, page } = session;
      const invoice = await issueInvoiceViaApi(session, {
        description: "Hosting and support",
        note: "Initial delivery note",
      });

      await test.step("3.4 edit note and line in W05 and save changes", async () => {
        await openDocument(page, ws.slug, invoice.id);
        await expect(heading(page)).toHaveText(invoice.number);
        await openDocumentMenu(page);
        await page.getByTestId("document-action-edit").click();
        // W05 edit mode does not prefill the stored note (DocumentView has no note field);
        // wait for the hydrated line so a late hydration cannot overwrite the edits below.
        const lineDescription = page.locator('[id^="line-desc-"]').first();
        await expect(lineDescription).toHaveValue("Hosting and support");
        await page.locator("#editor-note").fill("Updated delivery note");
        await lineDescription.fill("Hosting and support (revised)");
        await page.getByRole("button", { name: "Save changes", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/w/${ws.slug}/documents/${invoice.id}(\\?|$)`));
        await expect(page.locator("#main")).toContainText("Hosting and support (revised)");
      });

      await test.step("3.6 History tab lists the edit with its before → after diff", async () => {
        await openDocument(page, ws.slug, invoice.id, "history");
        const edited = page
          .locator('[data-slot="history-entry"]')
          .filter({ hasText: "Document edited" });
        await expect(edited).toHaveCount(1);
        await expect(edited).toContainText("Note: Initial delivery note → Updated delivery note");
      });
    });
  });

  test("3.5 lock blocks editing in the UI and unlock with a reason restores it", async ({
    browser,
  }) => {
    await withSession(browser, "lock", async (session) => {
      const { ws, page } = session;
      const invoice = await issueInvoiceViaApi(session, { description: "Audit retainer" });
      const lock = page.getByRole("menuitem", { name: "Lock", exact: true });
      const unlock = page.getByRole("menuitem", { name: "Unlock", exact: true });
      const edit = page.getByTestId("document-action-edit");

      await test.step("3.5 lock the invoice", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openDocument(page, ws.slug, invoice.id);
        const more = page.getByTestId("document-more");
        await expect(more).toBeInViewport();
        await expect(page.getByTestId("document-action-payment")).toBeInViewport();
        await expect(page.getByTestId("document-action-send")).toBeInViewport();
        await expect(lock).toBeHidden();
        await openDocumentMenu(page);
        await expect(edit).toBeVisible();
        await lock.click();
        await expectToast(page, "Document locked.");
        await openDocumentMenu(page);
        await expect(unlock).toBeVisible();
        await expect(edit).toHaveCount(0);
        await expect(lock).toHaveCount(0);
        // Issued documents cannot be deleted in the UI ("Discard draft" is draft-only); locking additionally blocks editing.
        await expect(page.getByRole("menuitem", { name: "Discard draft" })).toHaveCount(0);
      });

      await test.step("3.5 the editor refuses a locked document", async () => {
        await page.goto(`/w/${ws.slug}/documents/${invoice.id}/edit`, {
          waitUntil: "domcontentloaded",
        });
        await expect(page.getByText("This document cannot be edited here.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
        await expect(page.locator("#editor-note")).toBeDisabled();
      });

      await test.step("3.5 unlock with a reason", async () => {
        await openDocument(page, ws.slug, invoice.id);
        await openDocumentMenu(page);
        await unlock.click();
        const dialog = page.locator("#dlg-unlock");
        await expect(dialog).toBeVisible();
        await page.locator("#unlock-reason").fill("E2E audit verification");
        await dialog.getByRole("button", { name: "Unlock", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expectToast(page, "Document unlocked.");
        await openDocumentMenu(page);
        await expect(edit).toBeVisible();
        await expect(lock).toBeVisible();
      });
    });
  });

  test("3.7 duplicate an invoice into a new draft in the UI, then discard that draft", async ({
    browser,
  }) => {
    await withSession(browser, "duplicate", async (session) => {
      const { ws, page } = session;
      const source = await issueInvoiceViaApi(session, { description: "Quarterly workshop" });
      let draftId = "";

      await test.step("3.7 duplicate URL prefills W05 and saves a separate draft", async () => {
        await page.goto(`/w/${ws.slug}/documents/new/invoice?duplicate=${source.id}`, {
          waitUntil: "domcontentloaded",
        });
        await expect(page.locator('[id^="line-desc-"]').first()).toHaveValue("Quarterly workshop");
        draftId = await saveDraft(page, ws);
        expect(draftId).not.toBe(source.id);
        expect(await listedDocumentIds(page, ws)).toContain(draftId);
      });

      await test.step("3.7 discard the draft and verify it is gone", async () => {
        await openDocumentMenu(page);
        await page.getByRole("menuitem", { name: "Discard draft", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/w/${ws.slug}/documents(\\?|$)`));
        await expect(page.locator("#main")).toContainText(source.number);
        await expect.poll(() => listedDocumentIds(page, ws)).not.toContain(draftId);
        expect(await listedDocumentIds(page, ws)).toContain(source.id);
      });
    });
  });

  test("3.11 EUR invoice shows the CNB FX panel in W05 and the issued PDF states the CNB fixing", async ({
    browser,
  }) => {
    await withSession(browser, "eur", async (session) => {
      const { ws, page } = session;

      await test.step("the mobile currency reset fits above the select", async () => {
        await fillNewInvoice(page, session, {
          currency: "EUR",
          line: { description: "EU advisory", quantity: "1", unit: "ks", unitPrice: "500.00" },
        });
        const previous = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        const reset = page.getByRole("button", { name: "Reset to default", exact: true });
        await expect(reset).toBeVisible();
        const target = await reset.boundingBox();
        const select = await page
          .locator("#editor-currency ui-select-trigger button")
          .boundingBox();
        if (!target || !select) throw new Error("Missing currency controls");
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.y + target.height).toBeLessThanOrEqual(select.y);
        if (previous) await page.setViewportSize(previous);
      });

      await test.step("3.11 EUR switches on the FX panel with the CNB rate note", async () => {
        await expect(page.locator("#editor-manual-fx")).toBeVisible();
        const cnbNote = page.getByText(cnbEditorNotePattern);
        await expect(cnbNote).toBeVisible();

        await page.locator("#editor-manual-fx").click();
        await expect(page.locator("#editor-fx-rate")).toBeVisible();
        await expect(page.locator("#editor-fx-qty")).toBeVisible();
        await expect(cnbNote).toBeHidden();

        await page.locator("#editor-manual-fx").click();
        await expect(page.locator("#editor-fx-rate")).toBeHidden();
        await expect(cnbNote).toBeVisible();
      });

      await test.step("3.11 issue from the editor and deep-check the issued PDF", async () => {
        await page.getByRole("button", { name: "Issue document", exact: true }).click();
        const id = await currentDocumentId(page, ws.slug);
        await expect(heading(page)).toHaveText(invoiceNumberPattern);
        const number = await trimmedText(heading(page));

        await openDocumentMenu(page);
        const link = page.getByRole("menuitem", { name: "Download PDF" });
        await expect(link).toHaveAttribute("href", pdfUrl(ws, id));
        const text = await fetchPdfText(page, pdfUrl(ws, id));
        expect(text).toContain(number);
        for (const part of ["21%", "500.00 EUR", "105.00 EUR", "605.00 EUR"]) {
          expect(text).toContain(part);
        }
        expect(text).toMatch(cnbFixingPattern);
        expect(text).not.toMatch(draftWatermarkPattern);
      });
    });
  });
});

test("offline journey changes a draft, blocks issue and confirms the same draft on reconnect", async ({
  browser,
}) => {
  await withSession(browser, "offline", async (session) => {
    const { user, ws, page, contact } = session;
    const line = { description: "Original service", quantity: "1", unit: "hod", unitPrice: "1200" };
    await fillNewInvoice(page, session, { line });
    const id = await saveDraft(page, ws);
    const serverDraft = async () => {
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/documents/${id}`);
      expect(response.ok()).toBe(true);
      const doc = await decodeJson(
        response,
        Schema.Struct({
          status: Schema.String,
          lines: Schema.Array(Schema.Struct({ description: Schema.String })),
        }),
      );
      return { status: doc.status, lines: doc.lines.map((item) => item.description) };
    };
    await waitForWarmWorkspace(page, { workspaceId: ws.id, contactId: contact.id, documentId: id });
    await page.context().setOffline(true);
    await openDocumentMenu(page);
    await page.getByTestId("document-action-edit").click();
    const description = page.locator('[id^="line-desc-"]').first();
    await expect(description).toHaveValue(line.description);
    await expect(page.locator("#editor-contact")).toContainText(contact.name);
    await description.fill("Offline service");
    await description.blur();
    const pending = page.getByText("Waiting to sync", { exact: true }).first();
    await expect(pending).toBeVisible();
    await page.getByRole("button", { name: "Issue document", exact: true }).click();
    await expect(
      page.getByText("The draft is saved on this device. You can issue it once it syncs."),
    ).toBeVisible();
    expect(await serverDraft()).toEqual({ status: "draft", lines: [line.description] });
    await page.context().setOffline(false);
    await expect
      .poll(serverDraft, { timeout: 45000 })
      .toEqual({ status: "draft", lines: ["Offline service"] });
    await expect(pending).toBeHidden();
  });
});
