/**
 * Provider-agnostic ImportBundle preview & execution runner targeting @kvitbit/domain services.
 */

import type {
  DocumentInput,
  DocumentView,
  ExpenseView,
  HistoricalDocumentInput,
  MemberCaller,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  type ContactId,
  Contacts,
  Documents,
  type ExpenseId,
  Expenses,
  type Invalid,
  Payments,
  RequestKey,
} from "@kvitbit/domain/contract";
import { ReplayOnly } from "@kvitbit/domain/ports";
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
  ImportedExpenseVatLine,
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

const observeClaim = (onExisting: () => void) => (replayed: boolean) =>
  Effect.sync(() => {
    if (replayed) onExisting();
  });

const findContact = Effect.fn("findContact")(function* (
  caller: MemberCaller,
  contact: ImportedContact,
) {
  const ico = contact.ico ?? contact.previousRegistration?.ico;
  if (ico === null || ico === undefined) return null;
  const contacts = yield* Contacts;
  return yield* contacts.findByIco(caller, ico);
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
    const existing = yield* findContact(caller, contact);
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

// Recover only at the initial write. A failed edit or payment after issue must
// never make a persisted document look like a skipped row.
const skipInvalid =
  (warnings: ImportWarning[], row: Omit<ImportWarning, "message" | "code">) => (error: Invalid) =>
    Effect.sync(() => {
      const [issue] = error.issues;
      warnings.push({
        ...row,
        code: "import.invalid",
        message: `${EffectArray.join(EffectArray.map(issue.path, String), ".")} (${issue.params?.["reason"] ?? issue.code})`,
      });
      return null;
    });

interface ReplayedRows {
  readonly documents: WeakMap<
    ImportedDocument,
    { readonly contactId: ContactId; readonly issued: IssuedDocument }
  >;
  readonly expenses: WeakMap<
    ImportedExpense,
    { readonly supplierContactId: ContactId; readonly expense: ExpenseView }
  >;
  readonly legacyContacts: Map<
    string,
    { readonly aliasId: ContactId; readonly legacyId: ContactId }
  >;
}

const contactInput = (contact: ImportedContact, fields: Pick<ImportedContact, "ico" | "note">) => ({
  name: contact.name,
  roles: contact.roles,
  ico: fields.ico,
  dic: contact.dic,
  address: contact.address,
  billingEmails: [...contact.billingEmails],
  phone: contact.phone,
  note: fields.note,
  defaults: contact.defaults,
});

const replaySavedContact = Effect.fn("replaySavedContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  contact: ImportedContact,
) {
  const contacts = yield* Contacts;
  let sawExisting = false;
  const options = {
    requestKey: makeRequestKey(bundle, "contact", contact.externalId),
    onClaim: observeClaim(() => {
      sawExisting = true;
    }),
  };
  const replay = (fields: Pick<ImportedContact, "ico" | "note">) =>
    contacts
      .save(caller, contactInput(contact, fields), options)
      .pipe(Effect.provideService(ReplayOnly, true));
  const first = yield* replay(contact).pipe(Effect.result);
  if (first._tag === "Success") return first.success;
  if (first.failure._tag === "Invalid") return null;
  if (first.failure._tag !== "Conflict") return yield* first.failure;
  if (!sawExisting) return null;
  if (contact.previousRegistration === undefined) return yield* first.failure;
  return yield* replay(contact.previousRegistration).pipe(
    Effect.catchTag("Invalid", () => Effect.fail(first.failure)),
  );
});

interface ResolvedContact {
  readonly id: ContactId;
  readonly legacyId?: ContactId | undefined;
}

const resolveExistingContact = Effect.fn("resolveExistingContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  contact: ImportedContact,
  include: ImportInclude,
  replayed: ReplayedRows,
) {
  const candidate = yield* findContact(caller, contact);
  if (candidate === null) return null;
  if (contact.ico !== null) return { id: candidate.id } satisfies ResolvedContact;
  // Prefer an exact saved alias replay before falling back to legacy IČO heuristics.
  const saved = yield* replaySavedContact(caller, bundle, contact);
  if (saved !== null) {
    return {
      id: saved.id,
      legacyId: candidate.id !== saved.id ? candidate.id : undefined,
    } satisfies ResolvedContact;
  }
  // A previous parser stored foreign registrations as IČO. Require matching
  // identity fields or a linked historical write when no saved alias request exists.
  if (
    candidate.address.country === contact.address.country &&
    candidate.name === contact.name &&
    candidate.note === contact.previousRegistration?.note &&
    candidate.dic === contact.dic
  ) {
    return { id: candidate.id } satisfies ResolvedContact;
  }
  const linked = yield* hasLinkedRequest(
    caller,
    bundle,
    include,
    contact.externalId,
    candidate.id,
    replayed,
  );
  return linked ? ({ id: candidate.id } satisfies ResolvedContact) : null;
});

const importContact = Effect.fn("importContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  contact: ImportedContact,
  warnings: ImportWarning[],
  include: ImportInclude,
  replayed: ReplayedRows,
) {
  const existing = yield* resolveExistingContact(caller, bundle, contact, include, replayed);
  if (existing !== null) return existing;
  const contacts = yield* Contacts;
  const save = (fields: Pick<ImportedContact, "ico" | "note">) =>
    contacts.save(caller, contactInput(contact, fields), {
      requestKey: makeRequestKey(bundle, "contact", contact.externalId),
    });
  const write = save(contact).pipe(
    Effect.catchTag("Conflict", (error) =>
      error.reason === "idempotency_mismatch" && contact.previousRegistration !== undefined
        ? save(contact.previousRegistration).pipe(
            Effect.provideService(ReplayOnly, true),
            Effect.catchTag("Invalid", () => Effect.fail(error)),
          )
        : Effect.fail(error),
    ),
  );
  const saved = yield* write.pipe(
    Effect.catchTag(
      "Invalid",
      skipInvalid(warnings, {
        entity: "contact",
        externalId: contact.externalId,
        contactName: contact.name,
      }),
    ),
  );
  if (saved === null) return null;
  return { id: saved.id } satisfies ResolvedContact;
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

const documentInputs = (
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
): { readonly historical: HistoricalDocumentInput; readonly legacy: DocumentInput } | null => {
  const [firstLine, ...restLines] = EffectArray.map(doc.lines, (line) => ({
    description: line.description,
    quantity: BigDecimal.fromStringUnsafe(line.quantity),
    unit: line.unit,
    unitPrice: BigDecimal.fromStringUnsafe(line.unitPrice),
    vat: line.vat,
  }));
  if (firstLine === undefined) return null;

  const legacy: DocumentInput = {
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
  const historical: HistoricalDocumentInput = {
    ...legacy,
    number: doc.number,
    ...(doc.cancelled && {
      cancelled: true,
      cancellationReason: `Imported as cancelled from ${bundle.provider}`,
    }),
  };
  return { historical, legacy };
};

interface IssuedDocument {
  readonly document: DocumentView;
  readonly legacy: boolean;
}

interface DocumentRequestOptions {
  readonly requestKey: RequestKey;
  readonly onClaim: ReturnType<typeof observeClaim> | undefined;
}

const replayDocumentAttempt = Effect.fnUntraced(function* (
  documents: Documents["Service"],
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  options: DocumentRequestOptions,
  mode: "historical" | "issue",
) {
  const inputs = documentInputs(bundle, doc, contactId);
  if (inputs === null) return null;
  if (mode === "historical") {
    const document = yield* documents
      .importHistorical(caller, inputs.historical, options)
      .pipe(Effect.provideService(ReplayOnly, true));
    return { document, legacy: false } satisfies IssuedDocument;
  }
  const document = yield* documents
    .issue(caller, { input: inputs.legacy }, options)
    .pipe(Effect.provideService(ReplayOnly, true));
  return { document, legacy: true } satisfies IssuedDocument;
});

// Probe historical ReplayOnly against the legacy IČO contact before Documents.issue so
// workspace:write callers without document.issue still recover historical replays.
const replayDocumentFallback = Effect.fn("replayDocumentFallback")(function* (
  documents: Documents["Service"],
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  options: DocumentRequestOptions,
  originalError: Conflict,
  legacyContactId: ContactId | undefined,
) {
  const attempts: ReadonlyArray<readonly [ContactId, "historical" | "issue"]> =
    legacyContactId !== undefined
      ? [
          [legacyContactId, "historical"],
          [contactId, "issue"],
          [legacyContactId, "issue"],
        ]
      : [[contactId, "issue"]];
  let lastError = originalError;
  for (const [targetContactId, mode] of attempts) {
    const res = yield* replayDocumentAttempt(
      documents,
      caller,
      bundle,
      doc,
      targetContactId,
      options,
      mode,
    ).pipe(Effect.result);
    if (res._tag === "Success") return res.success;
    if (res.failure._tag === "Invalid") return yield* lastError;
    if (res.failure._tag !== "Conflict" || res.failure.reason !== "idempotency_mismatch") {
      return yield* res.failure;
    }
    lastError = res.failure;
  }
  return yield* lastError;
});

const issueDocument = Effect.fn("issueDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  onExisting?: () => void,
  legacyContactId?: ContactId,
) {
  const documents = yield* Documents;
  const inputs = documentInputs(bundle, doc, contactId);
  if (inputs === null) return null;

  const options: DocumentRequestOptions = {
    requestKey: makeRequestKey(bundle, "document", doc.externalId),
    onClaim: onExisting !== undefined ? observeClaim(onExisting) : undefined,
  };
  return yield* documents.importHistorical(caller, inputs.historical, options).pipe(
    Effect.map((document): IssuedDocument => ({ document, legacy: false })),
    Effect.catchTag("Conflict", (error) =>
      error.reason === "idempotency_mismatch"
        ? replayDocumentFallback(
            documents,
            caller,
            bundle,
            doc,
            contactId,
            options,
            error,
            legacyContactId,
          )
        : Effect.fail(error),
    ),
  );
});

const legacyStateMatches = (
  doc: ImportedDocument,
  replayed: DocumentView,
  current: DocumentView,
): boolean => {
  if (current.status === "cancelled" && !doc.cancelled) return false;
  if (current.number === doc.number) return true;
  return current.number === replayed.number && current.status !== "cancelled";
};

const reconcileLegacyDocument = Effect.fn("reconcileLegacyDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  replayed: DocumentView,
  includePayments: boolean,
) {
  const documents = yield* Documents;
  let current = yield* documents.get(caller, replayed.id);
  if (!legacyStateMatches(doc, replayed, current)) {
    return yield* Conflict.make({ reason: "idempotency_mismatch" });
  }
  if (current.number !== doc.number) {
    current = yield* documents.edit(caller, current.id, { number: doc.number }, current.revision);
  }
  const paymentsRecorded =
    includePayments && current.status === "issued"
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

const importDocument = Effect.fn("importDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  includePayments: boolean,
  warnings: ImportWarning[],
  replayed?: IssuedDocument,
  legacyContactId?: ContactId,
) {
  const imported =
    replayed ??
    (yield* issueDocument(caller, bundle, doc, contactId, undefined, legacyContactId).pipe(
      Effect.catchTag(
        "Invalid",
        skipInvalid(warnings, {
          entity: "document",
          externalId: doc.externalId,
          documentNumber: doc.number,
          date: doc.issuedOn,
        }),
      ),
    ));
  if (imported === null) return null;

  if (imported.legacy) {
    return yield* reconcileLegacyDocument(caller, bundle, doc, imported.document, includePayments);
  }

  if (!includePayments || imported.document.status !== "issued") {
    return 0;
  }

  return yield* recordDocumentPayments(caller, bundle, doc, imported.document.id);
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

const importContacts = Effect.fn("importContacts")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  warnings: ImportWarning[],
  include: ImportInclude,
) {
  const ids = new Map<string, ContactId>();
  const rejected = new Set<string>();
  const replayed: ReplayedRows = {
    documents: new WeakMap(),
    expenses: new WeakMap(),
    legacyContacts: new Map(),
  };
  if (include.contacts) {
    for (const contact of bundle.contacts) {
      const resolved = yield* importContact(caller, bundle, contact, warnings, include, replayed);
      if (resolved === null) {
        rejected.add(contact.externalId);
        continue;
      }
      ids.set(contact.externalId, resolved.id);
      if (resolved.legacyId !== undefined) {
        replayed.legacyContacts.set(contact.externalId, {
          aliasId: resolved.id,
          legacyId: resolved.legacyId,
        });
      } else {
        replayed.legacyContacts.delete(contact.externalId);
      }
    }
  }
  return { ids, rejected, replayed };
});

interface ContactMatches {
  readonly ids: ReadonlyMap<string, ContactId>;
  readonly rejected: ReadonlySet<string>;
}

const resolveSupplier = (exp: ImportedExpense, matches: ContactMatches) => {
  const id = exp.supplierExternalId;
  const contact = id === undefined ? undefined : matches.ids.get(id);
  if (contact !== undefined) return { contact };
  // A corrected contact must not change the supplier under an already used expense request key.
  if (id !== undefined && matches.rejected.has(id)) return null;
  return exp.supplierManual === undefined ? undefined : { manual: exp.supplierManual };
};

// A summary can group several lines, but a change in the tax breakdown is not a replay.
const vatTotals = (lines: readonly ImportedExpenseVatLine[]) => {
  const totals = new Map<string, BigDecimal.BigDecimal>();
  for (const line of lines) {
    for (const field of ["base", "vat"] as const) {
      const amount = BigDecimal.fromString(line[field]);
      if (Option.isNone(amount)) return;
      const key = `${line.treatment}.${field}`;
      totals.set(key, BigDecimal.sum(totals.get(key) ?? BigDecimal.fromBigInt(0n), amount.value));
    }
  }
  return totals;
};

const sameVat = (left: ImportedExpense["vatLines"], right: ImportedExpense["vatLines"]) => {
  const before = vatTotals(left);
  const after = vatTotals(right);
  if (before === undefined || after === undefined || before.size !== after.size) return false;
  for (const [key, value] of before) {
    const current = after.get(key);
    if (current === undefined || !BigDecimal.equals(value, current)) return false;
  }
  return true;
};

// Only retry a mismatched request with the previous parser's fields and the same key.
// Core still requires the stored fingerprint to match before returning the original row.
const previousExpense = (
  exp: ImportedExpense,
  fields: NonNullable<ImportedExpense["previousFields"]>,
): ImportedExpense => ({
  ...exp,
  supplierManual:
    exp.supplierManual === undefined ? undefined : { ...exp.supplierManual, ico: fields.ico },
  note: fields.note,
  vatLines: fields.vatLines,
});

const expenseInput = (exp: ImportedExpense, fields: ImportedExpense, matches: ContactMatches) => ({
  status:
    resolveSupplier(exp, matches) !== undefined ? ("complete" as const) : ("incomplete" as const),
  supplier: resolveSupplier(fields, matches) ?? undefined,
  supplierDocumentNumber: exp.supplierDocumentNumber,
  issuedOn: exp.issuedOn,
  taxableSupplyOn: exp.taxableSupplyOn,
  dueOn: exp.dueOn,
  currency: exp.currency,
  total: BigDecimal.fromStringUnsafe(exp.total),
  vat:
    fields.vatLines.length > 0
      ? EffectArray.map(fields.vatLines, (line) => ({
          treatment: line.treatment,
          base: BigDecimal.fromStringUnsafe(line.base),
          vat: BigDecimal.fromStringUnsafe(line.vat),
        }))
      : undefined,
  tags: [...exp.tags],
  note: fields.note,
});

const canReplayLegacyExpense = (exp: ImportedExpense, error: Conflict): boolean =>
  error.reason === "idempotency_mismatch" &&
  exp.previousFields !== undefined &&
  sameVat(exp.vatLines, exp.previousFields.vatLines);

const recordExpense = Effect.fn("recordExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  matches: ContactMatches,
  onExisting?: () => void,
) {
  const expenses = yield* Expenses;
  const options = {
    requestKey: makeRequestKey(bundle, "expense", exp.externalId),
    onClaim: onExisting !== undefined ? observeClaim(onExisting) : undefined,
  };
  return yield* expenses.record(caller, expenseInput(exp, exp, matches), options).pipe(
    Effect.catchTag("Conflict", (error) => {
      if (!canReplayLegacyExpense(exp, error) || exp.previousFields === undefined) {
        return Effect.fail(error);
      }
      const legacy = previousExpense(exp, exp.previousFields);
      return expenses.record(caller, expenseInput(exp, legacy, matches), options).pipe(
        Effect.provideService(ReplayOnly, true),
        Effect.catchTag("Invalid", () => Effect.fail(error)),
      );
    }),
  );
});

// The old importer could reuse an IČO without saving a request for the alias.
// Only an exact replay of a linked write can establish a different-name association.
// Preserve conflicts whenever a live request key was observed so expiry between probes or
// changed payloads never fall through to creating a duplicate contact or document.
const hasLinkedRequest = Effect.fn("hasLinkedRequest")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  include: ImportInclude,
  externalId: string,
  id: ContactId,
  replayed: ReplayedRows,
) {
  for (const doc of include.documents ? bundle.documents : []) {
    if (doc.contactExternalId !== externalId) continue;
    let sawExisting = false;
    const issued = yield* issueDocument(caller, bundle, doc, id, () => {
      sawExisting = true;
    }).pipe(
      Effect.provideService(ReplayOnly, true),
      Effect.catchTag("Conflict", (error) =>
        sawExisting ? Effect.fail(error) : Effect.succeed(null),
      ),
    );
    if (issued !== null) {
      replayed.documents.set(doc, { contactId: id, issued });
      return true;
    }
  }
  const matches: ContactMatches = { ids: new Map([[externalId, id]]), rejected: new Set() };
  for (const exp of include.expenses ? bundle.expenses : []) {
    if (exp.supplierExternalId !== externalId) continue;
    let sawExisting = false;
    const recorded = yield* recordExpense(caller, bundle, exp, matches, () => {
      sawExisting = true;
    }).pipe(
      Effect.provideService(ReplayOnly, true),
      Effect.catchTag("Conflict", (error) =>
        sawExisting ? Effect.fail(error) : Effect.succeed(null),
      ),
    );
    if (recorded !== null) {
      replayed.expenses.set(exp, { supplierContactId: id, expense: recorded });
      return true;
    }
  }
  return false;
});

const recordExpenseWithLegacyFallback = (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  matches: ContactMatches,
  legacyContactId: ContactId | undefined,
) =>
  recordExpense(caller, bundle, exp, matches).pipe(
    Effect.catchTag("Conflict", (error) => {
      if (
        error.reason !== "idempotency_mismatch" ||
        legacyContactId === undefined ||
        exp.supplierExternalId === undefined
      ) {
        return Effect.fail(error);
      }
      const legacyMatches: ContactMatches = {
        ids: new Map([[exp.supplierExternalId, legacyContactId]]),
        rejected: new Set(),
      };
      return recordExpense(caller, bundle, exp, legacyMatches).pipe(
        Effect.provideService(ReplayOnly, true),
        Effect.catchTag("Invalid", () => Effect.fail(error)),
      );
    }),
  );

const importExpense = Effect.fn("importExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  matches: ContactMatches,
  includePayments: boolean,
  warnings: ImportWarning[],
  replayed?: { readonly supplierContactId: ContactId; readonly expense: ExpenseView },
  legacyContactId?: ContactId,
) {
  const supplier = resolveSupplier(exp, matches);
  if (supplier === null) {
    warnings.push({
      entity: "expense",
      externalId: exp.externalId,
      documentNumber: exp.supplierDocumentNumber ?? undefined,
      code: "import.invalid",
      message: "supplier (contact.invalid)",
    });
    return null;
  }

  const reused =
    replayed !== undefined &&
    supplier !== undefined &&
    "contact" in supplier &&
    supplier.contact === replayed.supplierContactId
      ? replayed.expense
      : undefined;
  const recorded =
    reused ??
    (yield* recordExpenseWithLegacyFallback(caller, bundle, exp, matches, legacyContactId).pipe(
      Effect.catchTag(
        "Invalid",
        skipInvalid(warnings, {
          entity: "expense",
          externalId: exp.externalId,
          documentNumber: exp.supplierDocumentNumber ?? undefined,
          date: exp.issuedOn,
          total: exp.total,
        }),
      ),
    ));
  if (recorded === null) return null;

  return includePayments ? yield* recordExpensePayments(caller, bundle, exp, recorded.id) : 0;
});

const legacyContactFor = (
  matches: {
    readonly ids: ReadonlyMap<string, ContactId>;
    readonly replayed: ReplayedRows;
  },
  externalId: string | undefined,
): ContactId | undefined => {
  if (externalId === undefined) return undefined;
  const entry = matches.replayed.legacyContacts.get(externalId);
  if (entry === undefined) return undefined;
  return matches.ids.get(externalId) === entry.aliasId ? entry.legacyId : undefined;
};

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
  const matches = yield* importContacts(caller, bundle, warnings, include);
  const contactIdMap = matches.ids;

  let documentsImported = 0;
  let paymentsImported = 0;
  for (const doc of include.documents ? bundle.documents : []) {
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
    const cachedDoc = matches.replayed.documents.get(doc);
    const replayedDoc =
      cachedDoc !== undefined && cachedDoc.contactId === contactId ? cachedDoc.issued : undefined;
    const recorded = yield* importDocument(
      caller,
      bundle,
      doc,
      contactId,
      include.payments,
      warnings,
      replayedDoc,
      legacyContactFor(matches, doc.contactExternalId),
    );
    if (recorded === null) continue;
    paymentsImported += recorded;
    documentsImported += 1;
  }

  let expensesImported = 0;
  for (const exp of include.expenses ? bundle.expenses : []) {
    const recorded = yield* importExpense(
      caller,
      bundle,
      exp,
      matches,
      include.payments,
      warnings,
      matches.replayed.expenses.get(exp),
      legacyContactFor(matches, exp.supplierExternalId),
    );
    if (recorded === null) continue;
    paymentsImported += recorded;
    expensesImported += 1;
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
