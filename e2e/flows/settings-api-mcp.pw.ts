import {
  type APIRequestContext,
  type APIResponse,
  type Browser,
  expect,
  type Locator,
  type Page,
  request as playwrightRequest,
  type Response,
  test,
} from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedContact,
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson } from "../helpers/decode";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";

const env = loadE2EEnvironment();
const origin = new URL(env.baseUrl).origin;
const webMcpDraftToolPattern = /kvitbit_create_invoice_draft/;
const paymentTaxDocumentToastPattern = /Payment recorded and payment tax document (\S+) issued\./;
const fieldsNeedAttention = "Some fields need your attention.";
const changesSaved = "Changes saved";
// A well-formed IBAN whose mod-97 checksum fails (the valid one ends in 3000).
const invalidIban = "DE89370400440532013001";
const validIban = "DE89370400440532013000";
const spareIban = "GB82WEST12345698765432";
// Two distinct 1x1 RGBA PNGs (the server checks the PNG signature; Chromium embeds each image
// once, so identical bytes for logo and stamp would collapse into one PDF image object).
const brandingImages = {
  logo: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4ISf3HwAEugIEPlcfxwAAAABJRU5ErkJggg==",
    "base64",
  ),
  stamp: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQkzvxHwADZgIEs8pYSgAAAABJRU5ErkJggg==",
    "base64",
  ),
} as const;
const callbackOrigin = "https://oauth-client.example.test";
const redirectUri = `${callbackOrigin}/callback`;
const mcpProtocolVersion = "2025-11-25";
// HTTP operations kept off MCP because they need a (fresh) session credential, named the way MCP
// would name them (packages/api-contract/src/mcpDiscovery.ts `httpMcpToolName`).
const neverExposedTools = [
  "api_keys_create_api_key",
  "connected_apps_revoke_connected_app",
  "workspace_close",
] as const;
const apiKeySecretPattern = /^kvb_/;
const pdfImagePattern = /\/Subtype\s*\/Image\b/g;
// Party headings per PDF template (the layout prints them upper-case).
const classicHeadingPattern = /\bSUPPLIER\b.*\bCUSTOMER\b/i;
const modernHeadingPattern = /\bBILLED TO\b/i;
// MCP tool errors follow the user's locale; the shared e2e user may be Czech.
const contactsScopeRefusalPattern =
  /does not have access to save contacts|nemá oprávnění ukládat kontakty/;

const ClientSchema = Schema.Struct({ client_id: Schema.String });
const TokenSchema = Schema.Struct({ access_token: Schema.String });
const ToolsListSchema = Schema.Struct({
  result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
});
const ToolResultSchema = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Boolean,
    content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    structuredContent: Schema.optional(Schema.Unknown),
  }),
});
const RpcErrorSchema = Schema.Struct({
  error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
});
const ConfirmationSchema = Schema.Struct({
  _tag: Schema.Literal("ConfirmationRequired"),
  confirmationToken: Schema.String,
  summary: Schema.Struct({ document: Schema.Struct({ total: Schema.String }) }),
});
const ConfirmedIssueSchema = Schema.Struct({
  _tag: Schema.Literal("Confirmed"),
  result: Schema.Struct({
    document: Schema.Struct({ id: Schema.String, number: Schema.String, status: Schema.String }),
  }),
});

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly contact: BootstrappedContact;
  readonly page: Page;
}

/** Every test owns a workspace, a contact and a browser context so the journeys run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  taxRegime: "vat_payer" | "non_vat_payer",
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Settings ${lane} s.r.o. ${env.runId}`,
    taxRegime,
  });
  const contact = await bootstrapContact(user, ws.id, env, `settings-${lane}`, "client");
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  try {
    await run({ user, ws, contact, page });
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

/** Runs page actions one after another; they share one page, so they must not interleave. */
const inSequence = <A>(items: ReadonlyArray<A>, act: (item: A) => Promise<unknown>) =>
  items.reduce<Promise<void>>(async (previous, item) => {
    await previous;
    await act(item);
  }, Promise.resolve());

/** The web select is a custom `ui-select`: open its trigger, then pick the item by value. */
const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const trimmedText = async (locator: Locator): Promise<string> =>
  ((await locator.textContent()) ?? "").trim();

const expectToast = async (page: Page, text: string | RegExp): Promise<string> => {
  const toast = page.locator('[data-slot="toast"]').filter({ hasText: text }).first();
  await expect(toast).toBeVisible();
  return trimmedText(toast);
};

const openSettings = async (page: Page, ws: BootstrappedWorkspace, section: string) => {
  await page.goto(`/w/${ws.slug}/settings/${section}`, { waitUntil: "domcontentloaded" });
  await expect(
    page.locator(`ui-tabs-list[aria-label="Settings"] a[href$="/settings/${section}"]`),
  ).toHaveAttribute("aria-current", "page");
};

/** Clicks `button` and returns the API response it causes, matched by method and path. */
const clickForResponse = async (
  page: Page,
  button: Locator,
  method: string,
  path: string,
): Promise<Response> => {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.request().method() === method && new URL(res.url()).pathname === path,
    ),
    button.click(),
  ]);
  return response;
};

/** Prague calendar day `offset` days from today; the core picks the regime in force by Prague date. */
const pragueDate = (offset: number): string => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague" }).format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

/** Mirrors @kvitbit/ui-port formatDate({ locale: "en" }) without importing workspace TS into Node Playwright. */
const enDateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const formatEnDate = (isoDate: string): string =>
  enDateFormat.format(new Date(`${isoDate}T00:00:00Z`));

const documentPdf = async (page: Page, ws: BootstrappedWorkspace, documentId: string) => {
  const res = await page.request.get(`/api/v1/workspaces/${ws.id}/documents/${documentId}/pdf`);
  expect(res.ok(), `PDF ${documentId} failed (${res.status()})`).toBe(true);
  const bytes = await res.body();
  const { text } = extractPdfText(bytes);
  expect(text.length).toBeGreaterThan(0);
  return {
    text: normalizeSpaces(text),
    images: bytes.toString("latin1").match(pdfImagePattern)?.length ?? 0,
  };
};

// ---------------------------------------------------------------------------------------------
// W30 + 10.2: Issuing Entity and Tax Regime

const entityEdits = {
  name: `Kvitbit Studio ${env.runId}`,
  dic: "CZ27082440",
  street: "Vinohradská 2828/151",
  city: "Praha 3",
  postal: "130 00",
  email: "billing@example.test",
  phone: "+420 222 333 444",
  web: "https://studio.example.test",
} as const;

const editIssuingEntity = async ({ page, ws }: Session) => {
  await openSettings(page, ws, "issuing-entity");
  await expect(page.locator("#kb-entity-name")).toHaveValue(ws.name);
  const saved = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === `/api/v1/workspaces/${ws.id}/issuing-entity` &&
      res.request().method() === "PATCH",
  );
  await inSequence(Object.entries(entityEdits), ([field, value]) =>
    page.locator(`#kb-entity-${field}`).fill(value),
  );
  await page.locator("#kb-entity-web").blur();
  const response = await saved;
  expect(response.ok(), `HTTP ${response.status()}`).toBe(true);
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });

  await page.reload({ waitUntil: "domcontentloaded" });
  await Promise.all(
    Object.entries(entityEdits).map(([field, value]) =>
      expect(page.locator(`#kb-entity-${field}`)).toHaveValue(value),
    ),
  );
};

/** Opens a new invoice editor and returns the VAT treatments its first line offers. */
const editorVatTreatments = async ({ page, ws }: Session): Promise<string[]> => {
  await page.goto(`/w/${ws.slug}/documents/new/invoice`, { waitUntil: "domcontentloaded" });
  const vat = page.locator('[id^="line-vat-"]').first();
  await vat.locator("ui-select-trigger button").click();
  const items = vat.locator("ui-select-item");
  await expect(items.first()).toBeVisible();
  const values = await items.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("value") ?? ""),
  );
  await page.keyboard.press("Escape");
  return values;
};

/** Returns the text of an invoice issued before the switch, for the regime note assertion. */
const expectNonVatBaseline = async (session: Session): Promise<string> => {
  const { page, ws, user, contact } = session;
  const treatments = await editorVatTreatments(session);
  expect(treatments).not.toContain("standard");
  await expect(page.getByText("Non-VAT payer — no VAT is charged on this document.")).toBeVisible();

  // Prerequisite only: the issued PDF shows the W30 edits and the non-VAT regime note.
  const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id, { vatRate: "0" });
  const { text } = await documentPdf(page, ws, invoice.id);
  expect(text).toContain(entityEdits.name);
  expect(text).toContain(entityEdits.street);
  return text;
};

/** Switches to VAT payer from `effectiveFrom` through the autosaving Tax regime card. */
const switchToVatPayer = async ({ page, ws }: Session, effectiveFrom: string) => {
  await openSettings(page, ws, "tax-regime");
  const isEntityPatch = (res: { url: () => string; request: () => { method: () => string } }) =>
    new URL(res.url()).pathname === `/api/v1/workspaces/${ws.id}/issuing-entity` &&
    res.request().method() === "PATCH";
  const effectiveInput = page.locator("#kb-tax-effective");
  await expect(effectiveInput).toBeVisible();
  await effectiveInput.fill(effectiveFrom);
  const savedPromise = page.waitForResponse(isEntityPatch);
  await selectUiOption(page.locator("#kb-tax-regime-select"), "vat_payer");
  const saved = await savedPromise;
  expect(saved.ok(), `HTTP ${saved.status()}`).toBe(true);
  await expect(page.locator("#kb-tax-confirm-dialog")).toHaveCount(0);

  // A creation-day switch shares its date with the baseline row, so match the row by regime.
  const history = page.getByRole("table", { name: "Tax regime history" });
  const vatPayerRow = history
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "VAT payer", exact: true }) });
  await expect(vatPayerRow).toHaveCount(1);
  await expect(vatPayerRow).toContainText(formatEnDate(effectiveFrom));
  await expect(history.getByRole("cell", { name: "Not a VAT payer", exact: true })).toHaveCount(1);
};

/** Checks a switch effective today: new documents follow the VAT payer regime at once. */
const expectVatPayerImpact = async (session: Session, effectiveFrom: string) => {
  const { page, ws, user, contact } = session;
  expect(await editorVatTreatments(session)).toContain("standard");
  await expect(page.getByText("Non-VAT payer — no VAT is charged on this document.")).toBeHidden();

  // Becoming a VAT payer adds the default Payment Tax Document series.
  await openSettings(page, ws, "numbering");
  await expect(
    page
      .getByRole("table", { name: "Numbering series" })
      .getByRole("row")
      .filter({ hasText: "Payment tax document" }),
  ).toHaveCount(1);

  // Prerequisite only: a 21 % proforma dated on the effective date, which the core would reject
  // under the non-VAT regime.
  const proforma = await bootstrapIssuedDocument(user, ws.id, contact.id, {
    kind: "proforma",
    vatRate: "21",
    issueDate: effectiveFrom,
  });
  await page.goto(`/w/${ws.slug}/documents/${proforma.id}`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("document-action-payment").click();
  const dialog = page.locator("#dlg-payment");
  await expect(dialog).toBeVisible();
  await page.locator("#pay-amount").fill(proforma.total);
  await page.locator("#pay-date").fill(effectiveFrom);
  await selectUiOption(page.locator("#pay-method"), "bank_transfer");
  await page.getByTestId("document-payment-submit").click();
  await expect(dialog).toBeHidden();
  const toast = await expectToast(page, paymentTaxDocumentToastPattern);
  expect(paymentTaxDocumentToastPattern.exec(toast)?.[1] ?? "").not.toBe("");
};

// ---------------------------------------------------------------------------------------------
// W31: Bank accounts

const bankRow = (page: Page, name: string): Locator =>
  page.getByRole("table", { name: "Bank accounts" }).getByRole("row").filter({ hasText: name });

const rejectInvalidIban = async ({ page, ws }: Session, name: string) => {
  await page.locator("#kb-bank-name").fill(name);
  await page.locator("#kb-bank-iban").fill(invalidIban);
  const rejected = await clickForResponse(
    page,
    page.getByRole("button", { name: "Add bank account" }),
    "POST",
    `/api/v1/workspaces/${ws.id}/bank-accounts`,
  );
  expect(rejected.status()).toBe(422);
  expect(await rejected.text()).toContain("iban");
  await expect(page.getByText(fieldsNeedAttention)).toBeVisible();
  await expect(bankRow(page, name)).toHaveCount(0);
};

const addEurAccount = async (
  { page, ws }: Session,
  account: { readonly name: string; readonly iban: string; readonly makeDefault: boolean },
) => {
  await page.locator("#kb-bank-name").fill(account.name);
  await page.locator("#kb-bank-iban").fill(account.iban);
  await selectUiOption(page.locator("#kb-bank-currency"), "EUR");
  await page.getByRole("checkbox", { name: "Default for EUR" }).setChecked(account.makeDefault);
  const created = await clickForResponse(
    page,
    page.getByRole("button", { name: "Add bank account" }),
    "POST",
    `/api/v1/workspaces/${ws.id}/bank-accounts`,
  );
  expect(created.ok(), `HTTP ${created.status()}`).toBe(true);
  await expectToast(page, changesSaved);
  await expect(bankRow(page, account.name)).toContainText("EUR");
};

const renameAccount = async ({ page, ws }: Session, from: string, to: string) => {
  await bankRow(page, from).locator('[data-testid^="bank-account-edit-"]').click();
  await expect(page.locator("#kb-bank-iban")).toHaveValue(validIban);
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  const nameInput = page.locator("#kb-bank-name");
  await nameInput.fill(to);
  const savedPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname.startsWith(`/api/v1/workspaces/${ws.id}/bank-accounts/`) &&
      res.request().method() === "PUT",
  );
  await nameInput.blur();
  const saved = await savedPromise;
  expect(saved.ok(), `HTTP ${saved.status()}`).toBe(true);
  await expect(bankRow(page, to)).toContainText("Default for EUR");
  await expect(bankRow(page, from)).toHaveCount(0);
};

/** Removing a currency default asks for a replacement that takes over the default. */
const removeWithReplacement = async ({ page }: Session, name: string, replacement: string) => {
  await bankRow(page, name).locator('[data-testid^="bank-account-remove-"]').click();
  const dialog = page.locator("#kb-remove-bank-dialog");
  await expect(dialog).toContainText(`Remove bank account ${name}?`);
  const select = page.locator("#kb-bank-replacement");
  await select.locator("ui-select-trigger button").click();
  await select.locator("ui-select-item").filter({ hasText: replacement }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog).toBeHidden();
  await expectToast(page, "Deleted");
  await expect(bankRow(page, name)).toHaveCount(0);
  await expect(bankRow(page, replacement)).toContainText("Default for EUR");
};

// ---------------------------------------------------------------------------------------------
// W33 + W32: Numbering Series and Branding

const seriesPattern = "E2E-YYYY-NNNNN";
const seriesNumberPattern = /^E2E-\d{4}-0000[12]$/;
const seriesPreviewPattern = /Next numbers: E2E-\d{4}-00001, E2E-\d{4}-00002/;

const editInvoiceSeries = async ({ page, ws }: Session) => {
  await openSettings(page, ws, "numbering");
  const row = page
    .getByRole("table", { name: "Numbering series" })
    .getByRole("row")
    .filter({ hasText: "YYYY-NNNN" })
    .filter({ hasText: "Invoice" })
    .filter({ hasNotText: "Proforma" })
    .first();
  await row.locator('[data-testid^="numbering-series-edit-"]').click();
  const pattern = page.locator("#kb-series-pattern");
  await expect(pattern).toHaveValue("YYYY-NNNN");

  // A pattern without a counter is blocked before it reaches the server.
  await pattern.fill("E2E-YYYY");
  await expect(page.getByText("Next numbers:")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  const savedPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname.startsWith(`/api/v1/workspaces/${ws.id}/numbering-series/`) &&
      res.request().method() === "PUT",
  );
  await pattern.fill(seriesPattern);
  // The preview renders a fixed sample year, so only the shape is asserted.
  await expect(page.getByText(seriesPreviewPattern)).toBeVisible();
  await pattern.blur();
  const saved = await savedPromise;
  expect(saved.ok(), `HTTP ${saved.status()}`).toBe(true);
  await expect(
    page.getByRole("table", { name: "Numbering series" }).getByRole("row").filter({
      hasText: seriesPattern,
    }),
  ).toHaveCount(1);
};

const pickTemplateAndFooter = async ({ page, ws }: Session, footer: string) => {
  await openSettings(page, ws, "branding");
  const isBrandingPatch = (res: { url: () => string; request: () => { method: () => string } }) =>
    new URL(res.url()).pathname === `/api/v1/workspaces/${ws.id}/branding` &&
    res.request().method() === "PATCH";
  const modern = page.locator('[data-template-option="modern_minimal"]');
  await expect(modern).toBeVisible();
  const templateSaved = page.waitForResponse(isBrandingPatch);
  await modern.click();
  await expect(modern).toHaveAttribute("aria-pressed", "true");
  const templateRes = await templateSaved;
  expect(templateRes.ok(), `HTTP ${templateRes.status()}`).toBe(true);
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
  const footerSaved = page.waitForResponse(isBrandingPatch);
  await page.locator("#kb-branding-footer").fill(footer);
  await page.locator("#kb-branding-footer").blur();
  const footerRes = await footerSaved;
  expect(footerRes.ok(), `HTTP ${footerRes.status()}`).toBe(true);
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

const uploadImage = async ({ page, ws }: Session, kind: "logo" | "stamp", toast: string) => {
  const uploaded = page.waitForResponse(
    (res) =>
      res.request().method() === "PUT" &&
      new URL(res.url()).pathname === `/api/v1/workspaces/${ws.id}/branding/${kind}`,
  );
  await page.getByTestId(`branding-${kind}-file-input`).setInputFiles({
    name: `${kind}.png`,
    mimeType: "image/png",
    buffer: brandingImages[kind],
  });
  const response = await uploaded;
  expect(response.ok(), `HTTP ${response.status()}`).toBe(true);
  await expectToast(page, toast);
};

const expectBrandingPersisted = async ({ page }: Session, footer: string) => {
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-template-option="modern_minimal"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("#kb-branding-footer")).toHaveValue(footer);
  await expect(page.getByRole("img", { name: "Logo" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Stamp and signature" })).toBeVisible();
};

// ---------------------------------------------------------------------------------------------
// 10.7: API keys

const apiKeyRow = (page: Page, name: string): Locator =>
  page.getByRole("table", { name: "API keys" }).getByRole("row").filter({ hasText: name });

const createReadOnlyKey = async ({ page, ws }: Session, name: string): Promise<string> => {
  await openSettings(page, ws, "api-keys");
  await page.getByRole("button", { name: "Create API key" }).click();
  await page.locator("#kb-apikey-name").fill(name);
  await page.getByRole("radio", { name: "Read only" }).click();
  await expect(page.getByRole("checkbox", { name: "Contacts — Write" })).not.toBeChecked();
  const created = await clickForResponse(
    page,
    page.getByRole("button", { name: "Create API key" }).last(),
    "POST",
    `/api/v1/workspaces/${ws.id}/api-keys`,
  );
  expect(created.status()).toBe(201);

  const dialog = page.locator("#kb-apikey-secret-dialog");
  await expect(dialog).toContainText("This is the only time the key is shown.");
  const secret = await trimmedText(dialog.getByTestId("api-key-secret"));
  expect(secret).toMatch(apiKeySecretPattern);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await dialog.getByRole("button", { name: "Copy" }).click();
  await expectToast(page, "Key copied to clipboard");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  await dialog.getByRole("button", { name: "I stored it" }).click();
  await expect(dialog).toBeHidden();
  return secret;
};

const expectSecretShownOnce = async ({ page }: Session, name: string, secret: string) => {
  await page.reload({ waitUntil: "domcontentloaded" });
  const row = apiKeyRow(page, name);
  await expect(row).toBeVisible();
  await expect(row).toContainText(secret.slice(0, 8));
  expect(await page.content()).not.toContain(secret);
};

const revokeKeyInUi = async ({ page }: Session, name: string) => {
  await apiKeyRow(page, name).locator('[data-testid^="api-key-revoke-"]').click();
  const dialog = page.locator("#kb-revoke-apikey-dialog");
  await expect(dialog).toContainText(`Revoke ${name}?`);
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await expect(dialog).toBeHidden();
  await expectToast(page, "API key revoked");
  await expect(apiKeyRow(page, name)).toHaveCount(0);
};

// ---------------------------------------------------------------------------------------------
// P16, W37, 10.10: MCP OAuth consent, Connected apps, tool calls

interface Authorization {
  readonly verifier: string;
  readonly state: string;
}

const registerOAuthClient = async (api: APIRequestContext, clientName: string) => {
  const registration = await api.post("/api/auth/oauth2/register", {
    headers: { origin },
    data: {
      client_name: clientName,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      scope: "kvitbit:write",
    },
  });
  expect(registration.ok(), await registration.text()).toBe(true);
  return (await decodeJson(registration, ClientSchema)).client_id;
};

/** Starts the OAuth authorization in the browser and lands on the P16 consent screen. */
const openConsent = async (page: Page, clientId: string): Promise<Authorization> => {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const state = crypto.randomUUID();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "kvitbit:write",
    resource: `${origin}/mcp`,
    state,
    code_challenge: Buffer.from(digest).toString("base64url"),
    code_challenge_method: "S256",
  });
  await page.goto(`/api/auth/oauth2/authorize?${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForURL((url) => url.pathname === "/oauth/consent");
  return { verifier, state };
};

/** Follows the consent page's redirect to the (intercepted) client callback and returns its query. */
const followCallback = async (page: Page, decide: Locator): Promise<URLSearchParams> => {
  await decide.click();
  await page.waitForURL((url) => url.origin === callbackOrigin);
  return new URL(page.url()).searchParams;
};

const chooseGrant = async (page: Page, ws: BootstrappedWorkspace) => {
  await selectUiOption(page.locator("#consent-workspace"), ws.id);
  await page.getByRole("radio", { name: "Custom" }).click();
  const matrix = page.locator('[data-slot="scope-matrix"]');
  // Start from an empty grant: clear writes first, since a write box keeps its read box checked.
  const writes = await matrix
    .locator('input[type="checkbox"][aria-label$="— Write"]:enabled')
    .all();
  await inSequence(writes, (box) => box.uncheck());
  const reads = await matrix.locator('input[type="checkbox"][aria-label$="— Read"]:enabled').all();
  await inSequence(reads, (box) => box.uncheck());
  await matrix.getByRole("checkbox", { name: "Workspace — Read" }).check();
  await matrix.getByRole("checkbox", { name: "Documents — Write" }).check();
  await expect(matrix.getByRole("checkbox", { name: "Contacts — Write" })).not.toBeChecked();
};

const exchangeCode = async (
  api: APIRequestContext,
  clientId: string,
  code: string,
  { verifier }: Authorization,
) => {
  const token = await api.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      client_id: clientId,
      resource: `${origin}/mcp`,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
  });
  expect(token.ok(), await token.text()).toBe(true);
  return (await decodeJson(token, TokenSchema)).access_token;
};

type Rpc = (method: string, id?: number, params?: Schema.JsonObject) => Promise<APIResponse>;

const mcpRpc =
  (api: APIRequestContext, token: string): Rpc =>
  (method, id, params) =>
    api.post("/mcp", {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": mcpProtocolVersion,
      },
      data: { jsonrpc: "2.0", id, method, params },
    });

const callTool = async (rpc: Rpc, id: number, name: string, args: Schema.JsonObject) => {
  const res = await rpc("tools/call", id, { name, arguments: args });
  expect(res.ok(), await res.text()).toBe(true);
  return res;
};

const expectToolList = async (rpc: Rpc) => {
  const init = await rpc("initialize", 1, {
    protocolVersion: mcpProtocolVersion,
    capabilities: {},
    clientInfo: { name: "kvitbit-preview-e2e", version: "1" },
  });
  expect(init.ok(), await init.text()).toBe(true);
  expect((await rpc("notifications/initialized")).status()).toBe(202);
  const listed = await rpc("tools/list", 2);
  expect(listed.ok(), await listed.text()).toBe(true);
  const names = (await decodeJson(listed, ToolsListSchema)).result.tools.map(({ name }) => name);
  for (const granted of ["get_workspace", "list_documents", "get_document", "issue_document"]) {
    expect(names).toContain(granted);
  }
  // Outside the grant (contacts:write, payments:write) and never exposed over MCP.
  for (const hidden of ["upsert_contact", "record_payment", ...neverExposedTools]) {
    expect(names).not.toContain(hidden);
  }
};

const expectRefusals = async (rpc: Rpc) => {
  const errors = await Promise.all(
    neverExposedTools.map(
      async (name, index) =>
        (await decodeJson(await callTool(rpc, 10 + index, name, {}), RpcErrorSchema)).error,
    ),
  );
  expect(errors).toEqual(
    neverExposedTools.map((name) => ({ code: -32602, message: `Unknown tool: ${name}` })),
  );
  const outside = await callTool(rpc, 12, "upsert_contact", {
    contact: { name: `MCP refused ${env.runId}` },
  });
  const { result } = await decodeJson(outside, ToolResultSchema);
  expect(result.isError).toBe(true);
  expect(result.content.map(({ text }) => text ?? "").join(" ")).toMatch(
    contactsScopeRefusalPattern,
  );
};

const issueThroughMcp = async (rpc: Rpc, ws: BootstrappedWorkspace, contactId: string) => {
  const workspace = await callTool(rpc, 20, "get_workspace", {});
  expect(await workspace.json()).toMatchObject({
    result: { structuredContent: { workspace: { id: ws.id } } },
  });
  const input = {
    kind: "invoice",
    contact: contactId,
    currency: "CZK",
    lines: [{ description: "MCP invoice", quantity: "1", unitPrice: "100", vat: "standard" }],
  };
  const preview = await callTool(rpc, 21, "issue_document", { from: { input } });
  const proposal = Schema.decodeUnknownSync(ConfirmationSchema)(
    (await decodeJson(preview, ToolResultSchema)).result.structuredContent,
  );
  expect(Number(proposal.summary.document.total)).toBe(121);
  const confirmed = await callTool(rpc, 22, "issue_document", {
    from: { input },
    confirm: true,
    confirmationToken: proposal.confirmationToken,
  });
  const issued = Schema.decodeUnknownSync(ConfirmedIssueSchema)(
    (await decodeJson(confirmed, ToolResultSchema)).result.structuredContent,
  ).result.document;
  expect(issued.status).toBe("issued");

  const listed = await callTool(rpc, 23, "list_documents", {});
  expect(JSON.stringify(await listed.json())).toContain(issued.number);
  const fetched = await callTool(rpc, 24, "get_document", { documentId: issued.id });
  expect(JSON.stringify(await fetched.json())).toContain(issued.number);
  return issued;
};

const revokeConnectedApp = async ({ page, ws }: Session, clientName: string) => {
  await openSettings(page, ws, "connected-apps");
  const row = page
    .getByRole("table", { name: "Connected apps" })
    .getByRole("row")
    .filter({ hasText: clientName });
  await expect(row).toContainText("oauth-client.example.test");
  await expect(row).toContainText("Workspace: Read");
  await expect(row).toContainText("Documents: Write");
  await expect(row).not.toContainText("Contacts");
  await row.locator('[data-testid^="connected-app-revoke-"]').click();
  const dialog = page.locator("#kb-revoke-app-dialog");
  await expect(dialog).toContainText(`Disconnect ${clientName}?`);
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await expect(dialog).toBeHidden();
  await expectToast(page, "Connection revoked");
  await expect(row).toHaveCount(0);
};

// ---------------------------------------------------------------------------------------------

test.describe("Group 10: Settings, API Keys, Remote MCP & WebMCP", () => {
  test("10.1–10.2 W30 issuing entity edits and the non-VAT to VAT payer transition", async ({
    browser,
  }) => {
    await withSession(browser, "regime", "non_vat_payer", async (session) => {
      await test.step("10.1 W30 edit and persist the issuing entity", () =>
        editIssuingEntity(session));
      const baselinePdf =
        await test.step("10.2 as a non-VAT payer the editor and PDF charge no VAT", () =>
          expectNonVatBaseline(session));
      expect(baselinePdf).toContain("The supplier is not a VAT payer.");
      // Today is the Workspace's creation day, so the switch and the baseline period share a
      // date (W2, #380).
      const effectiveFrom = pragueDate(0);
      await test.step("10.2 schedule and confirm the switch to VAT payer from today", () =>
        switchToVatPayer(session, effectiveFrom));
      await test.step("10.2 the editor offers standard VAT, the PTD series appears and a payment today issues a PTD", () =>
        expectVatPayerImpact(session, effectiveFrom));
    });
  });

  test("10.3 W31 bank accounts: invalid IBAN, add, edit and remove with replacement", async ({
    browser,
  }) => {
    await withSession(browser, "bank", "vat_payer", async (session) => {
      const main = `EUR main ${env.runId}`;
      const renamed = `EUR operating ${env.runId}`;
      const spare = `EUR spare ${env.runId}`;
      await test.step("10.3 the list shows the bootstrap CZK default", async () => {
        await openSettings(session.page, session.ws, "bank-accounts");
        await expect(bankRow(session.page, "CZK Main")).toContainText("Default for CZK");
      });
      await test.step("10.3 an IBAN with a bad checksum is rejected", () =>
        rejectInvalidIban(session, main));
      await test.step("10.3 add a EUR default and a second EUR account", async () => {
        await addEurAccount(session, { name: main, iban: validIban, makeDefault: true });
        await expect(bankRow(session.page, main)).toContainText("Default for EUR");
        await addEurAccount(session, { name: spare, iban: spareIban, makeDefault: false });
        await expect(bankRow(session.page, spare)).not.toContainText("Default for EUR");
      });
      await test.step("10.3 edit the default account's name", () =>
        renameAccount(session, main, renamed));
      await test.step("10.3 remove the default with a replacement and reload", async () => {
        await removeWithReplacement(session, renamed, spare);
        await session.page.reload({ waitUntil: "domcontentloaded" });
        await expect(bankRow(session.page, spare)).toContainText("Default for EUR");
        await expect(bankRow(session.page, renamed)).toHaveCount(0);
      });
    });
  });

  test("10.4–10.5 W33 numbering pattern and W32 branding reach the issued PDF", async ({
    browser,
  }) => {
    await withSession(browser, "branding", "vat_payer", async (session) => {
      const { page, ws, user, contact } = session;
      const footer = `E2E footer ${env.runId}`;
      await test.step("10.5 W33 edit the invoice series pattern with live preview", () =>
        editInvoiceSeries(session));
      await test.step("10.5 the next issued invoice uses the new pattern in the classic template", async () => {
        // Prerequisite only: issuing is covered by the invoicing lane.
        const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id);
        expect(invoice.number).toMatch(seriesNumberPattern);
        const pdf = await documentPdf(page, ws, invoice.id);
        expect(pdf.text).toContain(invoice.number);
        expect(pdf.text).toMatch(classicHeadingPattern);
        expect(pdf.text).not.toMatch(modernHeadingPattern);
        expect(pdf.text).not.toContain(footer);
        expect(pdf.images).toBe(0);
      });
      await test.step("10.4 W32 pick Modern Minimal, set the footer, upload logo and stamp", async () => {
        await pickTemplateAndFooter(session, footer);
        await uploadImage(session, "logo", "Logo uploaded");
        await uploadImage(session, "stamp", "Stamp uploaded");
        await expectBrandingPersisted(session, footer);
      });
      await test.step("10.4 the next issued PDF uses the template, footer and images", async () => {
        const invoice = await bootstrapIssuedDocument(user, ws.id, contact.id);
        expect(invoice.number).toMatch(seriesNumberPattern);
        const pdf = await documentPdf(page, ws, invoice.id);
        expect(pdf.text).toContain(invoice.number);
        expect(pdf.text).toMatch(modernHeadingPattern);
        expect(pdf.text).not.toMatch(classicHeadingPattern);
        expect(pdf.text).toContain(footer);
        expect(pdf.images).toBe(2);
      });
    });
  });

  test("10.7 API key shown once, read-only key gets 403 on writes, revoke gives 401", async ({
    browser,
  }) => {
    await withSession(browser, "api-keys", "vat_payer", async (session) => {
      const { ws } = session;
      const name = `E2E read-only ${env.runId}`;
      const secret = await test.step("10.7 create a read-only key and copy the secret", () =>
        createReadOnlyKey(session, name));
      await test.step("10.7 the secret is gone after dismissal and reload", () =>
        expectSecretShownOnce(session, name, secret));
      const keyClient = await playwrightRequest.newContext({
        baseURL: env.baseUrl,
        extraHTTPHeaders: { authorization: `Bearer ${secret}` },
      });
      try {
        await test.step("10.7 the key reads documents and is refused writes with 403", async () => {
          const read = await keyClient.get(`/api/v1/workspaces/${ws.id}/documents`);
          expect(read.ok(), await read.text()).toBe(true);
          const write = await keyClient.post(`/api/v1/workspaces/${ws.id}/contacts`, {
            data: { name: `API key refused ${env.runId}` },
          });
          expect(write.status(), await write.text()).toBe(403);
        });
        await test.step("10.7 revoke the key in the UI and the next call gets 401", async () => {
          await revokeKeyInUi(session, name);
          const after = await keyClient.get(`/api/v1/workspaces/${ws.id}/documents`);
          expect(after.status()).toBe(401);
        });
      } finally {
        await keyClient.dispose();
      }
    });
  });

  test("10.8–10.10 P16 consent in the browser, MCP tools, W37 revoke in connected apps", async ({
    browser,
  }) => {
    await withSession(browser, "mcp", "vat_payer", async (session) => {
      const { page, ws, user, contact } = session;
      const clientName = `E2E MCP client ${env.runId}-${test.info().retry}`;
      await page.route(`${callbackOrigin}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<title>callback</title>" }),
      );
      const clientId = await registerOAuthClient(user.api, clientName);
      let token = "";

      await test.step("10.8 P16 deny returns access_denied to the client", async () => {
        const auth = await openConsent(page, clientId);
        await expect(page.locator("h1")).toHaveText(`${clientName} wants to access Kvitbit`);
        await expect(
          page.getByText("After approval you return to oauth-client.example.test"),
        ).toBeVisible();
        const callback = await followCallback(page, page.getByTestId("consent-deny"));
        expect(callback.get("error")).toBe("access_denied");
        expect(callback.get("state")).toBe(auth.state);
        expect(callback.get("code")).toBeNull();
      });

      await test.step("10.8 P16 approve a custom grant for this workspace", async () => {
        const auth = await openConsent(page, clientId);
        await chooseGrant(page, ws);
        const callback = await followCallback(page, page.getByTestId("consent-approve"));
        expect(callback.get("state")).toBe(auth.state);
        expect(callback.get("code") ?? "").not.toBe("");
        token = await exchangeCode(user.api, clientId, callback.get("code") ?? "", auth);
      });

      const rpc = mcpRpc(page.request, token);
      await test.step("10.10 tools/list follows the grant and hides tools outside MCP v1", () =>
        expectToolList(rpc));
      await test.step("10.10 unknown and ungranted tools are refused", () => expectRefusals(rpc));
      await test.step("10.10 read workspace, issue, list and get a document over MCP", async () => {
        const issued = await issueThroughMcp(rpc, ws, contact.id);
        await page.goto(`/w/${ws.slug}/documents/${issued.id}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main h1")).toHaveText(issued.number);
      });
      await test.step("10.9 W37 revoke the app in connected apps and the token gets 401", async () => {
        await revokeConnectedApp(session, clientName);
        expect((await rpc("tools/list", 30)).status()).toBe(401);
      });
    });
  });

  test("10.10 /mcp discovery, /docs/mcp, llms.txt and WebMCP tools", async ({ browser }) => {
    await withSession(browser, "discovery", "vat_payer", async ({ page, ws }) => {
      await test.step("10.10 /mcp requires a token and advertises its protected resource", async () => {
        expect((await page.request.post("/mcp", { data: {} })).status()).toBe(401);
        const metadata = await page.request.get("/.well-known/oauth-protected-resource/mcp");
        expect(metadata.ok()).toBe(true);
        expect(await metadata.json()).toMatchObject({ resource: `${origin}/mcp` });
        expect((await page.request.get("/llms.txt")).ok()).toBe(true);
        await page.goto("/docs/mcp", { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toBeVisible();
      });

      await test.step("WebMCP registers workspace tools when document.modelContext is supported", async () => {
        await page.addInitScript(() => {
          const active = new Set<string>();
          const update = () => {
            document.documentElement.setAttribute("data-webmcp-tools", [...active].join(" "));
          };
          Object.defineProperty(document, "modelContext", {
            value: {
              registerTool: (tool: { name: string }, { signal }: { signal: AbortSignal }) => {
                if (signal.aborted) return Promise.resolve();
                active.add(tool.name);
                update();
                signal.addEventListener("abort", () => {
                  active.delete(tool.name);
                  update();
                });
                return Promise.resolve();
              },
            },
          });
        });
        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveAttribute(
          "data-webmcp-tools",
          webMcpDraftToolPattern,
        );
      });
    });
  });
});
