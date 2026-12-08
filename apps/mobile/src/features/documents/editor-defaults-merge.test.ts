import { describe, expect, test } from "bun:test";
import {
  BankAccountId,
  ContactId,
  CurrencyCode,
  IsoDate,
  NumberingSeriesId,
  type NumberingSeriesView,
} from "@kvitbit/domain/contract";
import type { BankAccountOption, ContactOption, WorkspaceDefaultsView } from "./codecs";
import { applyContactDefaults, draftForNew } from "./editor-model";
import { mergeLoadedNewDraftDefaults } from "./editor-state";

const CZK = CurrencyCode.make("CZK");
const EUR = CurrencyCode.make("EUR");
const TODAY = IsoDate.make("2026-12-08");
const EUR_CONTACT_ID = ContactId.make("01930000-0000-7000-8000-000000000201");
const CZK_BANK_ID = BankAccountId.make("01930000-0000-7000-8000-000000000103");
const EUR_BANK_ID = BankAccountId.make("01930000-0000-7000-8000-000000000104");
const WS_SERIES_ID = NumberingSeriesId.make("01930000-0000-7000-8000-000000000301");
const CONTACT_SERIES_ID = NumberingSeriesId.make("01930000-0000-7000-8000-000000000302");

const placeholderDefaults: WorkspaceDefaultsView = {
  currency: CZK,
  dueDays: 14,
  language: "cs",
  paymentMethod: "bank_transfer",
  paymentRounding: "none",
  note: null,
  preferredSeriesByKind: {},
  taxRegime: "vat_payer",
};

const loadedDefaults: WorkspaceDefaultsView = {
  currency: CZK,
  dueDays: 21,
  language: "cs",
  paymentMethod: "bank_transfer",
  paymentRounding: "none",
  note: "Workspace note",
  preferredSeriesByKind: { invoice: WS_SERIES_ID },
  taxRegime: "vat_payer",
};

const bankAccounts: ReadonlyArray<BankAccountOption> = [
  {
    id: CZK_BANK_ID,
    name: "CZK main",
    iban: "CZ6508000000192000145399",
    bic: null,
    currency: CZK,
    isDefault: true,
  },
  {
    id: EUR_BANK_ID,
    name: "EUR main",
    iban: "DE89370400440532013000",
    bic: null,
    currency: EUR,
    isDefault: true,
  },
];

const seriesList: ReadonlyArray<NumberingSeriesView> = [
  {
    id: WS_SERIES_ID,
    kind: "invoice",
    name: "Standard",
    pattern: "FV-{YYYY}-{NNNN}",
    periodKey: "2026",
    nextCounter: 1,
    nextNumber: "FV-2026-0001",
    isDefault: true,
  },
  {
    id: CONTACT_SERIES_ID,
    kind: "invoice",
    name: "EU",
    pattern: "EU-{YYYY}-{NNNN}",
    periodKey: "2026",
    nextCounter: 1,
    nextNumber: "EU-2026-0001",
    isDefault: false,
  },
];

const eurContact: ContactOption = {
  id: EUR_CONTACT_ID,
  name: "Euro GmbH",
  ico: null,
  dic: "DE123456789",
  billingEmails: ["billing@euro.test"],
  archived: false,
  defaults: {
    currency: EUR,
    dueDays: 30,
    language: "en",
    preferredSeriesByKind: { invoice: CONTACT_SERIES_ID },
  },
};

describe("mergeLoadedNewDraftDefaults", () => {
  test("picking an EUR contact before bank accounts and series load pairs EUR with the EUR bank account and contact series", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const pickedEarly = applyContactDefaults(baseline, eurContact, placeholderDefaults, [], []);
    expect(pickedEarly.currency).toBe(EUR);
    expect(pickedEarly.bankAccountId).toBeNull();
    expect(pickedEarly.seriesId).toBeNull();

    const merged = mergeLoadedNewDraftDefaults({
      current: pickedEarly,
      baseline,
      references: {
        contacts: [eurContact],
        workspaceDefaults: loadedDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.contactId).toBe(EUR_CONTACT_ID);
    expect(merged.currency).toBe(EUR);
    expect(merged.bankAccountId).toBe(EUR_BANK_ID);
    expect(merged.seriesId).toBe(CONTACT_SERIES_ID);
    expect(merged.language).toBe("en");
  });

  test("changing currency to EUR manually before references load picks the EUR bank account", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const edited = { ...baseline, currency: EUR, note: "Custom user note" };

    const merged = mergeLoadedNewDraftDefaults({
      current: edited,
      baseline,
      references: {
        contacts: [eurContact],
        workspaceDefaults: loadedDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.currency).toBe(EUR);
    expect(merged.bankAccountId).toBe(EUR_BANK_ID);
    expect(merged.seriesId).toBe(WS_SERIES_ID);
    expect(merged.note).toBe("Custom user note");
  });

  test("picking an EUR contact then switching currency back to CZK before load keeps CZK and picks the CZK bank account", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const pickedEarly = applyContactDefaults(baseline, eurContact, placeholderDefaults, [], []);
    const revertedCurrency = { ...pickedEarly, currency: CZK, bankAccountId: null };

    const merged = mergeLoadedNewDraftDefaults({
      current: revertedCurrency,
      baseline,
      references: {
        contacts: [eurContact],
        workspaceDefaults: loadedDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.currency).toBe(CZK);
    expect(merged.bankAccountId).toBe(CZK_BANK_ID);
    expect(merged.seriesId).toBe(CONTACT_SERIES_ID);
  });

  test("picking an English contact then switching language back to Czech before load keeps Czech", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const pickedEarly = applyContactDefaults(baseline, eurContact, placeholderDefaults, [], []);
    const revertedLanguage = { ...pickedEarly, language: "cs" as const };

    const merged = mergeLoadedNewDraftDefaults({
      current: revertedLanguage,
      baseline,
      references: {
        contacts: [eurContact],
        workspaceDefaults: loadedDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.language).toBe("cs");
    expect(merged.currency).toBe(EUR);
    expect(merged.bankAccountId).toBe(EUR_BANK_ID);
  });
});
