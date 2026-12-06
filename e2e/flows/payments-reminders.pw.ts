import { expect, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema } from "../helpers/decode";
import { MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();

test.describe("Group 7: Payments, manual reminders & automatic overdue reminder sweep", () => {
  test("7.1–7.5 record/remove payment, configure reminders, send manual & automatic overdue reminder (E06)", async ({
    browser,
  }, testInfo) => {
    const mailpit = new MailpitClient(env);
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Receivables Co ${env.runId}`,
      taxRegime: "non_vat_payer",
    });
    const contact = await bootstrapContact(
      user,
      ws.id,
      env,
      "payments-reminders",
      `debtor-${testInfo.retry}`,
    );
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      const issueDate = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
      const pastDueDate = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);

      await test.step("7.5 enable automatic reminders in workspace settings (day offset 3)", async () => {
        const workspacePath = `/api/v1/workspaces/${ws.id}`;
        const current = await user.api.get(workspacePath);
        expect(current.ok(), await current.text()).toBe(true);
        const etag = current.headers()["etag"] ?? "";
        expect(etag).toBeTruthy();
        const settingsRes = await user.api.patch(`${workspacePath}/settings`, {
          headers: { "if-match": etag },
          data: { reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] } },
        });
        expect(settingsRes.ok(), `reminder settings failed: ${await settingsRes.text()}`).toBe(
          true,
        );

        await page.goto(`/w/${ws.slug}/settings/reminders`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#kb-reminders-enabled")).toBeChecked();
      });

      const overdueInvoice = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        issueDate,
        dueDate: pastDueDate,
        unitPrice: "5000.00",
        vatRate: "0",
      });

      await test.step("7.3 real Effect Cluster runner sweep delivers automatic overdue reminder (E06) to Mailpit", async () => {
        const delivery = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${overdueInvoice.id}/deliveries`,
          { data: { purpose: "document", reminders: true } },
        );
        expect(delivery.ok(), await delivery.text()).toBe(true);
        const autoReminder = await mailpit.waitForMessage({
          to: contact.email,
          subjectIncludes: `Payment reminder: Invoice ${overdueInvoice.number}`,
          timeoutMs: 60_000,
        });
        expect(autoReminder.Subject.length).toBeGreaterThan(0);
      });

      await test.step("7.4 send a manual reminder and verify its email", async () => {
        const prior = await mailpit.search(`to:${contact.email}`);
        const response = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${overdueInvoice.id}/deliveries`,
          { data: { purpose: "reminder", language: "en" } },
        );
        expect(response.ok(), await response.text()).toBe(true);
        const reminder = await mailpit.waitForMessage({
          to: contact.email,
          subjectIncludes: overdueInvoice.number,
          afterMessageIds: new Set(prior.map((message) => message.ID)),
        });
        expect(reminder.Subject.toLowerCase()).toContain("reminder");
      });

      await test.step("7.1 & 7.2 record partial payment, remove it, then record full payment", async () => {
        const payRes = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
          data: {
            target: { document: overdueInvoice.id },
            amount: { amount: "2000.00", currency: "CZK" },
            paidOn: today,
            method: "bank_transfer",
          },
        });
        expect(payRes.ok()).toBe(true);
        const { payment } = await decodeJson(payRes, Schema.Struct({ payment: IdSchema }));

        const removeRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/payments/${payment.id}/remove`,
          { data: { reason: "Entered wrong amount" } },
        );
        expect(removeRes.ok()).toBe(true);

        const fullPay = await user.api.post(`/api/v1/workspaces/${ws.id}/payments`, {
          data: {
            target: { document: overdueInvoice.id },
            amount: { amount: "5000.00", currency: "CZK" },
            paidOn: today,
            method: "bank_transfer",
          },
        });
        expect(fullPay.ok()).toBe(true);

        const paymentsList = await user.api.get(
          `/api/v1/workspaces/${ws.id}/documents/${overdueInvoice.id}/payments`,
        );
        expect(paymentsList.ok()).toBe(true);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
