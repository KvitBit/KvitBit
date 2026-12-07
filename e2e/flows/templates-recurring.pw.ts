import { expect, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdSchema, UnknownPageSchema } from "../helpers/decode";
import { MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();

test.describe("Group 4: Invoice Templates & Recurring Schedules (real Cluster runner)", () => {
  test("4.1–4.5 create template, use template, attach recurring schedule, verify cluster runner issuance + email (E05), pause & resume", async ({
    browser,
  }) => {
    const mailpit = new MailpitClient(env);
    const user = await loadSharedUser(env);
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
      let templateEtag = "";

      const createTemplate = (name: string, contactId: string) =>
        user.api.post(`/api/v1/workspaces/${ws.id}/templates`, {
          data: {
            name,
            kind: "invoice",
            contact: contactId,
            currency: "CZK",
            language: "en",
            due: { inDays: 14 },
            paymentMethod: "bank_transfer",
            lines: [
              {
                description: "Hosting {MM}/{YYYY}",
                quantity: "1",
                unit: "mes",
                unitPrice: "3000.00",
                vat: "standard",
              },
            ],
          },
        });

      await test.step("4.1 create invoice template", async () => {
        const res = await createTemplate("Monthly Hosting Retainer", contact.id);
        expect(res.ok(), `create template failed: ${await res.text()}`).toBe(true);
        const tpl = await decodeJson(res, IdSchema);
        templateId = tpl.id;
        templateEtag = res.headers()["etag"] ?? "";
        expect(templateEtag).not.toBe("");
      });

      await test.step("4.2 create draft document from template and verify Templates UI", async () => {
        const useRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/documents`,
          { data: { as: "draft" } },
        );
        expect(useRes.ok(), `use template failed: ${await useRes.text()}`).toBe(true);

        await page.goto(`/w/${ws.slug}/templates`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toContainText("Monthly Hosting Retainer");
      });

      await test.step("4.3 & 4.4 attach a recurring schedule due today and wait for real Cluster runner issuance + Mailpit E05", async () => {
        const schedRes = await user.api.put(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/schedule`,
          {
            headers: { "if-match": templateEtag },
            data: {
              every: { months: 1 },
              startOn: today,
              issueAs: "invoice",
              autoSend: true,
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
              const runs = await decodeJson(runsRes, UnknownPageSchema);
              return runs.items.length;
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

      const contactsPath = `/api/v1/workspaces/${ws.id}/contacts`;
      const contactInput = {
        name: "Recurring recovery client",
        address: {
          country: "CZ",
          street: "Na Florenci 2116/15",
          city: "Praha 1",
          postalCode: "110 00",
        },
      };
      const scheduleView = Schema.Struct({
        schedule: Schema.NullOr(
          Schema.Struct({ paused: Schema.Boolean, pausedReason: Schema.NullOr(Schema.String) }),
        ),
      });
      const createRecoveryTemplate = async (billingEmails: ReadonlyArray<string>) => {
        const created = await user.api.post(contactsPath, {
          data: { ...contactInput, billingEmails },
        });
        expect(created.ok(), await created.text()).toBe(true);
        const recipient = await decodeJson(created, IdSchema);
        const template = await createTemplate("Recurring recovery", recipient.id);
        expect(template.ok(), await template.text()).toBe(true);
        const recoveryTemplate = await decodeJson(template, IdSchema);
        return {
          recipient,
          contactEtag: created.headers()["etag"] ?? "",
          templatePath: `/api/v1/workspaces/${ws.id}/templates/${recoveryTemplate.id}`,
          templateEtag: template.headers()["etag"] ?? "",
        };
      };
      const autoSendSchedule = (startOn: string) => ({
        every: { months: 1 },
        startOn,
        issueAs: "invoice",
        autoSend: true,
      });

      await test.step("4.3 saving an auto-send schedule needs a Contact billing email", async () => {
        const noEmail = await createRecoveryTemplate([]);
        const blocked = await user.api.put(`${noEmail.templatePath}/schedule`, {
          headers: { "if-match": noEmail.templateEtag },
          data: autoSendSchedule(today),
        });
        expect(blocked.status()).toBe(422);
        expect(await blocked.text()).toContain("schedule.contact_email_required");

        const withEmail = await user.api.put(`${contactsPath}/${noEmail.recipient.id}`, {
          headers: { "if-match": noEmail.contactEtag },
          data: { ...contactInput, billingEmails: [contact.email] },
        });
        expect(withEmail.ok(), await withEmail.text()).toBe(true);
        const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        const saved = await user.api.put(`${noEmail.templatePath}/schedule`, {
          headers: { "if-match": noEmail.templateEtag },
          data: autoSendSchedule(tomorrow),
        });
        expect(saved.ok(), await saved.text()).toBe(true);
      });

      await test.step("4.5 a schedule pauses when its Contact loses the billing email, then resumes", async () => {
        const lost = await createRecoveryTemplate([contact.email]);
        const { recipient, contactEtag, templatePath } = lost;
        const scheduled = await user.api.put(`${templatePath}/schedule`, {
          headers: { "if-match": lost.templateEtag },
          data: autoSendSchedule(today),
        });
        expect(scheduled.ok(), await scheduled.text()).toBe(true);
        // Removed straight after the save, well inside the 15 s preview sweep interval.
        const removed = await user.api.put(`${contactsPath}/${recipient.id}`, {
          headers: { "if-match": contactEtag },
          data: { ...contactInput, billingEmails: [] },
        });
        expect(removed.ok(), await removed.text()).toBe(true);

        await expect
          .poll(
            async () => {
              const current = await user.api.get(templatePath);
              expect(current.ok(), await current.text()).toBe(true);
              return (await decodeJson(current, scheduleView)).schedule?.pausedReason;
            },
            { timeout: 60_000 },
          )
          .toBe("schedule.contact_email_required");

        const restored = await user.api.get(`${contactsPath}/${recipient.id}`);
        expect(restored.ok(), await restored.text()).toBe(true);
        const fixed = await user.api.put(`${contactsPath}/${recipient.id}`, {
          headers: { "if-match": restored.headers()["etag"] ?? "" },
          data: { ...contactInput, billingEmails: [contact.email] },
        });
        expect(fixed.ok(), await fixed.text()).toBe(true);

        const resumed = await user.api.post(`${templatePath}/resume`);
        expect(resumed.ok(), await resumed.text()).toBe(true);
        expect((await decodeJson(resumed, scheduleView)).schedule?.paused).toBe(false);
      });

      await test.step("4.5 remove (end) recurring schedule", async () => {
        const current = await user.api.get(`/api/v1/workspaces/${ws.id}/templates/${templateId}`);
        expect(current.ok(), await current.text()).toBe(true);
        const etag = current.headers()["etag"] ?? "";
        expect(etag).not.toBe("");
        const removeRes = await user.api.delete(
          `/api/v1/workspaces/${ws.id}/templates/${templateId}/schedule`,
          { headers: { "if-match": etag } },
        );
        expect(removeRes.ok()).toBe(true);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
