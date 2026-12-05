import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapVerifiedUser,
  bootstrapWorkspace,
  openSignedInContext,
} from "../helpers/bootstrap";
import { CompanyLookupSchema, decodeJson, IdRevisionSchema, IdSchema } from "../helpers/decode";

const env = loadE2EEnvironment();

test.describe("Group 6: Contacts (live ARES), Address Books & Price List", () => {
  test("6.1–6.4 live ARES lookup, manual foreign contact, archive, price list CRUD & search without remount", async ({
    browser,
  }) => {
    const user = await bootstrapVerifiedUser(env, "contacts-pricelist");
    const ws = await bootstrapWorkspace(user, {
      name: `Contacts & Catalog ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      await test.step("6.1 live Czech ARES lookup (IČO 27082440 - Alza.cz) and create contact", async () => {
        const aresRes = await user.api.get("/api/v1/registry/companies/27082440");
        expect(aresRes.ok(), `ARES lookup failed: ${await aresRes.text()}`).toBe(true);
        const company = await decodeJson(aresRes, CompanyLookupSchema);
        expect(company.ico).toBe("27082440");

        const createFromIco = await user.api.post(`/api/v1/workspaces/${ws.id}/contacts/from-ico`, {
          data: { ico: "27082440" },
        });
        expect(createFromIco.ok(), `from-ico failed: ${await createFromIco.text()}`).toBe(true);
      });

      await test.step("6.2 & 6.3 create manual foreign contact, edit & archive", async () => {
        const createRes = await user.api.post(`/api/v1/workspaces/${ws.id}/contacts`, {
          data: {
            name: "Acme GmbH",
            country: "DE",
            street: "Friedrichstrasse 1",
            city: "Berlin",
            postalCode: "10117",
            dic: "DE123456789",
            defaultCurrency: "EUR",
            defaultLanguage: "en",
            defaultDueDays: 30,
          },
        });
        expect(createRes.ok()).toBe(true);
        const contact = await decodeJson(createRes, IdRevisionSchema);

        const updateRes = await user.api.put(`/api/v1/workspaces/${ws.id}/contacts/${contact.id}`, {
          data: {
            expectedRevision: contact.revision,
            name: "Acme Deutschland GmbH",
            country: "DE",
            street: "Friedrichstrasse 1",
            city: "Berlin",
            postalCode: "10117",
            dic: "DE123456789",
            defaultCurrency: "EUR",
            defaultLanguage: "en",
            defaultDueDays: 30,
          },
        });
        expect(updateRes.ok()).toBe(true);

        const archiveRes = await user.api.post(
          `/api/v1/workspaces/${ws.id}/contacts/${contact.id}/archive`,
        );
        expect(archiveRes.ok()).toBe(true);

        await page.goto(`/w/${ws.slug}/contacts`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toBeVisible();
      });

      await test.step("6.4 price list CRUD and search input preserves focus", async () => {
        const itemRes = await user.api.post(`/api/v1/workspaces/${ws.id}/price-list`, {
          data: {
            name: "UX & Product Design",
            unit: "hod",
            unitPrice: "1800.00",
            currency: "CZK",
            vatRate: "21",
          },
        });
        expect(itemRes.ok(), `price list create failed: ${await itemRes.text()}`).toBe(true);
        const item = await decodeJson(itemRes, IdSchema);

        await page.goto(`/w/${ws.slug}/price-list`, { waitUntil: "domcontentloaded" });
        const search = page.getByRole("searchbox");
        await search.pressSequentially("UX");
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("UX");
        await search.press("Enter");
        await expect(page.locator("#main")).toContainText("UX & Product Design");

        const archiveItem = await user.api.post(
          `/api/v1/workspaces/${ws.id}/price-list/${item.id}/archive`,
        );
        expect(archiveItem.ok()).toBe(true);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
