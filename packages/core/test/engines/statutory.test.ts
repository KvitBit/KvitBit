import { describe, expect, test } from "bun:test";
import type { DocumentKind, VatTreatment } from "@kvitbit/domain/contract";
import { LOCALES, TRADE_REGISTER_ENTRY } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { StatutoryText } from "../../src/engines";

const notes = (
  input: Partial<Parameters<typeof StatutoryText.notes>[0]> & {
    treatments?: ReadonlySet<VatTreatment>;
  },
) =>
  EffectArray.map(
    StatutoryText.notes({
      kind: "invoice",
      regime: "vat_payer",
      treatments: new Set(),
      issuerRegisterEntry: null,
      language: "cs",
      ...input,
    }),
    (n) => [n.code, n.text],
  );

describe("StatutoryText.title", () => {
  test.each([
    ["invoice", true, "cs", "Faktura – daňový doklad"],
    ["invoice", true, "en", "Invoice – tax document"],
    ["invoice", false, "cs", "Faktura"],
    ["proforma", true, "cs", "Zálohová faktura"],
    ["proforma", false, "en", "Proforma invoice"],
    ["payment_tax_document", true, "cs", "Daňový doklad k přijaté platbě"],
    ["credit_note", true, "cs", "Opravný daňový doklad"],
    ["credit_note", true, "en", "Credit note"],
  ] as const)("%s taxDocument=%p %s", (kind, taxDocument, language, text) => {
    expect(StatutoryText.title({ kind, regime: "vat_payer", taxDocument, language })).toBe(text);
  });
});

describe("StatutoryText.notes", () => {
  test("reverse charge uses the exact §29(2)(c) wording", () => {
    expect(notes({ treatments: new Set(["standard", "reverse_charge"]) })).toEqual([
      ["reverse_charge", "Daň odvede zákazník."],
    ]);
    expect(notes({ treatments: new Set(["reverse_charge"]), language: "en" })).toEqual([
      ["reverse_charge", "Reverse charge"],
    ]);
  });

  test("proforma disclaimer, regime line, exemption, then the §435 register line", () => {
    expect(
      notes({
        kind: "proforma",
        regime: "non_vat_payer",
        treatments: new Set(["outside_scope"]),
        issuerRegisterEntry: " Spisová značka C 12345 vedená u Městského soudu v Praze ",
      }),
    ).toEqual([
      ["proforma_not_tax_document", "Nejedná se o daňový doklad."],
      ["not_vat_payer", "Dodavatel není plátcem DPH."],
      ["commercial_register", "Spisová značka C 12345 vedená u Městského soudu v Praze"],
    ]);
  });

  test("identified person (domestic) and exempt intra-EU goods", () => {
    expect(
      notes({
        regime: "identified_person",
        treatments: new Set(["outside_scope"]),
        language: "en",
      }),
    ).toEqual([
      [
        "identified_person",
        "The supplier is an identified person for Czech VAT purposes and is not a VAT payer.",
      ],
    ]);
    expect(notes({ treatments: new Set(["exempt_intra_eu_goods"]) })).toEqual([
      ["exempt_intra_eu_goods", "Osvobozeno od DPH podle § 64 zákona č. 235/2004 Sb."],
    ]);
  });

  test("a plain domestic VAT invoice has no notes", () => {
    expect(
      notes({ treatments: new Set(["standard", "reduced"]), issuerRegisterEntry: "  " }),
    ).toEqual([]);
  });

  test("localizes the standard trade-register line to the document language", () => {
    expect(
      notes({
        treatments: new Set(["standard"]),
        issuerRegisterEntry: "Fyzická osoba zapsaná v živnostenském rejstříku.",
        language: "en",
      }),
    ).toEqual([["commercial_register", "Natural person registered in the Trade Register."]]);
    expect(
      notes({
        treatments: new Set(["standard"]),
        issuerRegisterEntry: "Natural person registered in the Trade Register.",
        language: "cs",
      }),
    ).toEqual([["commercial_register", "Fyzická osoba zapsaná v živnostenském rejstříku."]]);
  });
});

describe("StatutoryText in every Locale", () => {
  const KINDS: ReadonlyArray<DocumentKind> = [
    "invoice",
    "proforma",
    "payment_tax_document",
    "credit_note",
  ];
  const NEW_LOCALES = ["pl", "sk", "uk", "vi"] as const;

  test.each([
    ["invoice", true, "pl", "Faktura – dokument podatkowy"],
    ["invoice", false, "sk", "Faktúra"],
    ["proforma", true, "uk", "Рахунок-проформа"],
    ["payment_tax_document", true, "vi", "Chứng từ thuế cho khoản thanh toán đã nhận"],
    ["payment_tax_document", true, "pl", "Faktura zaliczkowa"],
    ["credit_note", true, "pl", "Faktura korygująca"],
    ["credit_note", true, "sk", "Opravný daňový doklad"],
  ] as const)("%s (tax %s) in %s: %s", (kind, taxDocument, language, expected) => {
    expect(StatutoryText.title({ kind, regime: "vat_payer", taxDocument, language })).toBe(
      expected,
    );
  });

  test("new locales never fall back to the English title", () => {
    for (const kind of KINDS) {
      for (const taxDocument of [true, false]) {
        const en = StatutoryText.title({ kind, regime: "vat_payer", taxDocument, language: "en" });
        for (const language of NEW_LOCALES) {
          const text = StatutoryText.title({ kind, regime: "vat_payer", taxDocument, language });
          expect(text.length).toBeGreaterThan(0);
          expect(text).not.toBe(en);
        }
      }
    }
  });

  test("every note code has its own line per Locale, never the English one", () => {
    const all = (language: (typeof LOCALES)[number]) => [
      ...notes({ kind: "proforma", regime: "non_vat_payer", language }),
      ...notes({
        regime: "identified_person",
        treatments: new Set(["outside_scope", "reverse_charge", "exempt_intra_eu_goods"]),
        language,
      }),
    ];
    const en = all("en");
    expect(EffectArray.map(en, ([code]) => code)).toEqual([
      "proforma_not_tax_document",
      "not_vat_payer",
      "identified_person",
      "reverse_charge",
      "exempt_intra_eu_goods",
    ]);
    for (const language of NEW_LOCALES) {
      const lines = all(language);
      expect(EffectArray.map(lines, ([code]) => code)).toEqual(
        EffectArray.map(en, ([code]) => code),
      );
      EffectArray.forEach(lines, ([, text], i) => {
        expect(text).not.toBe("");
        expect(text).not.toBe(en[i]?.[1]);
      });
    }
    expect(all("pl")[3]).toEqual(["reverse_charge", "Odwrotne obciążenie"]);
    expect(all("sk")[3]).toEqual(["reverse_charge", "Prenesenie daňovej povinnosti"]);
  });

  test("the standard §435 line is localized from any Locale's wording to any other", () => {
    for (const from of LOCALES) {
      for (const language of LOCALES) {
        expect(notes({ issuerRegisterEntry: TRADE_REGISTER_ENTRY[from], language })).toEqual([
          ["commercial_register", TRADE_REGISTER_ENTRY[language]],
        ]);
      }
    }
  });
});
