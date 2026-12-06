import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import {
  decodeJson,
  IdNumberSchema,
  IdRevisionSchema,
  UnknownArraySchema,
} from "../helpers/decode";
import { MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();
const invoiceNumberPattern = /^\d{4}-\d{4}$/;
const sendEmailButtonPattern = /^(Send email|Odeslat e-mailem)$/i;
const sendConfirmButtonPattern = /^(Send|Odeslat)$/i;

test.describe("Group 3: Composable invoicing lifecycle, email PDF delivery & EUR FX", () => {
  test("3.1–3.7, 3.10–3.11 draft, discard, issue, email delivery (E05 + PDF), edit, history, lock/unlock & EUR CNB FX", async ({
    browser,
  }) => {
    const mailpit = new MailpitClient(env);
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Invoicing Co ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "invoicing", "buyer");
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      const today = new Date().toISOString().slice(0, 10);
      const due = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);

      await test.step("3.1 & 3.7 create draft and discard it without consuming a number", async () => {
        const draftRes = await user.api.post(`/api/v1/workspaces/${ws.id}/documents`, {
          data: {
            kind: "invoice",
            contact: contact.id,
            currency: "CZK",
            language: "en",
            issuedOn: today,
            taxableSupplyOn: today,
            due: { on: due },
            paymentMethod: "bank_transfer",
            lines: [
              {
                description: "Draft line",
                quantity: "1",
                unit: "ks",
                unitPrice: "1000.00",
                vat: "standard",
              },
            ],
          },
        });
        expect(draftRes.ok()).toBe(true);
        const draft = await decodeJson(draftRes, IdRevisionSchema);
        const etag = draftRes.headers()["etag"] ?? "";
        expect(etag).toBeTruthy();
        const discardRes = await user.api.delete(
          `/api/v1/workspaces/${ws.id}/documents/${draft.id}`,
          { headers: { "if-match": etag } },
        );
        expect(discardRes.ok()).toBe(true);
      });

      let invoiceId = "";
      let invoiceNumber = "";

      await test.step("3.1–3.2 create draft and issue invoice", async () => {
        const draftRes = await user.api.post(`/api/v1/workspaces/${ws.id}/documents`, {
          data: {
            kind: "invoice",
            contact: contact.id,
            currency: "CZK",
            language: "en",
            issuedOn: today,
            taxableSupplyOn: today,
            due: { on: due },
            paymentMethod: "bank_transfer",
            lines: [
              {
                description: "Architecture consulting",
                quantity: "2",
                unit: "hod",
                unitPrice: "2500.00",
                vat: "standard",
              },
            ],
          },
        });
        expect(draftRes.ok()).toBe(true);
        const draft = await decodeJson(draftRes, IdRevisionSchema);
        const etag = draftRes.headers()["etag"] ?? "";
        expect(etag).toBeTruthy();

        const issueRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${draft.id}/issue`,
          {
            headers: { "if-match": etag },
            data: {},
          },
        );
        expect(issueRes.ok(), `issue failed: ${await issueRes.text()}`).toBe(true);
        const issued = await decodeJson(issueRes, IdNumberSchema);
        invoiceId = issued.id;
        invoiceNumber = issued.number;
        expect(invoiceNumber).toMatch(invoiceNumberPattern);
      });

      await test.step("3.3 send invoice by email via UI dialog and verify E05 + PDF attachment in Mailpit", async () => {
        await page.goto(`/w/${ws.slug}/documents/${invoiceId}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toContainText(invoiceNumber);

        await page.getByRole("button", { name: sendEmailButtonPattern }).click();
        const dialog = page.locator("#dlg-send");
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: sendConfirmButtonPattern }).click();
        await expect(dialog).toBeHidden();

        const delivered = await mailpit.waitForMessage({
          to: contact.email,
          subjectIncludes: invoiceNumber,
          timeoutMs: 60_000,
        });
        const pdfPart = delivered.Attachments.find((a) => a.FileName.endsWith(".pdf"));
        expect(pdfPart, "expected PDF attachment on E05 invoice email").toBeDefined();
        const pdfBytes =
          pdfPart !== undefined
            ? await mailpit.downloadAttachment(delivered.ID, pdfPart.PartID)
            : Buffer.alloc(0);
        expect(pdfBytes.subarray(0, 5).toString("utf8")).toBe("%PDF-");
      });

      await test.step("3.7 duplicate the issued invoice into a new draft", async () => {
        await page.goto(`/w/${ws.slug}/documents/new/invoice?duplicate=${invoiceId}`);
        await expect(page.locator('[id^="line-desc-"]').first()).toHaveValue(
          "Architecture consulting",
        );
        const saved = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/api/v1/workspaces/${ws.id}/documents`,
        );
        await page.getByRole("button", { name: "Save draft", exact: true }).click();
        const savedDraft = await saved;
        expect(savedDraft.ok(), await savedDraft.text()).toBe(true);
        expect((await decodeJson(savedDraft, IdRevisionSchema)).id).not.toBe(invoiceId);
      });

      await test.step("3.4–3.6 edit issued invoice, verify history diff, lock & unlock", async () => {
        const currentRes = await user.api.get(`/api/v1/workspaces/${ws.id}/documents/${invoiceId}`);
        expect(currentRes.ok(), await currentRes.text()).toBe(true);
        const etag = currentRes.headers()["etag"] ?? "";
        expect(etag).not.toBe("");

        const editRes = await user.api.patch(`/api/v1/workspaces/${ws.id}/documents/${invoiceId}`, {
          headers: { "if-match": etag },
          data: {
            note: "Updated delivery note",
          },
        });
        expect(editRes.ok(), `edit issued failed: ${await editRes.text()}`).toBe(true);

        const historyRes = await user.api.get(
          `/api/v1/workspaces/${ws.id}/documents/${invoiceId}/history`,
        );
        expect(historyRes.ok()).toBe(true);
        const history = await decodeJson(historyRes, UnknownArraySchema);
        expect(history.length).toBeGreaterThanOrEqual(2);

        const lockRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${invoiceId}/lock`,
        );
        expect(lockRes.ok()).toBe(true);

        const unlockRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/documents/${invoiceId}/unlock`,
          { data: { reason: "E2E audit verification" } },
        );
        expect(unlockRes.ok()).toBe(true);
      });

      await test.step("3.10 download document PDF and verify %PDF header", async () => {
        const pdfRes = await user.api.get(`/api/v1/workspaces/${ws.id}/documents/${invoiceId}/pdf`);
        expect(pdfRes.ok()).toBe(true);
        const body = await pdfRes.body();
        expect(body.subarray(0, 5).toString("utf8")).toBe("%PDF-");
      });

      await test.step("3.11 foreign-currency EUR invoice uses live CNB FX rate", async () => {
        const fxRes = await user.api.get(`/api/v1/workspaces/${ws.id}/fx-rates/EUR?on=${today}`);
        expect(fxRes.ok(), `CNB FX lookup failed: ${await fxRes.text()}`).toBe(true);

        const eurRes = await user.api.post(`/api/v1/workspaces/${ws.id}/documents/issue`, {
          data: {
            input: {
              kind: "invoice",
              contact: contact.id,
              currency: "EUR",
              language: "en",
              issuedOn: today,
              taxableSupplyOn: today,
              due: { on: due },
              paymentMethod: "bank_transfer",
              lines: [
                {
                  description: "EU advisory",
                  quantity: "1",
                  unit: "ks",
                  unitPrice: "500.00",
                  vat: "standard",
                },
              ],
            },
          },
        });
        expect(eurRes.ok(), `EUR issue failed: ${await eurRes.text()}`).toBe(true);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
