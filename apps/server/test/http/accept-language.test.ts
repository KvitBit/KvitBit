import { describe, expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Str from "effect/String";
import { acceptLanguageLocale, resolveLocale } from "../../src/http/edge/request";

describe("acceptLanguageLocale", () => {
  test.each(LOCALES)("reads %s as a first-class locale, with or without a region", (locale) => {
    expect(acceptLanguageLocale(locale)).toBe(locale);
    expect(acceptLanguageLocale(`${Str.toUpperCase(locale)}-XX;q=0.8`)).toBe(locale);
    expect(acceptLanguageLocale(`fr, de;q=0.9, ${locale};q=0.5`)).toBe(locale);
  });

  test("keeps Slovak as Slovak instead of mapping it to Czech", () => {
    expect(acceptLanguageLocale("sk-SK,sk;q=0.9,cs;q=0.8,en;q=0.7")).toBe("sk");
  });

  test("ranks by q-value and breaks ties in header order", () => {
    expect(acceptLanguageLocale("en;q=0.5, pl;q=0.9, uk;q=0.7")).toBe("pl");
    expect(acceptLanguageLocale("vi;q=0.6, uk;q=0.6, cs;q=0.4")).toBe("vi");
    expect(acceptLanguageLocale("de;q=1, uk-UA;Q=0.3, vi-VN;q=0.2")).toBe("uk");
  });

  test("skips q=0, wildcards, malformed q-values and unsupported languages", () => {
    expect(acceptLanguageLocale("pl;q=0, sk;q=0.1")).toBe("sk");
    expect(acceptLanguageLocale("*, vi;q=0.2")).toBe("vi");
    expect(acceptLanguageLocale("cs;q=abc, en;q=0.1")).toBe("en");
    expect(acceptLanguageLocale("fr-FR, de, *")).toBeUndefined();
    expect(acceptLanguageLocale("")).toBeUndefined();
    expect(acceptLanguageLocale(undefined)).toBeUndefined();
  });
});

describe("resolveLocale", () => {
  test("prefers the stored preference, then Accept-Language, then cs", () => {
    expect(resolveLocale("vi", "pl")).toBe("vi");
    expect(resolveLocale(null, "uk-UA,uk;q=0.9")).toBe("uk");
    expect(resolveLocale(undefined, "fr")).toBe("cs");
    expect(resolveLocale("sk-SK")(null)).toBe("sk");
  });
});
