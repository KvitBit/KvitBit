import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema } from "../helpers/decode";

const env = loadE2EEnvironment();

test.describe("Group 5: Expenses, GCS attachments & payments", () => {
  test("5.1–5.5 record expense, upload/download/delete GCS attachment, edit, partial & full pay, filter UI", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Expense Ops ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const supplier = await bootstrapContact(user, ws.id, env, "expenses", "supplier");
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      const today = new Date().toISOString().slice(0, 10);
      let expenseId = "";

      await test.step("5.1 record expense manually", async () => {
        const res = await user.api.post(`/api/v1/workspaces/${ws.id}/expenses`, {
          data: {
            supplier: { contact: supplier.id },
            supplierDocumentNumber: `EXP-${env.runId}-01`,
            issuedOn: today,
            taxableSupplyOn: today,
            dueOn: today,
            currency: "CZK",
            category: "software",
            total: "2420.00",
            vat: [{ treatment: "standard", base: "2000.00", vat: "420.00" }],
          },
        });
        expect(res.ok(), `record expense failed: ${await res.text()}`).toBe(true);
        const exp = await decodeJson(res, IdSchema);
        expenseId = exp.id;
      });

      await test.step("5.2 & 5.3 attach PDF receipt to GCS, verify download, edit & detach", async () => {
        const minimalPdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
        const attachRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/expenses/${expenseId}/attachments`,
          {
            multipart: {
              file: {
                name: "receipt.pdf",
                mimeType: "application/pdf",
                buffer: minimalPdf,
              },
            },
          },
        );
        expect(attachRes.ok(), `attach failed: ${await attachRes.text()}`).toBe(true);
        const attached = await decodeJson(attachRes, IdSchema);

        const dlRes = await user.api.get(
          `/api/v1/workspaces/${ws.id}/expenses/${expenseId}/attachments/${attached.id}`,
        );
        expect(dlRes.ok()).toBe(true);
        expect((await dlRes.body()).subarray(0, 5).toString("utf8")).toBe("%PDF-");

        const current = await user.api.get(`/api/v1/workspaces/${ws.id}/expenses/${expenseId}`);
        expect(current.ok(), await current.text()).toBe(true);
        const etag = current.headers()["etag"] ?? "";
        expect(etag).not.toBe("");
        const editRes = await user.api.patch(`/api/v1/workspaces/${ws.id}/expenses/${expenseId}`, {
          headers: { "if-match": etag },
          data: { note: "Verified receipt uploaded" },
        });
        expect(editRes.ok()).toBe(true);

        const detachRes = await user.api.delete(
          `/api/v1/workspaces/${ws.id}/expenses/${expenseId}/attachments/${attached.id}`,
        );
        expect(detachRes.ok()).toBe(true);
      });

      await test.step("5.4 record partial and remaining payment on expense", async () => {
        const pay1 = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
          data: {
            target: { expense: expenseId },
            amount: { amount: "1000.00", currency: "CZK" },
            paidOn: today,
            method: "bank_transfer",
          },
        });
        expect(pay1.ok()).toBe(true);

        const pay2 = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
          data: {
            target: { expense: expenseId },
            amount: { amount: "1420.00", currency: "CZK" },
            paidOn: today,
            method: "bank_transfer",
          },
        });
        expect(pay2.ok()).toBe(true);
      });

      await test.step("5.5 browse expenses list in UI", async () => {
        await page.goto(`/w/${ws.slug}/expenses`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toContainText(`EXP-${env.runId}-01`);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
