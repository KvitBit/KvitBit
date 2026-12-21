/**
 * ISDOC 6.0.x XML parser (Czech standard electronic invoice format).
 */

import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type { ParsedFragment } from "./fakturoidXml";
import { mapVatRate, parseCountry, parseCurrency, parseEmails, parseIsoDate } from "./normalize";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedDocumentLine,
  ImportWarning,
} from "./types";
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

export const parseIsdocXml = (xml: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const contacts: Array<ImportedContact> = [];
  const documents: Array<ImportedDocument> = [];

  const number = findTag({ xml, tag: "ID" }) ?? "isdoc-unknown";
  const externalId = findTag({ xml, tag: "UUID" }) ?? `isdoc-${number}`;
  const docType = findTag({ xml, tag: "DocumentType" }) ?? "1";
  const issuedOn = parseIsoDate(findTag({ xml, tag: "IssueDate" }));
  const dueOn = parseIsoDate(findTag({ xml, tag: "PaymentDueDate" })) ?? issuedOn;
  const taxableSupplyOn = parseIsoDate(findTag({ xml, tag: "TaxPointDate" }));

  if (docType !== "1" && docType !== "4") {
    warnings.push({
      entity: "document",
      externalId,
      documentNumber: number,
      date: issuedOn ?? undefined,
      code: "document.unsupported_type",
      message: `Skipped ISDOC DocumentType ${docType} (${number}).`,
    });
    return { contacts, documents, expenses: [], warnings };
  }

  if (issuedOn === null || dueOn === null) {
    return { contacts, documents, expenses: [], warnings };
  }

  const buyer = extractBuyer(xml, `isdoc-buyer-${externalId}`, warnings);
  if (buyer !== null) {
    contacts.push(buyer);
  }

  const lines = extractLines(xml, externalId, warnings);
  const [firstLine, ...restLines] = lines;
  if (firstLine === undefined) {
    return { contacts, documents, expenses: [], warnings };
  }

  const foreignCurrency = findTag({ xml, tag: "ForeignCurrencyCode" });
  const currency = parseCurrency(foreignCurrency ?? findTag({ xml, tag: "LocalCurrencyCode" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml, tag: "CurrRate" });
  const variableSymbol = findTag({ xml, tag: "VariableSymbol" });
  const note = findTag({ xml, tag: "Note" });

  documents.push({
    externalId,
    kind: docType === "4" ? "proforma" : "invoice",
    number,
    contactExternalId: buyer?.externalId ?? "",
    issuedOn,
    taxableSupplyOn: taxableSupplyOn ?? undefined,
    dueOn,
    currency,
    pricesIncludeVat: false,
    variableSymbol: variableSymbol ?? undefined,
    note: note ?? undefined,
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: false,
    lines: [firstLine, ...restLines],
    payments: [],
  });

  return { contacts, documents, expenses: [], warnings };
};
