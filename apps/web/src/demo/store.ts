/**
 * Shared mutable fixture store for demo mode. One store backs every demo route group so mutations
 * made through one screen (contacts, settings, expenses, documents, payments, templates, address
 * books, tax profile) are immediately visible across all other screens, while tests can call
 * `createDemoStore()` to obtain an isolated store with zero cross-test state leakage.
 */

import {
  type AccountPreferences,
  type AddressBookView,
  ApiKeyId,
  type ApiKeyView,
  type ConnectedAppView,
  type ContactRole,
  READ_SCOPES,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  CurrencyCode,
  type DocumentView,
  InvitationId,
  type InvitationView,
  IsoDate,
  type MemberView,
  NumberingSeriesId,
  type NumberingSeriesView,
  UserId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceView,
} from "@kvitbit/domain";
import type {
  ContactDefaults,
  TaxProfile,
  VatBreakdown,
  VatBucket,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as BigDecimal from "effect/BigDecimal";
import type * as Schema from "effect/Schema";
import type {
  ContactSnapshotData,
  PaymentViewData,
  TemplateViewData,
} from "../page/documents/shared";
import type { PasskeyItem, SessionItem } from "../page/settings/models";
import { DEMO_USER, DEMO_WORKSPACE, demoId } from "./shell";

// The JSON codec represents BigDecimal values as strings in the demo store.
type DemoWire<T> = T extends BigDecimal.BigDecimal
  ? string
  : T extends object
    ? { -readonly [Key in keyof T]: DemoWire<T[Key]> }
    : T;

export interface DemoContact {
  id: string;
  roles: ReadonlyArray<ContactRole>;
  name: string;
  ico: string | null;
  dic: string | null;
  legalForm: string | null;
  address: {
    street: string | null;
    city: string | null;
    postalCode: string | null;
    country: string;
  };
  billingEmails: ReadonlyArray<string>;
  phone: string | null;
  note: string | null;
  defaults: ContactDefaults;
  registryFetchedAt: string | null;
  archived: boolean;
  revision: number;
}

export interface DemoPriceListItem {
  id: string;
  name: string;
  description: string | null;
  unit: string | null;
  unitPrice: string;
  currency: string;
  vat: string | null;
  archived: boolean;
  revision: number;
}

export type DemoDocument = DemoWire<typeof DocumentView.Encoded> & {
  contact: typeof ContactSnapshotData.Encoded;
};

export type DemoDocumentPayment = Omit<DemoWire<typeof PaymentViewData.Encoded>, "target"> & {
  target: { document: string | undefined };
  bankMovementId: string | null;
};

export type DemoTemplate = Omit<DemoWire<typeof TemplateViewData.Encoded>, "input"> & {
  input: Schema.Json;
};

interface DemoTemplateRun {
  readonly occurrence: string;
  readonly outcome: string;
  readonly at: string;
  readonly document: { readonly id: string; readonly number: string } | null;
  readonly delivery: { readonly id: string; readonly status: string } | null;
  readonly failure: string | null;
}

export interface DemoExpense {
  id: string;
  revision: number;
  status: "complete" | "incomplete";
  supplier: {
    country: string | null;
    contactId: string | null;
    name: string | null;
    ico: string | null;
    dic: string | null;
  } | null;
  supplierDocumentNumber: string | null;
  variableSymbol: string | null;
  issuedOn: string | null;
  taxableSupplyOn: string | null;
  dueOn: string | null;
  currency: string | null;
  total: string | null;
  vat: Array<{
    treatment: string;
    base: string;
    vat: string;
    selfAssessed: "standard" | "reduced" | null;
  }> | null;
  totals: Schema.toCodecJson<typeof VatBreakdown>["Encoded"] | null;
  selfAssessed: ReadonlyArray<Schema.toCodecJson<typeof VatBucket>["Encoded"]>;
  fx: {
    rate: string;
    quantity: number;
    fixingDate: string | null;
    source: "cnb" | "manual";
  } | null;
  totalCzk: string | null;
  deductibility: "full" | "none" | { partial: number };
  deductibleVat: { amount: string; currency: string } | null;
  deductibleVatCzk: string | null;
  category: string | null;
  tags: ReadonlyArray<string>;
  note: string | null;
  attachments: Array<{
    id: string;
    expenseId: string;
    name: string;
    contentType: string;
    bytes: number;
    sha256: string;
    createdAt: string;
  }>;
  payment: {
    settlement: "unpaid" | "partially_paid" | "paid" | "overpaid";
    paid: { amount: string; currency: string } | null;
    payments: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface DemoExpensePayment {
  id: string;
  revision: number;
  target: { expense: string };
  amount: { amount: string; currency: string };
  paidOn: string;
  method: string;
  note: string | null;
  taxDocument: null;
  bankMovementId: string | null;
  createdAt: string;
}

export interface StoredTaxProfile {
  readonly profile: TaxProfile | null;
  readonly revision: number;
  readonly updatedAt: string | null;
}

export interface DemoStore {
  nextSeq: () => number;
  nextId: () => string;
  readonly contacts: [DemoContact, DemoContact, ...Array<DemoContact>];
  readonly priceListItems: Array<DemoPriceListItem>;
  readonly initialDocument: DemoDocument;
  readonly documents: Array<DemoDocument>;
  readonly documentPayments: Array<DemoDocumentPayment>;
  readonly templates: Array<DemoTemplate>;
  readonly runsByTemplate: Map<string, Array<DemoTemplateRun>>;
  readonly expenses: Array<DemoExpense>;
  readonly expensePayments: Array<DemoExpensePayment>;
  workspace: WorkspaceView;
  series: Array<NumberingSeriesView>;
  members: Array<MemberView>;
  invitations: Array<InvitationView>;
  apiKeys: Array<ApiKeyView>;
  connectedApps: Array<ConnectedAppView>;
  preferences: AccountPreferences;
  passkeys: Array<PasskeyItem>;
  sessions: Array<Omit<SessionItem, "current">>;
  readonly addressBooksByWorkspace: Map<string, Map<string, AddressBookView>>;
  nextAddressBookSeq: () => number;
  readonly taxProfiles: Map<string, StoredTaxProfile>;
}

const CONTACT_1_ID = demoId(201);
const CONTACT_2_ID = demoId(202);
const CONTACT_3_ID = demoId(203);
const ITEM_1_ID = demoId(301);
const ITEM_2_ID = demoId(302);
const ITEM_3_ID = demoId(303);
const BANK_CZK_ID = demoId(501);
const DOC_1_ID = demoId(601);
const DOC_2_ID = demoId(602);
const DOC_3_ID = demoId(603);
const DOC_4_ID = demoId(604);
const PAY_1_ID = demoId(701);
const TPL_1_ID = demoId(801);
const TPL_2_ID = demoId(802);
const SCHED_1_ID = demoId(811);
const SCHED_2_ID = demoId(812);

const wsId = WorkspaceId.make(DEMO_WORKSPACE.id);
const ownerId = UserId.make(DEMO_USER.id);
const adminId = UserId.make(demoId(2));
const accountantId = UserId.make(demoId(3));

export const DEMO_CURRENT_SESSION_ID = "demo";

export const toContactSnapshot = (c: DemoContact) => ({
  contactId: c.id,
  name: c.name,
  ico: c.ico,
  dic: c.dic,
  legalForm: c.legalForm,
  address: { ...c.address },
  billingEmails: [...c.billingEmails],
});

export const createDemoStore = (): DemoStore => {
  let seq = 900;
  let addressBookSeq = 0;
  const contacts = seedContacts();
  const seededDocs = seedDocuments(contacts);
  const nextSeq = () => ++seq;
  return {
    nextSeq,
    nextId: () => demoId(nextSeq()),
    contacts,
    priceListItems: seedPriceListItems(),
    initialDocument: seededDocs[0],
    documents: [...seededDocs],
    documentPayments: seedDocumentPayments(),
    templates: seedTemplates(),
    runsByTemplate: seedTemplateRuns(),
    expenses: seedExpenses(),
    expensePayments: seedExpensePayments(),
    workspace: seedWorkspace(),
    series: seedSeries(),
    members: seedMembers(),
    invitations: seedInvitations(),
    apiKeys: seedApiKeys(),
    connectedApps: seedConnectedApps(),
    preferences: seedPreferences(),
    passkeys: seedPasskeys(),
    sessions: seedSessions(),
    addressBooksByWorkspace: new Map(),
    nextAddressBookSeq: () => ++addressBookSeq,
    taxProfiles: new Map(),
  };
};

const seedContacts = (): [DemoContact, DemoContact, ...Array<DemoContact>] => [
  {
    id: CONTACT_1_ID,
    roles: ["customer"],
    name: "Nordic Craft s.r.o.",
    ico: "04829132",
    dic: "CZ04829132",
    legalForm: "Společnost s ručením omezeným",
    address: { street: "Křižíkova 148/34", city: "Praha 8", postalCode: "186 00", country: "CZ" },
    billingEmails: ["fakturace@nordiccraft.cz"],
    phone: "+420 222 111 333",
    note: "Preferuje faktury v EUR pro zahraniční projekty.",
    defaults: {
      currency: CurrencyCode.make("EUR"),
      language: "en",
      dueDays: 21,
      paymentMethod: "bank_transfer",
      reminderPolicy: { mode: "custom", offsetsDays: [7, 14] },
    },
    registryFetchedAt: "2026-11-10T09:15:00.000Z",
    archived: false,
    revision: 2,
  },
  {
    id: CONTACT_2_ID,
    roles: ["supplier", "customer"],
    name: "Alza.cz a.s.",
    ico: "27082440",
    dic: "CZ27082440",
    legalForm: "Akciová společnost",
    address: { street: "Jankovcova 1522/53", city: "Praha 7", postalCode: "170 00", country: "CZ" },
    billingEmails: ["fakturace@alza.cz"],
    phone: "+420 225 340 111",
    note: null,
    defaults: {
      dueDays: 14,
      currency: CurrencyCode.make("CZK"),
      reminderPolicy: { mode: "inherit" },
    },
    registryFetchedAt: "2026-11-01T10:00:00.000Z",
    archived: false,
    revision: 1,
  },
  {
    id: CONTACT_3_ID,
    roles: ["customer", "supplier"],
    name: "Studio Křivánek s.r.o.",
    ico: "06412345",
    dic: "CZ06412345",
    legalForm: "Společnost s ručením omezeným",
    address: { street: "Lidická 26", city: "Brno", postalCode: "602 00", country: "CZ" },
    billingEmails: ["ucetni@krivanek.cz"],
    phone: null,
    note: null,
    defaults: { dueDays: 14, reminderPolicy: { mode: "inherit" } },
    registryFetchedAt: "2026-10-18T12:00:00.000Z",
    archived: false,
    revision: 1,
  },
];

const seedPriceListItems = (): Array<DemoPriceListItem> => [
  {
    id: ITEM_1_ID,
    name: "UX & produktový design",
    description: "Návrh rozhraní, prototypování a uživatelské testování",
    unit: "hod",
    unitPrice: "1850.00",
    currency: "CZK",
    vat: "standard",
    archived: false,
    revision: 1,
  },
  {
    id: ITEM_2_ID,
    name: "Frontend konzultace (EU)",
    description: "Technická konzultace pro klienty z EU (přenesená daňová povinnost)",
    unit: "hod",
    unitPrice: "70.00",
    currency: "EUR",
    vat: "reverse_charge",
    archived: false,
    revision: 2,
  },
  {
    id: ITEM_3_ID,
    name: "Měsíční správa design systému",
    description: null,
    unit: "měs.",
    unitPrice: "18000.00",
    currency: "CZK",
    vat: "standard",
    archived: false,
    revision: 1,
  },
];

const issuerSnapshot = () => ({
  workspaceId: DEMO_WORKSPACE.id,
  name: "Novák Design s.r.o.",
  ico: "14285714",
  dic: "CZ14285714",
  address: { street: "Křižíkova 148/34", city: "Praha 8", postalCode: "186 00", country: "CZ" },
  registerEntry: "Spisová značka C 351029 vedená u Městského soudu v Praze.",
  email: "fakturace@novakdesign.example.cz",
  phone: "+420 602 111 222",
  web: "https://novakdesign.example.cz",
  regime: "vat_payer" as const,
  bankAccount: {
    id: BANK_CZK_ID,
    name: "Fio CZK",
    currency: "CZK",
    accountNumber: "2401234567/2010",
    iban: "CZ6520100000002401234567",
    bic: "FIOBCZPPXXX",
  },
});

const seedDocuments = (
  contacts: [DemoContact, DemoContact, ...Array<DemoContact>],
): [DemoDocument, ...Array<DemoDocument>] => {
  const issuer = issuerSnapshot();
  const alza = contacts[1];
  const nordic = contacts[0];
  return [
    {
      id: DOC_1_ID,
      kind: "invoice",
      number: "2026-0041",
      status: "issued",
      locked: false,
      settlement: "unpaid",
      overdue: true,
      revision: 2,
      taxDocument: true,
      contact: toContactSnapshot(alza),
      issuer,
      dates: { issuedOn: "2026-10-15", taxableSupplyOn: "2026-10-15", dueOn: "2026-10-29" },
      paymentMethod: "bank_transfer",
      lines: [
        {
          id: demoId(651),
          item: ITEM_1_ID,
          description: "UX & produktový design — říjen",
          quantity: "40",
          unit: "hod",
          unitPrice: "1800",
          treatment: "standard",
          ratePercent: "21",
          amount: "72000",
          deducts: null,
        },
      ],
      totals: {
        buckets: [
          {
            treatment: "standard",
            ratePercent: "21",
            base: "72000",
            vat: "15120",
            gross: "87120",
            vatCzk: null,
          },
        ],
        net: { amount: "72000", currency: "CZK" },
        vat: { amount: "15120", currency: "CZK" },
        roundingAdjustment: { amount: "0", currency: "CZK" },
        gross: { amount: "87120", currency: "CZK" },
        vatCzk: null,
      },
      fx: null,
      statutoryNotes: [
        {
          code: "commercial_register",
          text: "Spisová značka C 351029 vedená u Městského soudu v Praze.",
        },
      ],
      paymentQr: null,
      related: [],
      share: {
        url: "https://kvitbit.com/i/demo-share-token-0041",
        views: 3,
        lastViewedAt: "2026-11-20T10:15:00Z",
      },
      deliveries: [
        {
          id: demoId(671),
          to: ["fakturace@alza.cz"],
          purpose: "document",
          status: "sent",
          at: "2026-10-15T09:05:00Z",
        },
      ],
    },
    {
      id: DOC_2_ID,
      kind: "proforma",
      number: "ZF-2026-0011",
      status: "issued",
      locked: false,
      settlement: "paid",
      overdue: false,
      revision: 3,
      taxDocument: false,
      contact: toContactSnapshot(alza),
      issuer,
      dates: { issuedOn: "2026-11-01", taxableSupplyOn: null, dueOn: "2026-11-15" },
      paymentMethod: "bank_transfer",
      lines: [
        {
          id: demoId(652),
          item: ITEM_2_ID,
          description: "Měsíční podpora webu — listopad",
          quantity: "1",
          unit: "měs",
          unitPrice: "12000",
          treatment: "standard",
          ratePercent: "21",
          amount: "12000",
          deducts: null,
        },
      ],
      totals: {
        buckets: [
          {
            treatment: "standard",
            ratePercent: "21",
            base: "12000",
            vat: "2520",
            gross: "14520",
            vatCzk: null,
          },
        ],
        net: { amount: "12000", currency: "CZK" },
        vat: { amount: "2520", currency: "CZK" },
        roundingAdjustment: { amount: "0", currency: "CZK" },
        gross: { amount: "14520", currency: "CZK" },
        vatCzk: null,
      },
      fx: null,
      statutoryNotes: [],
      paymentQr: null,
      related: [
        {
          relation: "tax_document_for",
          id: DOC_3_ID,
          kind: "payment_tax_document",
          number: "DD-2026-0004",
        },
      ],
      share: null,
      deliveries: [],
    },
    {
      id: DOC_3_ID,
      kind: "payment_tax_document",
      number: "DD-2026-0004",
      status: "issued",
      locked: true,
      settlement: "paid",
      overdue: false,
      revision: 1,
      taxDocument: true,
      contact: toContactSnapshot(alza),
      issuer,
      dates: { issuedOn: "2026-11-05", taxableSupplyOn: "2026-11-05", dueOn: "2026-11-05" },
      paymentMethod: "bank_transfer",
      lines: [
        {
          id: demoId(653),
          item: null,
          description: "Přijatá platba k záloze ZF-2026-0011",
          quantity: "1",
          unit: "ks",
          unitPrice: "12000",
          treatment: "standard",
          ratePercent: "21",
          amount: "12000",
          deducts: null,
        },
      ],
      totals: {
        buckets: [
          {
            treatment: "standard",
            ratePercent: "21",
            base: "12000",
            vat: "2520",
            gross: "14520",
            vatCzk: null,
          },
        ],
        net: { amount: "12000", currency: "CZK" },
        vat: { amount: "2520", currency: "CZK" },
        roundingAdjustment: { amount: "0", currency: "CZK" },
        gross: { amount: "14520", currency: "CZK" },
        vatCzk: null,
      },
      fx: null,
      statutoryNotes: [],
      paymentQr: null,
      related: [{ relation: "advance_of", id: DOC_2_ID, kind: "proforma", number: "ZF-2026-0011" }],
      share: null,
      deliveries: [],
    },
    {
      id: DOC_4_ID,
      kind: "invoice",
      number: null,
      status: "draft",
      locked: false,
      settlement: "unpaid",
      overdue: false,
      revision: 1,
      taxDocument: true,
      contact: toContactSnapshot(nordic),
      issuer,
      dates: { issuedOn: "2026-11-24", taxableSupplyOn: "2026-11-24", dueOn: "2026-12-24" },
      paymentMethod: "bank_transfer",
      lines: [
        {
          id: demoId(654),
          item: null,
          description: "Design system workshop",
          quantity: "2",
          unit: "day",
          unitPrice: "1200",
          treatment: "reverse_charge",
          ratePercent: "0",
          amount: "2400",
          deducts: null,
        },
      ],
      totals: {
        buckets: [
          {
            treatment: "reverse_charge",
            ratePercent: "0",
            base: "2400",
            vat: "0",
            gross: "2400",
            vatCzk: "0",
          },
        ],
        net: { amount: "2400", currency: "EUR" },
        vat: { amount: "0", currency: "EUR" },
        roundingAdjustment: { amount: "0", currency: "EUR" },
        gross: { amount: "2400", currency: "EUR" },
        vatCzk: { amount: "0", currency: "CZK" },
      },
      fx: { rate: "25.15", quantity: 1, fixingDate: "2026-11-24", source: "cnb" },
      statutoryNotes: [
        { code: "reverse_charge", text: "Reverse charge — customer accounts for VAT." },
      ],
      paymentQr: null,
      related: [],
      share: null,
      deliveries: [],
    },
  ];
};

const seedDocumentPayments = (): Array<DemoDocumentPayment> => [
  {
    id: PAY_1_ID,
    revision: 1,
    target: { document: DOC_2_ID },
    amount: { amount: "14520", currency: "CZK" },
    paidOn: "2026-11-05",
    method: "bank_transfer",
    note: "Bankovní převod",
    taxDocument: DOC_3_ID,
    bankMovementId: null,
    createdAt: "2026-11-05T14:20:00Z",
  },
];

const seedTemplates = (): Array<DemoTemplate> => [
  {
    id: TPL_1_ID,
    name: "Měsíční podpora webu — Alza",
    revision: 2,
    archived: false,
    input: {
      name: "Měsíční podpora webu — Alza",
      kind: "invoice",
      contact: CONTACT_2_ID,
      currency: "CZK",
      due: { inDays: 14 },
      paymentMethod: "bank_transfer",
      pricesIncludeVat: false,
      lines: [
        {
          description: "Měsíční podpora webu",
          quantity: "1",
          unit: "měs",
          unitPrice: "12000",
          vat: "standard",
        },
      ],
    },
    schedule: {
      id: SCHED_1_ID,
      every: { months: 1 },
      startOn: "2026-01-01",
      endOn: null,
      issueAs: "invoice",
      autoSend: true,
      nextOccurrence: "2026-12-01",
      paused: false,
      pausedReason: null,
      pausedError: null,
    },
  },
  {
    id: TPL_2_ID,
    name: "Kvartální retainer — Nordic Craft",
    revision: 3,
    archived: false,
    input: {
      name: "Kvartální retainer — Nordic Craft",
      kind: "invoice",
      contact: CONTACT_1_ID,
      currency: "EUR",
      due: { inDays: 30 },
      paymentMethod: "bank_transfer",
      pricesIncludeVat: false,
      lines: [
        {
          description: "Quarterly design retainer",
          quantity: "1",
          unit: "qtr",
          unitPrice: "3500",
          vat: "reverse_charge",
        },
      ],
    },
    schedule: {
      id: SCHED_2_ID,
      every: { months: 3 },
      startOn: "2026-01-01",
      endOn: null,
      issueAs: "invoice",
      autoSend: true,
      nextOccurrence: "2026-10-01",
      paused: true,
      pausedReason: "fx.rate_missing",
      pausedError: null,
    },
  },
];

const seedTemplateRuns = (): Map<string, Array<DemoTemplateRun>> =>
  new Map([
    [
      TPL_1_ID,
      [
        {
          occurrence: "2026-11-01",
          outcome: "issued",
          at: "2026-11-01T07:00:12Z",
          document: { id: DOC_1_ID, number: "2026-0041" },
          delivery: { id: demoId(851), status: "sent" },
          failure: null,
        },
      ],
    ],
    [
      TPL_2_ID,
      [
        {
          occurrence: "2026-10-01",
          outcome: "failed",
          at: "2026-10-01T07:00:05Z",
          document: null,
          delivery: null,
          failure: "fx.rate_missing",
        },
      ],
    ],
  ]);

const seedExpenses = (): Array<DemoExpense> => [
  {
    id: demoId(401),
    revision: 2,
    status: "complete",
    supplier: {
      country: "CZ",
      contactId: CONTACT_2_ID,
      name: "Alza.cz a.s.",
      ico: "27082440",
      dic: "CZ27082440",
    },
    supplierDocumentNumber: "2026-ALZ-88412",
    variableSymbol: null,
    issuedOn: "2026-11-16",
    taxableSupplyOn: "2026-11-16",
    dueOn: "2026-11-30",
    currency: "CZK",
    total: "24200.00",
    vat: [{ treatment: "standard", base: "20000.00", vat: "4200.00", selfAssessed: null }],
    totals: {
      buckets: [
        {
          treatment: "standard",
          ratePercent: "21",
          base: "20000.00",
          vat: "4200.00",
          gross: "24200.00",
          vatCzk: null,
        },
      ],
      net: { amount: "20000.00", currency: "CZK" },
      vat: { amount: "4200.00", currency: "CZK" },
      roundingAdjustment: { amount: "0.00", currency: "CZK" },
      gross: { amount: "24200.00", currency: "CZK" },
      vatCzk: null,
    },
    selfAssessed: [],
    fx: null,
    totalCzk: "24200.00",
    deductibility: "full",
    deductibleVat: { amount: "4200.00", currency: "CZK" },
    deductibleVatCzk: "4200.00",
    category: "Hardware",
    tags: ["kancelář", "monitor"],
    note: "Monitor 4K pro design stanici",
    attachments: [
      {
        id: demoId(451),
        expenseId: demoId(401),
        name: "alza-2026-88412.pdf",
        contentType: "application/pdf",
        bytes: 148200,
        sha256: "demo-sha256-451",
        createdAt: "2026-11-16T08:30:00.000Z",
      },
    ],
    payment: { settlement: "paid", paid: { amount: "24200.00", currency: "CZK" }, payments: 1 },
    createdAt: "2026-11-16T08:30:00.000Z",
    updatedAt: "2026-11-16T09:00:00.000Z",
  },
  {
    id: demoId(402),
    revision: 1,
    status: "complete",
    supplier: {
      country: "DE",
      contactId: null,
      name: "Hetzner Online GmbH",
      ico: null,
      dic: "DE812871812",
    },
    supplierDocumentNumber: "INV-DE-99104",
    variableSymbol: null,
    issuedOn: "2026-11-10",
    taxableSupplyOn: "2026-11-10",
    dueOn: "2026-11-24",
    currency: "EUR",
    total: "120.00",
    vat: [{ treatment: "reverse_charge", base: "120.00", vat: "0.00", selfAssessed: "standard" }],
    totals: {
      buckets: [
        {
          treatment: "reverse_charge",
          ratePercent: "0",
          base: "120.00",
          vat: "0.00",
          gross: "120.00",
          vatCzk: "0.00",
        },
      ],
      net: { amount: "120.00", currency: "EUR" },
      vat: { amount: "0.00", currency: "EUR" },
      roundingAdjustment: { amount: "0.00", currency: "EUR" },
      gross: { amount: "120.00", currency: "EUR" },
      vatCzk: { amount: "0.00", currency: "CZK" },
    },
    selfAssessed: [
      {
        treatment: "reverse_charge",
        ratePercent: "21",
        base: "120.00",
        vat: "25.20",
        gross: "145.20",
        vatCzk: "635.04",
      },
    ],
    fx: { rate: "25.20", quantity: 1, fixingDate: "2026-11-10", source: "cnb" },
    totalCzk: "3024.00",
    deductibility: "full",
    deductibleVat: { amount: "25.20", currency: "EUR" },
    deductibleVatCzk: "635.04",
    category: "Cloud & Hosting",
    tags: ["infra", "eu"],
    note: "Měsíční servery",
    attachments: [],
    payment: { settlement: "unpaid", paid: null, payments: 0 },
    createdAt: "2026-11-10T10:00:00.000Z",
    updatedAt: "2026-11-10T10:00:00.000Z",
  },
  {
    id: demoId(403),
    revision: 1,
    status: "incomplete",
    supplier: null,
    supplierDocumentNumber: null,
    variableSymbol: null,
    issuedOn: null,
    taxableSupplyOn: null,
    dueOn: null,
    currency: null,
    total: null,
    vat: null,
    totals: null,
    selfAssessed: [],
    fx: null,
    totalCzk: null,
    deductibility: "full",
    deductibleVat: null,
    deductibleVatCzk: null,
    category: null,
    tags: [],
    note: "uctenka-kavarna.jpg",
    attachments: [],
    payment: { settlement: "unpaid", paid: null, payments: 0 },
    createdAt: "2026-11-22T14:20:00.000Z",
    updatedAt: "2026-11-22T14:20:00.000Z",
  },
];

const seedExpensePayments = (): Array<DemoExpensePayment> => [
  {
    id: demoId(480),
    revision: 1,
    target: { expense: demoId(401) },
    amount: { amount: "24200.00", currency: "CZK" },
    paidOn: "2026-11-16",
    method: "card",
    note: "Firemní karta",
    taxDocument: null,
    bankMovementId: null,
    createdAt: "2026-11-16T09:00:00.000Z",
  },
];

const seedWorkspace = (): WorkspaceView => ({
  id: wsId,
  slug: WorkspaceSlug.make(DEMO_WORKSPACE.slug),
  name: DEMO_WORKSPACE.name,
  closed: false,
  revision: 4,
  issuingEntity: {
    name: "Novák Design s.r.o.",
    ico: "27082440",
    dic: "CZ27082440",
    address: {
      street: "Korunní 810/104",
      city: "Praha 10",
      postalCode: "101 00",
      country: "CZ",
    },
    legalForm: "Společnost s ručením omezeným",
    registerEntry: "Spisová značka C 123456 vedená u Městského soudu v Praze",
    email: "fakturace@novakdesign.cz",
    phone: "+420 222 333 444",
    web: "https://novakdesign.cz",
  },
  taxRegime: "vat_payer",
  taxRegimeHistory: [
    { regime: "non_vat_payer", effectiveFrom: IsoDate.make("2024-01-01") },
    { regime: "vat_payer", effectiveFrom: IsoDate.make("2025-01-01") },
  ],
  defaults: {
    currency: CurrencyCode.make("CZK"),
    language: "cs",
    dueDays: 14,
    paymentMethod: "bank_transfer",
    defaultNote: "Děkujeme za spolupráci.",
    paymentRounding: "whole_unit",
    paymentTaxDocumentAutoSend: true,
    preferredSeriesByKind: {},
  },
  reminderPolicy: {
    enabled: true,
    proformas: false,
    offsetsDays: [3, 10, 30],
  },
  bankAccounts: [
    {
      id: BankAccountId.make(demoId(501)),
      name: "Fio CZK hlavní",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
      currency: CurrencyCode.make("CZK"),
      isDefault: true,
      revision: 1,
    },
    {
      id: BankAccountId.make(demoId(502)),
      name: "Fio EUR",
      iban: Arr.join(["CZ42", "2010", "0000", "0024", "0012", "3456"], ""),
      bic: "FIOBCZPPXXX",
      currency: CurrencyCode.make("EUR"),
      isDefault: true,
      revision: 1,
    },
  ],
  branding: {
    pdfTemplate: "classic",
    accentColor: "#111111",
    footerText: "Novák Design s.r.o. · IČO 27082440 · DIČ CZ27082440",
    theme: { _tag: "Preset", id: "graphite_atelier" },
    logo: null,
    stamp: null,
  },
});

const seedSeries = (): Array<NumberingSeriesView> => [
  {
    id: NumberingSeriesId.make(demoId(301)),
    kind: "invoice",
    name: "Faktury 2026",
    pattern: "YYYY-NNNN",
    isDefault: true,
    periodKey: "2026",
    nextCounter: 42,
    nextNumber: "2026-0042",
  },
  {
    id: NumberingSeriesId.make(demoId(302)),
    kind: "proforma",
    name: "Zálohové faktury",
    pattern: "ZF-YYYY-NNNN",
    isDefault: true,
    periodKey: "2026",
    nextCounter: 11,
    nextNumber: "ZF-2026-0011",
  },
  {
    id: NumberingSeriesId.make(demoId(303)),
    kind: "payment_tax_document",
    name: "Daňové doklady k platbě",
    pattern: "DD-YYYY-NNNN",
    isDefault: true,
    periodKey: "2026",
    nextCounter: 8,
    nextNumber: "DD-2026-0008",
  },
  {
    id: NumberingSeriesId.make(demoId(304)),
    kind: "credit_note",
    name: "Opravné daňové doklady",
    pattern: "OD-YYYY-NNNN",
    isDefault: true,
    periodKey: "2026",
    nextCounter: 3,
    nextNumber: "OD-2026-0003",
  },
];

const seedMembers = (): Array<MemberView> => [
  {
    userId: ownerId,
    name: DEMO_USER.name,
    email: DEMO_USER.email,
    role: "owner",
    joinedAt: "2024-01-10T09:00:00.000Z",
  },
  {
    userId: adminId,
    name: "Petr Dvořák",
    email: "petr.dvorak@example.cz",
    role: "member",
    joinedAt: "2025-02-14T11:30:00.000Z",
  },
  {
    userId: accountantId,
    name: "Ing. Marie Svobodová",
    email: "marie@ucetni-kancelar.cz",
    role: "accountant",
    joinedAt: "2025-03-01T08:15:00.000Z",
  },
];

const seedInvitations = (): Array<InvitationView> => [
  {
    id: InvitationId.make(demoId(401)),
    email: "tomas.kral@example.cz",
    role: "member",
    status: "pending",
    invitedBy: { userId: ownerId, name: DEMO_USER.name },
    createdAt: "2026-11-20T10:00:00.000Z",
    expiresAt: "2026-11-27T10:00:00.000Z",
  },
];

const seedApiKeys = (): Array<ApiKeyView> => [
  {
    id: ApiKeyId.make("k9x4m2p8q1r7"),
    name: "Pohoda export script",
    prefix: "kvb_k9x4m2p8q1r7",
    access: "read",
    scopes: [...READ_SCOPES],
    createdBy: { userId: ownerId, name: DEMO_USER.name },
    createdAt: "2026-09-12T10:00:00.000Z",
    lastUsedAt: "2026-11-23T18:45:00.000Z",
    expiresAt: null,
  },
  {
    id: ApiKeyId.make("b3v7n5w2z8c4"),
    name: "E-shop webhook",
    prefix: "kvb_b3v7n5w2z8c4",
    access: "custom",
    scopes: ["contacts:read", "contacts:write", "documents:read", "documents:write"],
    createdBy: { userId: ownerId, name: DEMO_USER.name },
    createdAt: "2026-10-05T14:20:00.000Z",
    lastUsedAt: "2026-11-24T09:12:00.000Z",
    expiresAt: "2027-10-05T00:00:00.000Z",
  },
];

const seedConnectedApps = (): Array<ConnectedAppView> => [
  {
    grantId: "grant-claude-desktop-1",
    client: {
      id: "claude-desktop",
      name: "Claude Desktop (MCP)",
      redirectHost: "claude.ai",
    },
    member: { userId: ownerId, name: DEMO_USER.name },
    access: "custom",
    scopes: ["contacts:read", "documents:read", "reports:read"],
    createdAt: "2026-11-01T12:00:00.000Z",
    lastUsedAt: "2026-11-24T11:20:00.000Z",
  },
];

const seedPreferences = (): AccountPreferences => ({
  locale: "cs",
  theme: {
    mode: "system",
    style: "elegant",
    contrast: "standard",
    dynamicColor: false,
    source: { _tag: "Preset", id: "graphite_atelier" },
  },
  resolvedTheme: null,
  revision: 2,
});

const seedPasskeys = (): Array<PasskeyItem> => [
  {
    id: "pk-macbook-1",
    name: "MacBook Pro Touch ID",
    createdAt: "2026-05-14T09:30:00.000Z",
    deviceType: "singleDevice",
  },
];

const seedSessions = (): Array<Omit<SessionItem, "current">> => [
  {
    id: DEMO_CURRENT_SESSION_ID,
    token: "tok-sess-current",
    userAgent: "Chrome 131 · Linux",
    ipAddress: "185.42.110.24",
    updatedAt: "2026-11-24T13:30:00.000Z",
  },
  {
    id: "sess-pixel",
    token: "tok-sess-pixel",
    userAgent: "Kvitbit Android · Pixel 8",
    ipAddress: "185.42.110.24",
    updatedAt: "2026-11-23T20:15:00.000Z",
  },
];

export const recomputeExpensePayment = ({
  store,
  expense,
}: {
  readonly store: DemoStore;
  readonly expense: DemoExpense;
}): void => {
  const pays = Arr.filter(store.expensePayments, (p) => p.target.expense === expense.id);
  const sum = Arr.reduce(pays, 0, (acc, p) => acc + Number(p.amount.amount));
  const total = Number(expense.total ?? "0");
  let settlement: "unpaid" | "partially_paid" | "paid" | "overpaid";
  if (pays.length === 0 || sum <= 0) {
    settlement = "unpaid";
  } else if (sum < total) {
    settlement = "partially_paid";
  } else if (sum === total) {
    settlement = "paid";
  } else {
    settlement = "overpaid";
  }
  expense.payment = {
    payments: pays.length,
    paid:
      pays.length === 0 ? null : { amount: sum.toFixed(2), currency: expense.currency ?? "CZK" },
    settlement,
  };
};

export const defaultDemoStore: DemoStore = createDemoStore();
