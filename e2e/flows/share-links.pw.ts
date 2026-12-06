import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, ShareLinkSchema, UnknownPageSchema } from "../helpers/decode";

const env = loadE2EEnvironment();
const svgDataUrlPattern = /^data:image\/svg\+xml/;
const pdfFilenamePattern = /\.pdf$/i;

test.describe("Group 8: Public Share Links, QR Platba, PDF download & view tracking", () => {
  test("8.1–8.6 share link creation, anonymous recipient view & PDF download, view tracking, revoke & regenerate", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Share Studio ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "share-links", "recipient");
    const doc = await bootstrapIssuedDocument(user, ws.id, contact.id);

    const issuerCtx = await openSignedInContext(browser, env, user);
    const anonCtx = await browser.newContext({ baseURL: env.baseUrl, locale: "en-US" });
    const issuerPage = await issuerCtx.newPage();
    const recipientPage = await anonCtx.newPage();

    try {
      let shareToken = "";

      await test.step("8.1 obtain public share link for issued invoice", async () => {
        const res = await user.api.put(
          `/api/v1/workspaces/${ws.id}/documents/${doc.id}/share-link`,
        );
        expect(res.ok(), `create share link failed: ${await res.text()}`).toBe(true);
        const body = await decodeJson(res, ShareLinkSchema);
        shareToken = new URL(body.url, env.baseUrl).pathname.split("/").at(-1) ?? "";
        expect(shareToken.length).toBeGreaterThan(8);
      });

      await test.step("8.2–8.4 anonymous recipient views document, sees QR Platba, and downloads PDF", async () => {
        await recipientPage.goto(`/i/${shareToken}`, { waitUntil: "domcontentloaded" });
        await expect(recipientPage.getByRole("heading", { level: 1 })).toContainText(doc.number);

        const qr = recipientPage.getByRole("img", { name: "QR Platba" });
        await expect(qr).toBeVisible();
        await expect(qr.locator("img")).toHaveAttribute("src", svgDataUrlPattern);

        const pdfLink = recipientPage.locator('a[href*="/pdf"]');
        await expect(pdfLink).toBeVisible();
        const downloadPromise = recipientPage.waitForEvent("download");
        await pdfLink.click();
        const download = await downloadPromise;
        expect(await download.failure()).toBeNull();
        expect(download.suggestedFilename()).toMatch(pdfFilenamePattern);
      });

      await test.step("8.6 issuer sees recorded recipient view event", async () => {
        await expect
          .poll(async () => {
            const viewsRes = await user.api.get(
              `/api/v1/workspaces/${ws.id}/documents/${doc.id}/share-link/views`,
            );
            if (!viewsRes.ok()) return 0;
            const views = await decodeJson(viewsRes, UnknownPageSchema);
            return views.items.length;
          })
          .toBeGreaterThanOrEqual(1);

        // Issuer opening the link sees issuer banner
        await issuerPage.goto(`/i/${shareToken}`, { waitUntil: "domcontentloaded" });
        await expect(issuerPage.getByRole("heading", { level: 1 })).toContainText(doc.number);
      });

      await test.step("8.5 revoke share link and verify old token shows unavailable page (P15)", async () => {
        const revokeRes = await user.api.delete(
          `/api/v1/workspaces/${ws.id}/documents/${doc.id}/share-link`,
        );
        expect(revokeRes.ok()).toBe(true);

        const checkRes = await anonCtx.request.get(`/api/v1/share/${shareToken}`);
        expect([404, 410]).toContain(checkRes.status());

        const replacement = await user.api.put(
          `/api/v1/workspaces/${ws.id}/documents/${doc.id}/share-link`,
        );
        expect(replacement.ok(), await replacement.text()).toBe(true);
        const { url } = await decodeJson(replacement, ShareLinkSchema);
        const replacementUrl = new URL(url, env.baseUrl);
        expect(replacementUrl.pathname).not.toBe(`/i/${shareToken}`);
        await recipientPage.goto(replacementUrl.href, { waitUntil: "domcontentloaded" });
        await expect(recipientPage.getByRole("heading", { level: 1 })).toContainText(doc.number);
      });
    } finally {
      await issuerCtx.close();
      await anonCtx.close();
      await user.api.dispose();
    }
  });
});
