/**
 * Fakturoid XML parser (subjects, invoices with lines & payments, expenses).
 */

import type { ContactRole } from "@kvitbit/domain/contract";
import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";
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
  ImportedPayment,
  ImportWarning,
} from "./types";
import { findBlocks, findTag } from "./xml";

export interface ParsedFragment {
  readonly contacts: ReadonlyArray<ImportedContact>;
  readonly documents: ReadonlyArray<ImportedDocument>;
  readonly expenses: ReadonlyArray<ImportedExpense>;
  readonly warnings: ReadonlyArray<ImportWarning>;
}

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
): ImportedContact | null => {
  const name = findTag({ xml: block, tag: "name" });
  if (name === null) {
    return null;
  }
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-subject-${index}`;
  const dueRaw = findTag({ xml: block, tag: "due" });
  const dueDays = dueRaw !== null ? Number.parseInt(dueRaw, 10) : Number.NaN;
  const currency = findTag({ xml: block, tag: "currency" });
  const language = parseLocale(findTag({ xml: block, tag: "language" }));
  const sink: WarningSink = { entity: "contact", externalId, contactName: name, warnings };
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
): ReadonlyArray<ImportedPayment> => {
  const out: Array<ImportedPayment> = [];
  const blocks = findBlocks({ xml: block, tag: "payment" });
  for (let i = 0; i < blocks.length; i += 1) {
    const p = blocks[i];
    if (p === undefined) {
      continue;
    }
    const paidOn = parseIsoDate(findTag({ xml: p, tag: "paid_on" }));
    const amount = findTag({ xml: p, tag: "amount" });
    if (paidOn === null || amount === null) {
      continue;
    }
    const method = parsePaymentMethod(methodRaw);
    const payCurrency = findTag({ xml: p, tag: "currency" });
    const externalId = `${prefix}:${findTag({ xml: p, tag: "id" }) ?? i}`;
    out.push({
      externalId,
      amount,
      currency:
        payCurrency !== null
          ? parseCurrency(payCurrency, { entity: "payment", externalId, warnings })
          : currency,
      paidOn,
      method,
    });
  }
  return out;
};

const parseInvoiceBlock = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): ImportedDocument | null => {
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-inv-${index}`;
  const number = findTag({ xml: block, tag: "number" }) ?? externalId;
  const docType = findTag({ xml: block, tag: "document_type" }) ?? "invoice";
  const issuedOn = parseIsoDate(findTag({ xml: block, tag: "issued_on" }));
  const dueOn = parseIsoDate(findTag({ xml: block, tag: "due_on" })) ?? issuedOn;
  const total = findTag({ xml: block, tag: "total" });

  if (docType !== "invoice" && docType !== "proforma" && docType !== "partial_proforma") {
    warnings.push({
      entity: "document",
      externalId,
      documentNumber: number,
      date: issuedOn ?? undefined,
      total: total ?? undefined,
      code: "document.unsupported_type",
      message: `Skipped ${docType} ${number}.`,
    });
    return null;
  }

  if (issuedOn === null || dueOn === null) {
    warnings.push({
      entity: "document",
      externalId,
      documentNumber: number,
      code: "document.missing_date",
      message: `Skipped ${number}: missing issue date.`,
    });
    return null;
  }

  const reverseCharge = findTag({ xml: block, tag: "transferred_tax_liability" }) === "true";
  const lines = parseInvoiceLines(block, reverseCharge, externalId, warnings);
  const [firstLine, ...restLines] = lines;
  if (firstLine === undefined) {
    warnings.push({
      entity: "document",
      externalId,
      documentNumber: number,
      code: "document.empty_lines",
      message: `Skipped ${number}: no line items.`,
    });
    return null;
  }

  const currency = parseCurrency(findTag({ xml: block, tag: "currency" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml: block, tag: "exchange_rate" });
  const taxableSupplyOn = parseIsoDate(findTag({ xml: block, tag: "taxable_fulfillment_due" }));
  const language = parseLocale(findTag({ xml: block, tag: "language" }));
  const paymentMethodRaw = findTag({ xml: block, tag: "payment_method" });
  const paymentMethod = parsePaymentMethod(paymentMethodRaw);
  const variableSymbol = findTag({ xml: block, tag: "variable_symbol" });
  const orderNumber = findTag({ xml: block, tag: "order_number" });
  const note = findTag({ xml: block, tag: "note" });

  return {
    externalId,
    kind: docType === "invoice" ? "invoice" : "proforma",
    number,
    contactExternalId: findTag({ xml: block, tag: "subject_id" }) ?? "",
    issuedOn,
    taxableSupplyOn: taxableSupplyOn ?? undefined,
    dueOn,
    currency,
    language,
    pricesIncludeVat: findTag({ xml: block, tag: "vat_price_mode" }) === "from_total_with_vat",
    variableSymbol: variableSymbol ?? undefined,
    orderNumber: orderNumber ?? undefined,
    note: note ?? undefined,
    paymentMethod,
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: findTag({ xml: block, tag: "status" }) === "cancelled",
    lines: [firstLine, ...restLines],
    payments: parsePayments(block, externalId, currency, paymentMethodRaw, warnings),
  };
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

const parseExpenseBlock = (
  block: string,
  index: number,
  warnings: Array<ImportWarning>,
): ImportedExpense | null => {
  const externalId = findTag({ xml: block, tag: "id" }) ?? `fakturoid-exp-${index}`;
  const issuedOn = parseIsoDate(findTag({ xml: block, tag: "issued_on" }));
  const total = findTag({ xml: block, tag: "total" });
  if (issuedOn === null || total === null) {
    return null;
  }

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
    issuedOn,
    taxableSupplyOn: parseIsoDate(findTag({ xml: block, tag: "taxable_fulfillment_due" })),
    dueOn: parseIsoDate(findTag({ xml: block, tag: "due_on" })),
    currency,
    total,
    vatLines,
    tags,
    note,
    payments: parsePayments(block, `exp:${externalId}`, currency, null, warnings),
  };
};

export const parseFakturoidXml = (xml: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const contacts: Array<ImportedContact> = [];
  const documents: Array<ImportedDocument> = [];
  const expenses: Array<ImportedExpense> = [];

  const subjectBlocks = findBlocks({ xml, tag: "subject" });
  for (let i = 0; i < subjectBlocks.length; i += 1) {
    const block = subjectBlocks[i];
    if (block === undefined) {
      continue;
    }
    const contact = parseSubjectBlock(block, i, warnings);
    if (contact !== null) {
      contacts.push(contact);
    }
  }

  const invoiceBlocks = findBlocks({ xml, tag: "invoice" });
  for (let i = 0; i < invoiceBlocks.length; i += 1) {
    const block = invoiceBlocks[i];
    if (block === undefined) {
      continue;
    }
    const doc = parseInvoiceBlock(block, i, warnings);
    if (doc !== null) {
      documents.push(doc);
    }
  }

  const expenseBlocks = findBlocks({ xml, tag: "expense" });
  for (let i = 0; i < expenseBlocks.length; i += 1) {
    const block = expenseBlocks[i];
    if (block === undefined) {
      continue;
    }
    const exp = parseExpenseBlock(block, i, warnings);
    if (exp !== null) {
      expenses.push(exp);
    }
  }

  return { contacts, documents, expenses, warnings };
};
