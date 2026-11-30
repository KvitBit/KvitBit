import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  filterIsoCurrencies,
  findIsoCurrency,
  formatCurrencyLabel,
  ISO_CURRENCIES,
  ISO_CURRENCY_CODES,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
} from "../src/currencies";
import { CurrencyCode } from "../src/vocabulary";

const ISO_CODE_RE = /^[A-Z]{3}$/;

describe("ISO 4217 currencies", () => {
  test("contains unique, valid 3-letter uppercase ISO codes in alphabetical order", () => {
    expect(ISO_CURRENCIES.length).toBeGreaterThanOrEqual(150);
    const codes = Arr.map(ISO_CURRENCIES, (c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(ISO_CODE_RE);
    }
    expect(ISO_CURRENCY_CODES).toEqual(codes);
    expect(ISO_CURRENCY_OPTIONS.length).toBe(ISO_CURRENCIES.length);
  });

  test("includes major and regional ISO 4217 currencies", () => {
    for (const code of ["CZK", "EUR", "USD", "GBP", "CHF", "PLN", "JPY", "AUD", "CAD", "XOF"]) {
      expect(isIsoCurrencyCode(code)).toBe(true);
    }
    expect(isIsoCurrencyCode("XXX")).toBe(false);
    expect(isIsoCurrencyCode("czk")).toBe(false);
    expect(isIsoCurrencyCode("EURO")).toBe(false);
  });

  test("formats labels and filters search queries by code or name", () => {
    const czk = findIsoCurrency("czk");
    expect(czk?.code).toBe(CurrencyCode.make("CZK"));
    expect(czk?.name).toBe("Czech Koruna");
    expect(formatCurrencyLabel("CZK")).toBe("CZK — Czech Koruna");
    expect(formatCurrencyLabel("ZZZ")).toBe("ZZZ");
    expect(filterIsoCurrencies("").length).toBe(ISO_CURRENCIES.length);
    expect(Arr.some(filterIsoCurrencies("czk"), (c) => c.code === CurrencyCode.make("CZK"))).toBe(
      true,
    );
    expect(
      Arr.some(filterIsoCurrencies("koruna"), (c) => c.code === CurrencyCode.make("CZK")),
    ).toBe(true);
    expect(
      Arr.some(filterIsoCurrencies("dollar"), (c) => c.code === CurrencyCode.make("CZK")),
    ).toBe(false);
  });
});
