/**
 * Provider-agnostic export-only import types and Czech provider catalog.
 */

import type {
  ConflictReason,
  ContactId,
  ContactRole,
  CurrencyCode,
  IsoDate,
  IssueCode,
  Locale,
  PaymentMethod,
  UnavailableDependency,
  VatTreatment,
} from "@kvitbit/domain/contract";

export type ImportProviderId =
  | "fakturoid"
  | "idoklad"
  | "vyfakturuj"
  | "mpohoda"
  | "superfaktura"
  | "fakturaonline"
  | "other";

export type DetectedFormat =
  | "fakturoid_xml"
  | "fakturoid_invoices_csv"
  | "pohoda_xml"
  | "isdoc_xml"
  | "contacts_csv"
  | "vcard"
  | "unknown";

export type DetectedCategory = "contacts" | "invoices" | "expenses" | "mixed" | "unknown";

export interface ImportFileInput {
  readonly name: string;
  readonly content: string;
}

export interface DetectedFile {
  readonly name: string;
  readonly format: DetectedFormat;
  readonly category: DetectedCategory;
  readonly lossy: boolean;
  readonly lossyReason?: string;
}

export interface LossyFormatWarning {
  readonly fileName: string;
  readonly format: DetectedFormat;
  readonly title: string;
  readonly summary: string;
  readonly missing: ReadonlyArray<string>;
  readonly recommendation: string;
}

export interface ImportWarning {
  readonly entity: "contact" | "document" | "expense" | "payment" | "file";
  readonly externalId: string;
  readonly documentNumber?: string | undefined;
  readonly contactName?: string | undefined;
  readonly date?: string | undefined;
  readonly total?: string | undefined;
  readonly code: string;
  readonly message: string;
}

interface PreviousRegistration {
  readonly ico: string | null;
  readonly note: string | null;
}

export interface ImportedContact {
  readonly previousRegistration?: PreviousRegistration | undefined;
  readonly externalId: string;
  readonly name: string;
  readonly roles: readonly [ContactRole, ...Array<ContactRole>];
  readonly ico: string | null;
  readonly dic: string | null;
  readonly address: {
    readonly street: string | null;
    readonly city: string | null;
    readonly postalCode: string | null;
    readonly country: string;
  };
  readonly billingEmails: ReadonlyArray<string>;
  readonly phone: string | null;
  readonly note: string | null;
  readonly defaults?:
    | {
        readonly currency?: CurrencyCode | undefined;
        readonly language?: Locale | undefined;
        readonly dueDays?: number | undefined;
      }
    | undefined;
}

export interface ImportedDocumentLine {
  readonly description: string;
  readonly quantity: string;
  readonly unit?: string | undefined;
  readonly unitPrice: string;
  readonly vat: VatTreatment;
}

export interface ImportedPayment {
  readonly externalId: string;
  readonly amount: string;
  readonly currency: CurrencyCode;
  readonly paidOn: IsoDate;
  readonly method?: PaymentMethod | undefined;
  readonly note?: string | undefined;
}

export interface ImportedDocument {
  readonly externalId: string;
  readonly kind: "invoice" | "proforma";
  readonly number: string;
  readonly contactExternalId: string;
  readonly issuedOn: IsoDate;
  readonly taxableSupplyOn?: IsoDate | undefined;
  readonly dueOn: IsoDate;
  readonly currency: CurrencyCode;
  readonly language?: Locale | undefined;
  readonly pricesIncludeVat: boolean;
  readonly variableSymbol?: string | undefined;
  readonly orderNumber?: string | undefined;
  readonly note?: string | undefined;
  readonly paymentMethod?: PaymentMethod | undefined;
  readonly manualFxRate?: string | undefined;
  readonly cancelled: boolean;
  readonly lines: readonly [ImportedDocumentLine, ...Array<ImportedDocumentLine>];
  readonly payments: ReadonlyArray<ImportedPayment>;
}

export interface ImportedExpenseVatLine {
  readonly treatment: VatTreatment;
  readonly base: string;
  readonly vat: string;
}

export interface ImportedExpense {
  readonly previousFields?:
    | (PreviousRegistration & {
        readonly vatLines: ReadonlyArray<ImportedExpenseVatLine>;
      })
    | undefined;
  readonly externalId: string;
  readonly supplierExternalId?: string | undefined;
  readonly supplierManual?:
    | {
        readonly name: string;
        readonly ico: string | null;
        readonly dic: string | null;
      }
    | undefined;
  readonly supplierDocumentNumber: string | null;
  readonly issuedOn: IsoDate;
  readonly taxableSupplyOn: IsoDate | null;
  readonly dueOn: IsoDate | null;
  readonly currency: CurrencyCode;
  readonly total: string;
  readonly vatLines: ReadonlyArray<ImportedExpenseVatLine>;
  readonly tags: ReadonlyArray<string>;
  readonly note: string | null;
  readonly payments: ReadonlyArray<ImportedPayment>;
}

export interface ImportBundle {
  readonly provider: ImportProviderId;
  readonly sourceLabel: string;
  readonly contacts: ReadonlyArray<ImportedContact>;
  readonly documents: ReadonlyArray<ImportedDocument>;
  readonly expenses: ReadonlyArray<ImportedExpense>;
  readonly warnings: ReadonlyArray<ImportWarning>;
}

export interface ImportInclude {
  readonly contacts: boolean;
  readonly documents: boolean;
  readonly payments: boolean;
  readonly expenses: boolean;
}

export interface ImportInspectResult {
  readonly bundle: ImportBundle;
  readonly detectedFiles: ReadonlyArray<DetectedFile>;
  readonly lossyWarnings: ReadonlyArray<LossyFormatWarning>;
}

export interface ImportPreview {
  readonly provider: ImportProviderId;
  readonly contactsTotal: number;
  readonly contactsNew: number;
  readonly contactsMatchedByIco: number;
  readonly invoicesCount: number;
  readonly proformasCount: number;
  readonly paymentsCount: number;
  readonly expensesCount: number;
  readonly warnings: ReadonlyArray<ImportWarning>;
}

export interface ImportExecutionResult {
  readonly provider: ImportProviderId;
  readonly contactsImported: number;
  readonly documentsImported: number;
  readonly paymentsImported: number;
  readonly expensesImported: number;
  readonly contactIdMap: ReadonlyMap<string, ContactId>;
  readonly warnings: ReadonlyArray<ImportWarning>;
}

export type ImportItemKind = "contact" | "document" | "expense" | "payment";

type ImportItemDisposition =
  | "pending"
  | "in_progress"
  | "fulfilled"
  | "skipped"
  | "blocked"
  | "stopped";

export type ImportOperation =
  | "contact.lookup"
  | "contact.probe"
  | "contact.save"
  | "document.import"
  | "document.issue"
  | "document.get"
  | "document.edit"
  | "document.cancel"
  | "expense.record"
  | "payment.record";

type ImportEffect =
  | "started"
  | "matched"
  | "committed"
  | "replayed"
  | "noop"
  | "rejected"
  | "unknown";

export type ImportBlockReason =
  | "contact.rejected"
  | "document.missing_contact"
  | "document.blocked"
  | "document.skipped"
  | "expense.blocked"
  | "expense.skipped";

export type ImportReason =
  | ImportBlockReason
  | IssueCode
  | `conflict.${ConflictReason}`
  | `unavailable.${UnavailableDependency}`
  | "forbidden"
  | "not_found"
  | "unknown";

export interface ImportEvent {
  readonly kind: ImportItemKind;
  readonly ordinal: number;
  readonly disposition: ImportItemDisposition;
  readonly operation?: ImportOperation | undefined;
  readonly effect?: ImportEffect | undefined;
  readonly reason?: ImportReason | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly created?: number | undefined;
  readonly warning?: ImportWarning | undefined;
  readonly key?: string | undefined;
  readonly recordId?: string | undefined;
}

interface ProviderExportStep {
  readonly label: string;
  readonly path: string;
  readonly choice: string;
}

export interface ImportProviderInfo {
  readonly id: ImportProviderId;
  readonly name: string;
  readonly scope: string;
  readonly faviconDomain: string | null;
  readonly steps: ReadonlyArray<ProviderExportStep>;
}

export const IMPORT_PROVIDERS: ReadonlyArray<ImportProviderInfo> = [
  {
    id: "fakturoid",
    name: "Fakturoid",
    scope: "Contacts, invoices & expenses",
    faviconDomain: "fakturoid.cz",
    steps: [
      { label: "Contacts", path: "Kontakty → Exportovat", choice: "XML" },
      { label: "Invoices", path: "Faktury → Export", choice: "Fakturoid XML" },
      { label: "Expenses (optional)", path: "Náklady → Export", choice: "Fakturoid XML" },
    ],
  },
  {
    id: "idoklad",
    name: "iDoklad",
    scope: "Contacts, invoices & expenses",
    faviconDomain: "idoklad.cz",
    steps: [
      { label: "Invoices", path: "Nastavení → Aplikace → Export", choice: "Pohoda XML" },
      { label: "Contacts", path: "Adresář → Export", choice: "CSV" },
      { label: "Expenses (optional)", path: "Nákup → Export", choice: "Pohoda XML" },
    ],
  },
  {
    id: "vyfakturuj",
    name: "Vyfakturuj.cz",
    scope: "Contacts, invoices & expenses",
    faviconDomain: "vyfakturuj.cz",
    steps: [
      { label: "Documents", path: "Exporty → Export dokladů", choice: "Pohoda XML" },
      { label: "Contacts", path: "Adresář → Export", choice: "Pohoda XML / CSV" },
    ],
  },
  {
    id: "mpohoda",
    name: "mPohoda / Pohoda",
    scope: "Contacts, invoices & expenses",
    faviconDomain: "mpohoda.cz",
    steps: [
      {
        label: "Invoices & expenses",
        path: "Soubor → Datová komunikace → XML export",
        choice: "Pohoda XML",
      },
      { label: "Contacts", path: "Adresář → Export", choice: "Pohoda XML" },
    ],
  },
  {
    id: "superfaktura",
    name: "SuperFaktura",
    scope: "Invoices & expenses",
    faviconDomain: "superfaktura.cz",
    steps: [
      { label: "Invoices & expenses", path: "Nástroje → Export agendy", choice: "Pohoda XML" },
      { label: "Contacts", path: "Kontakty → Export", choice: "CSV" },
    ],
  },
  {
    id: "fakturaonline",
    name: "FakturaOnline",
    scope: "Contacts & invoices",
    faviconDomain: "fakturaonline.cz",
    steps: [
      { label: "Invoices", path: "Exporty", choice: "Pohoda XML" },
      { label: "Contacts", path: "Kontakty → Export", choice: "CSV" },
    ],
  },
  {
    id: "other",
    name: "Another app or file",
    scope: "Upload invoices or an address book",
    faviconDomain: null,
    steps: [
      { label: "Invoices", path: "Export from your app", choice: "ISDOC or Pohoda XML" },
      { label: "Contacts", path: "Export address book", choice: "CSV or vCard (.vcf)" },
    ],
  },
];
