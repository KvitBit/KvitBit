import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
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
import { decodeJson, ItemsListSchema, ShareLinkSchema } from "../helpers/decode";
import { MailpitClient, type MailpitMessageDetail } from "../helpers/mailpit";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";

const env = loadE2EEnvironment();
const lane = "locale-cs";

// The draft watermark renders "Návrh" uppercased by CSS; Chromium prints the transformed glyphs.
const draftWatermarkPattern = /NÁVRH/;
const englishWatermarkPattern = /DRAFT/;
const invoiceNumberPattern = /^\d{4}-\d{4}$/;

/**
 * Every UI language, in the switcher's order, with a browser tag that should negotiate it and
 * the native name the switcher shows. Mirrors `LOCALES` in @kvitbit/domain; the switcher test
 * fails when the app offers a language this list lacks.
 */
const UI_LOCALES = [
  { locale: "cs", tag: "cs-CZ", name: "Čeština" },
  { locale: "en", tag: "en-GB", name: "English" },
  { locale: "pl", tag: "pl-PL", name: "Polski" },
  { locale: "sk", tag: "sk-SK", name: "Slovenčina" },
  { locale: "uk", tag: "uk-UA", name: "Українська" },
  { locale: "vi", tag: "vi-VN", name: "Tiếng Việt" },
] as const;
type UiLocale = (typeof UI_LOCALES)[number]["locale"];
// Section titles print uppercased by CSS; field labels keep their case.
const czechPdfLabels = [
  "FAKTURA – DAŇOVÝ DOKLAD",
  "DODAVATEL",
  "ODBĚRATEL",
  "Datum vystavení",
  "Datum splatnosti",
  "Celkem k úhradě",
];

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly ctx: BrowserContext;
  readonly page: Page;
}

// `--repeat-each` reruns share the run id; keep workspace names and inboxes distinct per repeat.
const unique = (label: string): string => `${label}-${test.info().repeatEachIndex}`;

/** Each test owns a workspace, so the cases run in parallel. */
const withWorkspace = async (
  label: string,
  run: (scope: Pick<Session, "user" | "ws">) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  try {
    const ws = await bootstrapWorkspace(user, { name: `Locale ${unique(label)} ${env.runId}` });
    await run({ user, ws });
  } finally {
    await user.api.dispose();
  }
};

/** A workspace plus a signed-in browser context in the given browser locale. */
const withSession = (
  browser: Browser,
  label: string,
  locale: string,
  run: (session: Session) => Promise<void>,
): Promise<void> =>
  withWorkspace(label, async ({ user, ws }) => {
    const ctx = await openSignedInContext(browser, env, user, { locale });
    const page = await ctx.newPage();
    try {
      await run({ user, ws, ctx, page });
    } finally {
      await ctx.close();
    }
  });

/** The web select is a custom `ui-select`: open its trigger, then pick the item by value. */
const selectUiOption = async (selectRoot: Locator, value: string) => {
  // The SSR trigger is inert until hydration, after which registerUiSdk defines ui-select.
  await selectRoot.page().evaluate(() => customElements.whenDefined("ui-select"));
  const trigger = selectRoot.locator("ui-select-trigger button");
  const item = selectRoot.locator(`ui-select-item[value="${value}"]`);
  // Client loads that land after hydration (account preferences, lookups) can re-render an open
  // select closed, leaving its items hidden; reopen it until the item takes the click.
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await item.click({ timeout: 5_000 });
  }).toPass();
};

const heading = (page: Page): Locator => page.locator("#main h1");

/** The `kb_prefs` cookie the server render reads, decoded from its URI-encoded JSON. */
const prefsCookie = async (ctx: BrowserContext): Promise<string> => {
  const cookie = (await ctx.cookies()).find((c) => c.name === "kb_prefs");
  return decodeURIComponent(cookie?.value ?? "");
};

const expectCzechRoot = async (page: Page) => {
  await expect(page.locator(".kb-root")).toHaveAttribute("lang", "cs");
};

/** Switches the top-bar `#kb-locale` and checks the cookie it writes. */
const switchLocale = async ({ page, ctx }: Pick<Session, "page" | "ctx">, locale: UiLocale) => {
  await selectUiOption(page.locator("#kb-locale"), locale);
  await expect.poll(() => prefsCookie(ctx)).toContain(`"locale":"${locale}"`);
};

const expectCzechEditor = async (page: Page, slug: string) => {
  await page.goto(`/w/${slug}/documents/new/invoice`, { waitUntil: "domcontentloaded" });
  await expect(heading(page)).toHaveText("Nová faktura");
  await expect(page.getByRole("button", { name: "Vystavit doklad", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Vystavit doklad", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Odběratel" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Datum vystavení" })).toBeVisible();
};

const expectCzechSettings = async (page: Page, slug: string) => {
  await page.goto(`/w/${slug}/settings/issuing-entity`, { waitUntil: "domcontentloaded" });
  await expect(heading(page)).toHaveText("Nastavení");
  await expect(page.getByRole("heading", { level: 2, name: "Údaje o firmě" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Tým", exact: true })).toBeVisible();
};

const fetchPdfText = async (page: Page, url: string): Promise<string> => {
  const res = await page.request.get(url);
  expect(res.ok(), `PDF ${url} failed (${res.status()})`).toBe(true);
  return normalizeSpaces(extractPdfText(await res.body()).text);
};

/** Czech labels plus any extra parts (the issued number), and never the English watermark. */
const expectCzechPdf = (text: string, extra: ReadonlyArray<string>) => {
  for (const part of [...czechPdfLabels, ...extra]) expect(text).toContain(part);
  expect(text).not.toMatch(englishWatermarkPattern);
};

const draftSavedPattern = /Draft saved|Koncept uložen/;

/** Fills the Czech editor with one line, sets the document language to Czech and saves a draft. */
const saveCzechDraft = async (
  page: Page,
  ws: BootstrappedWorkspace,
  contact: BootstrappedContact,
) => {
  await page.goto(`/w/${ws.slug}/documents/new/invoice`, { waitUntil: "domcontentloaded" });
  await selectUiOption(page.locator("#editor-contact"), contact.id);
  await selectUiOption(page.locator("#editor-language"), "cs");
  await page.locator('[id^="line-desc-"]').first().fill("Konzultační služby");
  await page.locator('[id^="line-qty-"]').first().fill("1");
  await page.locator('[id^="line-unit-"]').first().fill("ks");
  await page.locator('[id^="line-price-"]').first().fill("5000");
  await selectUiOption(page.locator('[id^="line-vat-"]').first(), "standard");
  await expect(page.locator("#main").getByRole("status")).toContainText(draftSavedPattern, {
    timeout: 10_000,
  });
  const res = await page.request.get(`/api/v1/workspaces/${ws.id}/documents?status=draft`);
  expect(res.ok(), await res.text()).toBe(true);
  const id = (await decodeJson(res, ItemsListSchema)).items?.[0]?.id ?? "";
  expect(id, "autosaved Czech draft id").not.toBe("");
  await page.goto(`/w/${ws.slug}/documents/${id}`, { waitUntil: "domcontentloaded" });
  return id;
};

const issueDraft = async (page: Page): Promise<string> => {
  await page.getByTestId("document-action-issue").click();
  await page.getByTestId("document-issue-submit").click();
  await expect(heading(page)).toHaveText(invoiceNumberPattern);
  return ((await heading(page).textContent()) ?? "").trim();
};

/** Sends E05 or E06 through the W08 dialog in Czech and returns the delivered message. */
const sendCzechEmail = async (
  page: Page,
  to: string,
  purpose: "document" | "reminder",
  subject: string,
): Promise<MailpitMessageDetail> => {
  const mailpit = new MailpitClient(env);
  const prior = new Set((await mailpit.search(`to:${to}`)).map((message) => message.ID));
  await page.getByTestId("document-action-send").click();
  const dialog = page.locator("#dlg-send");
  await expect(dialog).toBeVisible();
  await selectUiOption(dialog.locator("#send-lang"), "cs");
  if (purpose === "reminder") await selectUiOption(dialog.locator("#send-purpose"), "reminder");
  await dialog.getByTestId("document-send-submit").click();
  await expect(dialog).toBeHidden();
  return mailpit.waitForMessage({ to, subjectIncludes: subject, afterMessageIds: prior });
};

const attachedPdfText = async (message: MailpitMessageDetail): Promise<string> => {
  const part = message.Attachments.find((a) => a.FileName.endsWith(".pdf"));
  expect(part, `PDF attachment on "${message.Subject}"`).toBeDefined();
  const bytes = await new MailpitClient(env).downloadAttachment(message.ID, part?.PartID ?? "");
  return normalizeSpaces(extractPdfText(bytes).text);
};

const createShareLink = async (user: BootstrappedUser, ws: BootstrappedWorkspace, id: string) => {
  const res = await user.api.put(`/api/v1/workspaces/${ws.id}/documents/${id}/share-link`);
  expect(res.ok(), `share link failed (${res.status()}): ${await res.text()}`).toBe(true);
  const { url } = await decodeJson(res, ShareLinkSchema);
  return `/i/${new URL(url, env.baseUrl).pathname.split("/").at(-1) ?? ""}`;
};

const paymentDetails = (page: Page, name: string): Locator => page.getByRole("region", { name });

test.describe("Czech locale pass", () => {
  test("renders the signed-out landing page in Czech by default", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.baseUrl, locale: "cs-CZ" });
    const page = await ctx.newPage();

    try {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", "cs");
      await expectCzechRoot(page);
    } finally {
      await ctx.close();
    }
  });

  test("#kb-locale switches the workspace UI to Czech and the kb_prefs cookie keeps it across reloads", async ({
    browser,
  }) => {
    await withSession(browser, "switch", "en-US", async (session) => {
      const { page, ws } = session;

      await test.step("an English browser starts on the English dashboard", async () => {
        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText("Dashboard");
      });

      await test.step("#kb-locale switches the dashboard to Czech and writes kb_prefs", async () => {
        await switchLocale(session, "cs");
        await expect(heading(page)).toHaveText("Přehled");
        await expectCzechRoot(page);
      });

      await test.step("the cookie alone keeps Czech across a reload", async () => {
        await page.evaluate(() => globalThis.localStorage.removeItem("kvitbit.prefs"));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText("Přehled");
        await expect(page.locator("html")).toHaveAttribute("lang", "cs");
        await expectCzechRoot(page);
      });

      await test.step("the document editor renders Czech copy", async () => {
        await expectCzechEditor(page, ws.slug);
      });

      await test.step("settings render Czech copy", async () => {
        await expectCzechSettings(page, ws.slug);
      });

      await test.step("#kb-locale switches back to English", async () => {
        await switchLocale(session, "en");
        await expect(heading(page)).toHaveText("Settings");
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", "en");
      });
    });
  });

  test("a Czech invoice prints NÁVRH on the draft PDF, Czech labels once issued, and sends Czech E05 and E06 emails", async ({
    browser,
  }) => {
    await withSession(browser, "document", "cs-CZ", async ({ user, ws, page }) => {
      const contact = await bootstrapContact(user, ws.id, env, lane, unique("buyer"));
      const pdfUrl = (id: string) => `/api/v1/workspaces/${ws.id}/documents/${id}/pdf`;
      let documentId = "";
      let number = "";

      await test.step("the Czech editor saves a Czech draft whose PDF carries NÁVRH", async () => {
        documentId = await saveCzechDraft(page, ws, contact);
        await expect(heading(page)).toHaveText("Koncept dokladu");
        const text = await fetchPdfText(page, pdfUrl(documentId));
        expect(text).toMatch(draftWatermarkPattern);
        expectCzechPdf(text, []);
      });

      await test.step("the issued PDF keeps the Czech labels and drops the watermark", async () => {
        number = await issueDraft(page);
        const text = await fetchPdfText(page, pdfUrl(documentId));
        expectCzechPdf(text, [number]);
        expect(text).not.toMatch(draftWatermarkPattern);
      });

      await test.step("E05 arrives with a Czech subject, body and PDF", async () => {
        const subject = `Faktura ${number} – ${ws.name}`;
        const message = await sendCzechEmail(page, contact.email, "document", subject);
        expect(message.Subject).toBe(subject);
        expect(message.Text).toContain(`v příloze zasíláme fakturu ${number}.`);
        const attached = await attachedPdfText(message);
        expectCzechPdf(attached, [number]);
        expect(attached).not.toMatch(draftWatermarkPattern);
      });

      await test.step("E06 arrives with a Czech reminder subject and body", async () => {
        const subject = `Upomínka: Faktura ${number} – ${ws.name}`;
        const message = await sendCzechEmail(page, contact.email, "reminder", subject);
        expect(message.Subject).toBe(subject);
        expect(normalizeSpaces(message.Text)).toContain("zatím jsme nezaznamenali úhradu");
        expect(message.Text).toContain(number);
      });
    });
  });

  test("the anonymous /i/<token> page toggles to Czech with #kb-locale", async ({ browser }) => {
    await withWorkspace("share", async ({ user, ws }) => {
      const contact = await bootstrapContact(user, ws.id, env, lane, unique("recipient"));
      const doc = await bootstrapIssuedDocument(user, ws.id, contact.id);
      const sharePath = await createShareLink(user, ws, doc.id);
      const ctx = await browser.newContext({ baseURL: env.baseUrl, locale: "en-US" });
      const page = await ctx.newPage();

      try {
        await page.goto(sharePath, { waitUntil: "domcontentloaded" });
        await expect(paymentDetails(page, "Payment details")).toContainText("Amount due");
        await switchLocale({ page, ctx }, "cs");
        await expect(paymentDetails(page, "Platební údaje")).toContainText("K úhradě");
        await expectCzechRoot(page);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(paymentDetails(page, "Platební údaje")).toContainText("K úhradě");
        await expect(page.locator("html")).toHaveAttribute("lang", "cs");
      } finally {
        await ctx.close();
      }
    });
  });
});

test.describe("Every locale", () => {
  for (const { locale, tag } of UI_LOCALES) {
    test(`a ${tag} browser gets the signed-out landing page in ${locale}`, async ({ browser }) => {
      const ctx = await browser.newContext({ baseURL: env.baseUrl, locale: tag });
      const page = await ctx.newPage();

      try {
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
      } finally {
        await ctx.close();
      }
    });
  }

  test("#kb-locale offers every language and kb_prefs keeps each choice across reloads", async ({
    browser,
  }) => {
    await withSession(browser, "every-locale", "en-US", async (session) => {
      const { page, ws } = session;
      await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });

      await test.step("the switcher lists each language by its native name", async () => {
        const select = page.locator("#kb-locale");
        await page.evaluate(() => customElements.whenDefined("ui-select"));
        await select.locator("ui-select-trigger button").click();
        await expect(select.locator("ui-select-item")).toHaveText(UI_LOCALES.map((l) => l.name));
        await page.keyboard.press("Escape");
      });

      for (const { locale } of UI_LOCALES) {
        await test.step(`switching to ${locale} relabels the page and survives a reload`, async () => {
          await switchLocale(session, locale);
          await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
          await page.reload({ waitUntil: "domcontentloaded" });
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
          await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
        });
      }
    });
  });
});
