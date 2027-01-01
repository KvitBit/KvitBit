/**
 * Source rows before validation. A draft keeps the file's own text for every field a person can
 * correct, so a row the one-shot importer would drop stays recoverable (ADR 0019).
 */
import * as EffectArray from "effect/Array";
import { parseIsoDate } from "./normalize";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedDocumentLine,
  ImportedExpense,
  ImportedPayment,
  ImportWarning,
} from "./types";

export interface ContactDraft extends Omit<ImportedContact, "name"> {
  readonly name: string | null;
}

export interface PaymentDraft extends Omit<ImportedPayment, "amount" | "paidOn"> {
  readonly amount: string | null;
  readonly paidOn: string | null;
}

export interface DocumentDraft
  extends Omit<
    ImportedDocument,
    "kind" | "issuedOn" | "dueOn" | "taxableSupplyOn" | "lines" | "payments"
  > {
  /** Null for a document type the importer does not support. */
  readonly kind: ImportedDocument["kind"] | null;
  readonly issuedOn: string | null;
  readonly dueOn: string | null;
  readonly taxableSupplyOn: string | null;
  readonly lines: ReadonlyArray<ImportedDocumentLine>;
  readonly payments: ReadonlyArray<PaymentDraft>;
}

export interface ExpenseDraft
  extends Omit<ImportedExpense, "issuedOn" | "dueOn" | "taxableSupplyOn" | "total" | "payments"> {
  readonly issuedOn: string | null;
  readonly dueOn: string | null;
  readonly taxableSupplyOn: string | null;
  readonly total: string | null;
  readonly payments: ReadonlyArray<PaymentDraft>;
}

export interface SourceDrafts {
  readonly contacts: ReadonlyArray<ContactDraft>;
  readonly documents: ReadonlyArray<DocumentDraft>;
  readonly expenses: ReadonlyArray<ExpenseDraft>;
}

export interface ParsedFragment {
  readonly contacts: ReadonlyArray<ImportedContact>;
  readonly documents: ReadonlyArray<ImportedDocument>;
  readonly expenses: ReadonlyArray<ImportedExpense>;
  readonly warnings: ReadonlyArray<ImportWarning>;
  /** Every source row, including the ones the lists above leave out. */
  readonly drafts: SourceDrafts;
}

export const emptyFragment = (warnings: ReadonlyArray<ImportWarning> = []): ParsedFragment => ({
  contacts: [],
  documents: [],
  expenses: [],
  warnings,
  drafts: { contacts: [], documents: [], expenses: [] },
});

/** The rows a draft yields when everything needed is present; unusable payments are left out. */
const acceptPayments = (payments: ReadonlyArray<PaymentDraft>): ReadonlyArray<ImportedPayment> =>
  EffectArray.flatMap(payments, (payment) => {
    const paidOn = parseIsoDate(payment.paidOn);
    return paidOn === null || payment.amount === null
      ? []
      : [{ ...payment, paidOn, amount: payment.amount }];
  });

export const acceptContact = (draft: ContactDraft): ImportedContact | null =>
  draft.name === null ? null : { ...draft, name: draft.name };

export const acceptDocument = (draft: DocumentDraft): ImportedDocument | null => {
  const issuedOn = parseIsoDate(draft.issuedOn);
  const [firstLine, ...restLines] = draft.lines;
  if (draft.kind === null || issuedOn === null || firstLine === undefined) return null;
  return {
    ...draft,
    kind: draft.kind,
    issuedOn,
    dueOn: parseIsoDate(draft.dueOn) ?? issuedOn,
    taxableSupplyOn: parseIsoDate(draft.taxableSupplyOn) ?? undefined,
    lines: [firstLine, ...restLines],
    payments: acceptPayments(draft.payments),
  };
};

export const acceptExpense = (draft: ExpenseDraft): ImportedExpense | null => {
  const issuedOn = parseIsoDate(draft.issuedOn);
  if (issuedOn === null || draft.total === null) return null;
  return {
    ...draft,
    issuedOn,
    dueOn: parseIsoDate(draft.dueOn),
    taxableSupplyOn: parseIsoDate(draft.taxableSupplyOn),
    total: draft.total,
    payments: acceptPayments(draft.payments),
  };
};
