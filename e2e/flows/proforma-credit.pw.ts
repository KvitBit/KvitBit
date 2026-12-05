import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapVerifiedUser,
  bootstrapWorkspace,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdNumberSchema, ItemsListSchema } from "../helpers/decode";

const env = loadE2EEnvironment();

test.describe("Group 3 (3.8–3.9): Proforma -> Payment Tax Document -> Final Invoice -> Credit Note", () => {
  test("executes full Czech vat_payer advance settlement and credit note chain", async ({
    browser,
  }) => {
    const user = await bootstrapVerifiedUser(env, "proforma-credit");
    const ws = await bootstrapWorkspace(user, {
      name: `Proforma VAT s.r.o. ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "proforma-credit", "client");
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      const today = new Date().toISOString().slice(0, 10);

      const proforma = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "proforma",
        unitPrice: "10000.00",
        vatRate: "21",
      });

      await test.step("3.8 record deposit payment on Proforma -> auto-issue Payment Tax Document", async () => {
        const payRes = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
          data: {
            targetKind: "document",
            targetId: proforma.id,
            amount: "12100.00",
            currency: "CZK",
            paidAt: today,
            method: "bank_transfer",
            issuePaymentTaxDocument: true,
          },
        });
        expect(payRes.ok(), `proforma payment failed: ${await payRes.text()}`).toBe(true);

        const listRes = await user.api.get(
          `/api/v1/workspaces/${ws.id}/documents?kind=payment_tax_document`,
        );
        expect(listRes.ok()).toBe(true);
        const docs = await decodeJson(listRes, ItemsListSchema);
        expect((docs.items ?? []).length).toBeGreaterThanOrEqual(1);
      });

      let finalInvoiceId = "";

      await test.step("3.8 preview and issue Final Invoice deducting paid deposit", async () => {
        const previewRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${proforma.id}/final-invoice/preview`,
          { data: { issueDate: today, taxableSupplyDate: today } },
        );
        expect(previewRes.ok(), `final preview failed: ${await previewRes.text()}`).toBe(true);

        const finalRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${proforma.id}/final-invoice`,
          { data: { issueDate: today, taxableSupplyDate: today } },
        );
        expect(finalRes.ok(), `final issue failed: ${await finalRes.text()}`).toBe(true);
        const finalDoc = await decodeJson(finalRes, IdNumberSchema);
        finalInvoiceId = finalDoc.id;

        await page.goto(`/w/${ws.slug}/documents/${finalInvoiceId}`, {
          waitUntil: "domcontentloaded",
        });
        await expect(page.locator("#main")).toContainText(finalDoc.number);
      });

      await test.step("3.9 issue Credit Note against Final Invoice and verify PDF", async () => {
        const cnRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${finalInvoiceId}/credit-notes`,
          {
            data: {
              mode: "full",
              reason: "Post-delivery discount agreed",
              issueDate: today,
              taxableSupplyDate: today,
            },
          },
        );
        expect(cnRes.ok(), `credit note failed: ${await cnRes.text()}`).toBe(true);
        const cn = await decodeJson(cnRes, IdNumberSchema);

        const pdfRes = await user.api.get(`/api/v1/workspaces/${ws.id}/documents/${cn.id}/pdf`);
        expect(pdfRes.ok()).toBe(true);
        expect((await pdfRes.body()).subarray(0, 5).toString("utf8")).toBe("%PDF-");
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
