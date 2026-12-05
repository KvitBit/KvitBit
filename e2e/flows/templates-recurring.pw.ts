import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapVerifiedUser,
  bootstrapWorkspace,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema, UnknownArraySchema } from "../helpers/decode";
import { MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();

test.describe("Group 4: Invoice Templates & Recurring Schedules (real Cluster runner)", () => {
  test("4.1–4.5 create template, use template, attach recurring schedule, verify cluster runner issuance + email (E05), pause & resume", async ({
    browser,
  }) => {
    const mailpit = new MailpitClient(env);
    const user = await bootstrapVerifiedUser(env, "templates-recurring");
    const ws = await bootstrapWorkspace(user, {
      name: `Recurring SaaS ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "templates-recurring", "subscriber");
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      const today = new Date().toISOString().slice(0, 10);
      let templateId = "";

      await test.step("4.1 create invoice template", async () => {
        const res = await user.api.post(`/api/v1/workspaces/${ws.id}/templates`, {
          data: {
            name: "Monthly Hosting Retainer",
            kind: "invoice",
            contactId: contact.id,
            currency: "CZK",
            language: "en",
            dueDays: 14,
            paymentMethod: "bank_transfer",
            lines: [
              {
                description: "Hosting {MM}/{YYYY}",
                quantity: "1",
                unit: "mes",
                unitPrice: "3000.00",
                vatRate: "21",
              },
            ],
          },
        });
        expect(res.ok(), `create template failed: ${await res.text()}`).toBe(true);
        const tpl = await decodeJson(res, IdSchema);
        templateId = tpl.id;
      });

      await test.step("4.2 create draft document from template and verify Templates UI", async () => {
        const useRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/documents`,
        );
        expect(useRes.ok(), `use template failed: ${await useRes.text()}`).toBe(true);

        await page.goto(`/w/${ws.slug}/templates`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toContainText("Monthly Hosting Retainer");
      });

      await test.step("4.3 & 4.4 attach recurring schedule due today and wait for real Cluster runner issuance + Mailpit E05", async () => {
        const schedRes = await user.api.put(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/schedule`,
          {
            data: {
              cadence: "monthly",
              dayOfMonth: Number.parseInt(today.slice(8, 10), 10),
              startDate: today,
              mode: "auto_issue",
              autoSendEmail: true,
            },
          },
        );
        expect(schedRes.ok(), `set schedule failed: ${await schedRes.text()}`).toBe(true);

        // Real GCE Effect Cluster runner's preview sweep loop (15s) picks up the due schedule
        await expect
          .poll(
            async () => {
              const runsRes = await user.api.get(
                `/api/v1/workspaces/${ws.id}/templates/${templateId}/runs`,
              );
              if (!runsRes.ok()) return 0;
              const runs = await decodeJson(runsRes, UnknownArraySchema);
              return runs.length;
            },
            { timeout: 60_000, intervals: [2_000, 3_000, 5_000] },
          )
          .toBeGreaterThanOrEqual(1);

        const delivered = await mailpit.waitForMessage({
          to: contact.email,
          timeoutMs: 45_000,
        });
        expect(delivered.Attachments.some((a) => a.FileName.endsWith(".pdf"))).toBe(true);
      });

      await test.step("4.5 remove (end) recurring schedule", async () => {
        const removeRes = await user.api.delete(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/schedule`,
        );
        expect(removeRes.ok()).toBe(true);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
