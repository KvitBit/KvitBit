import { expect, test } from "@playwright/test";

const cardsPath = /\/address-books\/demo-book\/cards(?:\?|$)/;

const book = {
  id: "demo-book",
  name: "Directory",
  kind: "vcf_url",
  url: "https://example.com/contacts.vcf",
  hasCredentials: false,
  health: "healthy",
  unstableSince: null,
  lastProbeAt: null,
  revision: 1,
};

const card = (name: string) => ({
  bookId: book.id,
  uid: name,
  uidSynthetic: false,
  href: name,
  etag: null,
  fn: name,
  org: null,
  emails: [],
  ico: null,
  contactId: null,
});

// Bun also discovers *.spec.ts, so register these tests only under Playwright.
const browserTest = globalThis.Bun === undefined ? test : undefined;

browserTest?.use({ locale: "en", reducedMotion: "reduce" });

browserTest?.("manages a demo address book from workspace settings", async ({ page, isMobile }) => {
  const name = isMobile ? "Mobile directory" : "Desktop directory";
  await page.goto("/w/novak-design/settings/issuing-entity");
  await page.getByText("Address books", { exact: true }).click();
  await page.getByRole("button", { name: "Connect address book" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("HTTPS URL").fill(book.url);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
  await page.getByLabel("Name", { exact: true }).fill(`${name} updated`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: `Edit ${name} updated` }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("button", { name: `Edit ${name} updated` })).toHaveCount(0);
});

browserTest?.(
  "keeps keyboard focus after loading the last page of external contacts",
  async ({ page }) => {
    await page.route("**/address-books", (route) => route.fulfill({ json: [book] }));
    await page.route(cardsPath, (route) => {
      const more = new URL(route.request().url()).searchParams.has("cursor");
      return route.fulfill({
        json: {
          items: [card(more ? "Second contact" : "First contact")],
          nextCursor: more ? null : "next",
        },
      });
    });
    await page.goto("/w/novak-design/contacts");
    await page.getByRole("button", { name: "Browse address books" }).click();
    await page.getByText("Directory", { exact: true }).click();
    const next = page.getByRole("button", { name: "Load more contacts" });
    await next.focus();
    await next.press("Enter");
    await expect(page.getByText("Second contact", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "All contacts loaded" })).toBeFocused();
  },
);
