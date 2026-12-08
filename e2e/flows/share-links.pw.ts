import * as Fs from "node:fs/promises";
import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";
import { decodeQrSvg, parseSpayd } from "../helpers/qr";

const env = loadE2EEnvironment();
const svgDataUrlPattern = /^data:image\/svg\+xml/;
const pdfFilenamePattern = /\.pdf$/i;
const nonDigitPattern = /\D/g;
// The API hands out the bearer link as `/s/<token>`; the web page serves the same token at `/i/<token>`.
const shareUrlPathPattern = /^\/s\/v1\.[\w-]{8,}$/;
const dueDatePattern = /^\d{8}$/;
const grossPattern = /12[,\s]?100[.,]00/;
const viewedRowPattern = /^Viewed · /;
const downloadedRowPattern = /^Downloaded · /;
const GONE_TITLE = "This link is no longer available";
const SELLER_IBAN = "CZ6508000000192000145399";
const SELLER_BIC = "GIBACZPX";
const SELLER_IBAN_GROUPED = "CZ65 0800 0000 1920 0014 5399";

interface Lane {
  readonly ws: BootstrappedWorkspace;
  readonly doc: { readonly id: string; readonly number: string };
  readonly issuerPage: Page;
  readonly recipientPage: Page;
}

const sharePanelUrl = (lane: Lane, tab: "share" | "history"): string =>
  `/w/${lane.ws.slug}/documents/${lane.doc.id}?tab=${tab}`;

const tokenOf = (url: string): string => new URL(url, env.baseUrl).pathname.split("/").at(-1) ?? "";

/** The anonymous web page route (`/i/<token>`) for a share URL, relative to the configured base URL. */
const webSharePath = (url: string): string => `/i/${tokenOf(url)}`;

const shareUrlField = (page: Page): Locator =>
  page.locator('[data-slot="share-url"] [data-feedback-private]');

const openShareTab = async (lane: Lane) => {
  await lane.issuerPage.goto(sharePanelUrl(lane, "share"), { waitUntil: "domcontentloaded" });
  await expect(lane.issuerPage.getByText("Public share link")).toBeVisible();
};

const readShareUrl = async (lane: Lane): Promise<string> => {
  const field = shareUrlField(lane.issuerPage);
  await expect(field).toBeVisible();
  const url = ((await field.textContent()) ?? "").trim();
  expect(new URL(url, env.baseUrl).pathname).toMatch(shareUrlPathPattern);
  return url;
};

/** 8.1 (UI): create the public link from the Share link tab. */
const createShareLinkViaUi = async (lane: Lane): Promise<string> => {
  await openShareTab(lane);
  await expect(lane.issuerPage.getByText("No active share link yet.")).toBeVisible();
  await lane.issuerPage.getByRole("button", { name: "Create share link" }).click();
  const url = await readShareUrl(lane);
  await expect(lane.issuerPage.getByText("Views: 0")).toBeVisible();
  await expect(lane.issuerPage.getByText("No views or downloads yet.")).toBeVisible();
  return url;
};

/** 8.1 (UI): "Copy link" puts the exact public URL on the clipboard. */
const copyShareLink = async (lane: Lane, shareUrl: string) => {
  await lane.issuerPage.getByRole("button", { name: "Copy link" }).click();
  await expect(lane.issuerPage.getByText("Copied to clipboard")).toBeVisible();
  await expect
    .poll(() => lane.issuerPage.evaluate(() => navigator.clipboard.readText()))
    .toBe(shareUrl);
};

/** Opening the link as its issuer shows the preview banner, and the view is not counted. */
const viewAsIssuer = async (lane: Lane, shareUrl: string) => {
  await lane.issuerPage.goto(new URL(shareUrl, env.baseUrl).pathname, {
    waitUntil: "domcontentloaded",
  });
  await expect(lane.issuerPage.getByRole("heading", { level: 1 })).toContainText(lane.doc.number);
  await expect(
    lane.issuerPage.getByText("You are viewing your own document. Views are not counted."),
  ).toBeVisible();
};

/** 8.2–8.3: the public page shows the document, bank details and a decodable QR Platba. */
const viewAsRecipient = async (lane: Lane, shareUrl: string) => {
  const page = lane.recipientPage;
  await page.goto(webSharePath(shareUrl), { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText(lane.doc.number);
  await expect(page.getByText("You are viewing your own document")).toBeHidden();
  const bankDetails = page.getByLabel("Payment details");
  await expect(bankDetails).toContainText(SELLER_IBAN_GROUPED);
  await expect(bankDetails).toContainText(SELLER_BIC);
  await expect(bankDetails).toContainText("12,100.00");

  const qr = page.getByRole("img", { name: "QR Platba" });
  await expect(qr).toBeVisible();
  const src = await qr.locator("img").getAttribute("src");
  expect(src).toMatch(svgDataUrlPattern);
  const payload = decodeQrSvg(src ?? "");
  expect(payload, "QR Platba SVG must decode").not.toBeNull();
  const { version, fields } = parseSpayd(payload ?? "");
  expect(version).toBe("1.0");
  expect(fields["ACC"]).toBe(`${SELLER_IBAN}+${SELLER_BIC}`);
  expect(fields["AM"]).toBe("12100.00");
  expect(fields["CC"]).toBe("CZK");
  expect(fields["X-VS"]).toBe(lane.doc.number.replace(nonDigitPattern, ""));
  expect(fields["DT"]).toMatch(dueDatePattern);
};

/** 8.4: the PDF link downloads the document; its text carries the number, line and gross total. */
const downloadSharedPdf = async (lane: Lane) => {
  const page = lane.recipientPage;
  const pdfLink = page.locator('a[href*="/pdf"]');
  await expect(pdfLink).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await pdfLink.click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toMatch(pdfFilenamePattern);

  const path = await download.path();
  const { text } = extractPdfText(await Fs.readFile(path));
  const normalized = normalizeSpaces(text);
  expect(normalized).toContain(lane.doc.number);
  expect(normalized).toContain("Consulting services");
  expect(normalized).toMatch(grossPattern);
};

/** 8.6: the issuer's Share link tab lists the recipient's view and download; History lists creation. */
const expectTrackedActivity = async (lane: Lane) => {
  const page = lane.issuerPage;
  // The tab shell is server-rendered; its activity arrives with the client's document reads about a
  // second later, so each reload waits long enough for that load before reading the rows.
  await expect(async () => {
    await openShareTab(lane);
    await expect(page.getByText(viewedRowPattern).first()).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText(downloadedRowPattern).first()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText("No views or downloads yet.")).toBeHidden();

  await page.goto(sharePanelUrl(lane, "history"), { waitUntil: "domcontentloaded" });
  await expect(
    page.locator('[data-slot="history-entry"]').filter({ hasText: "Share link created" }),
  ).toHaveCount(1);
};

const expectGone = async (lane: Lane, path: string) => {
  await lane.recipientPage.goto(path, { waitUntil: "domcontentloaded" });
  await expect(lane.recipientPage.getByRole("heading", { level: 1 })).toHaveText(GONE_TITLE);
};

/** 8.5: revoking from the UI retires the old token for recipients and the public API (P15). */
const revokeViaUi = async (lane: Lane, shareUrl: string) => {
  await openShareTab(lane);
  await lane.issuerPage.getByRole("button", { name: "Revoke link" }).click();
  await expect(lane.issuerPage.getByText("No active share link yet.")).toBeVisible();

  await expectGone(lane, webSharePath(shareUrl));
  await expectGone(lane, new URL(shareUrl, env.baseUrl).pathname);
  const apiCheck = await lane.recipientPage.request.get(`/api/v1/share/${tokenOf(shareUrl)}`);
  expect([404, 410]).toContain(apiCheck.status());

  await lane.issuerPage.goto(sharePanelUrl(lane, "history"), { waitUntil: "domcontentloaded" });
  await expect(
    lane.issuerPage
      .locator('[data-slot="history-entry"]')
      .filter({ hasText: "Share link revoked" }),
  ).toHaveCount(1);
};

/** 8.5: creating again issues a fresh token; the revoked one stays dead. */
const regenerateViaUi = async (lane: Lane, revokedUrl: string) => {
  await openShareTab(lane);
  await lane.issuerPage.getByRole("button", { name: "Create share link" }).click();
  const replacement = await readShareUrl(lane);
  expect(tokenOf(replacement)).not.toBe(tokenOf(revokedUrl));

  await lane.recipientPage.goto(webSharePath(replacement), { waitUntil: "domcontentloaded" });
  await expect(lane.recipientPage.getByRole("heading", { level: 1 })).toContainText(
    lane.doc.number,
  );
  await expect(lane.recipientPage.getByRole("img", { name: "QR Platba" })).toBeVisible();

  await expectGone(lane, webSharePath(revokedUrl));
};

const grantClipboard = (ctx: BrowserContext) =>
  ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(env.baseUrl).origin,
  });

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

    try {
      await grantClipboard(issuerCtx);
      const lane: Lane = {
        ws,
        doc,
        issuerPage: await issuerCtx.newPage(),
        recipientPage: await anonCtx.newPage(),
      };

      const shareUrl = await test.step("8.1 issuer creates the public share link in the UI", () =>
        createShareLinkViaUi(lane));
      expect(tokenOf(shareUrl).length).toBeGreaterThan(8);
      await test.step("8.1 issuer copies the link to the clipboard", () =>
        copyShareLink(lane, shareUrl));
      await test.step("8.6 issuer previewing their own link is not counted as a view", () =>
        viewAsIssuer(lane, shareUrl));
      await test.step("8.2–8.3 anonymous recipient sees the document and a decodable QR Platba (SPAYD)", () =>
        viewAsRecipient(lane, shareUrl));
      await test.step("8.4 recipient downloads the PDF and its text matches the invoice", () =>
        downloadSharedPdf(lane));
      await test.step("8.6 view and download are tracked for the issuer", () =>
        expectTrackedActivity(lane));
      await test.step("8.5 issuer revokes the link; the old token shows the unavailable page (P15)", () =>
        revokeViaUi(lane, shareUrl));
      await test.step("8.5 issuer regenerates a new link and the recipient can open it", () =>
        regenerateViaUi(lane, shareUrl));
    } finally {
      await issuerCtx.close();
      await anonCtx.close();
      await user.api.dispose();
    }
  });
});
