import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  extractBankMailToken,
  postSignedAuthRejectedEmail,
  postSignedFioIncomeEmail,
} from "../helpers/bankMail";
import {
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson } from "../helpers/decode";
import { MailpitClient, type MailpitMessageDetail } from "../helpers/mailpit";
import { normalizeSpaces } from "../helpers/pdf";

const env = loadE2EEnvironment();
const removeOffsetLabel = /^Remove \+\d+$/;
const daysOverduePattern = /(\d+) days overdue/;
const fiveThousandPattern = /5,000\.00/;
const threeThousandPattern = /3,000\.00/;
const partialRowPattern = /Partial deposit/;
const fullRowPattern = /Settled in full/;
// The share link the API issues is the `/s/<token>` bearer URL.
const shareUrlPathPattern = /^\/s\/v1\.[\w-]{8,}$/;
const REMINDER_OFFSETS = [3, 10, 30] as const;
const SettlementSchema = Schema.Struct({ settlement: Schema.String });
const DocumentSettlementVsSchema = Schema.Struct({
  settlement: Schema.String,
  variableSymbol: Schema.optional(Schema.String),
});
const ShareSchema = Schema.Struct({ share: Schema.Struct({ url: Schema.String }) });

interface Lane {
  readonly page: Page;
  readonly mailpit: MailpitClient;
  readonly ws: BootstrappedWorkspace;
  readonly api: APIRequestContext;
  readonly contactEmail: string;
  readonly invoice: { readonly id: string; readonly number: string };
}

const documentUrl = (lane: Lane, tab: string): string =>
  `/w/${lane.ws.slug}/documents/${lane.invoice.id}?tab=${tab}`;

/** The web select is a custom `ui-select`: open its trigger, then pick the item by value. */
const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const saveSettings = async (page: Page) => {
  await page.locator("#main input, #main textarea, #main button").first().focus();
  await page.locator("#main input, #main textarea, #main button").first().blur();
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

const settlementOf = (lane: Lane): Promise<string> =>
  documentSettlementOf(lane.api, lane.ws.id, lane.invoice.id);

const configureEmailTemplates = async (lane: Lane) => {
  const { page, ws } = lane;
  await page.goto(`/w/${ws.slug}/settings/document-defaults`);
  await page.locator("#kb-email-document-en-subject").fill("Your invoice {number} is ready");
  await page.locator("#kb-email-document-en-body").fill("Please file invoice {number}.\n{link}");
  await saveSettings(page);
};

// Every offset the flow uses is plural ("settings.reminders.offset" in the en catalog).
const offsetChip = (page: Page, day: number): Locator =>
  page.getByText(`${day} days after due`, { exact: true });

const addOffset = async (page: Page, day: number) => {
  await page.locator("#kb-reminders-new-offset").fill(String(day));
  await page.getByRole("button", { name: "Add day" }).click();
  await expect(offsetChip(page, day)).toBeVisible();
};

/** W34 + 7.5: enable automatic reminders, replace the day offsets and set the reminder text. */
const configureReminders = async (lane: Lane) => {
  const { page, ws } = lane;
  await page.goto(`/w/${ws.slug}/settings/reminders`, { waitUntil: "domcontentloaded" });
  await page.locator("#kb-reminders-enabled").check();
  await expect(page.locator("#kb-reminders-enabled")).toBeChecked();

  const removeButtons = page.getByRole("button", { name: removeOffsetLabel });
  await expect(page.locator("#kb-reminders-new-offset")).toBeVisible();
  await expect(async () => {
    if ((await removeButtons.count()) > 0) await removeButtons.first().click();
    expect(await removeButtons.count()).toBe(0);
  }).toPass();
  await REMINDER_OFFSETS.reduce(
    (previous, day) => previous.then(() => addOffset(page, day)),
    Promise.resolve(),
  );

  await page.locator("#kb-email-reminder-en-subject").fill("Please pay invoice {number}");
  await page.locator("#kb-email-reminder-en-body").fill("Invoice {number} is overdue.\n{link}");
  await saveSettings(page);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#kb-reminders-enabled")).toBeChecked();
  await Promise.all(REMINDER_OFFSETS.map((day) => expect(offsetChip(page, day)).toBeVisible()));
};

const openSendDialog = async (lane: Lane): Promise<Locator> => {
  await lane.page.goto(documentUrl(lane, "preview"), { waitUntil: "domcontentloaded" });
  await expect(lane.page.locator("#main")).toContainText(lane.invoice.number);
  await lane.page.getByTestId("document-action-send").click();
  const dialog = lane.page.locator("#dlg-send");
  await expect(dialog).toBeVisible();
  return dialog;
};

const submitSendDialog = async (dialog: Locator) => {
  const submit = dialog.getByTestId("document-send-submit");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog).toBeHidden();
};

const expectEmailLinksTo = (message: MailpitMessageDetail, shareUrl: string) => {
  expect(message.Text).toContain(shareUrl);
  expect(message.HTML).toContain(`href="${shareUrl}"`);
};

/** E06 body: reminder text, amount still owed, days overdue and the share link. */
const expectReminderEmail = (
  message: MailpitMessageDetail,
  expected: { readonly invoiceNumber: string; readonly shareUrl: string; readonly amount: RegExp },
) => {
  const text = normalizeSpaces(message.Text);
  expect(message.Subject).toBe(`Please pay invoice ${expected.invoiceNumber}`);
  expect(text).toContain(`Invoice ${expected.invoiceNumber} is overdue.`);
  expect(text).toContain("Amount overdue");
  expect(text).toMatch(expected.amount);
  const daysOverdue = Number(daysOverduePattern.exec(text)?.[1]);
  expect(daysOverdue).toBeGreaterThanOrEqual(5);
  expect(daysOverdue).toBeLessThanOrEqual(6);
  expectEmailLinksTo(message, expected.shareUrl);
};

/** 7.3: send the invoice from the document dialog with reminders armed; E05 then the automatic E06. */
const sendInvoiceAndAwaitAutoReminder = async (lane: Lane): Promise<string> => {
  const dialog = await openSendDialog(lane);
  await expect(dialog.locator("#send-reminders")).toBeChecked();
  await submitSendDialog(dialog);

  const issued = await lane.api.get(
    `/api/v1/workspaces/${lane.ws.id}/documents/${lane.invoice.id}`,
  );
  expect(issued.ok(), await issued.text()).toBe(true);
  const shareUrl = (await decodeJson(issued, ShareSchema)).share.url;

  const invoiceEmail = await lane.mailpit.waitForMessage({
    to: lane.contactEmail,
    subjectIncludes: `Your invoice ${lane.invoice.number} is ready`,
  });
  expect(invoiceEmail.Subject).toBe(`Your invoice ${lane.invoice.number} is ready`);
  expect(invoiceEmail.Text).toContain(`Please file invoice ${lane.invoice.number}.`);
  expectEmailLinksTo(invoiceEmail, shareUrl);

  const autoReminder = await lane.mailpit.waitForMessage({
    to: lane.contactEmail,
    subjectIncludes: `Please pay invoice ${lane.invoice.number}`,
    timeoutMs: 60_000,
  });
  expectReminderEmail(autoReminder, {
    invoiceNumber: lane.invoice.number,
    shareUrl,
    amount: fiveThousandPattern,
  });
  return shareUrl;
};

const recordPaymentViaUi = async (lane: Lane, amount: string, note: string) => {
  const { page } = lane;
  await page.goto(documentUrl(lane, "payments"), { waitUntil: "domcontentloaded" });
  await page.getByTestId("document-payments-record").click();
  const dialog = page.locator("#dlg-payment");
  await expect(dialog).toBeVisible();
  await dialog.locator("#pay-amount").fill(amount);
  await dialog.locator("#pay-note").fill(note);
  await dialog.getByTestId("document-payment-submit").click();
  await expect(dialog).toBeHidden();
};

const paymentsTable = (page: Page): Locator => page.getByRole("table");

/** 7.1 (W09): a partial payment lands in the payments list and recalculates the settlement. */
const recordPartialPayment = async (lane: Lane) => {
  await recordPaymentViaUi(lane, "2000.00", "Partial deposit");
  await expect(lane.page.getByText("Payments (1)", { exact: true })).toBeVisible();
  const row = paymentsTable(lane.page).getByRole("row", { name: partialRowPattern });
  await expect(row).toContainText("2,000.00");
  await expect.poll(() => settlementOf(lane)).toBe("partially_paid");
};

/** 7.4 (W08): a manual reminder from the send dialog reflects the reduced amount still owed. */
const sendManualReminder = async (lane: Lane, shareUrl: string) => {
  const prior = await lane.mailpit.search(`to:${lane.contactEmail}`);
  const dialog = await openSendDialog(lane);
  await selectUiOption(dialog.locator("#send-lang"), "en");
  await selectUiOption(dialog.locator("#send-purpose"), "reminder");
  await expect(dialog.getByLabel("Server preview")).toContainText(
    `Please pay invoice ${lane.invoice.number}`,
  );
  await submitSendDialog(dialog);

  const reminder = await lane.mailpit.waitForMessage({
    to: lane.contactEmail,
    subjectIncludes: `Please pay invoice ${lane.invoice.number}`,
    afterMessageIds: new Set(prior.map((message) => message.ID)),
  });
  expectReminderEmail(reminder, {
    invoiceNumber: lane.invoice.number,
    shareUrl,
    amount: threeThousandPattern,
  });
};

/** 7.2 (W09): removing a payment needs a reason and restores the unpaid settlement. */
const removePayment = async (lane: Lane) => {
  const { page } = lane;
  await page.goto(documentUrl(lane, "payments"), { waitUntil: "domcontentloaded" });
  // A short viewport puts the payment below the fold even with just one row.
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 320 });
  const remove = paymentsTable(page).getByRole("button", { name: "Remove", exact: true });
  await remove.scrollIntoViewIfNeeded();
  await remove.focus();
  await remove.press("Enter");
  const dialog = page.locator("dialog#dlg-remove-pay:modal");
  await expect(dialog.locator("#remove-pay-reason")).toBeFocused();
  await page.mouse.move(8, 50);
  await page.mouse.wheel(0, -600);
  const backdrop = await dialog.evaluate((node) => {
    const style = getComputedStyle(node, "::backdrop");
    return [style.overflowY, style.overscrollBehaviorY];
  });
  expect(backdrop).toEqual(["hidden", "contain"]);
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  await expect(remove).toBeInViewport();
  if (viewport !== null) await page.setViewportSize(viewport);
  await remove.click();
  await expect(dialog).toBeVisible();
  await dialog.locator("#remove-pay-reason").fill("Entered wrong amount");
  await dialog.getByRole("button", { name: "Remove payment" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("No payments recorded for this document.")).toBeVisible();
  await expect(page.getByText("Payments (0)", { exact: true })).toBeVisible();
  await expect.poll(() => settlementOf(lane)).toBe("unpaid");
};

/** 7.1 (W09): the full payment settles the invoice; detail badge, share page and history follow. */
const recordFullPayment = async (lane: Lane, shareUrl: string) => {
  const { page } = lane;
  await recordPaymentViaUi(lane, "5000.00", "Settled in full");
  await expect(paymentsTable(page).getByRole("row", { name: fullRowPattern })).toContainText(
    "5,000.00",
  );
  await expect.poll(() => settlementOf(lane)).toBe("paid");

  await page.goto(documentUrl(lane, "preview"), { waitUntil: "domcontentloaded" });
  await expect(page.locator("#main").getByText("Paid", { exact: true }).first()).toBeVisible();
  await page.goto(shareUrl, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Paid. Thank you!")).toBeVisible();

  await page.goto(documentUrl(lane, "history"), { waitUntil: "domcontentloaded" });
  const entries = page.locator('[data-slot="history-entry"]');
  await expect(entries.filter({ hasText: "Payment recorded" })).toHaveCount(2);
  await expect(entries.filter({ hasText: "Payment removed" })).toHaveCount(1);
  await expect(entries.filter({ hasText: "Document sent" })).not.toHaveCount(0);
};

interface BankFeedLane {
  readonly page: Page;
  readonly ws: BootstrappedWorkspace;
  readonly api: APIRequestContext;
  readonly autoInvoice: { readonly id: string; readonly number: string; readonly vs: string };
  readonly splitInvoiceA: { readonly id: string; readonly number: string };
  readonly splitInvoiceB: { readonly id: string; readonly number: string };
}

const documentSettlementOf = async (
  api: APIRequestContext,
  workspaceId: string,
  documentId: string,
): Promise<string> => {
  const res = await api.get(`/api/v1/workspaces/${workspaceId}/documents/${documentId}`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await decodeJson(res, SettlementSchema)).settlement;
};

const documentVariableSymbolOf = async (
  api: APIRequestContext,
  workspaceId: string,
  documentId: string,
): Promise<string> => {
  const res = await api.get(`/api/v1/workspaces/${workspaceId}/documents/${documentId}`);
  expect(res.ok(), await res.text()).toBe(true);
  const doc = await decodeJson(res, DocumentSettlementVsSchema);
  expect(doc.variableSymbol, "issued document should have a variableSymbol").toBeTruthy();
  return doc.variableSymbol ?? "";
};

const enableBankMailFeedViaUi = async (page: Page, ws: BootstrappedWorkspace): Promise<string> => {
  await page.goto(`/w/${ws.slug}/settings/bank-accounts`, { waitUntil: "domcontentloaded" });
  const setupButton = page.locator('[data-testid^="bank-account-mail-feed-"]').first();
  await expect(setupButton).toBeVisible();
  await setupButton.click();

  const panel = page.getByTestId("bank-mail-feed-panel");
  await expect(panel).toBeVisible();
  const toggle = panel.getByTestId("bank-mail-toggle-enabled");
  await expect(toggle).toBeEnabled();
  await toggle.click();

  const addressEl = panel.getByTestId("bank-mail-address");
  await expect(addressEl).toBeVisible({ timeout: 15_000 });
  const address = (await addressEl.textContent()) ?? "";
  return extractBankMailToken(address, env.bankMailDomain);
};

const verifyAutoMatchedBankMovement = async (
  lane: BankFeedLane,
  token: string,
  idSuffix: string,
) => {
  const { page, ws, api, autoInvoice } = lane;
  const ingest = await postSignedFioIncomeEmail(api, env, {
    token,
    amountCzech: "4 200,00",
    idPokynu: `990001${idSuffix}`,
    counterpartyName: "Fio Auto Payer s.r.o.",
    counterpartyAccount: "9876543211/2010",
    variableSymbol: autoInvoice.vs,
  });
  expect(ingest.outcome).toBe("processed");
  expect(ingest.movementIds).toHaveLength(1);
  expect(ingest.inboundLogId).toBeNull();
  const movementId = ingest.movementIds[0] ?? "";

  await expect.poll(() => documentSettlementOf(api, ws.id, autoInvoice.id)).toBe("paid");

  await page.goto(`/w/${ws.slug}/documents/${autoInvoice.id}?tab=payments`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByText("Payments (1)", { exact: true })).toBeVisible();
  const movementChip = page.locator('[data-testid^="doc-payment-movement-"]').first();
  await expect(movementChip).toBeVisible();
  await movementChip.click();

  await expect(page).toHaveURL(new RegExp(`/w/${ws.slug}/bank-movements/${movementId}$`));
  await expect(page.locator("#main")).toContainText("Fio Auto Payer s.r.o.");
  await expect(page.locator("#main").getByText("Matched", { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-testid^="bm-allocation-"]')).toContainText(autoInvoice.number);

  const rejected = await postSignedAuthRejectedEmail(api, env, {
    token,
    fromAddress: "spoof@evil.test",
    messageTag: idSuffix,
  });
  expect(rejected.outcome).toBe("auth_rejected");
  expect(rejected.movementIds).toHaveLength(0);
  expect(rejected.inboundLogId).not.toBeNull();

  await page.goto(`/w/${ws.slug}/settings/bank-accounts`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid^="bank-account-mail-feed-"]').first().click();
  await expect(page.getByTestId("bank-mail-feed-panel")).toBeVisible();
  const logRow = page.getByTestId(`bank-mail-log-${rejected.inboundLogId ?? ""}`);
  await expect(logRow).toBeVisible({ timeout: 15_000 });
  await expect(logRow).toContainText("spoof@evil.test");
  await expect(logRow).toContainText("SPF/DKIM rejected");
};

const reconcileSplitBankMovementViaUi = async (
  lane: BankFeedLane,
  token: string,
  idSuffix: string,
): Promise<string> => {
  const { page, ws, api, splitInvoiceA, splitInvoiceB } = lane;
  const ingest = await postSignedFioIncomeEmail(api, env, {
    token,
    amountCzech: "4 000,00",
    idPokynu: `990002${idSuffix}`,
    counterpartyName: "Split Payer s.r.o.",
    counterpartyAccount: "1234567890/2010",
    variableSymbol: "999888777",
  });
  expect(ingest.outcome).toBe("processed");
  expect(ingest.movementIds).toHaveLength(1);
  expect(ingest.inboundLogId).toBeNull();
  const movementId = ingest.movementIds[0] ?? "";

  await page.goto(`/w/${ws.slug}/bank-movements`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("bm-filter-status-unmatched").click();
  const rowLink = page.getByRole("link", { name: "Split Payer s.r.o." });
  await expect(rowLink).toBeVisible({ timeout: 15_000 });
  await rowLink.click();

  await expect(page).toHaveURL(new RegExp(`/w/${ws.slug}/bank-movements/${movementId}$`));
  await expect(page.locator("#main").getByText("Unmatched", { exact: true }).first()).toBeVisible();

  const searchInput = page.locator('input[name="bm-target-search"]');
  await searchInput.fill(splitInvoiceA.number);
  await page.getByTestId("bm-search-targets-submit").click();
  await page.getByTestId(`bm-add-search-target-${splitInvoiceA.id}`).click();
  await expect(page.getByTestId(`bm-staged-${splitInvoiceA.id}`)).toBeVisible();

  await searchInput.fill(splitInvoiceB.number);
  await page.getByTestId("bm-search-targets-submit").click();
  await page.getByTestId(`bm-add-search-target-${splitInvoiceB.id}`).click();
  await expect(page.getByTestId(`bm-staged-${splitInvoiceB.id}`)).toBeVisible();

  await page.getByTestId("bm-submit-allocate").click();
  await expect(page.locator("#main").getByText("Matched", { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('[data-testid^="bm-allocation-"]')).toHaveCount(2);
  await expect.poll(() => documentSettlementOf(api, ws.id, splitInvoiceA.id)).toBe("paid");
  await expect.poll(() => documentSettlementOf(api, ws.id, splitInvoiceB.id)).toBe("paid");
  return movementId;
};

const removeSplitPaymentAndToggleRemainder = async (lane: BankFeedLane) => {
  const { page, ws, api, splitInvoiceA, splitInvoiceB } = lane;
  const targetRow = page
    .locator('[data-testid^="bm-allocation-"]')
    .filter({ hasText: splitInvoiceB.number });
  await expect(targetRow).toBeVisible();
  await targetRow.locator('[data-testid^="bm-remove-payment-"]').click();

  const removeDialog = page.locator("#kb-bm-remove-payment-dialog");
  await expect(removeDialog).toBeVisible();
  await removeDialog.locator("#kb-bm-remove-payment-reason").fill("Split to wrong invoice");
  await removeDialog.getByTestId("bm-confirm-remove-payment").click();
  await expect(removeDialog).toBeHidden();

  await expect(
    page.locator("#main").getByText("Partially matched", { exact: true }).first(),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid^="bm-allocation-"]')).toHaveCount(1);
  await expect.poll(() => documentSettlementOf(api, ws.id, splitInvoiceB.id)).toBe("unpaid");
  await expect.poll(() => documentSettlementOf(api, ws.id, splitInvoiceA.id)).toBe("paid");

  await page.getByTestId("bm-action-ignore-remainder").click();
  const ignoreDialog = page.locator("#kb-bm-ignore-dialog");
  await expect(ignoreDialog).toBeVisible();
  await ignoreDialog.locator("#kb-bm-ignore-reason").fill("Bank fee rounding");
  await ignoreDialog.getByTestId("bm-confirm-ignore").click();
  await expect(ignoreDialog).toBeHidden();

  await expect(page.locator("#main").getByText("Matched", { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });
  const reopenBtn = page.getByTestId("bm-action-reopen");
  await expect(reopenBtn).toBeVisible();
  await reopenBtn.click();
  await expect(
    page.locator("#main").getByText("Partially matched", { exact: true }).first(),
  ).toBeVisible({ timeout: 15_000 });
};

test.describe("Group 7: Payments, manual reminders & automatic overdue reminder sweep", () => {
  test("7.1–7.5 record/remove payment, configure reminders, send manual & automatic overdue reminder (E06)", async ({
    browser,
  }, testInfo) => {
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

    try {
      const issueDate = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
      const pastDueDate = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
      const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        issueDate,
        dueDate: pastDueDate,
        unitPrice: "5000.00",
        vatRate: "0",
      });
      const lane: Lane = {
        page: await ctx.newPage(),
        mailpit: new MailpitClient(env),
        ws,
        api: user.api,
        contactEmail: contact.email,
        invoice,
      };

      await test.step("W34 save English delivery templates in settings", () =>
        configureEmailTemplates(lane));
      await test.step("W34 & 7.5 enable automatic reminders, set day offsets 3/10/30 and reminder text", () =>
        configureReminders(lane));
      const shareUrl =
        await test.step("7.3 send invoice from the dialog; E05 then automatic E06 in Mailpit", () =>
          sendInvoiceAndAwaitAutoReminder(lane));
      await test.step("7.1 record a partial payment in the UI and see the settlement recalculated", () =>
        recordPartialPayment(lane));
      expect(new URL(shareUrl, env.baseUrl).pathname).toMatch(shareUrlPathPattern);
      await test.step("7.4 send a manual reminder from the dialog (E06 shows the remaining amount)", () =>
        sendManualReminder(lane, shareUrl));
      await test.step("7.2 remove the payment with a reason", () => removePayment(lane));
      await test.step("7.1 record the full payment; invoice becomes paid", () =>
        recordFullPayment(lane, shareUrl));
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });

  test("7.6 Bank Mail Feed: enable feed, auto-match Fio payment, split allocation, reopen & ignore remainder", async ({
    browser,
  }, testInfo) => {
    expect(
      env.bankMailDomain,
      "KVITBIT_E2E_BANK_MAIL_DOMAIN must be set for Bank Mail Feed E2E",
    ).not.toBe("");
    expect(
      env.bankMailWebhookSecret,
      "KVITBIT_E2E_BANK_MAIL_WEBHOOK_SECRET must be set for Bank Mail Feed E2E",
    ).not.toBe("");

    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Bank Feed Co ${env.runId}`,
      taxRegime: "non_vat_payer",
    });
    const contact = await bootstrapContact(
      user,
      ws.id,
      env,
      "payments-reminders",
      `bank-feed-${testInfo.retry}`,
    );
    const ctx = await openSignedInContext(browser, env, user);

    try {
      const autoDoc = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        unitPrice: "4200.00",
        vatRate: "0",
      });
      const autoVs = await documentVariableSymbolOf(user.api, ws.id, autoDoc.id);
      const splitInvoiceA = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        unitPrice: "1500.00",
        vatRate: "0",
      });
      const splitInvoiceB = await bootstrapIssuedDocument(user, ws.id, contact.id, {
        kind: "invoice",
        unitPrice: "2500.00",
        vatRate: "0",
      });

      const lane: BankFeedLane = {
        page: await ctx.newPage(),
        ws,
        api: user.api,
        autoInvoice: { id: autoDoc.id, number: autoDoc.number, vs: autoVs },
        splitInvoiceA,
        splitInvoiceB,
      };
      const idSuffix = `${Date.now().toString().slice(-6)}${testInfo.retry}`;

      const token = await test.step("Enable Bank Mail Feed in Settings -> Bank Accounts", () =>
        enableBankMailFeedViaUi(lane.page, ws));
      await test.step("Ingest signed Fio payment matching VS; verify auto-match, movement chip and inbound log", () =>
        verifyAutoMatchedBankMovement(lane, token, idSuffix));
      await test.step("Ingest unmatched Fio payment and manually split-allocate across two invoices", () =>
        reconcileSplitBankMovementViaUi(lane, token, idSuffix));
      await test.step("Remove one split payment (reopens movement), ignore remainder and reopen", () =>
        removeSplitPaymentAndToggleRemainder(lane));
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
