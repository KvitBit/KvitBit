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

test.use({ locale: "en", reducedMotion: "reduce" });

test("opens address-book settings from the workspace settings tabs", async ({ page }) => {
  await page.route("**/address-books", (route) => route.fulfill({ json: [book] }));
  await page.goto("/w/novak-design/settings/issuing-entity");
  await page.getByText("Address books", { exact: true }).click();
  await expect(page.getByText("Directory", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect address book" })).toBeEnabled();
});

test("keeps keyboard focus after loading the last page of external contacts", async ({ page }) => {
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
});
