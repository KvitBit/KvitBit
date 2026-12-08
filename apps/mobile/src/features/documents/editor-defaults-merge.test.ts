import { describe, expect, test } from "bun:test";
import {
  BankAccountId,
  ContactId,
  CurrencyCode,
  IsoDate,
  NumberingSeriesId,
  type NumberingSeriesView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type { BankAccountOption, ContactOption, WorkspaceDefaultsView } from "./codecs";
import { applyContactDefaults, draftForNew } from "./editor-model";
import {
  mergeLoadedNewDraftDefaults,
  type NewDraftDefaultField,
  recordNewDraftTouchedFields,
} from "./editor-state";

const CZK = CurrencyCode.make("CZK");
const EUR = CurrencyCode.make("EUR");
const TODAY = IsoDate.make("2026-12-08");
const EUR_CONTACT_ID = ContactId.make("01930000-0000-7000-8000-000000000201");
const PLAIN_CONTACT_ID = ContactId.make("01930000-0000-7000-8000-000000000202");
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

const plainContact: ContactOption = {
  id: PLAIN_CONTACT_ID,
  name: "Plain Client s.r.o.",
  ico: "12345678",
  dic: null,
  billingEmails: ["plain@client.test"],
  archived: false,
  defaults: {},
};

const eurWorkspaceDefaults: WorkspaceDefaultsView = {
  currency: EUR,
  dueDays: 30,
  language: "en",
  paymentMethod: "card",
  paymentRounding: "none",
  note: "Workspace EUR note",
  preferredSeriesByKind: { invoice: WS_SERIES_ID },
  taxRegime: "vat_payer",
};

function trackEdits(
  steps: ReadonlyArray<ReturnType<typeof draftForNew>>,
): ReadonlySet<NewDraftDefaultField> {
  const touched = new Set<NewDraftDefaultField>();
  for (let i = 1; i < steps.length; i += 1) {
    recordNewDraftTouchedFields({
      touched,
      prev: steps[i - 1] ?? null,
      next: steps[i] ?? null,
    });
  }
  return touched;
}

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
      touchedFields: trackEdits([baseline, pickedEarly]),
      today: TODAY,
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
      touchedFields: trackEdits([baseline, edited]),
      today: TODAY,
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
      touchedFields: trackEdits([baseline, pickedEarly, revertedCurrency]),
      today: TODAY,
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
      touchedFields: trackEdits([baseline, pickedEarly, revertedLanguage]),
      today: TODAY,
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

  test("picking a contact with no defaults before workspace defaults load still applies the loaded workspace defaults", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const pickedEarly = applyContactDefaults(baseline, plainContact, placeholderDefaults, [], []);
    const merged = mergeLoadedNewDraftDefaults({
      current: pickedEarly,
      baseline,
      touchedFields: trackEdits([baseline, pickedEarly]),
      today: TODAY,
      references: {
        contacts: [plainContact],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts,
        seriesList,
      },
    });

    const loadedBase = draftForNew({
      kind: "invoice",
      workspaceDefaults: eurWorkspaceDefaults,
      contact: null,
      bankAccounts,
      seriesList,
      today: TODAY,
    });
    const expectedAfterLoad = applyContactDefaults(
      loadedBase,
      plainContact,
      eurWorkspaceDefaults,
      bankAccounts,
      seriesList,
    );

    expect(merged.contactId).toBe(expectedAfterLoad.contactId);
    expect(merged.currency).toBe(expectedAfterLoad.currency);
    expect(merged.language).toBe(expectedAfterLoad.language);
    expect(merged.dueOn).toBe(expectedAfterLoad.dueOn);
    expect(merged.paymentMethod).toBe(expectedAfterLoad.paymentMethod);
    expect(merged.note).toBe(expectedAfterLoad.note);
    expect(merged.bankAccountId).toBe(expectedAfterLoad.bankAccountId);
    expect(merged.seriesId).toBe(expectedAfterLoad.seriesId);
  });

  test("selecting a CZK bank account before EUR workspace defaults load replaces it with the EUR bank account", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const pickedCzkBank = { ...baseline, bankAccountId: CZK_BANK_ID };

    const merged = mergeLoadedNewDraftDefaults({
      current: pickedCzkBank,
      baseline,
      touchedFields: trackEdits([baseline, pickedCzkBank]),
      today: TODAY,
      references: {
        contacts: [],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.currency).toBe(EUR);
    expect(merged.bankAccountId).toBe(EUR_BANK_ID);

    const czkOnlyAccounts = Arr.filter(bankAccounts, (b) => b.currency === CZK);
    const mergedNoEurBank = mergeLoadedNewDraftDefaults({
      current: pickedCzkBank,
      baseline,
      touchedFields: trackEdits([baseline, pickedCzkBank]),
      today: TODAY,
      references: {
        contacts: [],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts: czkOnlyAccounts,
        seriesList,
      },
    });
    expect(mergedNoEurBank.currency).toBe(EUR);
    expect(mergedNoEurBank.bankAccountId).toBeNull();
  });

  test("editing currency and dueOn before picking a contact with no defaults still hydrates workspace defaults on load", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const editedBeforePick = { ...baseline, currency: EUR, dueOn: "2026-12-31" };
    const pickedPlain = applyContactDefaults(
      editedBeforePick,
      plainContact,
      placeholderDefaults,
      [],
      [],
    );

    const merged = mergeLoadedNewDraftDefaults({
      current: pickedPlain,
      baseline,
      touchedFields: trackEdits([baseline, editedBeforePick, pickedPlain]),
      today: TODAY,
      references: {
        contacts: [plainContact],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts,
        seriesList,
      },
    });

    const loadedBase = draftForNew({
      kind: "invoice",
      workspaceDefaults: eurWorkspaceDefaults,
      contact: null,
      bankAccounts,
      seriesList,
      today: TODAY,
    });
    const expectedAfterLoad = applyContactDefaults(
      loadedBase,
      plainContact,
      eurWorkspaceDefaults,
      bankAccounts,
      seriesList,
    );

    expect(merged.currency).toBe(expectedAfterLoad.currency);
    expect(merged.dueOn).toBe(expectedAfterLoad.dueOn);
    expect(merged.bankAccountId).toBe(expectedAfterLoad.bankAccountId);
    expect(merged.seriesId).toBe(expectedAfterLoad.seriesId);
  });

  test("editing issuedOn to a post-dated date and picking a contact before load derives dueOn from issuedOn", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const postDated = { ...baseline, issuedOn: "2027-01-15" };
    const pickedPlain = applyContactDefaults(postDated, plainContact, placeholderDefaults, [], []);

    const merged = mergeLoadedNewDraftDefaults({
      current: pickedPlain,
      baseline,
      touchedFields: trackEdits([baseline, postDated, pickedPlain]),
      today: TODAY,
      references: {
        contacts: [plainContact],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.issuedOn).toBe("2027-01-15");
    expect(merged.dueOn).toBe("2027-02-14");
  });

  test("unparseable issuedOn during contact pick preserves user-edited dueOn when defaults load", () => {
    const baseline = draftForNew({
      kind: "invoice",
      workspaceDefaults: placeholderDefaults,
      contact: null,
      bankAccounts: [],
      seriesList: [],
      today: TODAY,
    });
    const editedDue = { ...baseline, dueOn: "2027-03-01" };
    const partialIssue = { ...editedDue, issuedOn: "2027-01-" };
    const pickedPlain = applyContactDefaults(
      partialIssue,
      plainContact,
      placeholderDefaults,
      [],
      [],
    );

    const merged = mergeLoadedNewDraftDefaults({
      current: pickedPlain,
      baseline,
      touchedFields: trackEdits([baseline, editedDue, partialIssue, pickedPlain]),
      today: TODAY,
      references: {
        contacts: [plainContact],
        workspaceDefaults: eurWorkspaceDefaults,
        bankAccounts,
        seriesList,
      },
    });

    expect(merged.issuedOn).toBe("2027-01-");
    expect(merged.dueOn).toBe("2027-03-01");
  });
});
