import { describe, expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Str from "effect/String";
import { parseLocale } from "../../src/importers/normalize";

describe("parseLocale", () => {
  test("reads every Locale, ignoring case, whitespace and region", () => {
    for (const locale of LOCALES) {
      expect(parseLocale(locale)).toBe(locale);
      expect(parseLocale(` ${Str.toUpperCase(locale)} `)).toBe(locale);
      expect(parseLocale(`${locale}-XX`)).toBe(locale);
    }
  });

  test("keeps Fakturoid's `cz` alias for Czech", () => {
    expect(parseLocale("cz")).toBe("cs");
    expect(parseLocale(" CZ ")).toBe("cs");
  });

  test("drops missing and unsupported languages", () => {
    expect(parseLocale(null)).toBeUndefined();
    expect(parseLocale(undefined)).toBeUndefined();
    expect(parseLocale("de")).toBeUndefined();
    expect(parseLocale("")).toBeUndefined();
  });
});
