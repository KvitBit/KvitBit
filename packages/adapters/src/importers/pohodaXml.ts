/**
 * Pohoda XML parser (Stormware dat:dataPack — issued invoices, proformas, received expenses, addressbook).
 */

import { CurrencyCode } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type { ParsedFragment } from "./fakturoidXml";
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

const parsePohodaReceivedExpense = ({
  block,
  header,
  partnerBlock,
  externalId,
  contactExternalId,
  number,
  issuedOn,
  taxableSupplyOn,
  dueOn,
  contacts,
  expenses,
  warnings,
}: {
  readonly block: string;
  readonly header: string;
  readonly partnerBlock: string;
  readonly externalId: string;
  readonly contactExternalId: string;
  readonly number: string;
  readonly issuedOn: ImportedExpense["issuedOn"];
  readonly taxableSupplyOn: ImportedExpense["taxableSupplyOn"];
  readonly dueOn: ImportedExpense["dueOn"];
  readonly contacts: Array<ImportedContact>;
  readonly expenses: Array<ImportedExpense>;
  readonly warnings: Array<ImportWarning>;
}): void => {
  const supplier = extractPohodaContact(partnerBlock, contactExternalId, "supplier", warnings);
  if (supplier !== null) {
    contacts.push(supplier);
  }
  const total =
    findFirstTag({ xml: block, tags: ["typ:priceHighSum", "typ:priceNone", "typ:price"] }) ?? "0";
  expenses.push({
    externalId,
    supplierExternalId: supplier?.externalId,
    supplierDocumentNumber: number,
    issuedOn,
    taxableSupplyOn,
    dueOn,
    currency: parseCurrency(findTag({ xml: block, tag: "typ:ids" }), {
      entity: "expense",
      externalId,
      documentNumber: number,
      warnings,
    }),
    total,
    vatLines: [],
    tags: [],
    note: findTag({ xml: header, tag: "inv:text" }),
    payments: [],
  });
};

const parsePohodaInvoice = (
  block: string,
  index: number,
  contacts: Array<ImportedContact>,
  documents: Array<ImportedDocument>,
  expenses: Array<ImportedExpense>,
  warnings: Array<ImportWarning>,
): void => {
  const header = findTag({ xml: block, tag: "inv:invoiceHeader" }) ?? block;
  const invType = findTag({ xml: header, tag: "inv:invoiceType" }) ?? "issuedInvoice";
  const number =
    findFirstTag({ xml: header, tags: ["typ:numberRequested", "inv:number"] }) ?? `pohoda-${index}`;
  const externalId = `pohoda-${number}-${index}`;
  const issuedOn = parseIsoDate(findTag({ xml: header, tag: "inv:date" }));
  const dueOn = parseIsoDate(findTag({ xml: header, tag: "inv:dateDue" })) ?? issuedOn;
  const taxableSupplyOn = parseIsoDate(findTag({ xml: header, tag: "inv:dateTax" }));

  if (issuedOn === null || dueOn === null) {
    return;
  }

  const partnerBlock = findTag({ xml: header, tag: "inv:partnerIdentity" }) ?? "";
  const contactExternalId = `pohoda-contact-${index}`;

  if (invType === "receivedInvoice") {
    parsePohodaReceivedExpense({
      block,
      header,
      partnerBlock,
      externalId,
      contactExternalId,
      number,
      issuedOn,
      taxableSupplyOn,
      dueOn,
      contacts,
      expenses,
      warnings,
    });
    return;
  }

  if (invType !== "issuedInvoice" && invType !== "issuedAdvanceInvoice") {
    warnings.push({
      entity: "document",
      externalId,
      documentNumber: number,
      date: issuedOn,
      code: "document.unsupported_type",
      message: `Skipped Pohoda ${invType} ${number}.`,
    });
    return;
  }

  const buyer = extractPohodaContact(partnerBlock, contactExternalId, "customer", warnings);
  if (buyer !== null) {
    contacts.push(buyer);
  }

  const lines = parsePohodaLines(
    findTag({ xml: block, tag: "inv:invoiceDetail" }) ?? block,
    externalId,
    warnings,
  );
  const [firstLine, ...restLines] = lines;
  if (firstLine === undefined) {
    return;
  }

  const currency = parseCurrency(findTag({ xml: block, tag: "typ:ids" }), {
    entity: "document",
    externalId,
    documentNumber: number,
    warnings,
  });
  const fxRate = findTag({ xml: block, tag: "typ:rate" });
  const paymentMethod = parsePaymentMethod(findTag({ xml: header, tag: "typ:paymentType" }));
  const variableSymbol = findTag({ xml: header, tag: "inv:symVar" });
  const note = findTag({ xml: header, tag: "inv:text" });

  documents.push({
    externalId,
    kind: invType === "issuedAdvanceInvoice" ? "proforma" : "invoice",
    number,
    contactExternalId: buyer?.externalId ?? "",
    issuedOn,
    taxableSupplyOn: taxableSupplyOn ?? undefined,
    dueOn,
    currency,
    pricesIncludeVat: false,
    variableSymbol: variableSymbol ?? undefined,
    note: note ?? undefined,
    paymentMethod,
    manualFxRate: currency !== CurrencyCode.make("CZK") && fxRate !== null ? fxRate : undefined,
    cancelled: false,
    lines: [firstLine, ...restLines],
    payments: [],
  });
};

export const parsePohodaXml = (xml: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const contacts: Array<ImportedContact> = [];
  const documents: Array<ImportedDocument> = [];
  const expenses: Array<ImportedExpense> = [];

  const addressBlocks = findBlocks({ xml, tag: "adb:addressbookHeader" });
  for (let i = 0; i < addressBlocks.length; i += 1) {
    const block = addressBlocks[i];
    if (block === undefined) {
      continue;
    }
    const contact = extractPohodaContact(block, `pohoda-adb-${i}`, "customer", warnings);
    if (contact !== null) {
      contacts.push(contact);
    }
  }

  const invoiceBlocks = findBlocks({ xml, tag: "inv:invoice" });
  for (let i = 0; i < invoiceBlocks.length; i += 1) {
    const block = invoiceBlocks[i];
    if (block === undefined) {
      continue;
    }
    parsePohodaInvoice(block, i, contacts, documents, expenses, warnings);
  }

  return { contacts, documents, expenses, warnings };
};
