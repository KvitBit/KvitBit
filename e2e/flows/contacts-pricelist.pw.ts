import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdNameSchema } from "../helpers/decode";
import { waitForWarmWorkspace } from "../helpers/offline";
import { waitForUiSdk } from "../helpers/ui-sdk";

const env = loadE2EEnvironment();
const ALZA_ICO = "27082440";
// Alza's IČO with a wrong check digit: the editor rejects it before any request leaves the page.
const BAD_CHECKSUM_ICO = "27082441";
const alzaNamePattern = /Alza\.cz/;

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly page: Page;
}

/** Every test owns a workspace and a browser context so the cases run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Contacts ${lane} ${env.runId}`,
    taxRegime: "vat_payer",
  });
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  try {
    await run({ user, ws, page });
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const heading = (page: Page): Locator => page.locator("#main h1");

const button = (scope: Page | Locator, name: string): Locator =>
  scope.getByRole("button", { name, exact: true });

const expectToast = async (page: Page, text: string | RegExp) => {
  await expect(page.getByText(text).first()).toBeVisible();
};

const contactsPath = (slug: string): string => `/w/${slug}/contacts`;

const contactPath = (slug: string): RegExp => new RegExp(`^/w/${slug}/contacts/(?!new$)([^/]+)$`);

/** Waits for the contact detail page the browser was just sent to and returns its id. */
const currentContactId = async (page: Page, slug: string): Promise<string> => {
  const pattern = contactPath(slug);
  await page.waitForURL((url) => pattern.test(url.pathname));
  const id = pattern.exec(new URL(page.url()).pathname)?.[1];
  expect(id, `contact id in ${page.url()}`).toBeDefined();
  return id ?? "";
};

const openNewContact = async (page: Page, slug: string) => {
  await page.goto(contactsPath(slug), { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "New contact", exact: true }).click();
  await page.waitForURL((url) => url.pathname === `${contactsPath(slug)}/new`);
  await expect(page.locator("#contact-ares-ico")).toBeVisible();
};

const lookUpIco = async (page: Page, ico: string) => {
  await page.locator("#contact-ares-ico").fill(ico);
  await button(page, "Look up").click();
};

const createContact = async (page: Page, slug: string): Promise<string> => {
  await button(page, "Create").click();
  return currentContactId(page, slug);
};

const saveContactAutosave = async (page: Page) => {
  await page.locator("#contact-name").blur();
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

interface ForeignContact {
  readonly name: string;
  readonly dic: string;
  readonly street: string;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
  readonly email: string;
}

const acme: ForeignContact = {
  name: "Acme GmbH",
  dic: "DE123456789",
  street: "Friedrichstrasse 1",
  city: "Berlin",
  postalCode: "10117",
  country: "DE",
  email: "billing@acme.example",
};

/** Fills the manual particulars a user types when the company has no Czech IČO. */
const fillForeignContact = async (page: Page, contact: ForeignContact) => {
  await page.locator("#contact-name").fill(contact.name);
  await page.locator("#contact-dic").fill(contact.dic);
  await page.locator("#contact-street").fill(contact.street);
  await page.locator("#contact-city").fill(contact.city);
  await page.locator("#contact-postal").fill(contact.postalCode);
  await page.locator("#contact-country").fill(contact.country);
  await page.locator("#contact-email-0").fill(contact.email);
  const currency = page.locator("#contact-def-currency");
  await expect(currency).toBeHidden();
  await page.getByTestId("contact-advanced-overrides").locator("summary").click();
  await selectUiOption(currency, "EUR");
};

interface PriceItemInput {
  readonly name: string;
  readonly description: string;
  readonly unitPrice: string;
  readonly unit: string;
}

const uxDesign: PriceItemInput = {
  name: "UX & Product Design",
  description: "Discovery workshops and interface design",
  unitPrice: "1800",
  unit: "hod",
};

const otherItemName = "Monthly web support";

/** Prerequisite only: a second item the search must filter out. */
const seedPriceItem = async (user: BootstrappedUser, ws: BootstrappedWorkspace, name: string) => {
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/price-list-items`, {
    data: { name, unit: "měs", unitPrice: "12000.00", currency: "CZK", vat: "standard" },
  });
  expect(res.ok(), `price list seed failed: ${await res.text()}`).toBe(true);
};

// The name cell also carries the description, so rows are matched on the bold name alone.
const priceRow = (page: Page, name: string): Locator =>
  page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });

const priceEditorForm = (page: Page): Locator =>
  page.locator("form").filter({ has: page.locator("#pli-name") });

const createPriceItem = async (page: Page) => {
  await button(priceEditorForm(page), "Create").click();
  await expectToast(page, "Changes saved");
};

const savePriceItemAutosave = async (page: Page) => {
  await page.locator("#pli-price").blur();
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

/** Opens the editor of an existing row through its Edit button and checks it loaded that item. */
const editPriceItem = async (page: Page, name: string) => {
  await button(priceRow(page, name), "Edit").click();
  await expect(page.getByRole("heading", { name: "Edit item", exact: true })).toBeVisible();
  await expect(page.locator("#pli-name")).toHaveValue(name);
};

const addressBookSettings = async (page: Page, slug: string) => {
  await page.goto(`/w/${slug}/settings/issuing-entity`, { waitUntil: "domcontentloaded" });
  await waitForUiSdk(page);
  await page.getByText("Address books", { exact: true }).click();
  await expect(button(page, "Connect address book")).toBeVisible();
};

const addressBookEditor = (page: Page): Locator => page.locator("#kb-address-book-editor");

const remoteCardsPath = /\/address-books\/([^/]+)\/cards(?:\?|$)/;

const remoteCard = (bookId: string, fn: string, contactId: string | null) => ({
  bookId,
  uid: fn,
  uidSynthetic: false,
  href: fn,
  etag: null,
  fn,
  org: null,
  emails: [],
  ico: null,
  contactId,
});

/**
 * Preview's egress guard only lets the server reach public HTTPS hosts on 443/8443, and no VCF
 * fixture host exists there, so the remote cards are stubbed at the browse endpoint. Books,
 * contacts and navigation stay on the real backend. The first page links one card to a real
 * contact; the cursor page is the last one.
 */
const stubRemoteCards = async (page: Page, adoptedContactId: string) => {
  await page.route(remoteCardsPath, (route) => {
    const url = new URL(route.request().url());
    const bookId = remoteCardsPath.exec(url.pathname)?.[1] ?? "";
    const last = url.searchParams.has("cursor");
    const items = last
      ? [remoteCard(bookId, "Second contact", null)]
      : [
          remoteCard(bookId, "Unadopted contact", null),
          remoteCard(bookId, "Adopted contact", adoptedContactId),
        ];
    return route.fulfill({ json: { items, nextCursor: last ? null : "next" } });
  });
};

test.describe("Group 6: Contacts (live ARES), Address Books & Price List", () => {
  test("6.2 both tabs follow external commits through one workspace stream", async ({
    browser,
  }) => {
    await withSession(browser, "push", async ({ ws, page, user }) => {
      const sibling = await page.context().newPage();
      const streamPath = `/api/v1/workspaces/${ws.id}/changes/stream`;
      const connected = page.waitForResponse(
        (response) => new URL(response.url()).pathname === streamPath && response.status() === 200,
      );
      await page.goto(contactsPath(ws.slug), { waitUntil: "domcontentloaded" });
      await connected;
      await sibling.goto(contactsPath(ws.slug), { waitUntil: "domcontentloaded" });
      for (const tab of [page, sibling]) {
        await expect(tab.getByText("No contacts yet", { exact: true })).toBeVisible();
      }
      // A second activation may close and replace the first stream.
      await expect
        .poll(() =>
          page.evaluate(async (id) => {
            const { held } = await navigator.locks.query();
            return held?.filter(
              ({ name }) => name?.startsWith("sse:kvitbit-web:") && name.endsWith(`:${id}`),
            ).length;
          }, ws.id),
        )
        .toBe(1);
      // A separate API client cannot notify either tab through the local outbox.
      const added = await bootstrapContact(user, ws.id, env, "push");
      await Promise.all(
        [page, sibling].map((tab) =>
          expect(tab.getByText(added.name, { exact: true }).first()).toBeVisible({
            timeout: 10_000,
          }),
        ),
      );
    });
  });

  test("6.1 W21 live ARES lookup fills and saves a Czech contact; an invalid IČO shows an error", async ({
    browser,
  }) => {
    await withSession(browser, "ares", async ({ ws, page }) => {
      let aresRequests = 0;
      page.on("request", (request) => {
        if (request.url().includes("/contacts/from-ico")) aresRequests += 1;
      });

      await test.step("6.1 an IČO with a wrong check digit is refused in the editor", async () => {
        await openNewContact(page, ws.slug);
        await lookUpIco(page, BAD_CHECKSUM_ICO);
        await expect(
          page.getByText("Enter a valid 8-digit Czech IČO.", { exact: true }),
        ).toBeVisible();
        await expect(page.locator("#contact-name")).toHaveValue("");
        expect(aresRequests, "an invalid IČO must not reach ARES").toBe(0);
      });

      await test.step(`6.1 live ARES lookup of ${ALZA_ICO} fills the particulars`, async () => {
        await lookUpIco(page, ALZA_ICO);
        await expectToast(page, "Particulars loaded from ARES.");
        expect(aresRequests, "one from-ico request per valid lookup").toBe(1);
        await expect(
          page.getByText("Enter a valid 8-digit Czech IČO.", { exact: true }),
        ).toHaveCount(0);
        await expect(page.locator("#contact-name")).toHaveValue(alzaNamePattern);
        await expect(page.locator("#contact-ico")).toHaveValue(ALZA_ICO);
        await expect(page.locator("#contact-dic")).toHaveValue(`CZ${ALZA_ICO}`);
        await expect(page.locator("#contact-country")).toHaveValue("CZ");
        await expect(page.locator("#contact-city")).not.toHaveValue("");
      });

      await test.step("6.1 save opens the contact detail with the ARES refresh action", async () => {
        await createContact(page, ws.slug);
        await expect(heading(page)).toHaveText(alzaNamePattern);
        await expect(page.locator("#main")).toContainText(ALZA_ICO);
        await expect(button(page, "Refresh from ARES")).toBeVisible();
      });

      await test.step("6.1 the contact list shows the saved company", async () => {
        await page.getByRole("link", { name: "Back to contacts", exact: true }).click();
        await page.waitForURL((url) => url.pathname === contactsPath(ws.slug));
        await expect(page.getByRole("link", { name: alzaNamePattern })).toBeVisible();
      });
    });
  });

  test("6.2, 6.3 manual foreign contact: create, edit and archive in the UI", async ({
    browser,
  }) => {
    await withSession(browser, "foreign", async ({ ws, page }) => {
      let contactId = "";
      const renamed = "Acme Deutschland GmbH";

      await test.step("6.2 saving without a name shows the validation error", async () => {
        await openNewContact(page, ws.slug);
        await button(page, "Create").click();
        await expect(page.getByText("Enter a contact name.", { exact: true })).toBeVisible();
      });

      await test.step("6.2 manual German contact with DIČ, address and EUR default", async () => {
        await fillForeignContact(page, acme);
        contactId = await createContact(page, ws.slug);
        await expect(heading(page)).toHaveText(acme.name);
        const main = page.locator("#main");
        await expect(main).toContainText(acme.dic);
        await expect(main).toContainText(acme.street);
        await expect(main).toContainText(`${acme.postalCode} ${acme.city}`);
        await expect(main).toContainText(acme.email);
      });

      await test.step("6.3 edit renames the contact", async () => {
        await page.getByRole("link", { name: "Edit", exact: true }).click();
        await expect(page.locator("#contact-name")).toHaveValue(acme.name);
        await expect(page.locator("#contact-country")).toHaveValue(acme.country);
        await page.getByTestId("contact-advanced-overrides").locator("summary").click();
        await expect(page.locator("#contact-def-currency ui-select-trigger button")).toContainText(
          "EUR",
        );
        await page.locator("#contact-name").fill(renamed);
        await saveContactAutosave(page);
        await expect(heading(page)).toHaveText(renamed);
        await page.goto(`${contactsPath(ws.slug)}/${contactId}`, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText(renamed);
      });

      await test.step("6.3 archive through the confirmation dialog", async () => {
        await button(page, "Archive").click();
        const dialog = page.locator("#contact-archive-dialog");
        await expect(dialog).toContainText("Archive contact?");
        await expect(dialog).toContainText(
          `${renamed} will be hidden from active pickers. Existing documents remain intact.`,
        );
        await button(dialog, "Archive").click();
        await page.waitForURL((url) => url.pathname === contactsPath(ws.slug));
        // The workspace has no other contact, so the list settles on its empty state.
        await expect(page.getByText("No contacts yet", { exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: renamed })).toHaveCount(0);
      });

      await test.step("6.3 the archived contact keeps its detail page without an Archive action", async () => {
        await page.goto(`${contactsPath(ws.slug)}/${contactId}`, { waitUntil: "domcontentloaded" });
        await expect(heading(page)).toHaveText(renamed);
        await expect(page.locator("#main").getByText("Archived", { exact: true })).toBeVisible();
        await expect(button(page, "Archive")).toHaveCount(0);
      });
    });
  });

  test("6.4 price list: create, search without remount, edit, archive and show archived in the UI", async ({
    browser,
  }) => {
    await withSession(browser, "price-list", async ({ user, ws, page }) => {
      await seedPriceItem(user, ws, otherItemName);

      await test.step("6.4 add an item; an invalid price is refused first", async () => {
        await page.goto(`/w/${ws.slug}/price-list`, { waitUntil: "domcontentloaded" });
        await button(page, "Add item").click();
        await expect(
          page.getByRole("heading", { name: "New price list item", exact: true }),
        ).toBeVisible();
        await page.locator("#pli-name").fill(uxDesign.name);
        await page.locator("#pli-desc").fill(uxDesign.description);
        await page.locator("#pli-price").fill("eighteen hundred");
        await button(priceEditorForm(page), "Create").click();
        await expect(
          page.getByText("Enter a valid price (e.g. 1500 or 70.50).", { exact: true }),
        ).toBeVisible();
        await page.locator("#pli-price").fill(uxDesign.unitPrice);
        await page.locator("#pli-unit").fill(uxDesign.unit);
        await selectUiOption(page.locator("#pli-vat"), "standard");
        await createPriceItem(page);
        const row = priceRow(page, uxDesign.name);
        await expect(row).toContainText("1,800.00");
        await expect(row).toContainText(uxDesign.unit);
        await expect(row).toContainText("Active");
      });

      await test.step("6.4 search keeps focus while typing and filters on Enter", async () => {
        const search = page.getByRole("searchbox", { name: "Search items" });
        await search.pressSequentially("UX");
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("UX");
        await search.press("Enter");
        await page.waitForURL((url) => url.searchParams.get("text") === "UX");
        await expect(priceRow(page, uxDesign.name)).toBeVisible();
        await expect(priceRow(page, otherItemName)).toHaveCount(0);
      });

      await test.step("6.4 edit the unit price", async () => {
        await editPriceItem(page, uxDesign.name);
        await expect(page.locator("#pli-unit")).toHaveValue(uxDesign.unit);
        await page.locator("#pli-price").fill("1950");
        await savePriceItemAutosave(page);
        await button(page, "Close").click();
        await expect(priceRow(page, uxDesign.name)).toContainText("1,950.00");
      });

      await test.step("6.4 archive through the confirmation dialog", async () => {
        await editPriceItem(page, uxDesign.name);
        await button(priceEditorForm(page), "Archive").click();
        const dialog = page.locator("#pricelist-archive-dialog");
        await expect(dialog).toContainText("Archive item?");
        await expect(dialog).toContainText(
          `${uxDesign.name} will no longer appear in new document suggestions.`,
        );
        await button(dialog, "Archive").click();
        await expectToast(page, `${uxDesign.name} archived`);
        await expect(priceRow(page, uxDesign.name)).toHaveCount(0);
      });

      await test.step("6.4 show archived lists the item with its Archived badge", async () => {
        const archived = page.locator("#pricelist-include-archived");
        await archived.check();
        await expect(archived).toBeChecked();
        const row = priceRow(page, uxDesign.name);
        await expect(row).toContainText("Archived");
        await expect(row).toContainText("1,950.00");
      });
    });
  });

  test("address books: connect, edit and remove a VCF book in settings; browse, page and open its (stubbed remote) cards from contacts", async ({
    browser,
  }) => {
    await withSession(browser, "address-books", async ({ user, ws, page }) => {
      const name = "Partner directory";
      const updated = `${name} updated`;
      // Prerequisite: the contact an adopted card links to.
      const adopted = await bootstrapContact(user, ws.id, env, "contacts-address-books", "adopted");
      await stubRemoteCards(page, adopted.id);

      await test.step("connect a VCF address book", async () => {
        await addressBookSettings(page, ws.slug);
        await button(page, "Connect address book").click();
        const editor = addressBookEditor(page);
        await selectUiOption(editor.locator("#kb-address-book-kind"), "vcf_url");
        await editor.getByLabel("Name", { exact: true }).fill(name);
        await editor.getByLabel("HTTPS URL").fill("https://example.com/contacts.vcf");
        await button(editor, "Create").click();
        const row = page
          .getByRole("row")
          .filter({ has: page.getByRole("cell", { name, exact: true }) });
        await expect(row).toContainText("VCF");
        await expect(row).toContainText("Healthy");
      });

      await test.step("edit the book name from its row", async () => {
        await page.getByRole("cell", { name, exact: true }).click();
        const editor = addressBookEditor(page);
        await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name);
        await editor.getByLabel("Name", { exact: true }).fill(updated);
        await editor.getByLabel("Name", { exact: true }).blur();
        await expect(button(page, `Edit ${updated}`)).toBeVisible();
      });

      await test.step("contacts lists the connected book under Browse address books", async () => {
        await page.goto(contactsPath(ws.slug), { waitUntil: "domcontentloaded" });
        await waitForUiSdk(page);
        await button(page, "Browse address books").click();
        await button(page, updated).click();
        await expect(
          page.getByRole("cell", { name: "Unadopted contact", exact: true }),
        ).toBeVisible();
      });

      await test.step("loading the last page of cards keeps keyboard focus on the pager", async () => {
        const next = button(page, "Load more contacts");
        await next.focus();
        await next.press("Enter");
        await expect(page.getByText("Second contact", { exact: true })).toBeVisible();
        await expect(button(page, "All contacts loaded")).toBeFocused();
      });

      await test.step("an unadopted row stays put; an adopted row opens its contact", async () => {
        await page.getByRole("cell", { name: "Unadopted contact", exact: true }).click();
        await expect(page).toHaveURL((url) => url.pathname === contactsPath(ws.slug));
        await expect(
          page.getByRole("cell", { name: "Unadopted contact", exact: true }),
        ).toBeVisible();
        await page.getByRole("cell", { name: "Adopted contact", exact: true }).click();
        await expect(page).toHaveURL(
          (url) => url.pathname === `${contactsPath(ws.slug)}/${adopted.id}`,
        );
        await expect(heading(page)).toHaveText(adopted.name);
      });

      await test.step("remove the book through the confirmation dialog", async () => {
        await addressBookSettings(page, ws.slug);
        await button(page, `Edit ${updated}`).click();
        await button(addressBookEditor(page), "Remove").click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("Remove address book?");
        await button(confirm, "Remove").click();
        await expect(button(page, `Edit ${updated}`)).toHaveCount(0);
        await expect(page.getByText("No connected address books.", { exact: true })).toBeVisible();
      });
    });
  });
});

test("offline journey retains a queued contact across navigation and drains it once", async ({
  browser,
}) => {
  await withSession(browser, "offline", async ({ user, ws, page }) => {
    const seed = await bootstrapContact(user, ws.id, env, "offline");
    const names = async () => {
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/contacts`);
      expect(response.ok()).toBe(true);
      const result = await decodeJson(
        response,
        Schema.Struct({ items: Schema.Array(IdNameSchema) }),
      );
      return result.items.map((row) => row.name).sort((a, b) => a.localeCompare(b));
    };
    await page.goto(contactsPath(ws.slug));
    await expect(page.getByText(seed.name, { exact: true })).toBeVisible();
    await waitForWarmWorkspace(page, { workspaceId: ws.id, contactId: seed.id });
    await page.context().setOffline(true);
    await page.getByRole("link", { name: "New contact", exact: true }).click();
    await fillForeignContact(page, acme);
    await button(page, "Create").click();
    const pending = page.getByText("New contacts waiting to sync: 1");
    await expect(pending).toBeVisible();
    await expect(page.getByText(seed.name, { exact: true })).toBeVisible();
    expect(await names()).toEqual([seed.name]);

    // Commit at the real server, then lose the acknowledgement before the app sees it.
    const keys: Array<string | null> = [];
    const path = `/api/v1/workspaces/${ws.id}/contacts`;
    await page.route(path, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(await route.request().headerValue("idempotency-key"));
      if (keys.length > 1) return route.continue();
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      return route.abort("connectionreset");
    });
    const lost = page.waitForEvent(
      "requestfailed",
      (request) => request.method() === "POST" && new URL(request.url()).pathname === path,
    );
    await page.context().setOffline(false);
    await lost;
    await page.reload();
    await expect.poll(() => keys.length, { timeout: 45000 }).toBeGreaterThan(1);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    await expect.poll(names, { timeout: 45000 }).toEqual([acme.name, seed.name]);
    await expect(pending).toBeHidden();
    await expect(page.getByText(acme.name, { exact: true })).toBeVisible();
  });
});

test("offline journey automatically replays a queued price edit", async ({ browser }) => {
  await withSession(browser, "offline-price", async ({ user, ws, page }) => {
    await seedPriceItem(user, ws, otherItemName);
    const serverPrices = async () => {
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/price-list-items`);
      expect(response.ok()).toBe(true);
      const items = await decodeJson(
        response,
        Schema.Array(Schema.Struct({ unitPrice: Schema.String })),
      );
      return items.map((item) => Number(item.unitPrice));
    };
    await page.goto(`/w/${ws.slug}/price-list`);
    await waitForWarmWorkspace(page, { workspaceId: ws.id });
    await editPriceItem(page, otherItemName);
    await page.context().setOffline(true);
    await page.locator("#pli-price").fill("1950");
    await page.locator("#pli-price").blur();
    const pending = page.getByText("Waiting to sync", { exact: true }).first();
    await expect(pending).toBeVisible();
    expect(await serverPrices()).toEqual([12000]);
    await page.context().setOffline(false);
    await expect.poll(serverPrices, { timeout: 45000 }).toEqual([1950]);
    await expect(pending).toBeHidden();
    await page.reload();
    await expect(priceRow(page, otherItemName)).toContainText("1,950.00");
  });
});

test("offline journey detects a competing contact revision and converges after discard", async ({
  browser,
}) => {
  await withSession(browser, "conflict", async ({ page, user, ws }) => {
    const seed = await bootstrapContact(user, ws.id, env, "conflict");
    const path = `${contactsPath(ws.slug)}/${seed.id}`;
    const second = await openSignedInContext(browser, env, user);
    try {
      const other = await second.newPage();
      const edit = async (tab: Page) => {
        await tab.goto(path);
        await tab.getByRole("link", { name: "Edit", exact: true }).click();
        await expect(tab.locator("#contact-name")).toHaveValue(seed.name);
      };
      await Promise.all([edit(page), edit(other)]);
      await Promise.all(
        [page, other].map((tab) =>
          waitForWarmWorkspace(tab, { workspaceId: ws.id, contactId: seed.id }),
        ),
      );
      await page.context().setOffline(true);
      await page.locator("#contact-name").fill("Offline edit");
      await page.locator("#contact-name").blur();
      const sync = page.getByTestId("sync-status");
      await expect(sync).toHaveAccessibleName("Unsynced changes: 1");
      await other.locator("#contact-name").fill("Confirmed edit");
      await saveContactAutosave(other);
      await page.context().setOffline(false);
      await expect(sync).toHaveAccessibleName("Changes that need attention: 1", { timeout: 45000 });
      const identity = page.locator("#review-identity");
      await expect(identity).toContainText("Offline edit");
      await expect(identity).toContainText("Confirmed edit");
      await button(page, "Review later").click();
      await expect(identity).toHaveCount(0);
      await page.goto(contactsPath(ws.slug));
      await sync.click();
      const panel = page.locator("#kb-sync-panel");
      const reminder = panel.getByRole("link", { name: "Review changes" });
      await expect(reminder).toHaveCount(1);
      await expect(panel).not.toContainText("Offline edit");
      await reminder.click();
      await expect(panel).toBeHidden();
      await expect(identity).toContainText("Offline edit");
      await expect(identity).toContainText("Confirmed edit");
      await sync.click();
      await button(panel, "Discard").click();
      await expect(panel).toContainText("No change is waiting on you.");
      await page.goto(path);
      await expect(heading(page)).toHaveText("Confirmed edit");
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/contacts/${seed.id}`);
      expect((await decodeJson(response, IdNameSchema)).name).toBe("Confirmed edit");
    } finally {
      await second.close();
    }
  });
});
