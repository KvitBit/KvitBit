import { expect, test } from "@playwright/test";
import * as Str from "effect/String";

const workspace = "/w/novak-design";
const legacyXml = '<?xml version="1.0" encoding="windows-1250"?><contacts>Věra</contacts>';
const legacyXmlBytes = Buffer.from(Str.replace(legacyXml, "ě", "\xEC"), "latin1");
const settings = `${workspace}/settings/import-data`;
const warning = {
  entity: "document",
  externalId: "invoice-1",
  documentNumber: "FV-001",
  contactName: "Example s.r.o.",
  date: "2026-12-01",
  total: "123.00",
  code: "document.unsupported_type",
  message: "Unsupported document type.",
};

const browserTest = globalThis.Bun === undefined ? test : undefined;

browserTest?.use({ locale: "en", reducedMotion: "reduce" });

browserTest?.(
  "imports exported files after the user reviews the selection",
  async ({ page, isMobile }) => {
    await page.route("**/imports/inspect", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        provider: "fakturoid",
        files: [
          { name: "contacts.xml", content: legacyXml },
          { name: "invoices.csv", content: "invoice,total" },
        ],
      });
      await route.fulfill({
        json: {
          detectedFiles: [],
          lossyWarnings: [
            {
              fileName: "invoices.csv",
              format: "fakturoid_invoices_csv",
              title: "Invoice summaries",
              summary: "Missing line items",
              missing: ["Line items"],
              recommendation: "Use XML",
            },
          ],
          preview: {
            provider: "fakturoid",
            contactsTotal: 2,
            contactsNew: 1,
            contactsMatchedByIco: 1,
            invoicesCount: 2,
            proformasCount: 1,
            expensesCount: 0,
            paymentsCount: 2,
            warnings: [warning],
          },
        },
      });
    });
    const executePath = "**/imports/execute";
    await page.route(executePath, (route) =>
      route.fulfill({
        json: {
          provider: "fakturoid",
          contactsImported: 2,
          documentsImported: 3,
          expensesImported: 0,
          paymentsImported: 0,
          warnings: [warning],
        },
      }),
    );

    await page.goto(`${workspace}/settings/issuing-entity`);
    await page.getByRole("tab", { name: "Import data" }).click();
    await expect(page).toHaveURL(settings);
    await page.getByRole("button", { name: "Fakturoid", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Export from Fakturoid" })).toBeVisible();

    const picker = page.getByLabel("Choose files", { exact: true });
    await picker.setInputFiles([
      { name: "contacts.xml", mimeType: "application/xml", buffer: legacyXmlBytes },
      { name: "invoices.csv", mimeType: "text/csv", buffer: Buffer.from("invoice,total") },
    ]);
    await expect(page.getByText("contacts.xml", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Continue to preview" }).click();
    const formatWarning = page.getByRole("dialog", { name: "Incomplete format" });
    await expect(formatWarning).toBeVisible();
    await formatWarning.getByRole("button", { name: "Continue with other files" }).click();
    await expect(page.getByText("Matched by IČO: 1", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Show details" }).click();
    const details = page.getByRole(isMobile ? "dialog" : "table", { name: "Import details" });
    await expect(details.getByText("FV-001")).toBeVisible();
    if (isMobile) await details.getByRole("button", { name: "Close" }).click();
    await page.getByRole("checkbox", { name: "Payments · 2" }).click();
    const executed = page.waitForRequest((request) =>
      Str.endsWith(request.url(), "/imports/execute"),
    );
    await page.getByRole("button", { name: "Start import" }).click();
    expect((await executed).postDataJSON().include).toEqual({
      contacts: true,
      documents: true,
      expenses: false,
      payments: false,
    });
    await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
    await expect(page.getByText("Done", { exact: true })).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download report" }).click();
    expect((await download).suggestedFilename()).toBe("kvitbit-import.csv");
    await expect(page.getByRole("button", { name: "Import more files" })).toBeEnabled();
    const documentList = page.waitForResponse((response) =>
      Str.endsWith(new URL(response.url()).pathname, "/documents"),
    );
    await page.getByRole("link", { name: "Go to invoices" }).click();
    await expect(page).toHaveURL(`${workspace}/documents`);
    expect((await documentList).ok()).toBe(true);
  },
);
