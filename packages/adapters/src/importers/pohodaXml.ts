/**
 * Pohoda XML parser (Stormware dat:dataPack — issued invoices, proformas, received expenses, addressbook).
 */

import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import {
  acceptDocument,
  acceptExpense,
  type DocumentDraft,
  type ExpenseDraft,
  type ParsedFragment,
} from "./drafts";
import {
  mapVatRate,
  parseCountry,
  parseCurrency,
  parseEmails,
  parseIsoDate,
  parsePaymentMethod,
} from "./normalize";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedDocumentLine,
  ImportedExpense,
  ImportWarning,
} from "./types";
import { findBlocks, findFirstTag, findTag } from "./xml";

const pohodaRateRaw = (rateVat: string | null): string | null => {
  if (rateVat === "high") return "21";
  if (rateVat === "low") return "12";
  if (rateVat === "third" || rateVat === "historyLow") return "10";
  if (rateVat === "historyHigh") return "15";
  if (rateVat === "none") return "0";
  return rateVat;
};

const mapPohodaVat = (rateVat: string | null, externalId: string, warnings: Array<ImportWarning>) =>
  mapVatRate({
    rateRaw: pohodaRateRaw(rateVat),
    reverseCharge: false,
    entity: "document",
    externalId,
    warnings,
  });

const extractPohodaContact = (
  partnerBlock: string,
  externalId: string,
  role: "customer" | "supplier",
  warnings: Array<ImportWarning>,
): ImportedContact | null => {
  const name = findFirstTag({ xml: partnerBlock, tags: ["typ:company", "typ:name"] });
  if (name === null) {
    return null;
  }
  return {
    externalId,
    name,
    roles: [role],
    ico: findTag({ xml: partnerBlock, tag: "typ:ico" }),
    dic: findTag({ xml: partnerBlock, tag: "typ:dic" }),
    address: {
      street: findTag({ xml: partnerBlock, tag: "typ:street" }),
      city: findTag({ xml: partnerBlock, tag: "typ:city" }),
      postalCode: findTag({ xml: partnerBlock, tag: "typ:zip" }),
      country: parseCountry(findTag({ xml: partnerBlock, tag: "typ:ids" }), {
        entity: "contact",
        externalId,
        contactName: name,
        warnings,
      }),
    },
    billingEmails: parseEmails([findTag({ xml: partnerBlock, tag: "adb:email" })]),
    phone: findTag({ xml: partnerBlock, tag: "adb:phone" }),
    note: findTag({ xml: partnerBlock, tag: "adb:note" }),
  };
};

const parsePohodaLines = (
  detailBlock: string,
  externalId: string,
  warnings: Array<ImportWarning>,
): ReadonlyArray<ImportedDocumentLine> =>
  EffectArray.map(findBlocks({ xml: detailBlock, tag: "inv:invoiceItem" }), (item) => {
    const unit = findTag({ xml: item, tag: "inv:unit" });
    const unitPrice =
      findFirstTag({ xml: item, tags: ["typ:unitPrice", "inv:unitPrice", "typ:price"] }) ?? "0";
    return {
      description: findTag({ xml: item, tag: "inv:text" }) ?? "Imported item",
      quantity: findTag({ xml: item, tag: "inv:quantity" }) ?? "1",
      unit: unit ?? undefined,
      unitPrice,
      vat: mapPohodaVat(findTag({ xml: item, tag: "inv:rateVAT" }), externalId, warnings),
    };
  });

/** The header fields shared by issued and received Pohoda invoices. */
interface PohodaHeader {
  readonly block: string;
  readonly header: string;
  readonly invType: string;
  readonly number: string;
  readonly externalId: string;
  readonly partner: ImportedContact | null;
}

const headerDates = (header: string) => ({
  issuedOn: findTag({ xml: header, tag: "inv:date" }),
  taxableSupplyOn: findTag({ xml: header, tag: "inv:dateTax" }),
  dueOn: findTag({ xml: header, tag: "inv:dateDue" }),
});

const parsePohodaHeader = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): PohodaHeader => {
  const header = findTag({ xml: block, tag: "inv:invoiceHeader" }) ?? block;
  const invType = findTag({ xml: header, tag: "inv:invoiceType" }) ?? "issuedInvoice";
  const number =
    findFirstTag({ xml: header, tags: ["typ:numberRequested", "inv:number"] }) ?? `pohoda-${index}`;
  return {
    block,
    header,
    invType,
    number,
    externalId: `pohoda-${number}-${index}`,
    partner: extractPohodaContact(
      findTag({ xml: header, tag: "inv:partnerIdentity" }) ?? "",
      `pohoda-contact-${index}`,
      invType === "receivedInvoice" ? "supplier" : "customer",
      warnings,
    ),
  };
};

const receivedExpenseDraft = (
  { block, header, number, externalId, partner }: PohodaHeader,
  warnings: Array<ImportWarning>,
): ExpenseDraft => {
  const dates = headerDates(header);
  return {
    externalId,
    supplierExternalId: partner?.externalId,
    supplierDocumentNumber: number,
    ...dates,
    dueOn: dates.dueOn ?? dates.issuedOn,
    currency: parseCurrency(findTag({ xml: block, tag: "typ:ids" }), {
      entity: "expense",
      externalId,
      documentNumber: number,
      warnings,
    }),
    total:
      findFirstTag({ xml: block, tags: ["typ:priceHighSum", "typ:priceNone", "typ:price"] }) ?? "0",
    vatLines: [],
    tags: [],
    note: findTag({ xml: header, tag: "inv:text" }),
    payments: [],
  };
};

const issuedKind = (invType: string): DocumentDraft["kind"] => {
  if (invType === "issuedInvoice") return "invoice";
  return invType === "issuedAdvanceInvoice" ? "proforma" : null;
};

const issuedDocumentDraft = (
  { block, header, invType, number, externalId, partner }: PohodaHeader,
  warnings: Array<ImportWarning>,
): DocumentDraft => {
  const lines = parsePohodaLines(
    findTag({ xml: block, tag: "inv:invoiceDetail" }) ?? block,
    externalId,
    warnings,
  );
  const currency = parseCurrency(findTag({ xml: block, tag: "typ:ids" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml: block, tag: "typ:rate" });
  return {
    externalId,
    kind: issuedKind(invType),
    number,
    contactExternalId: partner?.externalId ?? "",
    ...headerDates(header),
    currency,
    pricesIncludeVat: false,
    variableSymbol: findTag({ xml: header, tag: "inv:symVar" }) ?? undefined,
    note: findTag({ xml: header, tag: "inv:text" }) ?? undefined,
    paymentMethod: parsePaymentMethod(findTag({ xml: header, tag: "typ:paymentType" })),
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: false,
    lines,
    payments: [],
  };
};

/** Mutable rows one Pohoda file collects while its invoices are read in order. */
interface PohodaRows {
  readonly contacts: Array<ImportedContact>;
  readonly documents: Array<ImportedDocument>;
  readonly expenses: Array<ImportedExpense>;
  readonly warnings: Array<ImportWarning>;
  readonly partners: Array<ImportedContact>;
  readonly documentDrafts: Array<DocumentDraft>;
  readonly expenseDrafts: Array<ExpenseDraft>;
}

const readReceivedInvoice = (
  rows: PohodaRows,
  source: PohodaHeader,
  partnerNotes: ReadonlyArray<ImportWarning>,
): void => {
  const notes: Array<ImportWarning> = [];
  const draft = receivedExpenseDraft(source, notes);
  rows.expenseDrafts.push(draft);
  const expense = acceptExpense(draft);
  if (expense === null) return;
  if (source.partner !== null) rows.contacts.push(source.partner);
  // An unusable due date falls back to the issue date.
  rows.expenses.push({ ...expense, dueOn: expense.dueOn ?? expense.issuedOn });
  rows.warnings.push(...partnerNotes, ...notes);
};

const readIssuedInvoice = (
  rows: PohodaRows,
  source: PohodaHeader,
  partnerNotes: ReadonlyArray<ImportWarning>,
): void => {
  const notes: Array<ImportWarning> = [];
  const draft = issuedDocumentDraft(source, notes);
  rows.documentDrafts.push(draft);
  const issuedOn = parseIsoDate(draft.issuedOn);
  if (issuedOn === null) return;
  if (draft.kind === null) {
    rows.warnings.push({
      entity: "document",
      externalId: source.externalId,
      documentNumber: source.number,
      date: issuedOn,
      code: "document.unsupported_type",
      message: `Skipped Pohoda ${source.invType} ${source.number}.`,
    });
    return;
  }
  // The buyer is imported even when the invoice has no lines.
  if (source.partner !== null) rows.contacts.push(source.partner);
  rows.warnings.push(...partnerNotes);
  const document = acceptDocument(draft);
  if (document === null) return;
  rows.documents.push(document);
  rows.warnings.push(...notes);
};

export const parsePohodaXml = (xml: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const addressBook = EffectArray.flatMap(
    findBlocks({ xml, tag: "adb:addressbookHeader" }),
    (block, i) => {
      const contact = extractPohodaContact(block, `pohoda-adb-${i}`, "customer", warnings);
      return contact === null ? [] : [contact];
    },
  );
  const rows: PohodaRows = {
    contacts: [...addressBook],
    documents: [],
    expenses: [],
    warnings,
    partners: [...addressBook],
    documentDrafts: [],
    expenseDrafts: [],
  };
  EffectArray.forEach(findBlocks({ xml, tag: "inv:invoice" }), (block, i) => {
    const partnerNotes: Array<ImportWarning> = [];
    const source = parsePohodaHeader(block, i, partnerNotes);
    if (source.partner !== null) rows.partners.push(source.partner);
    if (source.invType === "receivedInvoice") readReceivedInvoice(rows, source, partnerNotes);
    else readIssuedInvoice(rows, source, partnerNotes);
  });
  return {
    contacts: rows.contacts,
    documents: rows.documents,
    expenses: rows.expenses,
    warnings,
    drafts: {
      contacts: rows.partners,
      documents: rows.documentDrafts,
      expenses: rows.expenseDrafts,
    },
  };
};
