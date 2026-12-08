import { describe, expect, expectTypeOf, test } from "bun:test";
import {
  LOCALES,
  type Locale,
  type TemplateView,
  WorkspaceSlug,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import { translator, LOCALES as UI_LOCALES } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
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

const workspaceWithLanguage = (language: string | number) =>
  WorkspaceView.make({
    slug: WorkspaceSlug.make("acme-sro"),
    revision: 1,
    branding: {
      pdfTemplate: "classic",
      accentColor: "#1F5FAF",
      footerText: null,
      theme: null,
      logo: null,
      stamp: null,
    },
    defaults: { currency: "CZK", language },
  });

const templateWithLanguage = (language: string | undefined): TemplateView => ({
  id: "019a0000-0000-7000-8000-000000000001",
  name: "Hosting",
  revision: 1,
  archived: false,
  schedule: null,
  input: { name: "Hosting", kind: "invoice", currency: "CZK", language, lines: [] },
});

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

  test("document defaults keep every Locale and fall back to cs for unknown values", () => {
    for (const locale of LOCALES) {
      expect(parseWorkspaceDefaults(workspaceWithLanguage(locale), "vat_payer").language).toBe(
        locale,
      );
    }
    expect(parseWorkspaceDefaults(workspaceWithLanguage("de"), "vat_payer").language).toBe("cs");
    expect(parseWorkspaceDefaults(workspaceWithLanguage(7), "vat_payer").language).toBe("cs");
    expect(parseWorkspaceDefaults(null, "vat_payer").language).toBe("cs");
  });

  test("templates keep every Locale and clear unknown languages", () => {
    for (const locale of LOCALES) {
      expect(decodeTemplate(templateWithLanguage(locale))?.language).toBe(locale);
    }
    expect(decodeTemplate(templateWithLanguage("de"))?.language).toBeNull();
    expect(decodeTemplate(templateWithLanguage(undefined))?.language).toBeNull();
  });
});
