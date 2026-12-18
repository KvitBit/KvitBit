import { describe, expect, test } from "bun:test";
import { LOCALES, type VatTreatment } from "@kvitbit/domain/contract";
import { StatutoryText } from "@kvitbit/domain/engines";
import * as Arr from "effect/Array";

const notes = (
  input: Partial<Omit<Parameters<typeof StatutoryText.notes>[0], "treatments">> & {
    treatments?: Array<VatTreatment>;
  },
) =>
  Arr.map(
    StatutoryText.notes({
      kind: input.kind ?? "invoice",
      regime: input.regime ?? "vat_payer",
      treatments: new Set(input.treatments ?? ["standard"]),
      issuerRegisterEntry: input.issuerRegisterEntry ?? null,
      language: input.language ?? "cs",
    }),
    (n) => `${String(n.code)}: ${n.text}`,
  );

describe("StatutoryText.title (including Final Invoice)", () => {
  test("tax document and final flags select the canonical wording", () => {
    const title = (
      kind: Parameters<typeof StatutoryText.title>[0]["kind"],
      taxDocument: boolean,
      final = false,
    ) => StatutoryText.title({ kind, taxDocument, final, language: "cs" });
    expect(title("invoice", true)).toBe("Faktura – daňový doklad");
    expect(title("invoice", false)).toBe("Faktura");
    expect(title("invoice", true, true)).toBe("Faktura – vyúčtování záloh");
    expect(title("invoice", false, true)).toBe("Vyúčtovací faktura");
    expect(title("proforma", true)).toBe("Zálohová faktura");
    expect(title("credit_note", true)).toBe("Opravný daňový doklad");
    expect(title("credit_note", false)).toBe("Opravný doklad");
    expect(title("payment_tax_document", false)).toBe("Doklad k přijaté platbě");
    expect(
      StatutoryText.title({
        kind: "credit_note",
        taxDocument: false,
        final: false,
        language: "en",
      }),
    ).toBe("Credit note");
    expect(
      StatutoryText.title({ kind: "invoice", taxDocument: true, final: true, language: "en" }),
    ).toBe("Final settlement invoice");
  });
});

describe("StatutoryText.notes", () => {
  test("one regime note per Tax Regime", () => {
    expect(notes({ regime: "vat_payer" })).toEqual([]);
    expect(notes({ regime: "non_vat_payer", treatments: ["outside_scope"] })).toEqual([
      "not_vat_payer: Dodavatel není plátcem DPH.",
    ]);
    expect(
      notes({ regime: "identified_person", treatments: ["outside_scope"], language: "en" }),
    ).toEqual([
      "identified_person: The supplier is an identified person for Czech VAT purposes and is not a VAT payer.",
    ]);
    // Identified person supplying EU reverse-charge services omits the domestic disclaimer.
    expect(
      notes({ regime: "identified_person", treatments: ["reverse_charge"], language: "en" }),
    ).toEqual(["reverse_charge: Reverse charge"]);
  });

  test("treatment notes, proforma note and §435 register entry, in print order", () => {
    expect(
      notes({
        kind: "proforma",
        treatments: ["reverse_charge", "exempt_intra_eu_goods"],
        issuerRegisterEntry: "Zapsána v OR u Městského soudu v Praze, oddíl C, vložka 1.",
      }),
    ).toEqual([
      "proforma_not_tax_document: Nejedná se o daňový doklad.",
      "reverse_charge: Daň odvede zákazník.",
      "exempt_intra_eu_goods: Osvobozeno od DPH podle § 64 zákona č. 235/2004 Sb.",
      "commercial_register: Zapsána v OR u Městského soudu v Praze, oddíl C, vložka 1.",
    ]);
    expect(notes({ treatments: ["reverse_charge"], language: "en" })).toEqual([
      "reverse_charge: Reverse charge",
    ]);
    expect(notes({ issuerRegisterEntry: "  " })).toEqual([]);
  });

  test("localizes the standard trade-register entry to the render language", () => {
    expect(
      notes({
        issuerRegisterEntry: "Fyzická osoba zapsaná v živnostenském rejstříku.",
        language: "en",
      }),
    ).toEqual(["commercial_register: Natural person registered in the Trade Register."]);
    expect(
      notes({
        issuerRegisterEntry: "Natural person registered in the Trade Register.",
        language: "cs",
      }),
    ).toEqual(["commercial_register: Fyzická osoba zapsaná v živnostenském rejstříku."]);
  });
});

describe("every Locale", () => {
  const kinds = ["invoice", "proforma", "payment_tax_document", "credit_note"] as const;

  test("pl calls the payment tax document a Faktura zaliczkowa", () => {
    expect(
      StatutoryText.title({
        kind: "payment_tax_document",
        taxDocument: true,
        final: false,
        language: "pl",
      }),
    ).toBe("Faktura zaliczkowa");
  });

  test("has a title for each kind, tax flag and final flag", () => {
    for (const language of LOCALES)
      for (const kind of kinds)
        for (const taxDocument of [true, false])
          for (const final of [true, false])
            expect(StatutoryText.title({ kind, taxDocument, final, language })).not.toBe("");
  });
});
