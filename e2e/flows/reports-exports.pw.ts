import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema } from "../helpers/decode";

const env = loadE2EEnvironment();
const exportButtonPattern = /^(Export|Exportovat)$/i;
const startExportPattern = /Start workspace export/i;
const downloadExportPattern = /Download workspace export/i;
const mostOverduePattern = /Most overdue|Nejdéle po splatnosti/;
const recentActivityPattern = /Recent activity|Nedávná aktivita/;
const zipFilenamePattern = /\.zip$/i;

test.describe("Group 9: Dashboard, Reports (Revenue/Expense/Cashflow/Receivables/VAT) & Async ZIP Export", () => {
  test("9.1–9.7 dashboard, all 5 reports, CSV/PDF report exports & cluster-backed full workspace ZIP export", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Analytics VAT ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "reports-exports", "client");
    const today = new Date().toISOString().slice(0, 10);
    const year = today.slice(0, 4);
    // Keep the overdue invoice outside the revenue report period.
    const priorYear = Number(year) - 1;
    const overdueDoc = await bootstrapIssuedDocument(user, ws.id, contact.id, {
      issueDate: `${priorYear}-12-01`,
      dueDate: `${priorYear}-12-15`,
    });
    const doc = await bootstrapIssuedDocument(user, ws.id, contact.id, {
      unitPrice: "8000.00",
      vatRate: "21",
    });

    const payment = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
      data: {
        target: { document: doc.id },
        amount: { amount: "9680.00", currency: "CZK" },
        paidOn: today,
        method: "bank_transfer",
      },
    });

    expect(payment.ok(), await payment.text()).toBe(true);
    const period = `from=${year}-01-01&to=${year}-12-31`;

    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      await test.step("9.1 dashboard renders overdue documents and payment activity", async () => {
        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main h1")).toBeVisible();
        const overdue = page.getByRole("list", { name: mostOverduePattern });
        const overdueRow = overdue.getByRole("listitem").filter({ hasText: overdueDoc.number });
        await expect(overdueRow.getByRole("link")).toHaveAttribute(
          "href",
          `/w/${ws.slug}/documents/${overdueDoc.id}`,
        );
        await expect(overdueRow.locator("time")).toHaveAttribute("datetime", `${priorYear}-12-15`);

        const activity = page.getByRole("list", { name: recentActivityPattern });
        const paymentLink = activity
          .getByRole("link", { name: `Payment recorded for ${doc.number}` })
          .or(activity.getByRole("link", { name: `Zaznamenána platba k ${doc.number}` }));
        await expect(paymentLink).toHaveAttribute("href", `/w/${ws.slug}/documents/${doc.id}`);
      });

      await test.step("9.2–9.6 all 5 report views load and report CSV/PDF exports succeed", async () => {
        const revenue = await user.api.get(`/api/v1/workspaces/${ws.id}/reports/revenue?${period}`);
        expect(revenue.ok(), await revenue.text()).toBe(true);
        expect(await revenue.json()).toMatchObject({
          totals: {
            count: 1,
            net: { currency: "CZK", amount: "8000" },
            vat: { currency: "CZK", amount: "1680" },
            gross: { currency: "CZK", amount: "9680" },
          },
        });

        const reports = ["expenses", "cashflow", "receivables", "vat_summary"] as const;
        const responses = await Promise.all(
          reports.map((report) =>
            user.api.get(`/api/v1/workspaces/${ws.id}/reports/${report}?${period}`),
          ),
        );
        for (let i = 0; i < reports.length; i += 1) {
          const apiRes = responses[i];
          expect(apiRes?.ok(), `report ${reports[i]} failed: ${apiRes?.status()}`).toBe(true);
        }

        const csvRes = await user.api.get(
          `/api/v1/workspaces/${ws.id}/reports/revenue/export?${period}&format=csv`,
        );
        expect(csvRes.ok()).toBe(true);
        expect((await csvRes.text()).length).toBeGreaterThan(10);

        const pdfRes = await user.api.get(
          `/api/v1/workspaces/${ws.id}/reports/revenue/export?${period}&format=pdf`,
        );
        expect(pdfRes.ok()).toBe(true);
        expect((await pdfRes.body()).subarray(0, 5).toString("utf8")).toBe("%PDF-");
      });

      await test.step("9.7 start async full workspace ZIP export via UI, resume after reload, and download real ZIP from GCS", async () => {
        await page.goto(`/w/${ws.slug}/reports/revenue?period=${year}`, {
          waitUntil: "domcontentloaded",
        });
        await page.getByRole("button", { name: exportButtonPattern }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        const started = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/api/v1/workspaces/${ws.id}/exports`,
        );
        await dialog.getByRole("button", { name: startExportPattern }).click();
        const startResponse = await started;
        expect(startResponse.ok(), await startResponse.text()).toBe(true);
        const { id } = await decodeJson(startResponse, IdSchema);

        // The pending label can appear before the response is saved.
        await expect
          .poll(() =>
            page.evaluate(
              ({ workspaceId, exportId }) =>
                Object.keys(localStorage).some(
                  (key) =>
                    key.startsWith("kvitbit:report-export:") &&
                    key.endsWith(`:${workspaceId}`) &&
                    localStorage.getItem(key) === exportId,
                ),
              { workspaceId: ws.id, exportId: id },
            ),
          )
          .toBe(true);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: exportButtonPattern }).click();
        const readyBtn = page
          .getByRole("dialog")
          .getByRole("button", { name: downloadExportPattern });
        await expect(readyBtn).toBeVisible({ timeout: 60_000 });

        const downloadPromise = page.waitForEvent("download");
        await readyBtn.click();
        const download = await downloadPromise;
        expect(await download.failure()).toBeNull();
        expect(download.suggestedFilename()).toMatch(zipFilenamePattern);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
