import { describe, expect, test } from "bun:test";
import { CurrencyCode, LOCALES } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { parseVcard } from "../../src/importers/addressbook";
import {
  mapVatRate,
  parseCountry,
  parseCurrency,
  parseLocale,
} from "../../src/importers/normalize";
import type { ImportWarning } from "../../src/importers/types";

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

describe("L-09 vCard & normalization warnings", () => {
  test("parseCountry reuses @kvitbit/adapters/vcard countryCode and warns on defaults", () => {
    const warnings: Array<ImportWarning> = [];
    const sink = { entity: "contact" as const, externalId: "c-1", warnings };
    expect(parseCountry("Slovensko", sink)).toBe("SK");
    expect(parseCountry("Germany", sink)).toBe("DE");
    expect(parseCountry("DEU", sink)).toBe("DE");
    expect(parseCountry("UK", sink)).toBe("GB");
    expect(warnings).toEqual([]);

    expect(parseCountry(null, sink)).toBe("CZ");
    expect(parseCountry("Atlantis", sink)).toBe("CZ");
    expect(Arr.map(warnings, (w) => w.code)).toEqual(["country.defaulted", "country.unrecognized"]);
  });

  test("parseCurrency warns when defaulting missing or unrecognized currencies", () => {
    const warnings: Array<ImportWarning> = [];
    const sink = { entity: "document" as const, externalId: "d-1", warnings };
    expect(parseCurrency("eur", sink)).toBe(CurrencyCode.make("EUR"));
    expect(warnings).toEqual([]);

    expect(parseCurrency(null, sink)).toBe(CurrencyCode.make("CZK"));
    expect(parseCurrency("EURO", sink)).toBe(CurrencyCode.make("CZK"));
    expect(Arr.map(warnings, (w) => w.code)).toEqual([
      "currency.defaulted",
      "currency.unrecognized",
    ]);
  });

  test("mapVatRate warns on missing, historical, and unrecognized VAT rates", () => {
    const warnings: Array<ImportWarning> = [];
    expect(
      mapVatRate({
        rateRaw: null,
        reverseCharge: false,
        entity: "document",
        externalId: "d-1",
        warnings,
      }),
    ).toBe("outside_scope");
    expect(
      mapVatRate({
        rateRaw: "15",
        reverseCharge: false,
        entity: "document",
        externalId: "d-2",
        warnings,
      }),
    ).toBe("reduced");
    expect(
      mapVatRate({
        rateRaw: "19",
        reverseCharge: false,
        entity: "document",
        externalId: "d-3",
        warnings,
      }),
    ).toBe("outside_scope");
    expect(Arr.map(warnings, (w) => w.code)).toEqual([
      "vat.rate_missing",
      "vat.historical_rate",
      "vat.rate_unrecognized",
    ]);
  });

  test("parseVcard reuses parseVCards for folded lines, X-KVITBIT fields, and parse errors", () => {
    const vcf = Arr.join(
      [
        "BEGIN:VCARD",
        "VERSION:3.0",
        "UID:uid-1",
        "FN:Jan Novák",
        "ORG:Novák\\, s.r.o.",
        "ADR;TYPE=WORK:;;Dlouhá 12;Praha;;11000;Česká republika",
        "EMAIL:jan@novak.cz",
        "X-KVITBIT-ICO:25596641",
        "X-KVITBIT-DIC:CZ25596641",
        "X-KVITBIT-ROLES:customer,supplier",
        "END:VCARD",
      ],
      "\r\n",
    );
    const parsed = parseVcard(vcf);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.contacts).toHaveLength(1);
    expect(parsed.contacts[0]).toMatchObject({
      externalId: "uid-1",
      name: "Novák, s.r.o.",
      ico: "25596641",
      dic: "CZ25596641",
      roles: ["customer", "supplier"],
      address: { street: "Dlouhá 12", city: "Praha", postalCode: "11000", country: "CZ" },
      billingEmails: ["jan@novak.cz"],
    });

    const broken = parseVcard("BEGIN:VCARD\nFN:Unclosed");
    expect(broken.contacts).toEqual([]);
    expect(Arr.map(broken.warnings, (w) => w.code)).toEqual(["vcard.parse_error"]);
  });
});
