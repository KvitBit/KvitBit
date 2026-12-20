/**
 * Provider-agnostic ImportBundle preview & execution runner targeting @kvitbit/domain services.
 */

import type {
  ContactId,
  ContactView,
  CoreError,
  DocumentInput,
  DocumentView,
  ExpenseId,
  Invalid,
  MemberCaller,
  Unavailable,
} from "@kvitbit/domain/contract";
import { Contacts, Documents, Expenses, Payments, RequestKey } from "@kvitbit/domain/contract";
import { ReplayOnly, RequestOutcome } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import type {
  ImportBlockReason,
  ImportBundle,
  ImportEvent,
  ImportExecutionResult,
  ImportedContact,
  ImportedDocument,
  ImportedExpense,
  ImportedExpenseVatLine,
  ImportedPayment,
  ImportInclude,
  ImportItemKind,
  ImportOperation,
  ImportPreview,
  ImportReason,
  ImportWarning,
} from "./types";

const DEFAULT_INCLUDE: ImportInclude = {
  contacts: true,
  documents: true,
  payments: true,
  expenses: true,
};

type ImportObserver = (event: ImportEvent) => Effect.Effect<void, Unavailable>;

interface SelectedContact {
  readonly contact: ImportedContact;
  readonly ordinal: number;
}

interface SelectedPayment {
  readonly payment: ImportedPayment;
  readonly ordinal: number;
}

interface SelectedDocument {
  readonly doc: ImportedDocument;
  readonly ordinal: number;
  readonly payments: ReadonlyArray<SelectedPayment>;
}

interface SelectedExpense {
  readonly exp: ImportedExpense;
  readonly ordinal: number;
  readonly payments: ReadonlyArray<SelectedPayment>;
}

interface ImportSelection {
  readonly contacts: ReadonlyArray<SelectedContact>;
  readonly documents: ReadonlyArray<SelectedDocument>;
  readonly expenses: ReadonlyArray<SelectedExpense>;
  readonly paymentCount: number;
}

interface RunAccounting {
  readonly emit: ImportObserver;
  committedMutations: number;
  replayedMutations: number;
  nonReplayOutcomes: number;
}

interface OperationBase {
  readonly kind: ImportItemKind;
  readonly ordinal: number;
  readonly operation: ImportOperation;
  readonly key?: string;
  readonly recordId?: string;
}

interface MutationSpec<A, R> {
  readonly kind: ImportItemKind;
  readonly ordinal: number;
  readonly operation: ImportOperation;
  readonly key: string;
  readonly recordId?: string;
  readonly finalDisposition: "in_progress" | "fulfilled";
  readonly resultId: (value: A) => string;
  readonly created: (value: A) => number;
  readonly isReplayProbe?: () => boolean;
  readonly execute: Effect.Effect<A, CoreError, R>;
}

const makeWriteKey = (bundle: ImportBundle, entity: string, externalId: string): string =>
  `import:${bundle.provider}:${entity}:${externalId}`;

const makeRequestKey = (bundle: ImportBundle, entity: string, externalId: string): RequestKey =>
  RequestKey.make(makeWriteKey(bundle, entity, externalId));

const noopObserver: ImportObserver = () => Effect.void;

const makeIsolatedOutcome = Effect.map(Ref.make(false), (ref) => ({
  markReplayed: Ref.set(ref, true),
  replayed: Ref.get(ref),
}));

const runWithIsolatedOutcome = Effect.fn("runWithIsolatedOutcome")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const outcome = yield* makeIsolatedOutcome;
  const value = yield* effect.pipe(Effect.provideService(RequestOutcome, outcome));
  const replayed = yield* outcome.replayed;
  return { value, replayed };
});

const coreErrorReason = (error: CoreError): ImportReason => {
  switch (error._tag) {
    case "Invalid":
      return error.issues[0].code;
    case "Conflict":
      return `conflict.${error.reason}`;
    case "Unavailable":
      return `unavailable.${error.dependency}`;
    case "Forbidden":
      return "forbidden";
    case "NotFound":
      return "not_found";
  }
};

const reportFatalFailure = (
  emit: ImportObserver,
  base: OperationBase,
  error: CoreError,
  mutating: boolean,
) => {
  const common: ImportEvent = {
    ...base,
    disposition: "stopped",
    effect: mutating && error._tag === "Unavailable" ? "unknown" : "rejected",
    reason: coreErrorReason(error),
  };
  const event: ImportEvent =
    error._tag === "Unavailable" && error.retryAfterSeconds !== undefined
      ? { ...common, retryAfterSeconds: error.retryAfterSeconds }
      : common;
  return Effect.ignore(emit(event));
};

const selectPayments = (
  payments: ReadonlyArray<ImportedPayment>,
  enabled: boolean,
  nextOrdinal: () => number,
): ReadonlyArray<SelectedPayment> =>
  enabled ? EffectArray.map(payments, (payment) => ({ payment, ordinal: nextOrdinal() })) : [];

const buildSelection = (bundle: ImportBundle, include: ImportInclude): ImportSelection => {
  let paymentOrdinal = 0;
  const nextPaymentOrdinal = () => {
    const current = paymentOrdinal;
    paymentOrdinal += 1;
    return current;
  };
  const contacts = include.contacts
    ? EffectArray.map(bundle.contacts, (contact, ordinal) => ({ contact, ordinal }))
    : [];
  const documents = include.documents
    ? EffectArray.map(bundle.documents, (doc, ordinal) => ({
        doc,
        ordinal,
        payments: selectPayments(doc.payments, include.payments, nextPaymentOrdinal),
      }))
    : [];
  const expenses = include.expenses
    ? EffectArray.map(bundle.expenses, (exp, ordinal) => ({
        exp,
        ordinal,
        payments: selectPayments(exp.payments, include.payments, nextPaymentOrdinal),
      }))
    : [];
  return { contacts, documents, expenses, paymentCount: paymentOrdinal };
};

const selectionPendingEvents = (selection: ImportSelection): ReadonlyArray<ImportEvent> => {
  const events: Array<ImportEvent> = [];
  for (const item of selection.contacts) {
    events.push({ kind: "contact", ordinal: item.ordinal, disposition: "pending" });
  }
  for (const item of selection.documents) {
    events.push({ kind: "document", ordinal: item.ordinal, disposition: "pending" });
  }
  for (const item of selection.expenses) {
    events.push({ kind: "expense", ordinal: item.ordinal, disposition: "pending" });
  }
  for (let ordinal = 0; ordinal < selection.paymentCount; ordinal += 1) {
    events.push({ kind: "payment", ordinal, disposition: "pending" });
  }
  return events;
};

/** Computes the ordered initial pending events for all selected items in a bundle. */
export const pendingImportItems: {
  (include?: ImportInclude | undefined): (bundle: ImportBundle) => ReadonlyArray<ImportEvent>;
  (bundle: ImportBundle, include?: ImportInclude | undefined): ReadonlyArray<ImportEvent>;
} = Fn.dual(
  (args) => args.length >= 2 || (Predicate.isObject(args[0]) && "provider" in args[0]),
  (
    bundle: ImportBundle,
    include: ImportInclude | undefined = DEFAULT_INCLUDE,
  ): ReadonlyArray<ImportEvent> => selectionPendingEvents(buildSelection(bundle, include)),
);

const emitPending = Effect.fn("emitPending")(function* (
  emit: ImportObserver,
  selection: ImportSelection,
) {
  for (const event of selectionPendingEvents(selection)) {
    yield* emit(event);
  }
});

const blockPayments = Effect.fn("blockPayments")(function* (
  emit: ImportObserver,
  payments: ReadonlyArray<SelectedPayment>,
  reason: ImportBlockReason,
) {
  for (const item of payments) {
    yield* emit({
      kind: "payment",
      ordinal: item.ordinal,
      disposition: "blocked",
      reason,
    });
  }
});

const mutationBase = <A, R>(spec: MutationSpec<A, R>): OperationBase =>
  spec.recordId !== undefined
    ? {
        kind: spec.kind,
        ordinal: spec.ordinal,
        operation: spec.operation,
        key: spec.key,
        recordId: spec.recordId,
      }
    : {
        kind: spec.kind,
        ordinal: spec.ordinal,
        operation: spec.operation,
        key: spec.key,
      };

const recordMutationOutcome = Effect.fn("recordMutationOutcome")(function* (
  accounting: RunAccounting,
  spec: {
    readonly kind: ImportItemKind;
    readonly ordinal: number;
    readonly operation: ImportOperation;
    readonly key: string;
    readonly finalDisposition: "in_progress" | "fulfilled";
  },
  replayed: boolean,
  recordId: string,
  created: number,
) {
  if (replayed) accounting.replayedMutations += 1;
  else accounting.committedMutations += 1;
  const common = {
    kind: spec.kind,
    ordinal: spec.ordinal,
    disposition: spec.finalDisposition,
    operation: spec.operation,
    key: spec.key,
    recordId,
  };
  yield* accounting.emit(
    replayed ? { ...common, effect: "replayed" } : { ...common, effect: "committed", created },
  );
});

const runMutation = Effect.fn("runMutation")(function* <A, R>(
  accounting: RunAccounting,
  spec: MutationSpec<A, R>,
) {
  const base = mutationBase(spec);
  yield* accounting.emit({ ...base, disposition: "in_progress", effect: "started" });
  const { value, replayed } = yield* runWithIsolatedOutcome(spec.execute).pipe(
    Effect.tapError((error) =>
      reportFatalFailure(accounting.emit, base, error, !(spec.isReplayProbe?.() ?? false)),
    ),
  );
  yield* recordMutationOutcome(
    accounting,
    spec,
    replayed,
    spec.resultId(value),
    spec.created(value),
  );
  return value;
});

const findContact = Effect.fn("findContact")(function* (
  caller: MemberCaller,
  contact: ImportedContact,
) {
  const ico = contact.ico ?? contact.previousRegistration?.ico;
  if (ico === null || ico === undefined) return null;
  const contacts = yield* Contacts;
  // Text search also matches names. Active IČO is unique within the workspace,
  // so an exact hit settles the lookup even if more text matches follow.
  let page = yield* contacts.search(caller, { text: ico, limit: 10 });
  while (true) {
    const found = EffectArray.findFirst(page.items, (item) => item.ico === ico);
    if (Option.isSome(found)) return found.value;
    if (page.nextCursor === null) return null;
    page = yield* contacts.search(caller, { text: ico, limit: 10, cursor: page.nextCursor });
  }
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
      const warning: ImportWarning = {
        ...row,
        code: "import.invalid",
        message: `${EffectArray.join(EffectArray.map(issue.path, String), ".")} (${issue.params?.["reason"] ?? issue.code})`,
      };
      warnings.push(warning);
      return warning;
    });

const runSkippableMutation = Effect.fn("runSkippableMutation")(function* <A, R>(
  accounting: RunAccounting,
  spec: MutationSpec<A, R>,
  warnings: ImportWarning[],
  warningRow: Omit<ImportWarning, "message" | "code">,
) {
  const base = mutationBase(spec);
  yield* accounting.emit({ ...base, disposition: "in_progress", effect: "started" });
  const outcome = yield* runWithIsolatedOutcome(spec.execute).pipe(
    Effect.map((result) => ({ _tag: "ok" as const, ...result })),
    Effect.catchTag("Invalid", (error) =>
      skipInvalid(
        warnings,
        warningRow,
      )(error).pipe(
        Effect.map((warning) => ({
          _tag: "skipped" as const,
          reason: error.issues[0].code,
          warning,
        })),
      ),
    ),
    Effect.tapError((error) =>
      reportFatalFailure(accounting.emit, base, error, !(spec.isReplayProbe?.() ?? false)),
    ),
  );
  if (outcome._tag === "skipped") {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({
      ...base,
      disposition: "skipped",
      effect: "rejected",
      reason: outcome.reason,
      warning: outcome.warning,
    });
    return null;
  }
  yield* recordMutationOutcome(
    accounting,
    spec,
    outcome.replayed,
    spec.resultId(outcome.value),
    spec.created(outcome.value),
  );
  return outcome.value;
});

const hasLookupIco = (contact: ImportedContact): boolean => {
  const ico = contact.ico ?? contact.previousRegistration?.ico;
  return ico !== null && ico !== undefined;
};

const isDirectContactMatch = (contact: ImportedContact, candidate: ContactView): boolean =>
  contact.ico !== null ||
  (candidate.address.country === contact.address.country &&
    candidate.name === contact.name &&
    candidate.note === contact.previousRegistration?.note &&
    candidate.dic === contact.dic);

const hasProbeTargets = (
  bundle: ImportBundle,
  include: ImportInclude,
  externalId: string,
): boolean =>
  (include.documents &&
    EffectArray.some(bundle.documents, (doc) => doc.contactExternalId === externalId)) ||
  (include.expenses &&
    EffectArray.some(bundle.expenses, (exp) => exp.supplierExternalId === externalId));

const lookupExistingContact = Effect.fn("lookupExistingContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  include: ImportInclude,
  accounting: RunAccounting,
) {
  const { contact, ordinal } = item;
  if (!hasLookupIco(contact)) return null;
  const lookupBase: OperationBase = { kind: "contact", ordinal, operation: "contact.lookup" };
  yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "started" });
  const candidate = yield* findContact(caller, contact).pipe(
    Effect.tapError((error) => reportFatalFailure(accounting.emit, lookupBase, error, false)),
  );
  if (candidate !== null && isDirectContactMatch(contact, candidate)) {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({
      ...lookupBase,
      disposition: "fulfilled",
      effect: "matched",
      recordId: candidate.id,
    });
    return candidate.id;
  }
  yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "noop" });
  if (candidate === null || !hasProbeTargets(bundle, include, contact.externalId)) return null;

  const probeBase: OperationBase = {
    kind: "contact",
    ordinal,
    operation: "contact.probe",
    recordId: candidate.id,
  };
  yield* accounting.emit({ ...probeBase, disposition: "in_progress", effect: "started" });
  const linked = yield* hasLinkedRequest(
    caller,
    bundle,
    include,
    contact.externalId,
    candidate.id,
  ).pipe(Effect.tapError((error) => reportFatalFailure(accounting.emit, probeBase, error, false)));
  if (linked) {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({ ...probeBase, disposition: "fulfilled", effect: "matched" });
    return candidate.id;
  }
  yield* accounting.emit({ ...probeBase, disposition: "in_progress", effect: "noop" });
  return null;
});

const importContact = Effect.fn("importContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  warnings: ImportWarning[],
  include: ImportInclude,
  accounting: RunAccounting,
) {
  const matched = yield* lookupExistingContact(caller, bundle, item, include, accounting);
  if (matched !== null) return matched;

  const { contact, ordinal } = item;
  const contacts = yield* Contacts;
  const key = makeRequestKey(bundle, "contact", contact.externalId);
  const save = (fields: Pick<ImportedContact, "ico" | "note">) =>
    contacts.save(
      caller,
      {
        name: contact.name,
        roles: [...contact.roles],
        ico: fields.ico,
        dic: contact.dic,
        address: contact.address,
        billingEmails: [...contact.billingEmails],
        phone: contact.phone,
        note: fields.note,
        defaults: contact.defaults,
      },
      { requestKey: key },
    );
  let replayFallback = false;
  const write = save(contact).pipe(
    Effect.catchTag("Conflict", (error) =>
      error.reason === "idempotency_mismatch" && contact.previousRegistration !== undefined
        ? Effect.sync(() => {
            replayFallback = true;
          }).pipe(
            Effect.andThen(
              save(contact.previousRegistration).pipe(
                Effect.provideService(ReplayOnly, true),
                Effect.catchTag("Invalid", () => Effect.fail(error)),
              ),
            ),
          )
        : Effect.fail(error),
    ),
  );
  const saved = yield* runSkippableMutation(
    accounting,
    {
      kind: "contact",
      ordinal,
      operation: "contact.save",
      key,
      finalDisposition: "fulfilled",
      resultId: (view) => view.id,
      created: () => 1,
      isReplayProbe: () => replayFallback,
      execute: write,
    },
    warnings,
    {
      entity: "contact",
      externalId: contact.externalId,
      contactName: contact.name,
    },
  );
  return saved === null ? null : saved.id;
});

const recordDocumentPayments = Effect.fn("recordDocumentPayments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  paymentsList: ReadonlyArray<SelectedPayment>,
  documentId: DocumentView["id"],
  accounting: RunAccounting,
) {
  const payments = yield* Payments;
  let count = 0;
  for (const { payment: pay, ordinal } of paymentsList) {
    const base = {
      target: { document: documentId },
      amount: { amount: BigDecimal.fromStringUnsafe(pay.amount), currency: pay.currency },
      paidOn: pay.paidOn,
      note: pay.note ?? `Imported from ${bundle.provider}`,
    };
    const input = pay.method !== undefined ? { ...base, method: pay.method } : base;
    const key = makeRequestKey(bundle, "payment", pay.externalId);
    yield* runMutation(accounting, {
      kind: "payment",
      ordinal,
      operation: "payment.record",
      key,
      finalDisposition: "fulfilled",
      resultId: (res) => res.payment.id,
      created: (res) => 1 + res.issued.length,
      execute: payments.record(caller, input, { requestKey: key }),
    });
    count += 1;
  }
  return count;
});

const buildDocumentInput = (doc: ImportedDocument, contactId: ContactId): DocumentInput | null => {
  const [firstLine, ...restLines] = EffectArray.map(doc.lines, (line) => ({
    description: line.description,
    quantity: BigDecimal.fromStringUnsafe(line.quantity),
    unit: line.unit,
    unitPrice: BigDecimal.fromStringUnsafe(line.unitPrice),
    vat: line.vat,
  }));
  if (firstLine === undefined) return null;

  return {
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
};

const issueDocument = Effect.fn("issueDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  input: DocumentInput,
) {
  const documents = yield* Documents;
  const opts = { requestKey: makeRequestKey(bundle, "document", doc.externalId) };
  // Older imports issued first and numbered separately. Only an exact replay
  // can use the legacy payload, even if the request expires during this call.
  return yield* documents
    .issue(caller, { input, importNumber: doc.number }, opts)
    .pipe(
      Effect.catchTag("Conflict", (error) =>
        error.reason === "idempotency_mismatch"
          ? documents.issue(caller, { input }, opts).pipe(Effect.provideService(ReplayOnly, true))
          : Effect.fail(error),
      ),
    );
});

const fetchAndRenumberDocument = Effect.fn("fetchAndRenumberDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  issuedId: DocumentView["id"],
  accounting: RunAccounting,
) {
  const { doc, ordinal } = item;
  const documents = yield* Documents;
  const getBase: OperationBase = {
    kind: "document",
    ordinal,
    operation: "document.get",
    recordId: issuedId,
  };
  yield* accounting.emit({ ...getBase, disposition: "in_progress", effect: "started" });
  const fetched = yield* documents
    .get(caller, issuedId)
    .pipe(Effect.tapError((error) => reportFatalFailure(accounting.emit, getBase, error, false)));
  yield* accounting.emit({
    kind: "document",
    ordinal,
    disposition: "in_progress",
    operation: "document.get",
    effect: "noop",
    recordId: fetched.id,
  });

  const editKey = makeWriteKey(bundle, "edit", doc.externalId);
  const afterEditDisposition = doc.cancelled ? "in_progress" : "fulfilled";
  if (fetched.number !== Str.trim(doc.number)) {
    return yield* runMutation(accounting, {
      kind: "document",
      ordinal,
      operation: "document.edit",
      key: editKey,
      recordId: fetched.id,
      finalDisposition: afterEditDisposition,
      resultId: (view) => view.id,
      created: () => 0,
      execute: documents.edit(caller, fetched.id, { number: doc.number }, fetched.revision),
    });
  }
  accounting.nonReplayOutcomes += 1;
  yield* accounting.emit({
    kind: "document",
    ordinal,
    disposition: afterEditDisposition,
    operation: "document.edit",
    effect: "noop",
    key: editKey,
    recordId: fetched.id,
  });
  return fetched;
});

const cancelImportedDocument = Effect.fn("cancelImportedDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  current: DocumentView,
  accounting: RunAccounting,
) {
  const { doc, ordinal } = item;
  const documents = yield* Documents;
  const cancelKey = makeRequestKey(bundle, "cancel", doc.externalId);
  if (current.status === "issued") {
    yield* runMutation(accounting, {
      kind: "document",
      ordinal,
      operation: "document.cancel",
      key: cancelKey,
      recordId: current.id,
      finalDisposition: "fulfilled",
      resultId: (res) => res.document.id,
      created: (res) => (res.creditNote !== null ? 1 : 0),
      execute: documents.cancel(
        caller,
        current.id,
        { reason: `Imported as cancelled from ${bundle.provider}`, on: doc.issuedOn },
        { requestKey: cancelKey },
      ),
    });
    return;
  }
  accounting.nonReplayOutcomes += 1;
  yield* accounting.emit({
    kind: "document",
    ordinal,
    disposition: "fulfilled",
    operation: "document.cancel",
    effect: "noop",
    key: cancelKey,
    recordId: current.id,
  });
});

const importDocument = Effect.fn("importDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  contactId: ContactId,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  const { doc, ordinal } = item;
  const input = buildDocumentInput(doc, contactId);
  if (input === null) {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({
      kind: "document",
      ordinal,
      disposition: "skipped",
      reason: "document.lines_required",
    });
    yield* blockPayments(accounting.emit, item.payments, "document.skipped");
    return null;
  }

  const issueKey = makeRequestKey(bundle, "document", doc.externalId);
  const issued = yield* runSkippableMutation(
    accounting,
    {
      kind: "document",
      ordinal,
      operation: "document.issue",
      key: issueKey,
      finalDisposition: "in_progress",
      resultId: (view) => view.id,
      created: () => 1,
      execute: issueDocument(caller, bundle, doc, input),
    },
    warnings,
    {
      entity: "document",
      externalId: doc.externalId,
      documentNumber: doc.number,
      date: doc.issuedOn,
    },
  );
  if (issued === null) {
    yield* blockPayments(accounting.emit, item.payments, "document.skipped");
    return null;
  }

  const current = yield* fetchAndRenumberDocument(caller, bundle, item, issued.id, accounting);
  const paymentsRecorded = yield* recordDocumentPayments(
    caller,
    bundle,
    item.payments,
    current.id,
    accounting,
  );
  if (doc.cancelled) {
    yield* cancelImportedDocument(caller, bundle, item, current, accounting);
  }
  return paymentsRecorded;
});

const recordExpensePayments = Effect.fn("recordExpensePayments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  paymentsList: ReadonlyArray<SelectedPayment>,
  expenseId: ExpenseId,
  accounting: RunAccounting,
) {
  const payments = yield* Payments;
  let count = 0;
  for (const { payment: pay, ordinal } of paymentsList) {
    const key = makeRequestKey(bundle, "expense-payment", pay.externalId);
    yield* runMutation(accounting, {
      kind: "payment",
      ordinal,
      operation: "payment.record",
      key,
      finalDisposition: "fulfilled",
      resultId: (res) => res.payment.id,
      created: (res) => 1 + res.issued.length,
      execute: payments.record(
        caller,
        {
          target: { expense: expenseId },
          amount: { amount: BigDecimal.fromStringUnsafe(pay.amount), currency: pay.currency },
          paidOn: pay.paidOn,
          note: pay.note ?? `Imported from ${bundle.provider}`,
        },
        { requestKey: key },
      ),
    });
    count += 1;
  }
  return count;
});

const importContacts = Effect.fn("importContacts")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  contacts: ReadonlyArray<SelectedContact>,
  warnings: ImportWarning[],
  include: ImportInclude,
  accounting: RunAccounting,
) {
  const ids = new Map<string, ContactId>();
  const rejected = new Set<string>();
  for (const item of contacts) {
    const id = yield* importContact(caller, bundle, item, warnings, include, accounting);
    if (id === null) rejected.add(item.contact.externalId);
    else ids.set(item.contact.externalId, id);
  }
  return { ids, rejected };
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

const recordExpense = Effect.fn("recordExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  matches: ContactMatches,
  onReplayFallback?: () => void,
) {
  const expenses = yield* Expenses;
  const supplier = resolveSupplier(exp, matches);
  const record = (fields: ImportedExpense) =>
    expenses.record(
      caller,
      {
        status: supplier !== undefined ? "complete" : "incomplete",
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
      },
      { requestKey: makeRequestKey(bundle, "expense", exp.externalId) },
    );
  return yield* record(exp).pipe(
    Effect.catchTag("Conflict", (error) =>
      error.reason === "idempotency_mismatch" &&
      exp.previousFields !== undefined &&
      sameVat(exp.vatLines, exp.previousFields.vatLines)
        ? Effect.sync(() => {
            onReplayFallback?.();
          }).pipe(
            Effect.andThen(
              record(previousExpense(exp, exp.previousFields)).pipe(
                Effect.provideService(ReplayOnly, true),
                Effect.catchTag("Invalid", () => Effect.fail(error)),
              ),
            ),
          )
        : Effect.fail(error),
    ),
  );
});

// The old importer could reuse an IČO without saving a request for the alias.
// Only an exact replay of a linked write can establish a different-name association.
const hasLinkedRequest = Effect.fn("hasLinkedRequest")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  include: ImportInclude,
  externalId: string,
  id: ContactId,
) {
  const probeOutcome = yield* makeIsolatedOutcome;
  for (const doc of include.documents ? bundle.documents : []) {
    if (doc.contactExternalId !== externalId) continue;
    const input = buildDocumentInput(doc, id);
    if (input === null) continue;
    const issued = yield* issueDocument(caller, bundle, doc, input).pipe(
      Effect.provideService(ReplayOnly, true),
      Effect.provideService(RequestOutcome, probeOutcome),
      Effect.catchTag("Conflict", () => Effect.succeed(null)),
    );
    if (issued !== null) return true;
  }
  const matches: ContactMatches = { ids: new Map([[externalId, id]]), rejected: new Set() };
  for (const exp of include.expenses ? bundle.expenses : []) {
    if (exp.supplierExternalId !== externalId) continue;
    const recorded = yield* recordExpense(caller, bundle, exp, matches).pipe(
      Effect.provideService(ReplayOnly, true),
      Effect.provideService(RequestOutcome, probeOutcome),
      Effect.catchTag("Conflict", () => Effect.succeed(null)),
    );
    if (recorded !== null) return true;
  }
  return false;
});

const importExpense = Effect.fn("importExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedExpense,
  matches: ContactMatches,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  const { exp, ordinal } = item;
  const supplier = resolveSupplier(exp, matches);
  if (supplier === null) {
    const warning: ImportWarning = {
      entity: "expense",
      externalId: exp.externalId,
      documentNumber: exp.supplierDocumentNumber ?? undefined,
      code: "import.invalid",
      message: "supplier (contact.invalid)",
    };
    warnings.push(warning);
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({
      kind: "expense",
      ordinal,
      disposition: "blocked",
      reason: "contact.rejected",
      warning,
    });
    yield* blockPayments(accounting.emit, item.payments, "expense.blocked");
    return null;
  }

  let replayFallback = false;
  const key = makeRequestKey(bundle, "expense", exp.externalId);
  const recorded = yield* runSkippableMutation(
    accounting,
    {
      kind: "expense",
      ordinal,
      operation: "expense.record",
      key,
      finalDisposition: "fulfilled",
      resultId: (view) => view.id,
      created: () => 1,
      isReplayProbe: () => replayFallback,
      execute: recordExpense(caller, bundle, exp, matches, () => {
        replayFallback = true;
      }),
    },
    warnings,
    {
      entity: "expense",
      externalId: exp.externalId,
      documentNumber: exp.supplierDocumentNumber ?? undefined,
      date: exp.issuedOn,
      total: exp.total,
    },
  );
  if (recorded === null) {
    yield* blockPayments(accounting.emit, item.payments, "expense.skipped");
    return null;
  }

  return yield* recordExpensePayments(caller, bundle, item.payments, recorded.id, accounting);
});

const importDocuments = Effect.fn("importDocuments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  documents: ReadonlyArray<SelectedDocument>,
  matches: ContactMatches,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  let documentsImported = 0;
  let paymentsImported = 0;
  for (const item of documents) {
    const contactId = matches.ids.get(item.doc.contactExternalId);
    if (contactId === undefined) {
      const warning: ImportWarning = {
        entity: "document",
        externalId: item.doc.externalId,
        documentNumber: item.doc.number,
        code: "document.missing_contact",
        message: `Skipped ${item.doc.number}: contact not found.`,
      };
      warnings.push(warning);
      const reason: ImportBlockReason = matches.rejected.has(item.doc.contactExternalId)
        ? "contact.rejected"
        : "document.missing_contact";
      accounting.nonReplayOutcomes += 1;
      yield* accounting.emit({
        kind: "document",
        ordinal: item.ordinal,
        disposition: "blocked",
        reason,
        warning,
      });
      yield* blockPayments(accounting.emit, item.payments, "document.blocked");
      continue;
    }
    const recorded = yield* importDocument(caller, bundle, item, contactId, warnings, accounting);
    if (recorded === null) continue;
    paymentsImported += recorded;
    documentsImported += 1;
  }
  return { documentsImported, paymentsImported };
});

const importExpenses = Effect.fn("importExpenses")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  expenses: ReadonlyArray<SelectedExpense>,
  matches: ContactMatches,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  let expensesImported = 0;
  let paymentsImported = 0;
  for (const item of expenses) {
    const recorded = yield* importExpense(caller, bundle, item, matches, warnings, accounting);
    if (recorded === null) continue;
    paymentsImported += recorded;
    expensesImported += 1;
  }
  return { expensesImported, paymentsImported };
});

const markOuterReplayIfPure = Effect.fn("markOuterReplayIfPure")(function* (
  accounting: RunAccounting,
  warnings: ReadonlyArray<ImportWarning>,
) {
  if (
    accounting.committedMutations > 0 ||
    accounting.replayedMutations === 0 ||
    accounting.nonReplayOutcomes > 0 ||
    warnings.length > 0
  ) {
    return;
  }
  const outer = yield* Effect.serviceOption(RequestOutcome);
  if (Option.isSome(outer)) yield* outer.value.markReplayed;
});

/** Executes a canonical ImportBundle idempotently against Kvitbit Core services. */
export const executeImportBundle = Effect.fn("executeImportBundle")(function* ({
  caller,
  bundle,
  include = DEFAULT_INCLUDE,
  observe,
}: {
  readonly caller: MemberCaller;
  readonly bundle: ImportBundle;
  readonly include?: ImportInclude | undefined;
  readonly observe?: ImportObserver | undefined;
}) {
  const accounting: RunAccounting = {
    emit: observe ?? noopObserver,
    committedMutations: 0,
    replayedMutations: 0,
    nonReplayOutcomes: 0,
  };
  const selection = buildSelection(bundle, include);
  yield* emitPending(accounting.emit, selection);

  const warnings: Array<ImportWarning> = [...bundle.warnings];
  const matches = yield* importContacts(
    caller,
    bundle,
    selection.contacts,
    warnings,
    include,
    accounting,
  );
  const docs = yield* importDocuments(
    caller,
    bundle,
    selection.documents,
    matches,
    warnings,
    accounting,
  );
  const exps = yield* importExpenses(
    caller,
    bundle,
    selection.expenses,
    matches,
    warnings,
    accounting,
  );

  yield* markOuterReplayIfPure(accounting, warnings);

  return {
    provider: bundle.provider,
    contactsImported: matches.ids.size,
    documentsImported: docs.documentsImported,
    paymentsImported: docs.paymentsImported + exps.paymentsImported,
    expensesImported: exps.expensesImported,
    contactIdMap: matches.ids,
    warnings,
  } satisfies ImportExecutionResult;
});
