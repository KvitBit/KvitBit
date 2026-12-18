/**
 * Provider-agnostic ImportBundle preview & execution runner targeting @kvitbit/domain services.
 */

import type { DocumentInput, DocumentView, MemberCaller } from "@kvitbit/domain/contract";
import {
  type ContactId,
  Contacts,
  Documents,
  type ExpenseId,
  Expenses,
  Payments,
  RequestKey,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type {
  ImportBundle,
  ImportExecutionResult,
  ImportedContact,
  ImportedDocument,
  ImportedExpense,
  ImportInclude,
  ImportPreview,
  ImportWarning,
} from "./types";

const DEFAULT_INCLUDE: ImportInclude = {
  contacts: true,
  documents: true,
  payments: true,
  expenses: true,
};

const makeRequestKey = (bundle: ImportBundle, entity: string, externalId: string): RequestKey =>
  RequestKey.make(`import:${bundle.provider}:${entity}:${externalId}`);

const findExistingContactByIco = Effect.fn("findExistingContactByIco")(function* (
  caller: MemberCaller,
  ico: string,
) {
  const contacts = yield* Contacts;
  const found = yield* contacts.search(caller, { text: ico, limit: 10 });
  const match = EffectArray.findFirst(found.items, (item) => item.ico === ico);
  if (Option.isNone(match)) {
    return null;
  }
  return match.value.id;
});

/** Computes a dry-run preview (including IČO duplicate matches) without writing any records. */
export const previewImportBundle = Effect.fn("previewImportBundle")(function* ({
  caller,
  bundle,
}: {
  readonly caller: MemberCaller;
  readonly bundle: ImportBundle;
}) {
  let contactsMatchedByIco = 0;
  for (const contact of bundle.contacts) {
    if (contact.ico === null) {
      continue;
    }
    const existing = yield* findExistingContactByIco(caller, contact.ico);
    if (existing !== null) {
      contactsMatchedByIco += 1;
    }
  }

  let invoicesCount = 0;
  let proformasCount = 0;
  let paymentsCount = 0;
  for (const doc of bundle.documents) {
    if (doc.kind === "proforma") {
      proformasCount += 1;
    } else {
      invoicesCount += 1;
    }
    paymentsCount += doc.payments.length;
  }
  for (const exp of bundle.expenses) {
    paymentsCount += exp.payments.length;
  }

  return {
    provider: bundle.provider,
    contactsTotal: bundle.contacts.length,
    contactsNew: bundle.contacts.length - contactsMatchedByIco,
    contactsMatchedByIco,
    invoicesCount,
    proformasCount,
    paymentsCount,
    expensesCount: bundle.expenses.length,
    warnings: [...bundle.warnings],
  } satisfies ImportPreview;
});

const importContact = Effect.fn("importContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  contact: ImportedContact,
) {
  if (contact.ico !== null) {
    const existing = yield* findExistingContactByIco(caller, contact.ico);
    if (existing !== null) {
      return existing;
    }
  }
  const contacts = yield* Contacts;
  const saved = yield* contacts.save(
    caller,
    {
      name: contact.name,
      roles: [...contact.roles],
      ico: contact.ico,
      dic: contact.dic,
      address: contact.address,
      billingEmails: [...contact.billingEmails],
      phone: contact.phone,
      note: contact.note,
      defaults: contact.defaults,
    },
    { requestKey: makeRequestKey(bundle, "contact", contact.externalId) },
  );
  return saved.id;
});

const recordDocumentPayments = Effect.fn("recordDocumentPayments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  documentId: DocumentView["id"],
) {
  const payments = yield* Payments;
  let count = 0;
  for (const pay of doc.payments) {
    const base = {
      target: { document: documentId },
      amount: { amount: BigDecimal.fromStringUnsafe(pay.amount), currency: pay.currency },
      paidOn: pay.paidOn,
      note: pay.note ?? `Imported from ${bundle.provider}`,
    };
    const input = pay.method !== undefined ? { ...base, method: pay.method } : base;
    yield* payments.record(caller, input, {
      requestKey: makeRequestKey(bundle, "payment", pay.externalId),
    });
    count += 1;
  }
  return count;
});

const importDocument = Effect.fn("importDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  includePayments: boolean,
) {
  const documents = yield* Documents;

  const [firstLine, ...restLines] = EffectArray.map(doc.lines, (line) => ({
    description: line.description,
    quantity: BigDecimal.fromStringUnsafe(line.quantity),
    unit: line.unit,
    unitPrice: BigDecimal.fromStringUnsafe(line.unitPrice),
    vat: line.vat,
  }));
  if (firstLine === undefined) {
    return 0;
  }

  const input: DocumentInput = {
    kind: doc.kind,
    contact: contactId,
    lines: [firstLine, ...restLines],
    currency: doc.currency,
    issuedOn: doc.issuedOn,
    taxableSupplyOn: doc.taxableSupplyOn,
    due: { on: doc.dueOn },
    language: doc.language,
    pricesIncludeVat: doc.pricesIncludeVat,
    variableSymbol: doc.variableSymbol,
    orderNumber: doc.orderNumber,
    note: doc.note,
    paymentMethod: doc.paymentMethod,
    fx:
      doc.manualFxRate !== undefined
        ? { manual: { rate: BigDecimal.fromStringUnsafe(doc.manualFxRate), quantity: 1 } }
        : undefined,
  };

  const issued = yield* documents.issue(
    caller,
    { input },
    { requestKey: makeRequestKey(bundle, "document", doc.externalId) },
  );

  let current = yield* documents.get(caller, issued.id);
  if (current.number !== doc.number) {
    current = yield* documents.edit(caller, current.id, { number: doc.number }, current.revision);
  }

  const paymentsRecorded = includePayments
    ? yield* recordDocumentPayments(caller, bundle, doc, current.id)
    : 0;

  if (doc.cancelled && current.status === "issued") {
    yield* documents.cancel(
      caller,
      current.id,
      { reason: `Imported as cancelled from ${bundle.provider}`, on: doc.issuedOn },
      { requestKey: makeRequestKey(bundle, "cancel", doc.externalId) },
    );
  }

  return paymentsRecorded;
});

const recordExpensePayments = Effect.fn("recordExpensePayments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  expenseId: ExpenseId,
) {
  const payments = yield* Payments;
  let count = 0;
  for (const pay of exp.payments) {
    yield* payments.record(
      caller,
      {
        target: { expense: expenseId },
        amount: { amount: BigDecimal.fromStringUnsafe(pay.amount), currency: pay.currency },
        paidOn: pay.paidOn,
        note: pay.note ?? `Imported from ${bundle.provider}`,
      },
      { requestKey: makeRequestKey(bundle, "expense-payment", pay.externalId) },
    );
    count += 1;
  }
  return count;
});

const importExpense = Effect.fn("importExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  contactIdMap: ReadonlyMap<string, ContactId>,
  includePayments: boolean,
) {
  const expenses = yield* Expenses;
  const contactId =
    exp.supplierExternalId !== undefined ? contactIdMap.get(exp.supplierExternalId) : undefined;
  const resolveSupplier = () => {
    if (contactId !== undefined) return { contact: contactId };
    if (exp.supplierManual !== undefined) return { manual: exp.supplierManual };
    return undefined;
  };
  const supplier = resolveSupplier();

  const recorded = yield* expenses.record(
    caller,
    {
      status: supplier !== undefined ? "complete" : "incomplete",
      supplier,
      supplierDocumentNumber: exp.supplierDocumentNumber,
      issuedOn: exp.issuedOn,
      taxableSupplyOn: exp.taxableSupplyOn,
      dueOn: exp.dueOn,
      currency: exp.currency,
      total: BigDecimal.fromStringUnsafe(exp.total),
      vat:
        exp.vatLines.length > 0
          ? EffectArray.map(exp.vatLines, (line) => ({
              treatment: line.treatment,
              base: BigDecimal.fromStringUnsafe(line.base),
              vat: BigDecimal.fromStringUnsafe(line.vat),
            }))
          : undefined,
      tags: [...exp.tags],
      note: exp.note,
    },
    { requestKey: makeRequestKey(bundle, "expense", exp.externalId) },
  );

  return includePayments ? yield* recordExpensePayments(caller, bundle, exp, recorded.id) : 0;
});

/** Executes a canonical ImportBundle idempotently against Kvitbit Core services. */
export const executeImportBundle = Effect.fn("executeImportBundle")(function* ({
  caller,
  bundle,
  include = DEFAULT_INCLUDE,
}: {
  readonly caller: MemberCaller;
  readonly bundle: ImportBundle;
  readonly include?: ImportInclude;
}) {
  const warnings: Array<ImportWarning> = [...bundle.warnings];
  const contactIdMap = new Map<string, ContactId>();

  if (include.contacts) {
    for (const contact of bundle.contacts) {
      const id = yield* importContact(caller, bundle, contact);
      contactIdMap.set(contact.externalId, id);
    }
  }

  let documentsImported = 0;
  let paymentsImported = 0;
  if (include.documents) {
    for (const doc of bundle.documents) {
      const contactId = contactIdMap.get(doc.contactExternalId);
      if (contactId === undefined) {
        warnings.push({
          entity: "document",
          externalId: doc.externalId,
          documentNumber: doc.number,
          code: "document.missing_contact",
          message: `Skipped ${doc.number}: contact not found.`,
        });
        continue;
      }
      paymentsImported += yield* importDocument(caller, bundle, doc, contactId, include.payments);
      documentsImported += 1;
    }
  }

  let expensesImported = 0;
  if (include.expenses) {
    for (const exp of bundle.expenses) {
      paymentsImported += yield* importExpense(caller, bundle, exp, contactIdMap, include.payments);
      expensesImported += 1;
    }
  }

  return {
    provider: bundle.provider,
    contactsImported: contactIdMap.size,
    documentsImported,
    paymentsImported,
    expensesImported,
    contactIdMap,
    warnings,
  } satisfies ImportExecutionResult;
});
