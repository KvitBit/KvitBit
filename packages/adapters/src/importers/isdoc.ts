/**
 * ISDOC 6.0.x XML parser (Czech standard electronic invoice format).
 */

import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { acceptDocument, type DocumentDraft, type ParsedFragment } from "./drafts";
import { mapVatRate, parseCountry, parseCurrency, parseEmails, parseIsoDate } from "./normalize";
import type { ImportedContact, ImportedDocumentLine, ImportWarning } from "./types";
import { findBlocks, findTag } from "./xml";

const extractBuyer = (
  xml: string,
  externalId: string,
  warnings: Array<ImportWarning>,
): ImportedContact | null => {
  const customerBlock = findTag({ xml, tag: "AccountingCustomerParty" });
  if (customerBlock === null) {
    return null;
  }
  const name = findTag({ xml: customerBlock, tag: "Name" });
  if (name === null) {
    return null;
  }
  return {
    externalId,
    name,
    roles: ["customer"],
    ico: findTag({ xml: customerBlock, tag: "ID" }),
    dic: findTag({ xml: customerBlock, tag: "CompanyID" }),
    address: {
      street: findTag({ xml: customerBlock, tag: "StreetName" }),
      city: findTag({ xml: customerBlock, tag: "CityName" }),
      postalCode: findTag({ xml: customerBlock, tag: "PostalZone" }),
      country: parseCountry(findTag({ xml: customerBlock, tag: "IdentificationCode" }), {
        entity: "contact",
        externalId,
        contactName: name,
        warnings,
      }),
    },
    billingEmails: parseEmails([findTag({ xml: customerBlock, tag: "ElectronicMail" })]),
    phone: findTag({ xml: customerBlock, tag: "Telephone" }),
    note: null,
  };
};

const extractLines = (
  xml: string,
  externalId: string,
  warnings: Array<ImportWarning>,
): ReadonlyArray<ImportedDocumentLine> =>
  EffectArray.map(findBlocks({ xml, tag: "InvoiceLine" }), (line) => ({
    description: findTag({ xml: line, tag: "Description" }) ?? "Imported item",
    quantity: findTag({ xml: line, tag: "InvoicedQuantity" }) ?? "1",
    unitPrice: findTag({ xml: line, tag: "UnitPrice" }) ?? "0",
    vat: mapVatRate({
      rateRaw: findTag({ xml: line, tag: "Percent" }),
      reverseCharge: false,
      entity: "document",
      externalId,
      warnings,
    }),
  }));

const isdocKind = (docType: string): DocumentDraft["kind"] => {
  if (docType === "1") return "invoice";
  return docType === "4" ? "proforma" : null;
};

const parseIsdocDraft = (
  xml: string,
  buyer: ImportedContact | null,
  ids: { readonly number: string; readonly externalId: string; readonly docType: string },
  warnings: Array<ImportWarning>,
): DocumentDraft => {
  const { number, externalId } = ids;
  const lines = extractLines(xml, externalId, warnings);
  const foreignCurrency = findTag({ xml, tag: "ForeignCurrencyCode" });
  const currency = parseCurrency(foreignCurrency ?? findTag({ xml, tag: "LocalCurrencyCode" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml, tag: "CurrRate" });
  return {
    externalId,
    kind: isdocKind(ids.docType),
    number,
    contactExternalId: buyer?.externalId ?? "",
    issuedOn: findTag({ xml, tag: "IssueDate" }),
    taxableSupplyOn: findTag({ xml, tag: "TaxPointDate" }),
    dueOn: findTag({ xml, tag: "PaymentDueDate" }),
    currency,
    pricesIncludeVat: false,
    variableSymbol: findTag({ xml, tag: "VariableSymbol" }) ?? undefined,
    note: findTag({ xml, tag: "Note" }) ?? undefined,
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: false,
    lines,
    payments: [],
  };
};

export const parseIsdocXml = (xml: string): ParsedFragment => {
  const number = findTag({ xml, tag: "ID" }) ?? "isdoc-unknown";
  const externalId = findTag({ xml, tag: "UUID" }) ?? `isdoc-${number}`;
  const docType = findTag({ xml, tag: "DocumentType" }) ?? "1";
  const issuedOn = parseIsoDate(findTag({ xml, tag: "IssueDate" }));

  const buyerNotes: Array<ImportWarning> = [];
  const buyer = extractBuyer(xml, `isdoc-buyer-${externalId}`, buyerNotes);
  const documentNotes: Array<ImportWarning> = [];
  const draft = parseIsdocDraft(xml, buyer, { number, externalId, docType }, documentNotes);
  const drafts = { contacts: buyer === null ? [] : [buyer], documents: [draft], expenses: [] };

  if (draft.kind === null) {
    const warning: ImportWarning = {
      entity: "document",
      externalId,
      documentNumber: number,
      date: issuedOn ?? undefined,
      code: "document.unsupported_type",
      message: `Skipped ISDOC DocumentType ${docType} (${number}).`,
    };
    return { contacts: [], documents: [], expenses: [], warnings: [warning], drafts };
  }
  if (issuedOn === null) {
    return { contacts: [], documents: [], expenses: [], warnings: [], drafts };
  }
  const document = acceptDocument(draft);
  return {
    contacts: drafts.contacts,
    documents: document === null ? [] : [document],
    expenses: [],
    warnings: document === null ? buyerNotes : [...buyerNotes, ...documentNotes],
    drafts,
  };
};
