// biome-ignore-all lint/correctness/noNodejsModules: Playwright runs this test file in Node.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const postHogRecord = Schema.Struct({
  event: Schema.String,
  properties: Schema.Record(Schema.String, Schema.Unknown),
});
const postHogUpload = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ batch: Schema.Array(postHogRecord) }), postHogRecord]),
  ),
);

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const saveProfileLabelPattern = /^(Save profile|Uložit profil)$/;
const scheduleTaxRegimePattern = /^(Schedule regime change|Naplánovat změnu režimu)$/;
const addBankAccountPattern = /^(Add bank account|Přidat bankovní účet)$/;
const inviteMemberPattern = /^(Invite member|Pozvat člena)$/;
const changePasswordPattern = /^(Change password|Změnit heslo)$/;
const addReminderOffsetPattern = /^(Add day|Přidat den)$/;
const addSeriesPattern = /^(Add series|Přidat řadu)$/;
const apiKeysTabPattern = /API keys|API klíče/;
const createApiKeyPattern = /^(Create API key|Vytvořit API klíč)$/;
const exportExportovatPattern = /^(Export|Exportovat)$/;
const posthogPhPattern = /posthog|^ph_/i;
const kvitbitPattern = /Kvitbit/;
const sendEmailPattern = /^(Send email|Odeslat e-mailem)$/;
const sendSubmitPattern = /^(Send|Odeslat)$/;

const androidNotPublishedPattern = /No Android release has been published yet|Zatím nebyla vydána/;
const appTitlePattern = /Kvitbit/;
const privacyAnchorPattern = /\/legal\/privacy#main$/;
const rootPathPattern = /\/$/;
const priceListPathPattern = /\/price-list$/;
const filteredPriceListPattern = /\/price-list\?text=UX&archived=1$/;
const retryLabelPattern = /Try again|Retry|Zkusit znovu/i;
const nonEmptyPattern = /.+/;
const termsPathPattern = /\/legal\/terms$/;
const currentInvoiceHeadingPattern = /Current invoice$/;
const earlierInvoiceHeadingPattern = /Earlier invoice$/;
const overdueLabelPattern = /^(Overdue|Po splatnosti)$/;

const webMcpChunkPattern = /\/assets\/tools-[^/]+\.js$/;
const mcpLinkPattern = /MCP/;
const mcpDocsPathPattern = /\/docs\/mcp$/;
const mcpSiteInfoPattern = /kvitbit_get_site_info/;
const mcpDraftToolPattern = /kvitbit_create_invoice_draft/;
const mcpPageContextPattern = /kvitbit_get_page_context/;

const DEMO_WS = "novak-design";
const paths = Effect.runSync(Path.Path.pipe(Effect.provide(Path.layer)));
const renderFixture = promisify(execFile);
const hydrationFixture = Schema.fromJsonString(
  Schema.Struct({ html: Schema.String, hydration: Schema.String }),
);
const renderForHydration = async (path: string) => {
  const { stdout } = await renderFixture(
    "bun",
    [
      "--preload",
      "@kvitbit/effect-ui-jsx/preload",
      paths.resolve(import.meta.dirname, "render.ts"),
      path,
    ],
    { cwd: paths.resolve(import.meta.dirname, ".."), encoding: "utf8" },
  );
  return Effect.runSync(Schema.decodeEffect(hydrationFixture)(stdout));
};

const attachErrorGuards = (page: Page) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`${msg.text()} (${msg.location().url})`);
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  return {
    assertClean: () => {
      expect(consoleErrors, `console errors: ${Arr.join(consoleErrors, "; ")}`).toEqual([]);
      expect(pageErrors, `page errors: ${Arr.join(pageErrors, "; ")}`).toEqual([]);
    },
  };
};

/** Landing is signed-out only; the demo fixtures sign every visitor in. */
const signOutVisitor = (page: Page, signedOut: () => boolean = () => true) =>
  page.route("**/api/auth/get-session", (route) =>
    signedOut() ? route.fulfill({ json: null }) : route.continue(),
  );

const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const measureBottomNavLayout = (page: Page) =>
  page.evaluate(() => {
    const nav = document.querySelector('[data-slot="bottom-nav"]');
    const main = document.querySelector("#main");
    const lastLink = document.querySelector('#main a[href="/account/danger"]');
    const lastCard = document.querySelector("#main > div > section:last-of-type");
    if (nav === null || main === null || lastLink === null || lastCard === null) return null;
    const style = getComputedStyle(nav);
    const navRect = nav.getBoundingClientRect();
    return {
      position: style.position,
      bottom: style.bottom,
      navTop: navRect.top,
      navBottom: navRect.bottom,
      mainBottom: main.getBoundingClientRect().bottom,
      lastLinkBottom: lastLink.getBoundingClientRect().bottom,
      lastCardBottom: lastCard.getBoundingClientRect().bottom,
      viewportHeight: window.innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });

const sampleMarkInk = (img: Locator) =>
  img.evaluate((node) => {
    if (!(node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0)) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return null;
    ctx.drawImage(node, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0, 0, 64, 64).data;
    let opaquePixels = 0;
    let totalLuma = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if ((pixels[i + 3] ?? 0) > 200) {
        opaquePixels += 1;
        totalLuma += ((pixels[i] ?? 0) + (pixels[i + 1] ?? 0) + (pixels[i + 2] ?? 0)) / 3;
      }
    }
    return {
      src: new URL(node.src).pathname,
      opaquePixels,
      meanLuma: opaquePixels > 0 ? totalLuma / opaquePixels : -1,
    };
  });

const waitMarkInk = async (img: Locator) => {
  await expect.poll(() => sampleMarkInk(img)).not.toBeNull();
  return sampleMarkInk(img);
};

const expectFilledSegments = async (
  group: Locator,
  placement: "stretched" | "inline",
  equalWidths = false,
) => {
  await expect(group).toBeVisible();
  await group.page().evaluate(() => document.fonts.ready.then(() => undefined));
  const layout = await group.evaluate((control) => {
    const bounds = control.getBoundingClientRect();
    const container = control.closest('[data-slot="card-title"]') ?? control.parentElement;
    const buttons = Array.from(control.querySelectorAll("ui-segmented-control-item"), (button) => {
      const box = button.getBoundingClientRect();
      const label = document.createRange();
      label.selectNodeContents(button);
      const text = label.getClientRects().length > 0 ? label.getBoundingClientRect() : box;
      return {
        width: box.width,
        labelFits: text.left >= box.left - 0.5 && text.right <= box.right + 0.5,
        lineCount: label.getClientRects().length,
        horizontalOffset: (text.left + text.right - box.left - box.right) / 2,
        verticalOffset: (text.top + text.bottom - box.top - box.bottom) / 2,
      };
    });
    let buttonWidth = 0;
    for (const button of buttons) buttonWidth += button.width;
    return {
      buttons,
      containerSpace: (container?.clientWidth ?? 0) - bounds.width,
      unfilledWidth: control.clientWidth - buttonWidth,
      overflow: Math.max(
        -bounds.left,
        bounds.right - document.documentElement.clientWidth,
        control.scrollWidth - control.clientWidth,
      ),
    };
  });
  expect(layout.buttons.length).toBeGreaterThan(1);
  expect(Math.abs(layout.unfilledWidth), "unfilled width inside the selector").toBeLessThan(1);
  expect(layout.overflow, "horizontal overflow").toBeLessThan(1);
  const containerSpaceFits =
    placement === "stretched" ? Math.abs(layout.containerSpace) < 1 : layout.containerSpace > 1;
  expect(containerSpaceFits, `${placement} container space: ${layout.containerSpace}`).toBe(true);
  const widths = Arr.map(layout.buttons, (button) => button.width);
  const widthDifference = Math.max(...widths) - Math.min(...widths);
  expect(widthDifference, "option width difference").toBeLessThan(
    equalWidths ? 2 : Number.POSITIVE_INFINITY,
  );
  for (const button of layout.buttons) {
    expect(button.labelFits, "label fits inside its button").toBe(true);
    expect(Math.abs(button.horizontalOffset), "horizontal label alignment").toBeLessThan(2);
    expect(Math.abs(button.verticalOffset), "vertical label alignment").toBeLessThan(2);
  }
  return layout.buttons;
};

// Guard so `bun test apps/web` (which scans *.spec.ts) does not invoke Playwright's test runner
// outside Node/Playwright; `bun run --cwd apps/web e2e` executes under Node where `Bun` is absent.
if (!("Bun" in globalThis)) {
  for (const locale of ["en", "cs"]) {
    test.describe(`segmented controls in ${locale}`, () => {
      test.use({ locale });

      test("fill their containers in forms", async ({ page }) => {
        const forms = [
          ["/account/appearance", 3],
          ["/oauth/consent?consent_id=demo", 1],
        ] as const;

        for (const [path, count] of forms) {
          await test.step(path, async () => {
            await page.goto(path);
            await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
            const groups = page.locator("ui-segmented-control");
            await expect(groups).toHaveCount(count);
            for (const group of await groups.all()) {
              await expectFilledSegments(group, "stretched");
            }
          });
        }

        await page.goto(`/w/${DEMO_WS}/settings/api-keys`);
        await page.getByRole("button", { name: createApiKeyPattern }).click();
        await expectFilledSegments(page.locator("ui-segmented-control"), "stretched");
      });

      test("keep inline controls compact and fill the export dialog selector", async ({ page }) => {
        await page.goto("/i/demo-unpaid-czk");
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
        await expectFilledSegments(page.locator("ui-segmented-control"), "inline");

        await page.goto(`/w/${DEMO_WS}/settings/branding`);
        await expectFilledSegments(page.locator("ui-segmented-control"), "inline");

        await page.goto(`/w/${DEMO_WS}/expenses/new?mode=edit`);
        await expectFilledSegments(
          page.locator('[data-slot="field"] > ui-segmented-control'),
          "stretched",
        );
        await expectFilledSegments(
          page.locator('[data-slot="card-actions"] > ui-segmented-control'),
          "inline",
        );

        await page.goto(`/w/${DEMO_WS}/reports/revenue?period=2026`);
        await expectFilledSegments(
          page.locator('[data-slot="report-controls"] ui-segmented-control'),
          "inline",
        );
        await page.getByRole("button", { name: exportExportovatPattern }).click();
        await expectFilledSegments(
          page.getByRole("dialog").locator("ui-segmented-control"),
          "stretched",
        );
      });
    });

    test.describe(`account profile layout in ${locale}`, () => {
      test.use({ locale });

      test("places Save profile in the Profile card header above the form grid", async ({
        page,
      }) => {
        await page.goto("/account/profile");
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));

        const card = page.locator('main [data-slot="card"]').first();
        const header = card.locator('[data-slot="card-title"]');
        const heading = header.locator("h2");
        const button = header.getByRole("button", { name: saveProfileLabelPattern });
        const formGrid = card.locator('[data-slot="form-grid"]');

        await expect(button).toBeVisible();
        const boxes = {
          card: await card.boundingBox(),
          heading: await heading.boundingBox(),
          button: await button.boundingBox(),
          formGrid: await formGrid.boundingBox(),
        };
        expect(boxes.card).not.toBeNull();
        expect(boxes.heading).not.toBeNull();
        expect(boxes.button).not.toBeNull();
        expect(boxes.formGrid).not.toBeNull();
        if (
          boxes.card === null ||
          boxes.heading === null ||
          boxes.button === null ||
          boxes.formGrid === null
        ) {
          return;
        }
        expect(boxes.button.x).toBeGreaterThan(boxes.heading.x + boxes.heading.width);
        expect(boxes.button.x + boxes.button.width).toBeLessThanOrEqual(
          boxes.card.x + boxes.card.width,
        );
        expect(boxes.formGrid.y - (boxes.button.y + boxes.button.height)).toBeGreaterThanOrEqual(8);
      });
    });

    test.describe(`card form actions layout in ${locale}`, () => {
      test.use({ locale });

      const measureCardFooterAction = async (
        page: Page,
        path: string,
        buttonName: RegExp,
      ): Promise<{
        readonly footerGap: number;
        readonly buttonGap: number;
        readonly rightEdgeDelta: number;
        readonly overflowsCard: boolean;
      }> => {
        await page.goto(path);
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));

        const button = page.getByRole("button", { name: buttonName });
        await expect(button).toBeVisible();
        const footer = page.locator('[data-slot="card-actions"]').filter({ has: button });
        const card = page.locator('main [data-slot="card"]').filter({ has: footer });
        const formGrid = card.locator('[data-slot="form-grid"]');

        const cardBox = await card.boundingBox();
        const gridBox = await formGrid.boundingBox();
        const footerBox = await footer.boundingBox();
        const buttonBox = await button.boundingBox();
        if (cardBox === null || gridBox === null || footerBox === null || buttonBox === null) {
          throw new Error(`Missing bounding boxes for card footer action on ${path}`);
        }
        return {
          footerGap: footerBox.y - (gridBox.y + gridBox.height),
          buttonGap: buttonBox.y - (gridBox.y + gridBox.height),
          rightEdgeDelta: Math.abs(buttonBox.x + buttonBox.width - (footerBox.x + footerBox.width)),
          overflowsCard: buttonBox.x + buttonBox.width > cardBox.x + cardBox.width,
        };
      };

      test("separates and right-aligns submit actions in form card footers", async ({ page }) => {
        const tax = await measureCardFooterAction(
          page,
          `/w/${DEMO_WS}/settings/tax-regime`,
          scheduleTaxRegimePattern,
        );
        const bank = await measureCardFooterAction(
          page,
          `/w/${DEMO_WS}/settings/bank-accounts`,
          addBankAccountPattern,
        );
        const team = await measureCardFooterAction(
          page,
          `/w/${DEMO_WS}/settings/team`,
          inviteMemberPattern,
        );
        const security = await measureCardFooterAction(
          page,
          "/account/security",
          changePasswordPattern,
        );
        for (const m of [tax, bank, team, security]) {
          expect(m.footerGap).toBeGreaterThanOrEqual(12);
          expect(m.buttonGap).toBeGreaterThanOrEqual(20);
          expect(m.rightEdgeDelta).toBeLessThanOrEqual(2);
          expect(m.overflowsCard).toBe(false);
        }
      });

      test("stacks reminder checkboxes vertically and aligns inline Add day button", async ({
        page,
      }) => {
        await page.goto(`/w/${DEMO_WS}/settings/reminders`);
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));

        await expect(page.locator("#kb-reminders-proformas")).toBeVisible();
        const cardBox = await page.locator('main [data-slot="card"]').first().boundingBox();
        const firstLabelBox = await page
          .locator("label", { has: page.locator("#kb-reminders-enabled") })
          .boundingBox();
        const firstBox = await page.locator("#kb-reminders-enabled").boundingBox();
        const secondBox = await page.locator("#kb-reminders-proformas").boundingBox();
        const inputBox = await page.locator("#kb-reminders-new-offset").boundingBox();
        const addBox = await page
          .getByRole("button", { name: addReminderOffsetPattern })
          .boundingBox();
        expect(cardBox).not.toBeNull();
        expect(firstLabelBox).not.toBeNull();
        expect(firstBox).not.toBeNull();
        expect(secondBox).not.toBeNull();
        expect(inputBox).not.toBeNull();
        expect(addBox).not.toBeNull();
        if (
          cardBox === null ||
          firstLabelBox === null ||
          firstBox === null ||
          secondBox === null ||
          inputBox === null ||
          addBox === null
        ) {
          return;
        }
        expect(firstLabelBox.width).toBeLessThan(cardBox.width - 32);
        expect(secondBox.y - (firstBox.y + firstBox.height)).toBeGreaterThanOrEqual(6);
        expect(addBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
        expect(
          Math.abs(inputBox.y + inputBox.height / 2 - (addBox.y + addBox.height / 2)),
        ).toBeLessThanOrEqual(2);
      });
    });
  }

  test.describe("segmented controls in narrow appearance fields", () => {
    test.use({ locale: "cs" });

    test("center wrapped Czech labels and keep single words intact", async ({ page }) => {
      await page.goto("/account/appearance");
      const mode = page.getByRole("radiogroup", { name: "Režim", exact: true });
      const contrast = page.getByRole("radiogroup", { name: "Kontrast", exact: true });
      // Exercise the settings grid's minimum track width in both viewport profiles.
      const grid = page.locator('[data-slot="form-grid"]').filter({ has: mode });
      await grid.evaluate((element) => {
        element.style.gridTemplateColumns = "repeat(auto-fit, 220px)";
      });

      const modes = await expectFilledSegments(mode, "stretched");
      expect(Arr.some(modes, (button) => button.lineCount > 1)).toBe(true);
      const contrasts = await expectFilledSegments(contrast, "stretched");
      expect(Arr.every(contrasts, (button) => button.lineCount === 1)).toBe(true);
    });
  });

  test.describe("workspace header brand mark", () => {
    test.use({ colorScheme: "dark", locale: "en" });

    test("renders light ink on dark headers and dark ink on light headers", async ({
      page,
    }, testInfo) => {
      const errors = attachErrorGuards(page);
      if (testInfo.project.name === "desktop") {
        await page.setViewportSize({ width: 830, height: 718 });
      }
      await page.goto(`/w/${DEMO_WS}`);

      const mark = page.locator("header").getByRole("img", { name: "Kvitbit" });
      const lightImg = mark.locator("img.kb-only-light");
      const darkImg = mark.locator("img.kb-only-dark");

      await expect(darkImg).toBeVisible();
      await expect(lightImg).toBeHidden();
      const systemDark = await waitMarkInk(darkImg);
      expect(systemDark?.src).toBe("/assets/brand/kvitbit-mark-dark.svg");
      expect(systemDark?.opaquePixels).toBeGreaterThan(0);
      expect(systemDark?.meanLuma).toBeGreaterThan(240);

      await selectUiOption(page.locator("#kb-mode"), "light");
      await expect(lightImg).toBeVisible();
      await expect(darkImg).toBeHidden();
      const explicitLight = await waitMarkInk(lightImg);
      expect(explicitLight?.src).toBe("/assets/brand/kvitbit-mark-light.svg");
      expect(explicitLight?.opaquePixels).toBeGreaterThan(0);
      expect(explicitLight?.meanLuma).toBeGreaterThanOrEqual(10);
      expect(explicitLight?.meanLuma).toBeLessThanOrEqual(30);

      await selectUiOption(page.locator("#kb-mode"), "dark");
      await expect(darkImg).toBeVisible();
      await expect(lightImg).toBeHidden();
      const explicitDark = await waitMarkInk(darkImg);
      expect(explicitDark?.src).toBe("/assets/brand/kvitbit-mark-dark.svg");
      expect(explicitDark?.meanLuma).toBeGreaterThan(240);

      errors.assertClean();
    });
  });

  const exerciseWorkspaceSwitcher = async (page: Page) => {
    const switcher = page.getByTestId("workspace-switcher");
    await switcher.click();
    await expect(switcher).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(switcher).toHaveAttribute("aria-expanded", "false");
  };

  test.describe("web smoke journeys (demo mode)", () => {
    test("sends only cookieless pageviews after a single startup config request", async ({
      page,
    }) => {
      const host = "/_kvb";
      let configRequests = 0;
      const uploads: (typeof postHogRecord.Type)[] = [];
      // Exercise actual ingestion while keeping PostHog's bot filter enabled in production.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => false });
        Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
      });
      await page.route("**/api/v1/config", async (route) => {
        configRequests += 1;
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: {
            ...(await response.json()),
            analytics: { posthog: { apiKey: "phc_smoke", host } },
          },
        });
      });
      await page.route(`**${host}/**`, async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
          const data = request.postDataBuffer();
          if (data === null) throw new Error("PostHog request has no body");
          const formData = new URLSearchParams(data.toString()).get("data");
          const body =
            data[0] === 0x1f
              ? gunzipSync(data).toString()
              : formData !== null && formData !== ""
                ? Buffer.from(formData, "base64").toString()
                : data.toString();
          const payload = Result.getOrThrow(postHogUpload(body));
          uploads.push(...("batch" in payload ? payload.batch : [payload]));
        }
        await route.fulfill({
          json: { status: 1 },
          headers: { "access-control-allow-origin": "*" },
        });
      });

      await signOutVisitor(page);
      await page.goto("/?email=private@example.test#private");
      await expect.poll(() => uploads.length).toBe(1);
      await page.locator('a[href="/legal/privacy"]').first().click();
      await expect.poll(() => uploads.length).toBe(2);
      expect(configRequests).toBe(1);

      const origin = new URL(page.url()).origin;
      expect(Arr.map(uploads, ({ event, properties }) => ({ event, properties }))).toEqual(
        Arr.map(["/", "/legal/privacy"], (path) => ({
          event: "$pageview",
          properties: {
            $current_url: origin + path,
            $pathname: path,
            token: "phc_smoke",
            distinct_id: "$posthog_cookieless",
            $cookieless_mode: true,
            $process_person_profile: false,
            $geoip_disable: true,
          },
        })),
      );
      expect(await page.context().cookies()).toEqual([]);
      expect(
        await page.evaluate((pattern) => {
          const matcher = new RegExp(pattern);
          const keys: string[] = [];
          for (const storage of [localStorage, sessionStorage]) {
            for (let index = 0; index < storage.length; index++) {
              const key = storage.key(index);
              if (key !== null && matcher.test(key)) keys.push(key);
            }
          }
          return keys;
        }, posthogPhPattern.source),
      ).toEqual([]);
    });

    test("navigates public routes with clean rendering and zero errors", async ({ page }) => {
      const errors = attachErrorGuards(page);
      const publicPaths = [
        "/",
        "/legal/terms",
        "/legal/privacy",
        "/sign-in",
        "/sign-up",
        "/android",
      ];

      await Effect.forEach(
        publicPaths,
        (path) =>
          Effect.promise(async () => {
            await page.goto(path, { waitUntil: "domcontentloaded" });
            const root = page.locator(".kb-root");
            await expect(root).toBeVisible();
            await expect(page.locator("#kb-theme-vars")).toBeAttached();
            await expect(page.locator("#main")).toBeVisible();
            await expect(page).toHaveTitle(appTitlePattern);
          }),
        { concurrency: 1, discard: true },
      ).pipe(Effect.runPromise);

      errors.assertClean();
    });

    test("sign-in method buttons stay single-line and adapt across mobile and wider viewports", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      const cases = [
        {
          locale: "en",
          labels: ["Passkey", "Email link"],
          passwordLabel: "Password",
        },
        {
          locale: "cs",
          labels: ["Přístupový klíč", "Odkaz e-mailem"],
          passwordLabel: "Heslo",
        },
      ] as const;

      await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
      const viewport = page.viewportSize();
      const isWide = (viewport?.width ?? 0) >= 640;

      for (const style of ["elegant", "cozy"] as const) {
        for (const { locale, labels, passwordLabel } of cases) {
          await page.evaluate(
            (prefs) => globalThis.localStorage.setItem("kvitbit.prefs", prefs),
            encodeJson({
              locale,
              style,
              mode: "system",
              contrast: "standard",
              theme: { _tag: "Preset", id: "graphite_atelier" },
            }),
          );
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.evaluate(() => document.fonts.ready);
          await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);
          await expect(page.locator(".kb-root")).toHaveAttribute("data-style", style);

          const rail = page.locator('[data-slot="auth-brand-rail"]');
          expect(await rail.isVisible()).toBe(isWide);

          const large = page.locator('[data-slot="auth-methods-large"] button');
          await expect(large.nth(0)).toHaveText(labels[0]);
          await expect(large.nth(1)).toHaveText(labels[1]);

          const layout = await page.locator('[data-slot="auth-methods-large"]').evaluate((el) => {
            const btns = [...el.querySelectorAll("button")];
            return Array.from(btns, (btn) => {
              const rect = btn.getBoundingClientRect();
              return {
                text: btn.textContent ?? "",
                top: Math.round(rect.top),
                overflowX: btn.scrollWidth > btn.clientWidth + 1,
              };
            });
          });

          for (const item of layout) {
            expect(item.overflowX, `${style}/${locale} "${item.text}" overflowed`).toBe(false);
          }
          const topDelta = Math.abs((layout[1]?.top ?? 0) - (layout[0]?.top ?? 0));
          expect(topDelta <= 2).toBe(isWide);

          await page.getByTestId("auth-method-magic-link").click();
          await expect(page.getByTestId("auth-method-password")).toHaveText(passwordLabel);
        }
      }

      errors.assertClean();
    });

    test("onboarding numbering step groups each series with its pattern, starting number, and preview", async ({
      page,
    }, testInfo) => {
      const errors = attachErrorGuards(page);

      for (const locale of ["en", "cs"] as const) {
        await page.goto("/onboarding?step=4", { waitUntil: "domcontentloaded" });
        await page.evaluate(
          (prefs) => globalThis.localStorage.setItem("kvitbit.prefs", prefs),
          encodeJson({
            locale,
            style: "elegant",
            mode: "dark",
            contrast: "standard",
            theme: { _tag: "Preset", id: "graphite_atelier" },
          }),
        );
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator(".kb-root")).toHaveAttribute("lang", locale);

        const ledger = page.locator('[data-slot="series-ledger"]');
        const rows = ledger.locator('[data-slot="series-row"]');
        await expect(rows).toHaveCount(3);

        const geometry = await page.evaluate(() => {
          const card = document.querySelector('[data-slot="onboarding"] [data-slot="card"]');
          const defaults = document.querySelector('[data-slot="onboarding-defaults"]');
          const rowEls = [...document.querySelectorAll('[data-slot="series-row"]')];
          const cardBox = card?.getBoundingClientRect();
          const defaultsBox = defaults?.getBoundingClientRect();
          const ledgerBox = document
            .querySelector('[data-slot="series-ledger"]')
            ?.getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            defaultsBelowLedger:
              defaultsBox !== undefined &&
              ledgerBox !== undefined &&
              defaultsBox.top >= ledgerBox.bottom,
            rows: Array.from(rowEls, (row) => {
              const title = row
                .querySelector('[data-slot="series-row-title"]')
                ?.getBoundingClientRect();
              const pattern = row
                .querySelector('input[id^="onb-pattern-"]')
                ?.getBoundingClientRect();
              const start = row.querySelector('input[id^="onb-start-"]')?.getBoundingClientRect();
              const preview = row
                .querySelector('[data-slot="series-row-preview"]')
                ?.getBoundingClientRect();
              const box = row.getBoundingClientRect();
              return {
                top: box.top,
                bottom: box.bottom,
                fitsCard:
                  cardBox !== undefined &&
                  box.left >= cardBox.left - 1 &&
                  box.right <= cardBox.right + 1,
                sameDesktopLine:
                  title !== undefined &&
                  pattern !== undefined &&
                  start !== undefined &&
                  preview !== undefined &&
                  Math.abs(pattern.top - start.top) <= 2 &&
                  Math.abs((title.top + title.bottom) / 2 - (pattern.top + pattern.bottom) / 2) <=
                    16 &&
                  Math.abs((preview.top + preview.bottom) / 2 - (start.top + start.bottom) / 2) <=
                    16,
                patternAndStartAligned:
                  pattern !== undefined &&
                  start !== undefined &&
                  Math.abs(pattern.top - start.top) <= 2 &&
                  start.left >= pattern.right,
              };
            }),
          };
        });

        expect(geometry.overflow, `${locale} page overflow`).toBeLessThanOrEqual(1);
        expect(geometry.defaultsBelowLedger, `${locale} defaults below series ledger`).toBe(true);
        for (let i = 0; i < geometry.rows.length; i += 1) {
          const row = geometry.rows[i];
          if (row === undefined) throw new Error("Missing row geometry");
          expect(row.fitsCard, `${locale} row ${i} fits card`).toBe(true);
          expect(row.patternAndStartAligned, `${locale} row ${i} pattern and start paired`).toBe(
            true,
          );
          expect(
            testInfo.project.name !== "desktop" || row.sameDesktopLine,
            `${locale} row ${i} single horizontal ledger row`,
          ).toBe(true);
          const previousBottom = geometry.rows[i - 1]?.bottom ?? Number.NEGATIVE_INFINITY;
          expect(row.top, `${locale} row ${i} below previous row`).toBeGreaterThanOrEqual(
            previousBottom - 1,
          );
        }
      }

      // Live per-series preview updates independently and flags invalid entries inline.
      await page.locator("#onb-pattern-proforma").fill("PRO-YY-NNN");
      await page.locator("#onb-start-proforma").fill("15");
      await expect(page.locator("#onb-series-preview-proforma")).toContainText("PRO-26-015");
      await expect(page.locator("#onb-series-preview-proforma")).toContainText("PRO-26-016");
      await expect(page.locator("#onb-series-preview-invoice")).toContainText("2026-0001");

      await page.locator("#onb-start-credit_note").fill("0");
      await expect(page.locator("#onb-start-credit_note")).toHaveAttribute("aria-invalid", "true");
      await expect(
        page.locator('#onb-series-preview-credit_note [data-slot="series-row-error"]'),
      ).toBeVisible();

      errors.assertClean();
    });

    test("opens the expense file picker from drop zone padding and the keyboard", async ({
      page,
    }) => {
      await page.goto(`/w/${DEMO_WS}/expenses`);
      const dropzone = page.locator('[data-slot="dropzone"]');
      const input = dropzone.locator('input[type="file"]');

      const [pointerChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        dropzone.click({ position: { x: 8, y: 8 } }),
      ]);
      expect(pointerChooser.isMultiple()).toBe(true);

      await input.focus();
      const [keyboardChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.keyboard.press("Enter"),
      ]);
      expect(keyboardChooser.isMultiple()).toBe(true);
    });

    test("navigates workspace routes with responsive chrome and zero errors", async ({
      page,
    }, testInfo) => {
      const errors = attachErrorGuards(page);
      const workspacePaths = [
        `/w/${DEMO_WS}`,
        `/w/${DEMO_WS}/documents`,
        `/w/${DEMO_WS}/templates`,
        `/w/${DEMO_WS}/expenses`,
        `/w/${DEMO_WS}/contacts`,
        `/w/${DEMO_WS}/price-list`,
        `/w/${DEMO_WS}/reports/revenue?period=2026`,
        `/w/${DEMO_WS}/settings/issuing-entity`,
      ];

      for (const path of workspacePaths) {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect(page.locator(".kb-root")).toBeVisible();
        await expect(page.locator("#kb-theme-vars")).toBeAttached();
        await expect(page.locator("#main")).toBeVisible();
        await expect(page).toHaveTitle(kvitbitPattern);

        const navigation = testInfo.project.name === "desktop" ? "sidebar" : "bottom-nav";
        await expect(page.locator(`[data-slot="${navigation}"]`)).toBeVisible();
      }

      errors.assertClean();
    });

    test("previews the email on the server before sending a document", async ({ page }) => {
      await page.goto(`/w/${DEMO_WS}/documents/0193a000-0000-7000-8000-000000000259`);
      await page.getByRole("button", { name: sendEmailPattern }).click();
      const dialog = page.locator("#dlg-send");
      const submit = dialog.getByRole("button", { name: sendSubmitPattern });
      await expect(dialog).toContainText("2026-0041.pdf");
      await expect(submit).toBeEnabled();

      await page.locator("#send-to").fill("ucetni@example.test");
      await expect(dialog).toContainText("ucetni@example.test");
      await expect(submit).toBeEnabled();
      await submit.click();
      await expect(dialog).toBeHidden();
    });

    test("settles SPA navigation with anchor focus, an announcement, and Back scroll", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      await signOutVisitor(page);
      await page.goto("/");
      const privacy = page.locator('footer a[href^="/legal/privacy"]');
      await privacy.evaluate((link) => {
        link.setAttribute("href", "/legal/privacy#main");
        globalThis.document.body.dataset["navigationProbe"] = "same-document";
      });
      await privacy.scrollIntoViewIfNeeded();
      const originalScroll = await page.evaluate(() => window.scrollY);
      expect(originalScroll).toBeGreaterThan(0);
      await privacy.click();

      await expect(page).toHaveURL(privacyAnchorPattern);
      await expect(page.locator("#main")).toBeFocused();
      await expect(
        page.locator('body > div[aria-live="assertive"]:not([data-ui-sdk-announcer])'),
      ).toHaveText(appTitlePattern);
      await expect(page.locator("body")).toHaveAttribute("data-navigation-probe", "same-document");

      await page.goBack();
      await expect(page).toHaveURL(rootPathPattern);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(originalScroll);
      errors.assertClean();
    });

    test("applies a price-list search without remounting on input", async ({ page }) => {
      const errors = attachErrorGuards(page);
      await page.goto(`/w/${DEMO_WS}/price-list/`);
      await expect(page).toHaveURL(priceListPathPattern);
      const input = page.getByRole("searchbox");
      const archived = page.locator("#pricelist-include-archived");
      await archived.check();
      await input.pressSequentially("UX");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("UX");
      await expect(archived).toBeChecked();
      await expect(page).toHaveURL(priceListPathPattern);

      await input.press("Enter");
      await expect(page).toHaveURL(filteredPriceListPattern);
      await expect(page.getByRole("cell", { name: "UX & produktový design" })).toBeVisible();
      await expect(archived).toBeChecked();

      await page.goBack();
      await expect(input).toHaveValue("");
      await page.goForward();
      await expect(input).toHaveValue("UX");
      await expect(archived).toBeChecked();
      errors.assertClean();
    });

    test("returns to a filtered Price List after signing in from a deep link", async ({ page }) => {
      const errors = attachErrorGuards(page);
      const destination = `/w/${DEMO_WS}/price-list?text=UX&archived=1`;
      let authenticated = false;
      await page.route("**/api/auth/get-session", (route) =>
        authenticated ? route.continue() : route.fulfill({ json: null }),
      );
      await page.route("**/api/auth/sign-in/email", async (route) => {
        const response = await route.fetch();
        authenticated = response.ok();
        await route.fulfill({ response });
      });

      await page.goto(destination);
      await expect(page).toHaveURL(
        (url) => url.pathname === "/sign-in" && url.searchParams.get("returnTo") === destination,
      );
      await page.locator("#auth-signin-email").fill("demo@example.com");
      await page.locator("#auth-signin-password").fill("example-password");
      await page.getByTestId("auth-signin-submit").click();

      await expect(page).toHaveURL(destination);
      await expect(page.getByRole("searchbox")).toHaveValue("UX");
      await expect(page.locator("#pricelist-include-archived")).toBeChecked();
      await expect(page.getByRole("cell", { name: "UX & produktový design" })).toBeVisible();
      errors.assertClean();
    });

    for (const [kind, callback, destination] of [
      ["default", "/sign-in?magic=complete", `/w/${DEMO_WS}`],
      ["explicit", `/w/${DEMO_WS}/documents?kind=invoice`, `/w/${DEMO_WS}/documents?kind=invoice`],
    ] as const) {
      test(`recovers the ${kind} magic-link arrival after membership lookup is unavailable`, async ({
        page,
      }) => {
        let failed = false;
        await page.route(
          (url) => url.pathname === "/api/v1/workspaces",
          async (route) => {
            if (route.request().method() !== "GET" || failed) return route.continue();
            failed = true;
            await route.fulfill({ status: 503, json: { _tag: "Unavailable" } });
          },
        );
        await page.goto(callback);
        await expect(page.locator("#main").getByRole("alert")).toBeVisible();
        await expect(page).toHaveURL(callback);
        await page.getByRole("button", { name: retryLabelPattern }).click();
        await expect(page).toHaveURL(destination);
        await expect(page.locator("#main h1")).toBeVisible();
        await expect(page.locator("#main").getByRole("alert")).toHaveCount(0);
      });
    }

    test("replaces / with the dashboard for a signed-in visitor without a Back loop", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      await page.goto("/legal/terms");
      await expect(page.locator("#main h1")).toBeVisible();
      await page.goto("/");
      await expect(page).toHaveURL(`/w/${DEMO_WS}`);
      await expect(page.locator("#main h1")).toBeVisible();
      await expect(page.locator('[data-slot="landing"]')).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem("kvitbit.last-workspace"))).toBe(
        DEMO_WS,
      );

      await page.goBack();
      await expect(page).toHaveURL(termsPathPattern);
      await page.goForward();
      await expect(page).toHaveURL(`/w/${DEMO_WS}`);
      errors.assertClean();
    });

    test("sends in-app navigation to / to the last active Workspace", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("kvitbit.last-workspace", "jana-osvc"));
      const errors = attachErrorGuards(page);
      await page.goto("/legal/terms");
      await expect(page.locator("#main h1")).toBeVisible();
      await expect(page.locator('header a[aria-label="Kvitbit"]')).toHaveAttribute(
        "href",
        "/w/jana-osvc",
      );
      await page.locator('#main a[href="/"]').click();
      await expect(page).toHaveURL("/w/jana-osvc");
      await expect(page.locator("#main h1")).toBeVisible();
      await expect(page.locator('[data-slot="landing"]')).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(termsPathPattern);
      errors.assertClean();
    });

    test("sends a signed-in visitor without a Workspace from / to onboarding", async ({ page }) => {
      await page.route(
        (url) => url.pathname === "/api/v1/workspaces",
        (route) =>
          route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue(),
      );
      await page.goto("/");
      await expect(page).toHaveURL("/onboarding");
      await expect(page.locator('[data-slot="landing"]')).toHaveCount(0);
    });

    test("keeps Landing for a signed-out visitor of /", async ({ page }) => {
      const errors = attachErrorGuards(page);
      await signOutVisitor(page);
      const response = await page.goto("/");
      expect(response?.status()).toBe(200);
      await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
      await expect(page).toHaveURL(rootPathPattern);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      errors.assertClean();
    });

    test("toggles light/dark colour mode and locale cleanly", async ({ page }) => {
      const errors = attachErrorGuards(page);
      await page.goto(`/w/${DEMO_WS}`, { waitUntil: "domcontentloaded" });

      const root = page.locator(".kb-root");
      const modeSelect = page.locator("#kb-mode");
      const localeSelect = page.locator("#kb-locale");

      await expect(modeSelect).toBeVisible();
      await selectUiOption(modeSelect, "dark");
      await expect(root).toHaveAttribute("data-theme", "dark");

      await selectUiOption(modeSelect, "light");
      await expect(root).toHaveAttribute("data-theme", "light");

      await selectUiOption(modeSelect, "system");
      await expect(root).not.toHaveAttribute("data-theme", nonEmptyPattern);

      await expect(localeSelect).toBeVisible();
      await selectUiOption(localeSelect, "en");
      await expect(root).toHaveAttribute("lang", "en");

      await selectUiOption(localeSelect, "cs");
      await expect(root).toHaveAttribute("lang", "cs");

      errors.assertClean();
    });

    test("toggles Elegant and Cozy styles and persists across reload", async ({ page }) => {
      const errors = attachErrorGuards(page);
      await page.goto("/account/appearance", { waitUntil: "domcontentloaded" });

      const root = page.locator(".kb-root");
      const cozy = page.getByRole("radio", { name: "Cozy", exact: true });
      const elegant = page.getByRole("radio", { name: "Elegant", exact: true });

      await expect(cozy).toBeVisible();
      await cozy.click();
      await expect(root).toHaveAttribute("data-style", "cozy");
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(root).toHaveAttribute("data-style", "cozy");
      await expect(cozy).toHaveAttribute("aria-checked", "true");

      await elegant.click();
      await expect(root).toHaveAttribute("data-style", "elegant");
      errors.assertClean();
    });

    test("aligns the custom colour Apply button with its input across hint and error states", async ({
      page,
    }, testInfo) => {
      const errors = attachErrorGuards(page);
      if (testInfo.project.name === "desktop") {
        await page.setViewportSize({ width: 830, height: 718 });
      }
      await page.goto("/account/appearance", { waitUntil: "domcontentloaded" });

      const rectOf = (locator: Locator) =>
        locator.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return {
            top: box.top,
            bottom: box.bottom,
            left: box.left,
            right: box.right,
            height: box.height,
          };
        });

      const seedInput = page.locator("#kb-account-seed");
      const applyButton = page.getByRole("button", { name: "Apply", exact: true });
      const hint = page.locator("#kb-account-seed-hint");

      await expect(seedInput).toBeVisible();
      await expect(applyButton).toBeVisible();
      await expect(hint).toBeVisible();

      const inputBox = await rectOf(seedInput);
      const buttonBox = await rectOf(applyButton);
      const hintBox = await rectOf(hint);

      expect(buttonBox.left).toBeGreaterThanOrEqual(inputBox.right);
      expect(Math.abs(buttonBox.top - inputBox.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(buttonBox.bottom - inputBox.bottom)).toBeLessThanOrEqual(1);
      expect(hintBox.top).toBeGreaterThanOrEqual(inputBox.bottom);
      expect(hintBox.top).toBeGreaterThanOrEqual(buttonBox.bottom);

      await page.locator('[name="kb-account-seed"] ui-field-label').click();
      await expect(seedInput).toBeFocused();

      await seedInput.fill("not-a-hex");
      await applyButton.click();

      const error = page.locator("#kb-account-seed-error");
      await expect(error).toBeVisible();
      const inputBoxErr = await rectOf(seedInput);
      const buttonBoxErr = await rectOf(applyButton);
      const errorBox = await rectOf(error);

      expect(Math.abs(buttonBoxErr.top - inputBoxErr.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(buttonBoxErr.bottom - inputBoxErr.bottom)).toBeLessThanOrEqual(1);
      expect(Math.abs(buttonBoxErr.top - buttonBox.top)).toBeLessThanOrEqual(1);
      expect(errorBox.top).toBeGreaterThanOrEqual(inputBoxErr.bottom);
      expect(errorBox.top).toBeGreaterThanOrEqual(buttonBoxErr.bottom);

      await seedInput.fill("#1D4ED8");
      await applyButton.click();
      await expect(error).toHaveCount(0);
      await expect(hint).toBeVisible();

      errors.assertClean();
    });

    test("hydrates server-rendered shell nodes and handles input through the browser entry", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      const path = `/w/${DEMO_WS}`;
      const rendered = await renderForHydration(path);
      const state = Str.replaceAll("<", "\\u003c")(rendered.hydration);
      await page.route(
        (url) => url.pathname === path,
        async (route) => {
          const response = await route.fetch();
          const html = Str.replace(
            '<div id="root"></div>',
            `<div id="root">${rendered.html}</div>
           <script type="application/json" id="kb-state">${state}</script>
           <script>window.kbServerControl = globalThis.document.querySelector("#kb-locale")</script>`,
          )(await response.text());
          await route.fulfill({ response, body: html });
        },
      );
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const locale = page.locator("#kb-locale");
      await expect(locale).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              Reflect.get(globalThis, "kbServerControl") ===
              globalThis.document.querySelector("#kb-locale"),
          ),
        )
        .toBe(true);
      await selectUiOption(locale, "en");
      await expect(page.locator(".kb-root")).toHaveAttribute("lang", "en");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      expect(
        await page.evaluate(
          () =>
            Reflect.get(globalThis, "kbServerControl") ===
            globalThis.document.querySelector("#kb-locale"),
        ),
      ).toBe(true);
      errors.assertClean();
    });

    test("hydrates compiled dist-ssr preloaded /android markup without redundant release fetch", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      const { stdout } = await renderFixture(
        "bun",
        [
          "-e",
          `import { renderSsr } from "./dist-ssr/entry-server.js";
           const out = await renderSsr({
             path: "/android",
             today: "2026-11-29",
             acceptLanguage: "en",
             session: { _tag: "Anonymous" },
             initialData: {
               _tag: "AndroidRelease",
               release: {
                 version: "2.1.0",
                 versionCode: 20100,
                 releasedAt: "2026-11-29T10:00:00.000Z",
                 apkUrl: "/api/mobile/releases/2.1.0/apk",
                 apkSha256: "a".repeat(64),
                 sizeBytes: 5120000,
                 signingCertSha256: "AA:BB:CC",
                 minAndroidSdk: 28,
                 obtainiumUrl: "https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2Fkvitbit",
               },
             },
           });
           process.stdout.write(JSON.stringify({ html: out.html, hydration: out.hydration }));`,
        ],
        { cwd: paths.resolve(import.meta.dirname, ".."), encoding: "utf8" },
      );
      const rendered = Effect.runSync(Schema.decodeEffect(hydrationFixture)(stdout));
      const state = Str.replaceAll("<", "\\u003c")(rendered.hydration);
      let releaseRequests = 0;
      await page.route("**/api/mobile/releases/latest", async (route) => {
        releaseRequests += 1;
        await route.continue();
      });
      await page.route(
        (url) => url.pathname === "/android",
        async (route) => {
          const response = await route.fetch();
          const html = Str.replace(
            '<div id="root"></div>',
            `<div id="root">${rendered.html}</div>
           <script type="application/json" id="kb-state">${state}</script>
           <script>window.kbServerAndroidLink = globalThis.document.querySelector('a[href="/api/mobile/releases/2.1.0/apk"]')</script>`,
          )(await response.text());
          await route.fulfill({ response, body: html });
        },
      );
      await page.goto("/android", { waitUntil: "domcontentloaded" });
      await expect(page.getByText("Version 2.1.0")).toBeVisible();
      await expect(page.locator('a[href="/api/mobile/releases/2.1.0/apk"]')).toBeVisible();
      await expect(page.locator("#kb-locale")).toBeVisible();
      await selectUiOption(page.locator("#kb-locale"), "cs");
      await expect(page.locator(".kb-root")).toHaveAttribute("lang", "cs");
      expect(
        await page.evaluate(
          () =>
            Reflect.get(globalThis, "kbServerAndroidLink") ===
            globalThis.document.querySelector('a[href="/api/mobile/releases/2.1.0/apk"]'),
        ),
      ).toBe(true);
      expect(releaseRequests).toBe(0);
      errors.assertClean();
    });

    test("supports keyboard navigation on ui-sdk segmented controls, dialogs, and workspace menu", async ({
      page,
    }, testInfo) => {
      const errors = attachErrorGuards(page);
      await page.goto("/account/appearance", { waitUntil: "domcontentloaded" });
      const elegant = page.getByRole("radio", { name: "Elegant", exact: true });
      await elegant.focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.locator(".kb-root")).toHaveAttribute("data-style", "cozy");
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator(".kb-root")).toHaveAttribute("data-style", "elegant");

      await page.goto(`/w/${DEMO_WS}/reports/revenue?period=2026`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByRole("button", { name: exportExportovatPattern }).click();
      const exportDialog = page.getByRole("dialog");
      await expect(exportDialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(exportDialog).toHaveCount(0);

      if (testInfo.project.name === "desktop") await exerciseWorkspaceSwitcher(page);

      errors.assertClean();
    });

    test("a late share reply cannot replace the same route after remount", async ({ page }) => {
      const token = "demo-unpaid-czk";
      const sharePath = `/i/${token}`;
      await page.addInitScript(
        ({ shareToken }) => {
          const transport = globalThis.fetch.bind(globalThis);
          let requests = 0;
          globalThis.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
              const request = input instanceof Request ? input : new Request(input, init);
              if (new URL(request.url).pathname !== `/api/v1/share/${shareToken}`) {
                return transport(input, init);
              }
              const current = ++requests;
              // This transport completes even if the page cancels the request.
              const response = await transport(new Request(request, { signal: null }));
              const invoice = await response.json();
              if (current === 1) {
                const gate = Promise.withResolvers<void>();
                Reflect.set(globalThis, "kbReleaseOldShare", gate.resolve);
                await gate.promise;
                Reflect.set(globalThis, "kbOldShareReturned", true);
              }
              return Response.json({
                ...invoice,
                number: current === 1 ? "Earlier invoice" : "Current invoice",
              });
            },
            { preconnect: () => undefined },
          );
        },
        { shareToken: token },
      );
      await signOutVisitor(page);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="landing"]')).toBeVisible();

      await page.evaluate((targetPath) => {
        for (const [href, label] of [
          [targetPath, "Open the share"],
          ["/legal/terms", "Open terms"],
        ] as const) {
          const anchor = globalThis.document.createElement("a");
          anchor.href = href;
          anchor.textContent = label;
          globalThis.document.body.appendChild(anchor);
        }
      }, sharePath);

      await page.getByRole("link", { name: "Open the share", exact: true }).click();
      await page.waitForFunction(() => Reflect.has(globalThis, "kbReleaseOldShare"));
      await page.getByRole("link", { name: "Open terms", exact: true }).click();
      await expect(page).toHaveURL(termsPathPattern);
      await page.getByRole("link", { name: "Open the share", exact: true }).click();
      await expect(page.getByRole("heading", { name: currentInvoiceHeadingPattern })).toBeVisible();

      await page.evaluate(() => Reflect.get(globalThis, "kbReleaseOldShare")());
      await page.waitForFunction(() => Reflect.get(globalThis, "kbOldShareReturned") === true);
      await expect(page.getByRole("heading", { name: currentInvoiceHeadingPattern })).toBeVisible();
      await expect(page.getByRole("heading", { name: earlierInvoiceHeadingPattern })).toHaveCount(
        0,
      );
    });

    test("follows the mobile app link as a native document navigation", async ({ page }) => {
      await signOutVisitor(page);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const native = page.waitForRequest(
        (request) => request.isNavigationRequest() && new URL(request.url()).pathname === "/app/",
      );
      await page.locator('a[href="/app/"]').first().click();
      await native;
      await expect(page.getByText("Mobile app mount")).toBeVisible();
    });

    test("downloads a shared PDF without navigating the web shell", async ({ page }) => {
      const token = "demo-unpaid-czk";
      await page.goto(`/i/${token}`, { waitUntil: "domcontentloaded" });
      const pdf = page.locator('a[href*="/pdf?"]');
      await expect(pdf).toBeVisible();
      const started = page.waitForEvent("download");
      await pdf.click();
      const download = await started;
      expect(await download.failure()).toBeNull();
      expect(download.suggestedFilename()).toBe("invoice.pdf");
      await expect(page).toHaveURL(new RegExp(`/i/${token}$`));
    });

    test("updates an open share when its due date passes at UTC midnight", async ({ page }) => {
      const errors = attachErrorGuards(page);
      let documentRequests = 0;
      page.on("request", (request) => {
        if (request.resourceType() === "document") documentRequests += 1;
      });
      await page.clock.install({ time: "2026-11-24T23:59:30.000Z" });
      await page.goto("/i/demo-unpaid-czk");
      await expect(page.locator('a[href*="/pdf?"]')).toBeVisible();
      const overdue = page.locator("#main").getByText(overdueLabelPattern);
      await expect(overdue).toHaveCount(0);

      await page.clock.fastForward(31_000);
      await expect(overdue).toBeVisible();
      expect(documentRequests).toBe(1);
      errors.assertClean();
    });

    test("refreshes an open share on visibility change when the midnight timer has not run", async ({
      page,
    }) => {
      await page.clock.install({ time: "2026-11-24T23:59:30.000Z" });
      await page.goto("/i/demo-unpaid-czk");
      await expect(page.locator('a[href*="/pdf?"]')).toBeVisible();
      const overdue = page.locator("#main").getByText(overdueLabelPattern);
      let reloaded = false;
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) reloaded = true;
      });

      // Move wall time past midnight without advancing the pending timer.
      await page.clock.setSystemTime("2026-11-25T00:00:01.000Z");
      await expect(overdue).toHaveCount(0);
      await page.evaluate(() => globalThis.document.dispatchEvent(new Event("visibilitychange")));
      await expect(overdue).toBeVisible();
      expect(reloaded).toBe(false);
    });

    test("pasting a full address on onboarding splits into empty address inputs", async ({
      page,
    }) => {
      const errors = attachErrorGuards(page);
      await page.goto("/onboarding", { waitUntil: "domcontentloaded" });

      const street = page.locator("#onb-street");
      const city = page.locator("#onb-city");
      const postal = page.locator("#onb-postal");
      await expect(street).toBeVisible();

      const dispatchPaste = async (selector: string, text: string) =>
        page.evaluate(
          ({ sel, clip }) => {
            const el = document.querySelector(sel);
            if (!(el instanceof HTMLInputElement)) throw new Error(`missing input ${sel}`);
            el.focus();
            const data = new DataTransfer();
            data.setData("text/plain", clip);
            const event = new ClipboardEvent("paste", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            });
            el.dispatchEvent(event);
            return event.defaultPrevented;
          },
          { sel: selector, clip: text },
        );

      // Single-line full address splits across Street, City, and Postal code.
      expect(await dispatchPaste("#onb-street", "Jankovcova 1522/53, 170 00 Praha 7")).toBe(true);
      await expect(street).toHaveValue("Jankovcova 1522/53");
      await expect(city).toHaveValue("Praha 7");
      await expect(postal).toHaveValue("170 00");

      // Multiline address respects non-empty fields and fills only empty siblings.
      await street.fill("");
      await city.fill("Brno");
      await postal.fill("");
      expect(await dispatchPaste("#onb-street", "Na Florenci 2116/15\n110 00 Praha 1")).toBe(true);
      await expect(street).toHaveValue("Na Florenci 2116/15");
      await expect(city).toHaveValue("Brno");
      await expect(postal).toHaveValue("110 00");

      // Plain single-part street text is not intercepted.
      await street.fill("");
      expect(await dispatchPaste("#onb-street", "Korunní 810/104")).toBe(false);

      errors.assertClean();
    });
  });

  test("loads WebMCP tools only with browser support and revokes workspace access on navigation", async ({
    page,
  }) => {
    const toolRequests: Array<string> = [];
    page.on("request", (request) => {
      if (webMcpChunkPattern.test(request.url())) toolRequests.push(request.url());
    });
    let signedOut = true;
    await signOutVisitor(page, () => signedOut);
    await page.goto("/");
    const docs = page.getByRole("link", { name: mcpLinkPattern });
    await expect(docs).toBeVisible();
    expect(toolRequests).toEqual([]);

    await page.addInitScript(() => {
      const active = new Set<string>();
      const update = () => {
        let names = "";
        for (const name of active) names += `${name} `;
        document.documentElement.setAttribute("data-webmcp-tools", names);
      };
      const registerTool = async (
        tool: {
          name: string;
          execute: (input: {
            contact: string;
            lines: ReadonlyArray<{ description: string; unitPrice: string }>;
          }) => Promise<object>;
        },
        { signal }: { signal: AbortSignal },
      ) => {
        await Promise.resolve();
        if (signal.aborted) return;
        if (active.has(tool.name)) throw new DOMException(tool.name, "InvalidStateError");
        active.add(tool.name);
        if (tool.name === "kvitbit_create_invoice_draft") {
          Reflect.set(globalThis, "testExecuteDraft", tool.execute);
        }
        update();
        signal.addEventListener(
          "abort",
          () => {
            active.delete(tool.name);
            update();
          },
          { once: true },
        );
      };
      Object.defineProperty(document, "modelContext", { value: { registerTool } });
    });
    await page.reload();
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-webmcp-tools", mcpSiteInfoPattern);
    await expect(root).not.toHaveAttribute("data-webmcp-tools", mcpDraftToolPattern);
    expect(toolRequests.length).toBeGreaterThan(0);
    await docs.click();
    await expect(page).toHaveURL(mcpDocsPathPattern);
    await expect(root).toHaveAttribute("data-webmcp-tools", mcpPageContextPattern);

    signedOut = false;
    await page.goto(`/w/${DEMO_WS}`);
    await expect(root).toHaveAttribute("data-webmcp-tools", mcpDraftToolPattern);
    await page.evaluate(() => Reflect.set(globalThis, "testSameDocument", true));
    const draft = await page.evaluate(() =>
      Reflect.get(
        globalThis,
        "testExecuteDraft",
      )({
        contact: "0193a000-0000-7000-8000-0000000000c9",
        lines: [{ description: "Design", unitPrice: "42" }],
      }),
    );
    expect(draft).toMatchObject({ kind: "invoice", status: "draft" });
    await expect(page).toHaveURL(`/w/${DEMO_WS}/documents/${draft.id}/edit`);
    expect(await page.evaluate(() => Reflect.get(globalThis, "testSameDocument"))).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(`/w/${DEMO_WS}`);
    await page.goBack();
    await expect(page).toHaveURL(mcpDocsPathPattern);
    await expect(root).toHaveAttribute("data-webmcp-tools", mcpPageContextPattern);
    await expect(root).not.toHaveAttribute("data-webmcp-tools", mcpDraftToolPattern);
  });
  test("opens a documentation resource from the server", async ({ page }) => {
    await page.route("**/llms.txt", (route) =>
      route.fulfill({ contentType: "text/markdown", body: "# Kvitbit discovery" }),
    );
    await page.goto("/docs/mcp");
    const response = page.waitForResponse("**/llms.txt");
    await page.getByRole("link", { name: "llms.txt", exact: true }).click();
    expect((await response).ok()).toBe(true);
    await expect(page.getByText("# Kvitbit discovery")).toBeVisible();
  });

  test("links the /app/ PWA manifest on /android", async ({ page }) => {
    await page.goto("/android");
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBe("/app/manifest.webmanifest");
  });

  test("keeps sticky bottom navigation below the last workspace item across narrow viewports", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    for (const viewport of [
      { width: 830, height: 718 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/w/${DEMO_WS}/more`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('#main a[href="/account/danger"]')).toBeVisible();

      const atTop = await measureBottomNavLayout(page);
      expect(atTop).not.toBeNull();
      if (atTop === null) return;
      expect(atTop.position).toBe("sticky");
      expect(atTop.bottom).toBe("0px");
      expect(Math.abs(atTop.navBottom - atTop.viewportHeight)).toBeLessThanOrEqual(1);

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const atBottom = await measureBottomNavLayout(page);
      expect(atBottom).not.toBeNull();
      if (atBottom === null) return;
      expect(atBottom.mainBottom).toBeLessThanOrEqual(atBottom.navTop + 1);
      expect(atBottom.lastCardBottom).toBeLessThanOrEqual(atBottom.navTop - 16);
      expect(atBottom.lastLinkBottom).toBeLessThan(atBottom.navTop);
    }

    await page.setViewportSize({ width: 830, height: 1400 });
    const shortPage = await measureBottomNavLayout(page);
    expect(shortPage).not.toBeNull();
    if (shortPage === null) return;
    expect(shortPage.scrollHeight).toBeLessThanOrEqual(1400);
    expect(Math.abs(shortPage.navBottom - shortPage.viewportHeight)).toBeLessThanOrEqual(1);

    errors.assertClean();
  });

  test("/android renders unpublished 404 cleanly without an error alert and shows published release details", async ({
    page,
  }) => {
    await page.route("**/api/mobile/releases/latest", (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: encodeJson({ error: "No Android release published" }),
      }),
    );
    await page.goto("/android");
    await expect(page.getByText(androidNotPublishedPattern)).toBeVisible();
    await expect(page.locator('#main [role="alert"]')).toHaveCount(0);
    const obtainium = page.locator('a[href^="https://apps.obtainium.imranr.dev/redirect"]');
    await expect(obtainium).toBeVisible();

    await page.unroute("**/api/mobile/releases/latest");
    await page.route("**/api/mobile/releases/latest", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: encodeJson({
          version: "0.1.0",
          versionCode: 1000,
          releasedAt: "2026-11-29T16:00:00.000Z",
          apkUrl: "/api/mobile/releases/0.1.0/apk",
          apkSha256: Str.repeat(64)("a"),
          sizeBytes: 42_000_000,
          signingCertSha256: "14:97:17:DB",
          minAndroidSdk: 28,
          obtainiumUrl: "https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2Ftest",
        }),
      }),
    );
    await page.reload();
    await expect(page.getByText("0.1.0 (1000)")).toBeVisible();
    await expect(page.locator('a[href="/api/mobile/releases/0.1.0/apk"]')).toBeVisible();
    await expect(page.locator('#main [role="alert"]')).toHaveCount(0);

    await page.unroute("**/api/mobile/releases/latest");
    await page.route("**/api/mobile/releases/latest", (route) =>
      route.fulfill({ status: 503, contentType: "text/plain", body: "unavailable" }),
    );
    await page.reload();
    await expect(page.locator('#main [role="alert"]')).toBeVisible();
  });

  test("loads numbering once and retains a saved series across Settings tabs", async ({
    page,
  }, testInfo) => {
    const base = `/w/${DEMO_WS}/settings`;
    const allowRead = Deferred.makeUnsafe<void>();
    let reads = 0;
    await page.route("**/api/v1/workspaces/*/numbering-series", async (route) => {
      if (route.request().method() === "GET") {
        reads += 1;
        await allowRead.pipe(Deferred.await, Effect.runPromise);
      }
      await route.continue();
    });

    await page.goto(`${base}/numbering`);
    const skeleton = page.locator('#main [aria-busy="true"]:has(> table)');
    const tab = (section: string) => page.locator(`ui-tabs-list a[href="${base}/${section}"]`);
    await expect(skeleton).toBeVisible();
    await expect.poll(() => reads).toBe(1);
    await tab("bank-accounts").click();
    await expect(tab("bank-accounts")).toHaveAttribute("aria-selected", "true");
    await tab("numbering").click();
    await expect(tab("numbering")).toHaveAttribute("aria-selected", "true");
    await expect(skeleton).toBeVisible();
    Effect.runSync(Deferred.succeed(allowRead, undefined));
    await expect(page.getByRole("cell", { name: "Faktury Default", exact: true })).toBeVisible();

    const seriesName = `Settings cache test series (${testInfo.project.name})`;
    await page.locator("#kb-series-name").fill(seriesName);
    await page.getByRole("button", { name: addSeriesPattern }).click();
    const saved = page.getByRole("cell", { name: seriesName, exact: true });
    await expect(saved).toBeVisible();

    await tab("bank-accounts").click();
    await expect(tab("bank-accounts")).toHaveAttribute("aria-selected", "true");
    await expect(saved).toBeHidden();
    await tab("numbering").click();
    await expect(tab("numbering")).toHaveAttribute("aria-selected", "true");
    await expect(saved).toBeVisible();
    await expect(skeleton).toHaveCount(0);
    expect(reads).toBe(1);
  });

  test("opens the same Settings tab with a fresh read in another workspace", async ({ page }) => {
    const base = `/w/${DEMO_WS}/settings`;
    const other = "/w/jana-osvc/settings/numbering";
    const allowRead = Deferred.makeUnsafe<void>();
    let originalReadPath: string | undefined;
    await page.route("**/api/v1/workspaces/*/numbering-series", async (route) => {
      const path = new URL(route.request().url()).pathname;
      originalReadPath ??= path;
      if (path === originalReadPath) {
        await route.continue();
      } else {
        await allowRead.pipe(Deferred.await, Effect.runPromise);
        await route.fulfill({ json: [] });
      }
    });

    await page.goto(`${base}/numbering`);
    const original = page.getByRole("cell", { name: "Faktury Default", exact: true });
    await expect(original).toBeVisible();

    // Follow a same-origin Settings URL while Settings itself is still mounted.
    const link = page.locator(`ui-tabs-list a[href="${base}/bank-accounts"]`);
    await link.evaluate((node, href) => node.setAttribute("href", href), other);
    await page.locator(`ui-tabs-list a[href="${other}"]`).click();
    await expect(page).toHaveURL(other);
    await expect(original).toBeHidden();
    await expect(page.locator('#main [aria-busy="true"]:has(> table)')).toBeVisible();
    Effect.runSync(Deferred.succeed(allowRead, undefined));
    await expect(page.locator('#main [aria-busy="true"]:has(> table)')).toHaveCount(0);
  });

  test("settings tab bar preserves horizontal scroll and has no vertical scroll", async ({
    page,
    isMobile,
  }) => {
    if (!isMobile) {
      await page.setViewportSize({ width: 830, height: 718 });
    }
    await page.goto(`/w/${DEMO_WS}/settings/issuing-entity`);
    const list = page.locator("ui-tabs-list");
    await expect(list).toBeVisible();

    const initialMetrics = await list.evaluate((el) => {
      el.scrollTop = 10;
      return {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        scrollTop: el.scrollTop,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(initialMetrics.scrollHeight).toBeLessThanOrEqual(initialMetrics.clientHeight);
    expect(initialMetrics.scrollTop).toBe(0);
    expect(initialMetrics.scrollWidth).toBeGreaterThan(initialMetrics.clientWidth);

    await list.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const apiKeysTab = list.locator("a", { hasText: apiKeysTabPattern });
    await apiKeysTab.scrollIntoViewIfNeeded();
    const scrolledLeft = await list.evaluate((el) => el.scrollLeft);
    expect(scrolledLeft).toBeGreaterThan(0);

    await apiKeysTab.click();
    await expect(page).toHaveURL(`/w/${DEMO_WS}/settings/api-keys`);

    const afterClick = await list.evaluate((el) => {
      const active = el.querySelector('a[aria-selected="true"]');
      const lr = el.getBoundingClientRect();
      const ar = active?.getBoundingClientRect();
      return {
        scrollLeft: el.scrollLeft,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        listLeft: lr.left,
        listRight: lr.right,
        activeLeft: ar?.left ?? -1,
        activeRight: ar?.right ?? -1,
      };
    });
    // The click remounts the tab bar; losing the saved offset drops scrollLeft well below this.
    expect(Math.abs(afterClick.scrollLeft - scrolledLeft)).toBeLessThanOrEqual(1);
    expect(afterClick.scrollHeight).toBeLessThanOrEqual(afterClick.clientHeight);
    expect(afterClick.activeLeft).toBeGreaterThanOrEqual(afterClick.listLeft - 1);
    expect(afterClick.activeRight).toBeLessThanOrEqual(afterClick.listRight + 1);

    await page.goto(`/w/${DEMO_WS}/settings/api-keys`);
    await expect(list).toBeVisible();
    const afterDirectNav = await list.evaluate((el) => {
      const active = el.querySelector('a[aria-selected="true"]');
      const lr = el.getBoundingClientRect();
      const ar = active?.getBoundingClientRect();
      return {
        scrollLeft: el.scrollLeft,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        listLeft: lr.left,
        listRight: lr.right,
        activeLeft: ar?.left ?? -1,
        activeRight: ar?.right ?? -1,
      };
    });
    expect(afterDirectNav.scrollLeft).toBeGreaterThan(0);
    expect(afterDirectNav.scrollHeight).toBeLessThanOrEqual(afterDirectNav.clientHeight);
    expect(afterDirectNav.activeLeft).toBeGreaterThanOrEqual(afterDirectNav.listLeft - 1);
    expect(afterDirectNav.activeRight).toBeLessThanOrEqual(afterDirectNav.listRight + 1);
  });

  test("Dashboard session splash and loading skeletons match the loaded layout", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    const sessionGate = Deferred.makeUnsafe<void>();
    const dashboardGate = Deferred.makeUnsafe<void>();

    await page.route("**/api/auth/get-session", async (route) => {
      await sessionGate.pipe(Deferred.await, Effect.runPromise);
      await route.continue();
    });
    await page.route("**/api/v1/workspaces/*/reports/dashboard*", async (route) => {
      await dashboardGate.pipe(Deferred.await, Effect.runPromise);
      await route.continue();
    });

    await page.goto(`/w/${DEMO_WS}`, { waitUntil: "domcontentloaded" });

    // Stage 1: waitingForSession route splash
    const splash = page.locator('#main > div[aria-busy="true"]');
    await expect(splash).toBeVisible();
    const chart = page.locator('[data-slot="bar-chart"]');
    await expect(chart).toBeVisible();
    await expect(page.locator('#main [data-slot="card"]')).toHaveCount(8);
    const splashBox = await chart.boundingBox();
    expect(splashBox).not.toBeNull();

    // Stage 2: session loaded, dashboard data still loading
    Deferred.succeed(sessionGate, undefined).pipe(Effect.runSync);
    await expect(splash).toHaveCount(0);
    await expect(chart).toBeVisible();
    await expect(page.locator('#main [data-slot="card"]')).toHaveCount(8);
    const loadingBox = await chart.boundingBox();
    expect(loadingBox).not.toBeNull();

    // Stage 3: dashboard data loaded
    Deferred.succeed(dashboardGate, undefined).pipe(Effect.runSync);
    await expect(
      page.locator('#main [data-slot="bar-chart"] [data-slot="bar-chart-label"]'),
    ).not.toHaveCount(0);
    const loadedBox = await chart.boundingBox();
    expect(loadedBox).not.toBeNull();

    expect(Math.abs((splashBox?.y ?? -999) - (loadingBox?.y ?? 999))).toBeLessThanOrEqual(8);
    expect(Math.abs((splashBox?.height ?? -999) - (loadedBox?.height ?? 999))).toBeLessThanOrEqual(
      4,
    );
    expect(Math.abs((loadingBox?.height ?? -999) - (loadedBox?.height ?? 999))).toBeLessThanOrEqual(
      4,
    );

    errors.assertClean();
  });

  test("keeps the public header on one line with progressive container-query collapse", async ({
    page,
  }) => {
    const errors = attachErrorGuards(page);
    await page.setViewportSize({ width: 432, height: 809 });
    await page.goto("/android", { waitUntil: "domcontentloaded" });

    const header = page.locator('[data-slot="public"] > header');
    const brandMark = header.locator('[data-slot="brand-mark"]');
    const brandLockup = header.locator('[data-slot="brand-lockup"]');
    const accountLink = header.locator('a[href="/account/profile"]');
    const accountIcon = accountLink.locator('span[aria-hidden="true"]');
    const accountText = accountLink.locator("span:not([aria-hidden])");

    await expect(accountLink).toBeVisible();

    // 432px and 390px: single-line header, mark only, account icon only.
    for (const width of [432, 390]) {
      await page.setViewportSize({ width, height: 809 });
      await expect(brandMark).toBeVisible();
      await expect(brandLockup).toBeHidden();
      await expect(accountIcon).toBeVisible();
      await expect(accountText).toBeHidden();
      const box = await header.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.height ?? 999).toBeLessThan(64);
      const overflow = await header.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }

    // 540px: full lockup returns before account text so space is used progressively.
    await page.setViewportSize({ width: 540, height: 809 });
    await expect(brandMark).toBeHidden();
    await expect(brandLockup).toBeVisible();
    await expect(accountIcon).toBeVisible();
    await expect(accountText).toBeHidden();
    const midBox = await header.boundingBox();
    expect(midBox?.height ?? 999).toBeLessThan(64);

    // 640px: full lockup and account icon + text label both visible.
    await page.setViewportSize({ width: 640, height: 809 });
    await expect(brandMark).toBeHidden();
    await expect(brandLockup).toBeVisible();
    await expect(accountIcon).toBeVisible();
    await expect(accountText).toBeVisible();
    const wideBox = await header.boundingBox();
    expect(wideBox?.height ?? 999).toBeLessThan(64);

    errors.assertClean();
  });
}
