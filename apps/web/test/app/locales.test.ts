import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isLocaleFirst, translator } from "../../src/app/i18n";
import { LOCALE_NAME, localeCodeItems, localeOptions } from "../../src/app/locales";
import { defaultPrefs, Locale } from "../../src/app/prefs";
import { CompactPrefs } from "../../src/app/prefs-controls.etsx";
import { THEME_ROOT, themeCss } from "../../src/app/theme.etsx";
import { sharedCopy } from "../../src/page/documents/shared.etsx";
import { sCopy } from "../../src/page/settings/copy";
import { anonymous, renderPath } from "../support";

const argsOf = function (..._values: Array<unknown>): IArguments {
  // biome-ignore lint/complexity/noArguments: the dual guard receives an IArguments object.
  return arguments;
};

describe("language pickers", () => {
  test("offer every Locale once, in LOCALES order, named in its own language", () => {
    expect(Arr.map(localeOptions, (o) => o.value)).toEqual([...I18n.LOCALES]);
    expect(Arr.map(localeOptions, (o) => o.lang)).toEqual([...I18n.LOCALES]);
    expect(Arr.map(localeOptions, (o) => o.label)).toEqual([
      "Čeština",
      "English",
      "Polski",
      "Slovenčina",
      "Українська",
      "Tiếng Việt",
    ]);
    expect(Arr.map(localeCodeItems, (i) => i.label)).toEqual(["CS", "EN", "PL", "SK", "UK", "VI"]);
  });

  test("native names match the ui-port catalog's locale labels in every UI language", () => {
    for (const ui of I18n.LOCALES) {
      const t = translator(ui);
      for (const locale of I18n.LOCALES) {
        expect(t.translate(I18n.enumText({ name: "locale", value: locale }))).toBe(
          LOCALE_NAME[locale],
        );
      }
    }
  });
});

const Props = Schema.Struct({ locale: Locale });
const Changed = Schema.TaggedStruct("Changed", {});
const switcher = Html.component({
  name: "PrefsFixture",
  props: Props,
  model: Props,
  message: Changed,
}).make({
  init: ($) => $.set($.props),
  update: ($) => $.set($.model),
  view: (h, model) =>
    renderActions(
      h,
      CompactPrefs({
        t: translator(model.locale),
        prefs: defaultPrefs(model.locale),
        onChange: () => createSend<typeof Changed.Type>(Symbol("test"))(Changed.make({})),
      }),
    ),
});

const LANGUAGE_LABEL = {
  cs: "Jazyk",
  en: "Language",
  pl: "Język",
  sk: "Jazyk",
  uk: "Мова",
  vi: "Ngôn ngữ",
};

describe("locale switcher", () => {
  test.each(I18n.LOCALES)(
    "renders for %s with its own label and current language",
    async (locale) => {
      const { html } = await Effect.runPromise(HtmlServer.renderToHtml(switcher, { locale }));
      expect(html).toContain('id="kb-locale"');
      expect(html).toContain(`aria-label="${LANGUAGE_LABEL[locale]}"`);
      expect(html).toContain(`>${LOCALE_NAME[locale]}<`);
    },
  );
});

describe("dual copy helpers", () => {
  test("isLocaleFirst accepts every Locale and rejects copy keys", () => {
    for (const locale of I18n.LOCALES) expect(isLocaleFirst(argsOf(locale, "key"))).toBe(true);
    expect(isLocaleFirst(argsOf("email.title"))).toBe(false);
    expect(isLocaleFirst(argsOf("de", "email.title"))).toBe(false);
    expect(isLocaleFirst(argsOf(undefined))).toBe(false);
  });

  test.each(I18n.LOCALES)(
    "sCopy and sharedCopy resolve data-first and data-last in %s",
    (locale) => {
      const settings = sCopy(locale, "email.title");
      expect(settings).toBeString();
      expect(settings).not.toBe("");
      expect(sCopy("email.title")(locale)).toBe(settings);

      const shared = sharedCopy(locale, "retry");
      expect(shared).toBeString();
      expect(shared).not.toBe("");
      expect(sharedCopy("retry")(locale)).toBe(shared);
    },
  );

  test("every Locale has its own settings and shared copy", () => {
    const distinct = (values: ReadonlyArray<string>) => new Set(values).size;
    expect(distinct(Arr.map(I18n.LOCALES, (l) => sCopy(l, "email.title")))).toBeGreaterThan(4);
    expect(distinct(Arr.map(I18n.LOCALES, (l) => sharedCopy(l, "noWorkspace")))).toBe(
      I18n.LOCALES.length,
    );
  });
});

const BRAND_FACES = /Recia|Erode|Synonym|Chillax|JetBrains/;

describe("script coverage fonts", () => {
  const fontsCss = () => Bun.file(new URL("../../src/styles/fonts.css", import.meta.url)).text();
  const ruleBody = (css: string, selector: string) => {
    const start = css.indexOf(selector);
    return start === -1 ? "" : css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  };

  test("theme font variables live on THEME_ROOT, where the uk/vi override targets them", async () => {
    const theme = themeCss(defaultPrefs("uk").theme, "elegant");
    expect(ruleBody(theme, `${THEME_ROOT} {`)).toContain("--kb-font-body:");

    const css = await fontsCss();
    for (const locale of ["uk", "vi"]) {
      expect(css).toContain(`${THEME_ROOT}:lang(${locale})`);
    }
    const override = ruleBody(css, `${THEME_ROOT}:lang(uk)`);
    for (const role of ["display", "body", "mono"]) {
      expect(override).toContain(`--kb-font-${role}:`);
    }
    expect(override).not.toMatch(BRAND_FACES);
  });

  test("the UI lang is on the same element that holds the theme variables", async () => {
    for (const locale of ["uk", "vi"] as const) {
      const { html } = await renderPath("/sign-in", { locale, session: anonymous });
      expect(html).toMatch(new RegExp(`class="kb-root"[^>]*lang="${locale}"`));
    }
  });
});
