/**
 * Fakturoid XML parser (subjects, invoices with lines & payments, expenses).
 */

import type { ContactRole } from "@kvitbit/domain/contract";
import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";
import {
  acceptContact,
  acceptDocument,
  acceptExpense,
  type ContactDraft,
  type DocumentDraft,
  type ExpenseDraft,
  type ParsedFragment,
  type PaymentDraft,
} from "./drafts";
import {
  mapVatRate,
  parseCountry,
  parseCurrency,
  parseEmails,
  parseIsoDate,
  parseLocale,
  parsePaymentMethod,
  type WarningSink,
} from "./normalize";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedDocumentLine,
  ImportedExpense,
  ImportedExpenseVatLine,
  ImportWarning,
} from "./types";
import { findBlocks, findTag } from "./xml";

const mapRoles = (type: string | null): readonly [ContactRole, ...Array<ContactRole>] => {
  if (type === "supplier") {
    return ["supplier"];
  }
  if (type === "both") {
    return ["customer", "supplier"];
  }
  return ["customer"];
};

// Only Czech registration numbers are IČOs and eligible for duplicate matching.
const registration = (block: string, prefix: "" | "supplier_", sink: WarningSink) => {
  const country = parseCountry(findTag({ xml: block, tag: `${prefix}country` }), sink);
  const number = findTag({ xml: block, tag: `${prefix}registration_no` });
  const note = findTag({ xml: block, tag: "private_note" });
  if (country === "CZ" || number === null)
    return { country, ico: number, note, previousRegistration: undefined };
  const label = `Registration number (${country}): ${number}`;
  return {
    country,
    previousRegistration: { ico: number, note },
    ico: null,
    note: note === null ? label : `${note}\n${label}`,
  };
};

const parseSubjectBlock = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): ContactDraft => {
  const name = findTag({ xml: block, tag: "name" });
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-subject-${index}`;
  const dueRaw = findTag({ xml: block, tag: "due" });
  const dueDays = dueRaw !== null ? Number.parseInt(dueRaw, 10) : Number.NaN;
  const currency = findTag({ xml: block, tag: "currency" });
  const language = parseLocale(findTag({ xml: block, tag: "language" }));
  const sink: WarningSink = {
    entity: "contact",
    externalId,
    contactName: name ?? undefined,
    // A nameless contact is not imported, so its other fields need no notice.
    warnings: name === null ? [] : warnings,
  };
  const { country, ico, note, previousRegistration } = registration(block, "", sink);
  const hasDue = Number.isFinite(dueDays) && dueDays > 0;

  return {
    externalId,
    name,
    previousRegistration,
    roles: mapRoles(findTag({ xml: block, tag: "type" })),
    ico,
    dic: findTag({ xml: block, tag: "vat_no" }),
    address: {
      street: findTag({ xml: block, tag: "street" }),
      city: findTag({ xml: block, tag: "city" }),
      postalCode: findTag({ xml: block, tag: "zip" }),
      country,
    },
    billingEmails: parseEmails([
      findTag({ xml: block, tag: "email" }),
      findTag({ xml: block, tag: "email_copy" }),
    ]),
    phone: findTag({ xml: block, tag: "phone" }),
    note,
    defaults:
      currency !== null || language !== undefined || hasDue
        ? {
            currency: currency !== null ? parseCurrency(currency, sink) : undefined,
            language,
            dueDays: hasDue ? dueDays : undefined,
          }
        : undefined,
  };
};

const parseInvoiceLines = (
  block: string,
  reverseCharge: boolean,
  externalId: string,
  warnings: Array<ImportWarning>,
): ReadonlyArray<ImportedDocumentLine> =>
  EffectArray.map(findBlocks({ xml: block, tag: "line" }), (line) => {
    const unit = findTag({ xml: line, tag: "unit_name" });
    return {
      description: findTag({ xml: line, tag: "name" }) ?? "Imported item",
      quantity: findTag({ xml: line, tag: "quantity" }) ?? "1",
      unit: unit ?? undefined,
      unitPrice: findTag({ xml: line, tag: "unit_price" }) ?? "0",
      vat: mapVatRate({
        rateRaw: findTag({ xml: line, tag: "vat_rate" }),
        reverseCharge,
        entity: "document",
        externalId,
        warnings,
      }),
    };
  });

const parsePayments = (
  block: string,
  prefix: string,
  currency: CurrencyCode,
  methodRaw: string | null,
  warnings: Array<ImportWarning>,
): ReadonlyArray<PaymentDraft> =>
  EffectArray.map(findBlocks({ xml: block, tag: "payment" }), (p, i) => {
    const paidOn = findTag({ xml: p, tag: "paid_on" });
    const amount = findTag({ xml: p, tag: "amount" });
    const payCurrency = findTag({ xml: p, tag: "currency" });
    const externalId = `${prefix}:${findTag({ xml: p, tag: "id" }) ?? i}`;
    const usable = parseIsoDate(paidOn) !== null && amount !== null;
    return {
      externalId,
      amount,
      currency:
        payCurrency !== null
          ? parseCurrency(payCurrency, {
              entity: "payment",
              externalId,
              warnings: usable ? warnings : [],
            })
          : currency,
      paidOn,
      method: parsePaymentMethod(methodRaw),
    };
  });

const documentKind = (docType: string): DocumentDraft["kind"] => {
  if (docType === "invoice") return "invoice";
  return docType === "proforma" || docType === "partial_proforma" ? "proforma" : null;
};

const parseInvoiceDraft = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): DocumentDraft => {
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-inv-${index}`;
  const number = findTag({ xml: block, tag: "number" }) ?? externalId;
  const reverseCharge = findTag({ xml: block, tag: "transferred_tax_liability" }) === "true";
  const lines = parseInvoiceLines(block, reverseCharge, externalId, warnings);
  const currency = parseCurrency(findTag({ xml: block, tag: "currency" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml: block, tag: "exchange_rate" });
  const paymentMethodRaw = findTag({ xml: block, tag: "payment_method" });
  return {
    externalId,
    kind: documentKind(findTag({ xml: block, tag: "document_type" }) ?? "invoice"),
    number,
    contactExternalId: findTag({ xml: block, tag: "subject_id" }) ?? "",
    issuedOn: findTag({ xml: block, tag: "issued_on" }),
    taxableSupplyOn: findTag({ xml: block, tag: "taxable_fulfillment_due" }),
    dueOn: findTag({ xml: block, tag: "due_on" }),
    currency,
    language: parseLocale(findTag({ xml: block, tag: "language" })),
    pricesIncludeVat: findTag({ xml: block, tag: "vat_price_mode" }) === "from_total_with_vat",
    variableSymbol: findTag({ xml: block, tag: "variable_symbol" }) ?? undefined,
    orderNumber: findTag({ xml: block, tag: "order_number" }) ?? undefined,
    note: findTag({ xml: block, tag: "note" }) ?? undefined,
    paymentMethod: parsePaymentMethod(paymentMethodRaw),
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: findTag({ xml: block, tag: "status" }) === "cancelled",
    lines,
    payments: parsePayments(block, externalId, currency, paymentMethodRaw, warnings),
  };
};

/** Why the one-shot importer leaves a document out. */
const skippedDocument = (block: string, draft: DocumentDraft): ImportWarning => {
  const { externalId, number } = draft;
  const row = { entity: "document", externalId, documentNumber: number } as const;
  const issuedOn = parseIsoDate(draft.issuedOn);
  if (draft.kind === null) {
    const docType = findTag({ xml: block, tag: "document_type" }) ?? "invoice";
    return {
      ...row,
      date: issuedOn ?? undefined,
      total: findTag({ xml: block, tag: "total" }) ?? undefined,
      code: "document.unsupported_type",
      message: `Skipped ${docType} ${number}.`,
    };
  }
  return issuedOn === null
    ? {
        ...row,
        code: "document.missing_date",
        message: `Skipped ${number}: missing issue date.`,
      }
    : { ...row, code: "document.empty_lines", message: `Skipped ${number}: no line items.` };
};

const expenseVat = (
  lines: readonly string[],
  summary: boolean,
  externalId: string,
  warnings: ImportWarning[],
) => {
  const vatLines: Array<ImportedExpenseVatLine> = [];
  for (const line of lines) {
    const base = summary
      ? findTag({ xml: line, tag: "price" })
      : (findTag({ xml: line, tag: "total_price_without_vat" }) ??
        findTag({ xml: line, tag: "unit_price" }));
    if (base === null) {
      continue;
    }
    vatLines.push({
      treatment: mapVatRate({
        rateRaw: findTag({ xml: line, tag: "vat_rate" }),
        reverseCharge: false,
        entity: "expense",
        externalId,
        warnings,
      }),
      base,
      vat: findTag({ xml: line, tag: summary ? "vat" : "total_vat" }) ?? "0",
    });
  }

  return vatLines;
};

const expenseFields = (block: string, externalId: string, warnings: ImportWarning[]) => {
  const { ico, note, previousRegistration } = registration(block, "supplier_", {
    entity: "expense",
    externalId,
    warnings: [],
  });
  const lines = findBlocks({ xml: block, tag: "line" });
  // Fakturoid's summary includes quantities and rounding. Older exports use line totals.
  const items = EffectArray.flatMap(findBlocks({ xml: block, tag: "vat_summary" }), (xml) =>
    findBlocks({ xml, tag: "item" }),
  );
  const summary = items.length > 0;
  const vatLines = expenseVat(summary ? items : lines, summary, externalId, warnings);
  const previousFields =
    summary || previousRegistration !== undefined
      ? {
          ...(previousRegistration ?? { ico, note }),
          vatLines: expenseVat(lines, false, externalId, []),
        }
      : undefined;
  return { ico, note, vatLines, previousFields };
};

const parseExpenseDraft = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): ExpenseDraft => {
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-exp-${index}`;
  const currency = parseCurrency(findTag({ xml: block, tag: "currency" }), {
    entity: "expense",
    externalId,
    warnings,
  });
  const { ico, note, vatLines, previousFields } = expenseFields(block, externalId, warnings);
  const subjectId = findTag({ xml: block, tag: "subject_id" });
  const supplierName = findTag({ xml: block, tag: "supplier_name" });
  const tags = EffectArray.filter(
    EffectArray.map(findBlocks({ xml: block, tag: "tag" }), EffectString.trim),
    (t) => t.length > 0,
  );

  return {
    externalId,
    previousFields,
    supplierExternalId: subjectId ?? undefined,
    supplierManual:
      supplierName !== null
        ? {
            name: supplierName,
            ico,
            dic: findTag({ xml: block, tag: "supplier_vat_no" }),
          }
        : undefined,
    supplierDocumentNumber: findTag({ xml: block, tag: "original_number" }),
    issuedOn: findTag({ xml: block, tag: "issued_on" }),
    taxableSupplyOn: findTag({ xml: block, tag: "taxable_fulfillment_due" }),
    dueOn: findTag({ xml: block, tag: "due_on" }),
    currency,
    total: findTag({ xml: block, tag: "total" }),
    vatLines,
    tags,
    note,
    payments: parsePayments(block, `exp:${externalId}`, currency, null, warnings),
  };
};

export const parseFakturoidXml = (xml: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const documents: Array<ImportedDocument> = [];
  const expenses: Array<ImportedExpense> = [];

  const contactDrafts = EffectArray.map(findBlocks({ xml, tag: "subject" }), (block, i) =>
    parseSubjectBlock(block, i, warnings),
  );
  // Notes about a row's fields are reported only when the row itself is imported.
  const documentDrafts = EffectArray.map(findBlocks({ xml, tag: "invoice" }), (block, i) => {
    const notes: Array<ImportWarning> = [];
    const draft = parseInvoiceDraft(block, i, notes);
    const document = acceptDocument(draft);
    if (document === null) {
      warnings.push(skippedDocument(block, draft));
    } else {
      documents.push(document);
      warnings.push(...notes);
    }
    return draft;
  });
  const expenseDrafts = EffectArray.map(findBlocks({ xml, tag: "expense" }), (block, i) => {
    const notes: Array<ImportWarning> = [];
    const draft = parseExpenseDraft(block, i, notes);
    const expense = acceptExpense(draft);
    if (expense !== null) {
      expenses.push(expense);
      warnings.push(...notes);
    }
    return draft;
  });
  const contacts: ReadonlyArray<ImportedContact> = EffectArray.flatMap(contactDrafts, (draft) => {
    const contact = acceptContact(draft);
    return contact === null ? [] : [contact];
  });
  return {
    contacts,
    documents,
    expenses,
    warnings,
    drafts: { contacts: contactDrafts, documents: documentDrafts, expenses: expenseDrafts },
  };
};
