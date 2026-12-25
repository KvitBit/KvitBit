import { describe, expect, test } from "bun:test";
import { ThemeWarning, UnauthorizedReason } from "@kvitbit/api-contract";
import {
  AlertTopic,
  BankMailInboundOutcome,
  BankMovementDirection,
  BankMovementReviewReason,
  BankMovementStatus,
  BankProvider,
  ConflictReason,
  DeliveryStatus,
  DocumentKind,
  DocumentRelation,
  DocumentSettlement,
  DocumentStatus,
  EntityKind,
  ExpenseStatus,
  IncomeExpenseMode,
  InvitationStatus,
  IssueCode,
  Locale as LocaleSchema,
  type Localized,
  PaymentMethod,
  PdfTemplate,
  ReportKind,
  Role,
  SCOPE_AREAS,
  ScopeLevel,
  TaxExportWarning,
  TaxExportWarningCode,
  TaxFilingType,
  TaxForm,
  TaxOfficeCode,
  TaxRegime,
  TaxSubjectType,
  TaxSummaryKey,
  ThemeContrast,
  ThemeMode,
  ThemePresetId,
  ThemeStyle,
  UnavailableDependency,
  VatTreatment,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { COMMAND_COPY, COMMAND_IDS, PALETTE_TEXT } from "../../src/commands";
import {
  catalogs,
  cs,
  en,
  enSections,
  INTL_TAG,
  isMessageKey,
  LOCALES,
  type Locale,
  MESSAGE_KEYS,
  PLURAL_SLOTS,
  UI_ISSUE_CODES,
} from "../../src/i18n";
import type { AnyMessage } from "../../src/i18n/types";
import { stringifyJson } from "../../src/json";

const REMAINING_BRACE = /[{}]/;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
const DOTTED_KEY = /^[a-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

const forms = (m: AnyMessage): ReadonlyArray<string> =>
  Predicate.isString(m)
    ? [m]
    : Arr.filter(Rec.values<string, string | undefined>(m), Predicate.isNotUndefined);

const placeholders = (m: AnyMessage): ReadonlyArray<string> =>
  [
    ...new Set(
      Arr.flatMap(forms(m), (f) => Arr.map([...Str.matchAll(PLACEHOLDER)(f)], (x) => x[1] ?? "")),
    ),
  ].sort(Order.String);

const enRecord: Readonly<Record<string, AnyMessage>> = en;

const record = (locale: Locale): Readonly<Record<string, AnyMessage>> => catalogs[locale];

/** Letters each language's copy must use somewhere (catches a scaffold left untranslated). */
const SCRIPT_LETTERS: Localized<string> = {
  cs: "áčďéěíňóřšťúůýž",
  en: "abcdefghijklmnopqrstuvwxyz",
  pl: "ąćęłńóśźż",
  sk: "áäčďéíľňóôšťúýž",
  uk: "абвгдеєжзиіїйклмнопрстуфхцчшщьюя",
  vi: "ăâđêôơư",
};

/** Letters that betray another language left in place (Czech in sk, Russian in uk). */
const FOREIGN_LETTERS: Localized<string> = {
  cs: "",
  en: "",
  pl: "ěřů",
  sk: "ěřů",
  uk: "ыэъё",
  vi: "",
};

const sortedSlots = (m: AnyMessage | undefined): ReadonlyArray<string> =>
  Predicate.isObject(m) ? Rec.keys<string, string | undefined>(m).sort(Order.String) : [];

describe("catalog parity", () => {
  test("every locale has a catalog", () => {
    expect(Rec.keys(catalogs).sort(Order.String)).toEqual([...LOCALES].sort(Order.String));
    expect(Rec.keys(PLURAL_SLOTS).sort(Order.String)).toEqual([...LOCALES].sort(Order.String));
  });

  test("no key is defined in two sections (spread would hide it)", () => {
    const total = Arr.reduce(
      Rec.values(enSections),
      0,
      (n, s) => n + Rec.keys<string, AnyMessage>(s).length,
    );
    expect(total).toBe(MESSAGE_KEYS.length);
    expect(MESSAGE_KEYS.length).toBeGreaterThan(900);
  });

  describe.each([...LOCALES])("%s", (locale) => {
    const messages = record(locale);

    test("has exactly the keys of en", () => {
      const keys = Rec.keys(messages);
      expect(Arr.filter(keys, (k) => !(k in en))).toEqual([]);
      expect(Arr.filter(MESSAGE_KEYS, (k) => !(k in messages))).toEqual([]);
    });

    test("every key has the placeholders of en", () => {
      const mismatches = Arr.filter(
        MESSAGE_KEYS,
        (k) =>
          Arr.join(placeholders(enRecord[k] ?? ""), ",") !==
          Arr.join(placeholders(messages[k] ?? ""), ","),
      );
      expect(mismatches).toEqual([]);
    });

    test("plural messages have exactly the locale's CLDR slots, each with {count}", () => {
      const slots = [...PLURAL_SLOTS[locale]].sort(Order.String);
      const intl = [...new Intl.PluralRules(INTL_TAG[locale]).resolvedOptions().pluralCategories];
      expect(intl.sort(Order.String)).toEqual(slots);
      for (const key of MESSAGE_KEYS) {
        const m = messages[key];
        expect(Predicate.isString(m)).toBe(Predicate.isString(enRecord[key]));
        if (Predicate.isString(m)) continue;
        expect(sortedSlots(m)).toEqual(slots);
        for (const f of forms(m ?? "")) expect(f).toContain("{count}");
      }
    });

    test("braces only appear as well-formed placeholders", () => {
      const stray = Arr.filter(MESSAGE_KEYS, (k) =>
        Arr.some(forms(messages[k] ?? ""), (f) =>
          REMAINING_BRACE.test(Str.replace(PLACEHOLDER, "")(f)),
        ),
      );
      expect(stray).toEqual([]);
    });

    test("no empty copy and keys are dotted", () => {
      for (const key of MESSAGE_KEYS) {
        expect(key).toMatch(DOTTED_KEY);
        for (const f of forms(messages[key] ?? "")) expect(Str.trim(f).length).toBeGreaterThan(0);
      }
    });

    test("copy is written in the locale's language", () => {
      const text = Str.toLowerCase(Arr.join(Arr.flatMap(Rec.values(messages), forms), " "));
      for (const ch of SCRIPT_LETTERS[locale]) expect(text).toContain(ch);
      for (const ch of FOREIGN_LETTERS[locale]) expect(text).not.toContain(ch);
    });
  });

  test("translations are not left as their scaffold source", () => {
    const sameAs = (locale: Locale, source: Locale): number =>
      Arr.filter(
        MESSAGE_KEYS,
        (k) => stringifyJson(record(locale)[k]) === stringifyJson(record(source)[k]),
      ).length;
    // A scaffold left in place matches its source almost everywhere. Slovak legitimately shares
    // about 16% of its UI words with Czech (Doklady, Kontakty, PDF), so the bar is a fifth.
    const limit = MESSAGE_KEYS.length / 5;
    for (const [locale, source] of [
      ["pl", "cs"],
      ["sk", "cs"],
      ["uk", "cs"],
      ["vi", "en"],
    ] as const)
      expect({ locale, same: sameAs(locale, source) <= limit }).toEqual({ locale, same: true });
  });

  test("command palette catalogs have full 6-locale parity", () => {
    const paletteKeys = Rec.keys(PALETTE_TEXT.en).sort(Order.String);
    const commandKeys = [...COMMAND_IDS].sort(Order.String);
    for (const locale of LOCALES) {
      expect(Rec.keys(COMMAND_COPY[locale]).sort(Order.String)).toEqual(commandKeys);
      expect(Rec.keys(PALETTE_TEXT[locale]).sort(Order.String)).toEqual(paletteKeys);
    }
  });
});

/** Issue codes the api-contract package emits literally (`code: "x.y"`), read from its source. */
const ISSUE_CODE_LITERAL = /code: "([a-z_]+\.[a-z_]+)"/g;
const apiContractIssueCodes = (): Promise<ReadonlyArray<string>> => {
  const root = new URL("../../../api-contract/src/", import.meta.url);
  const files = [...new Bun.Glob("**/*.ts").scanSync({ cwd: Bun.fileURLToPath(root) })];
  return Promise.all(Arr.map(files, (file) => Bun.file(new URL(file, root)).text())).then(
    (sources) =>
      Arr.flatMap(sources, (source) =>
        Arr.map([...Str.matchAll(ISSUE_CODE_LITERAL)(source)], (match) => match[1] ?? ""),
      ),
  );
};

describe("issue and error coverage", () => {
  test("every domain IssueCode has issue.<code>", () => {
    const missing = Arr.filter(IssueCode.literals, (c) => !isMessageKey(`issue.${c}`));
    expect(IssueCode.literals.length).toBeGreaterThan(30);
    expect(missing).toEqual([]);
  });

  test("every api-contract issue code (ThemeWarning, literal codes) has issue.<code>", async () => {
    const codes = [...ThemeWarning.literals, ...(await apiContractIssueCodes())];
    expect(codes).toContain("request.malformed");
    expect(Arr.filter(codes, (c) => !isMessageKey(`issue.${c}`))).toEqual([]);
  });

  test("every UI-only issue code has issue.<code> and every issue.* key is a known code", () => {
    expect(Arr.filter(UI_ISSUE_CODES, (c) => !isMessageKey(`issue.${c}`))).toEqual([]);
    const known = new Set<string>([...IssueCode.literals, ...UI_ISSUE_CODES]);
    const orphans = Arr.filter(
      Arr.filter(MESSAGE_KEYS, (k) => Fn.pipe(k, Str.startsWith("issue."))),
      (k) => !known.has(Fn.pipe(k, Str.slice("issue.".length))),
    );
    expect(orphans).toEqual([]);
  });

  test("error copy exists for every edge and core error variant", () => {
    const keys = [
      ...Arr.map(UnauthorizedReason.literals, (r) => `error.unauthorized.${r}`),
      ...Arr.map(ConflictReason.literals, (r) => `error.conflict.${r}`),
      ...Arr.map(UnavailableDependency.literals, (d) => `error.unavailable.${d}`),
      ...Arr.map(EntityKind.literals, (e) => `enum.entity.${e}`),
      "error.invalidBotProof",
      "error.originRejected",
      "error.preconditionFailed",
      "error.preconditionRequired",
      "error.payloadTooLarge",
      "error.rateLimited",
      "error.notFound",
      "error.forbidden",
      "error.invalid",
      "error.network",
      "error.offline",
      "error.timeout",
      "error.cancelled",
      "error.unknown",
    ];
    expect(Arr.filter(keys, (k) => !isMessageKey(k))).toEqual([]);
  });
});

describe("enum labels follow the domain unions", () => {
  const unions: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["documentKind", DocumentKind.literals],
    ["documentKindPlural", DocumentKind.literals],
    ["documentStatus", DocumentStatus.literals],
    ["settlement", DocumentSettlement.literals],
    ["documentRelation", DocumentRelation.literals],
    ["paymentMethod", PaymentMethod.literals],
    ["bankMovementStatus", BankMovementStatus.literals],
    ["bankMovementDirection", BankMovementDirection.literals],
    ["bankMovementReviewReason", BankMovementReviewReason.literals],
    ["bankMailInboundOutcome", BankMailInboundOutcome.literals],
    ["bankProvider", BankProvider.literals],
    ["vatTreatment", VatTreatment.literals],
    ["taxRegime", TaxRegime.literals],
    ["taxRegimeHint", TaxRegime.literals],
    ["role", Role.literals],
    ["invitationStatus", InvitationStatus.literals],
    ["scopeArea", SCOPE_AREAS],
    ["scopeLevel", ScopeLevel.literals],
    ["themePreset", ThemePresetId.literals],
    ["themeStyle", ThemeStyle.literals],
    ["themeMode", ThemeMode.literals],
    ["themeContrast", ThemeContrast.literals],
    ["locale", LocaleSchema.literals],
    ["reportKind", ReportKind.literals],
    ["pdfTemplate", PdfTemplate.literals],
    ["deliveryStatus", DeliveryStatus.literals],
    ["expenseStatus", ExpenseStatus.literals],
    ["entity", EntityKind.literals],
    ["taxForm", TaxForm.literals],
    ["taxOffice", TaxOfficeCode.literals],
    ["taxSubjectType", TaxSubjectType.literals],
    ["taxFilingType", TaxFilingType.literals],
    ["incomeExpenseMode", IncomeExpenseMode.literals],
    ["taxSummary", TaxSummaryKey.literals],
    ["taxWarning", TaxExportWarningCode.literals],
    ["taxWarningSeverity", TaxExportWarning.fields.severity.literals],
  ];
  for (const [name, values] of unions) {
    test(`enum.${name}.* covers every value`, () => {
      expect(Arr.filter(values, (v) => !isMessageKey(`enum.${name}.${v}`))).toEqual([]);
    });
  }

  test("theme preset names match the product naming", () => {
    expect(en["enum.themePreset.graphite_atelier"]).toBe("Graphite Atelier");
    expect(en["enum.themePreset.forest"]).toBe("Banknote Emerald");
    expect(en["enum.themePreset.sand"]).toBe("Prague Ledger");
    expect(en["enum.themePreset.graphite"]).toBe("Pure Graphite");
  });

  test("every catalog names each locale in that locale's own language", () => {
    const native: Localized<string> = {
      cs: "Čeština",
      en: "English",
      pl: "Polski",
      sk: "Slovenčina",
      uk: "Українська",
      vi: "Tiếng Việt",
    };
    for (const catalog of LOCALES)
      for (const named of LOCALES)
        expect(record(catalog)[`enum.locale.${named}`]).toBe(native[named]);
  });

  test("every AlertTopic has inbox title, body, and settings label in every locale", () => {
    const keys = Arr.flatMap(AlertTopic.literals, (topic) => [
      `notifications.topic.${topic}.title`,
      `notifications.topic.${topic}.body`,
      `account.notifications.topic.${topic}`,
    ]);
    expect(AlertTopic.literals).toHaveLength(19);
    expect(Arr.filter(keys, (k) => !isMessageKey(k))).toEqual([]);
  });

  test("Czech accounting terms", () => {
    expect(cs["enum.documentKind.proforma"]).toBe("Zálohová faktura");
    expect(cs["enum.documentKind.credit_note"]).toBe("Opravný daňový doklad");
    expect(cs["enum.documentKind.payment_tax_document"]).toBe("Daňový doklad k přijaté platbě");
    expect(cs["enum.taxRegime.non_vat_payer"]).toBe("Neplátce DPH");
    expect(cs["contacts.override.inherited"]).toBe("Převzato z pracovního prostoru");
    expect(cs["contacts.override.overridden"]).toBe("Přepsáno");
  });
});
