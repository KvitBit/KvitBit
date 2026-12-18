import { describe, expect, expectTypeOf, test } from "bun:test";
import {
  ContactId,
  CurrencyCode,
  LOCALES,
  type Locale,
  TemplateId,
  type TemplateView,
  WorkspaceId,
  WorkspaceSlug,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import { translator, LOCALES as UI_LOCALES } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { parseWorkspaceDefaults } from "../features/documents/codecs";
import { decodeTemplate } from "../features/templates/model";
import { type LocalCopy, makeI18n } from "./i18n-context";
import { localeChoices } from "./locale-choices";

const NEW_LOCALES: ReadonlyArray<Locale> = ["pl", "sk", "uk", "vi"];

const sample: LocalCopy = {
  cs: "Uložit",
  en: "Save",
  pl: "Zapisz",
  sk: "Uložiť",
  uk: "Зберегти",
  vi: "Lưu",
};

const workspaceWithLanguage = (language: Locale) =>
  WorkspaceView.make({
    id: WorkspaceId.make("019a0000-0000-7000-8000-000000000000"),
    slug: WorkspaceSlug.make("acme-sro"),
    name: "Acme s.r.o.",
    closed: false,
    revision: 1,
    issuingEntity: {
      name: "Acme s.r.o.",
      ico: null,
      dic: null,
      address: { street: "Ulice 1", city: "Praha", postalCode: "11000", country: "CZ" },
      legalForm: null,
      registerEntry: null,
      email: "info@acme.cz",
      phone: null,
      web: null,
    },
    taxRegime: "vat_payer",
    taxRegimeHistory: [],
    reminderPolicy: { enabled: false, proformas: false, offsetsDays: [] },
    bankAccounts: [],
    branding: {
      pdfTemplate: "classic",
      accentColor: "#1F5FAF",
      footerText: null,
      theme: null,
      logo: null,
      stamp: null,
    },
    defaults: {
      currency: CurrencyCode.make("CZK"),
      language,
      dueDays: 14,
      paymentMethod: "bank_transfer",
      defaultNote: null,
      paymentRounding: "none",
      paymentTaxDocumentAutoSend: false,
      preferredSeriesByKind: {},
    },
  });

const templateWithLanguage = (language: Locale | undefined): TemplateView => {
  const baseInput = {
    name: "Hosting",
    kind: "invoice" as const,
    contact: ContactId.make("019a0000-0000-7000-8000-000000000002"),
    currency: CurrencyCode.make("CZK"),
    lines: [{ description: "Hosting", unitPrice: BigDecimal.fromStringUnsafe("100") }],
  } as const;
  return {
    id: TemplateId.make("019a0000-0000-7000-8000-000000000001"),
    name: "Hosting",
    revision: 1,
    archived: false,
    schedule: null,
    input: language === undefined ? baseInput : { ...baseInput, language },
  };
};

describe("mobile locales", () => {
  test("pickers, contact languages and the shared Locale list agree", () => {
    expect([...UI_LOCALES]).toEqual([...LOCALES]);
    expect(Arr.map(localeChoices(translator("en").t), (c) => c.value)).toEqual([...LOCALES]);
  });

  test("locale choices name each language in its own script whatever the UI locale", () => {
    for (const ui of LOCALES) {
      expect(Arr.map(localeChoices(translator(ui).t), (c) => c.label)).toEqual([
        "Čeština",
        "English",
        "Polski",
        "Slovenčina",
        "Українська",
        "Tiếng Việt",
      ]);
    }
  });

  test("LocalCopy rejects copy that omits a Locale", () => {
    const withoutVi = { cs: "a", en: "a", pl: "a", sk: "a", uk: "a" };
    expectTypeOf(withoutVi).not.toExtend<LocalCopy>();
    expectTypeOf(sample).toExtend<LocalCopy>();
  });

  test("local() picks the copy of every Locale", () => {
    for (const locale of LOCALES) {
      expect(makeI18n(locale, () => undefined).local(sample)).toBe(sample[locale]);
    }
  });

  test("switching locale reports the new Locale and translates catalog copy", () => {
    const seen: Array<Locale> = [];
    const en = makeI18n("en", (next) => seen.push(next));
    for (const locale of NEW_LOCALES) en.setLocale(locale);
    expect(seen).toEqual([...NEW_LOCALES]);
    const saves = Arr.map(LOCALES, (locale) =>
      makeI18n(locale, () => undefined).t("common.action.save"),
    );
    expect(saves).toEqual([sample.cs, sample.en, sample.pl, sample.sk, sample.uk, sample.vi]);
  });

  test("document defaults keep every Locale and fall back to cs when workspace is missing", () => {
    for (const locale of LOCALES) {
      expect(parseWorkspaceDefaults(workspaceWithLanguage(locale), "vat_payer").language).toBe(
        locale,
      );
    }
    expect(parseWorkspaceDefaults(null, "vat_payer").language).toBe("cs");
  });

  test("templates keep every Locale and return null when language is omitted", () => {
    for (const locale of LOCALES) {
      expect(decodeTemplate(templateWithLanguage(locale))?.language).toBe(locale);
    }
    expect(decodeTemplate(templateWithLanguage(undefined))?.language).toBeNull();
  });
});
