import { describe, expect, expectTypeOf, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  enumText,
  fallbackPluralCategory,
  INTL_TAG,
  interpolate,
  issueKey,
  issueText,
  LOCALES,
  type Locale,
  localeFromAcceptLanguage,
  message,
  negotiateLocale,
  PLURAL_SLOTS,
  parseAcceptLanguage,
  pluralCategory,
  t,
  translate,
  translator,
} from "../../src/i18n";
import { text } from "../../src/text";

describe("plural rules", () => {
  test("Czech one/few/many/other", () => {
    expect(Arr.map([1, 2, 4, 5, 0, 22, 1.5], (n) => pluralCategory("cs", n))).toEqual([
      "one",
      "few",
      "few",
      "other",
      "other",
      "other",
      "many",
    ]);
  });

  test("Czech plural messages pick the right form", () => {
    expect(t("cs", "common.time.days", { count: 1 })).toBe("1 den");
    expect(t("cs", "common.time.days", { count: 3 })).toBe("3 dny");
    expect(t("cs", "common.time.days", { count: 5 })).toBe("5 dní");
    expect(t("cs", "common.time.days", { count: 1.5 })).toBe("1,5 dne");
    expect(t("cs", "dashboard.tile.countInvoices", { count: 0 })).toBe("0 faktur");
  });

  test("Polish, Slovak, Ukrainian and Vietnamese plural messages pick the right form", () => {
    const days = (locale: Locale): string =>
      Arr.join(
        Arr.map([1, 2, 5, 21, 22, 1.5], (count) => t(locale, "common.time.days", { count })),
        " | ",
      );
    expect(days("pl")).toBe("1 dzień | 2 dni | 5 dni | 21 dni | 22 dni | 1,5 dnia");
    expect(days("sk")).toBe("1 deň | 2 dni | 5 dní | 21 dní | 22 dní | 1,5 dňa");
    expect(days("uk")).toBe("1 день | 2 дні | 5 днів | 21 день | 22 дні | 1,5 дня");
    expect(days("vi")).toBe("1 ngày | 2 ngày | 5 ngày | 21 ngày | 22 ngày | 1,5 ngày");
  });

  test("English plural messages", () => {
    expect(t("en", "common.time.days", { count: 1 })).toBe("1 day");
    expect(t("en", "common.time.days", { count: 2 })).toBe("2 days");
    expect(t("en", "documents.share.views", { count: 0 })).toBe("0 views");
  });

  test("numbers in params use locale grouping", () => {
    expect(t("cs", "common.state.resultsCount", { count: 12345 })).toBe("12\u00a0345 výsledků");
    expect(t("en", "common.state.resultsCount", { count: 12345 })).toBe("12,345 results");
    expect(t("cs", "common.state.resultsCount", { count: 1234 })).toBe("1234 výsledků");
    expect(t("en", "public.footer.copyright", { year: 2026 })).toBe("© 2026 Kvitbit");
  });

  test("plural selection follows the displayed value", () => {
    expect(t("cs", "common.time.days", { count: 1.0000001 })).toBe("1 den");
    expect(t("en", "common.time.days", { count: 0.9999999 })).toBe("1 day");
    expect(t("en", "common.time.days", { count: 1.0005 })).toBe("1.001 days");
    expect(t("cs", "common.time.days", { count: 2.9995 })).toBe("3 dny");
    expect(fallbackPluralCategory("cs", 2.9995)).toBe("few");
    expect(fallbackPluralCategory("en", 1.0005)).toBe("other");
  });

  test("Polish, Ukrainian, Slovak and Vietnamese categories", () => {
    const sample = [1, 2, 4, 5, 0, 12, 21, 22, 25, 111, 1.5];
    const categories = (locale: Locale): string =>
      Arr.join(
        Arr.map(sample, (n) => pluralCategory(locale, n)),
        " ",
      );
    expect(categories("pl")).toBe("one few few many many many many few many many other");
    expect(categories("uk")).toBe("one few few many many many one few many many other");
    expect(categories("sk")).toBe("one few few other other other other other other other many");
    expect(categories("vi")).toBe(
      "other other other other other other other other other other other",
    );
  });

  test("the PluralRules fallback agrees with Intl for every locale", () => {
    const counts = [...Arr.range(0, 230), 1001, 1011, 1021, 1.5, 0.5, 2.25, 21.5, 0.001];
    for (const locale of LOCALES) {
      for (const n of counts) {
        expect({ locale, n, category: fallbackPluralCategory(locale, n) }).toEqual({
          locale,
          n,
          category: pluralCategory(locale, n),
        });
        const slots: ReadonlyArray<string> = PLURAL_SLOTS[locale];
        expect(slots).toContain(pluralCategory(locale, n));
      }
    }
  });
});

describe("translate", () => {
  test("interpolates named params", () => {
    expect(t("en", "documents.send.sent", { email: "a@b.cz" })).toBe("Email sent to a@b.cz");
    expect(t("cs", "error.rateLimited", { seconds: 30 })).toBe(
      "Příliš mnoho pokusů. Zkuste to znovu za 30 s.",
    );
  });

  test("resolves Text descriptors from any area", () => {
    expect(translate("cs", text("enum.badge.overdue"))).toBe("Po splatnosti");
    expect(translate("en", message("issue.ico.checksum"))).toBe(
      "This IČO is not valid. Check the digits.",
    );
    expect(translate("cs", enumText({ name: "documentKind", value: "proforma" }))).toBe(
      "Zálohová faktura",
    );
  });

  test("unknown keys render as the key, missing params stay visible", () => {
    expect(translate("cs", text("nope.missing"))).toBe("nope.missing");
    expect(translate("en", text("documents.send.sent"))).toBe("Email sent to {email}");
  });

  test("plural without count falls back to other", () => {
    expect(translate("en", text("common.time.days"))).toBe("{count} days");
  });

  test("issue helpers map codes to issue.* keys and keep server params", () => {
    expect(issueKey("form.required")).toBe("issue.form.required");
    expect(issueText({ code: "form.too_long", params: { max: "80" } })).toEqual({
      key: "issue.form.too_long",
      params: { max: "80" },
    });
    expect(translate("cs", issueText({ code: "form.too_long", params: { max: "80" } }))).toBe(
      "Použijte nejvýše 80 znaků.",
    );
  });

  test("translator binds a locale", () => {
    const tr = translator("en");
    expect(tr.t("common.action.save")).toBe("Save");
    expect(tr.translate(text("common.action.cancel"))).toBe("Cancel");
  });

  test("interpolate leaves non-placeholder braces alone", () => {
    expect(interpolate("en", "{ x } {1} {a}", { a: "A" })).toBe("{ x } {1} A");
  });

  test("typed params are enforced at compile time", () => {
    expectTypeOf<["en", "documents.send.sent"]>().not.toExtend<
      Parameters<typeof t<"documents.send.sent">>
    >();
    expectTypeOf<"documents.nope">().not.toExtend<Parameters<typeof t>[1]>();
    expectTypeOf<["en", "common.time.days", { count: string }]>().not.toExtend<
      Parameters<typeof t<"common.time.days">>
    >();
  });

  test("message omits params for a key without placeholders", () => {
    expect(message("common.action.save")).toEqual({ key: "common.action.save" });
  });
});

describe("locale negotiation", () => {
  test("first supported candidate wins; every Locale is recognised", () => {
    expect(negotiateLocale(["de-DE", "en-US", "cs"])).toBe("en");
    expect(negotiateLocale(["sk-SK"])).toBe("sk");
    expect(negotiateLocale([undefined, null, "fr"])).toBe("cs");
    expect(negotiateLocale(["fr"], "en")).toBe("en");
    expect(negotiateLocale("en")(["xx", "PL_pl"])).toBe("pl");
    for (const locale of LOCALES) {
      expect(negotiateLocale([INTL_TAG[locale]], locale === "cs" ? "en" : "cs")).toBe(locale);
    }
  });

  test("Accept-Language picks the most preferred Locale, honouring q-values", () => {
    expect(localeFromAcceptLanguage("sk, en;q=0.5")).toBe("sk");
    expect(localeFromAcceptLanguage("de, uk;q=0.3, pl;q=0.7")).toBe("pl");
    expect(localeFromAcceptLanguage("en-US;q=0.1, vi-VN")).toBe("vi");
    expect(localeFromAcceptLanguage("uk-UA,uk;q=0.9,ru;q=0.8")).toBe("uk");
    expect(localeFromAcceptLanguage("en;q=0, fr")).toBe("cs");
    expect(localeFromAcceptLanguage("*, zh")).toBe("cs");
    expect(localeFromAcceptLanguage(null)).toBe("cs");
  });

  test("Accept-Language ordering by quality", () => {
    expect(parseAcceptLanguage("de;q=0.5, en-GB;q=0.8, cs-CZ, *;q=0.1, fr;q=0")).toEqual([
      "cs-CZ",
      "en-GB",
      "de",
    ]);
    expect(negotiateLocale(parseAcceptLanguage("de, en;q=0.9"))).toBe("en");
    expect(parseAcceptLanguage(undefined)).toEqual([]);
  });
});
