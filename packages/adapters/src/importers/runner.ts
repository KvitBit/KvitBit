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
  ExpenseView,
  HistoricalDocumentInput,
  Invalid,
  MemberCaller,
  Unavailable,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  Contacts,
  Documents,
  Expenses,
  Payments,
  RequestKey,
} from "@kvitbit/domain/contract";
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

export type ImportObserver = (event: ImportEvent) => Effect.Effect<void, Unavailable>;
type FinalDisposition = "in_progress" | "fulfilled";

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

export interface RunAccounting {
  readonly emit: ImportObserver;
  committedMutations: number;
  replayedMutations: number;
  nonReplayOutcomes: number;
  /** The rejection behind the last skipped row; the session worker maps it to a field. */
  invalid?: Invalid | undefined;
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
  readonly finalDisposition: FinalDisposition | ((value: A) => FinalDisposition);
  readonly resultId: (value: A) => string;
  readonly created: (value: A) => number;
  readonly isReplayProbe?: () => boolean;
  readonly execute: Effect.Effect<A, CoreError, R>;
}

interface IssuedDocument {
  readonly document: DocumentView;
  readonly legacy: boolean;
}

export interface ReplayedRows {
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

interface ResolvedContact {
  readonly id: ContactId;
  readonly legacyId?: ContactId | undefined;
}

const resolvedContact = (id: ContactId, legacyId?: ContactId): ResolvedContact => ({
  id,
  legacyId,
});

export interface ContactMatches {
  readonly ids: ReadonlyMap<string, ContactId>;
  readonly rejected: ReadonlySet<string>;
}

interface ImportedContacts extends ContactMatches {
  readonly replayed: ReplayedRows;
}

interface DocumentRequestOptions {
  readonly requestKey: RequestKey;
  readonly onClaim: ReturnType<typeof observeClaim> | undefined;
}

/** The request key of one source row's write. Its form is shared with every earlier importer. */
export const importWriteKey = ({
  provider,
  entity,
  externalId,
}: {
  readonly provider: ImportBundle["provider"];
  readonly entity:
    | "contact"
    | "document"
    | "expense"
    | "payment"
    | "expense-payment"
    | "cancel"
    | "edit";
  readonly externalId: string;
}): string => `import:${provider}:${entity}:${externalId}`;

type WriteEntity = Parameters<typeof importWriteKey>[0]["entity"];

const makeWriteKey = (bundle: ImportBundle, entity: WriteEntity, externalId: string): string =>
  importWriteKey({ provider: bundle.provider, entity, externalId });

const makeRequestKey = (
  bundle: ImportBundle,
  entity: WriteEntity,
  externalId: string,
): RequestKey => RequestKey.make(makeWriteKey(bundle, entity, externalId));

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

const resolveDisposition = <A>(
  disposition: MutationSpec<A, unknown>["finalDisposition"],
  value: A,
): FinalDisposition => (Predicate.isFunction(disposition) ? disposition(value) : disposition);

const recordMutationOutcome = Effect.fn("recordMutationOutcome")(function* (
  accounting: RunAccounting,
  spec: {
    readonly kind: ImportItemKind;
    readonly ordinal: number;
    readonly operation: ImportOperation;
    readonly key: string;
    readonly finalDisposition: FinalDisposition;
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

export const runMutation = Effect.fn("runMutation")(function* <A, R>(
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
    { ...spec, finalDisposition: resolveDisposition(spec.finalDisposition, value) },
    replayed,
    spec.resultId(value),
    spec.created(value),
  );
  return value;
});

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
          error,
        })),
      ),
    ),
    Effect.tapError((error) =>
      reportFatalFailure(accounting.emit, base, error, !(spec.isReplayProbe?.() ?? false)),
    ),
  );
  if (outcome._tag === "skipped") {
    accounting.nonReplayOutcomes += 1;
    accounting.invalid = outcome.error;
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
    { ...spec, finalDisposition: resolveDisposition(spec.finalDisposition, outcome.value) },
    outcome.replayed,
    spec.resultId(outcome.value),
    spec.created(outcome.value),
  );
  return outcome.value;
});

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

const tryReplayAliasContact = Effect.fn("tryReplayAliasContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  candidateId: ContactId,
  lookupBase: OperationBase,
  accounting: RunAccounting,
) {
  const { contact, ordinal } = item;
  const saveKey = makeRequestKey(bundle, "contact", contact.externalId);
  const saveBase: OperationBase = {
    kind: "contact",
    ordinal,
    operation: "contact.save",
    key: saveKey,
  };
  const probeOutcome = yield* makeIsolatedOutcome;
  const saved = yield* replaySavedContact(caller, bundle, contact).pipe(
    Effect.provideService(RequestOutcome, probeOutcome),
    Effect.tapError((error) =>
      Effect.ignore(
        accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "noop" }),
      ).pipe(Effect.andThen(reportFatalFailure(accounting.emit, saveBase, error, false))),
    ),
  );
  if (saved === null) return null;
  yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "noop" });
  yield* recordMutationOutcome(
    accounting,
    {
      kind: "contact",
      ordinal,
      operation: "contact.save",
      key: saveKey,
      finalDisposition: "fulfilled",
    },
    true,
    saved.id,
    1,
  );
  return resolvedContact(saved.id, candidateId !== saved.id ? candidateId : undefined);
});

const probeLinkedContact = Effect.fn("probeLinkedContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  include: ImportInclude,
  candidateId: ContactId,
  replayed: ReplayedRows,
  accounting: RunAccounting,
) {
  const { contact, ordinal } = item;
  const probeBase: OperationBase = {
    kind: "contact",
    ordinal,
    operation: "contact.probe",
    recordId: candidateId,
  };
  yield* accounting.emit({ ...probeBase, disposition: "in_progress", effect: "started" });
  const linked = yield* hasLinkedRequest(
    caller,
    bundle,
    include,
    contact.externalId,
    candidateId,
    replayed,
  ).pipe(Effect.tapError((error) => reportFatalFailure(accounting.emit, probeBase, error, false)));
  if (linked) {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({ ...probeBase, disposition: "fulfilled", effect: "matched" });
    return resolvedContact(candidateId);
  }
  yield* accounting.emit({ ...probeBase, disposition: "in_progress", effect: "noop" });
  return null;
});

const lookupExistingContact = Effect.fn("lookupExistingContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  include: ImportInclude,
  replayed: ReplayedRows,
  accounting: RunAccounting,
) {
  const { contact, ordinal } = item;
  if (!hasLookupIco(contact)) return null;
  const lookupBase: OperationBase = { kind: "contact", ordinal, operation: "contact.lookup" };
  yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "started" });
  const candidate = yield* findContact(caller, contact).pipe(
    Effect.tapError((error) => reportFatalFailure(accounting.emit, lookupBase, error, false)),
  );
  if (candidate === null) {
    yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "noop" });
    return null;
  }
  if (contact.ico === null) {
    // Prefer an exact saved alias replay before falling back to legacy IČO heuristics.
    const alias = yield* tryReplayAliasContact(
      caller,
      bundle,
      item,
      candidate.id,
      lookupBase,
      accounting,
    );
    if (alias !== null) return alias;
  }
  if (isDirectContactMatch(contact, candidate)) {
    accounting.nonReplayOutcomes += 1;
    yield* accounting.emit({
      ...lookupBase,
      disposition: "fulfilled",
      effect: "matched",
      recordId: candidate.id,
    });
    return resolvedContact(candidate.id);
  }
  yield* accounting.emit({ ...lookupBase, disposition: "in_progress", effect: "noop" });
  if (!hasProbeTargets(bundle, include, contact.externalId)) return null;
  return yield* probeLinkedContact(
    caller,
    bundle,
    item,
    include,
    candidate.id,
    replayed,
    accounting,
  );
});

export const importContact = Effect.fn("importContact")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedContact,
  warnings: ImportWarning[],
  include: ImportInclude,
  replayed: ReplayedRows,
  accounting: RunAccounting,
) {
  const matched = yield* lookupExistingContact(caller, bundle, item, include, replayed, accounting);
  if (matched !== null) return matched;

  const { contact, ordinal } = item;
  const contacts = yield* Contacts;
  const key = makeRequestKey(bundle, "contact", contact.externalId);
  const save = (fields: Pick<ImportedContact, "ico" | "note">) =>
    contacts.save(caller, contactInput(contact, fields), { requestKey: key });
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
  return saved === null ? null : resolvedContact(saved.id);
});

export const recordDocumentPayments = Effect.fn("recordDocumentPayments")(function* (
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

/** The input the core computes a historical document from, as `Documents.preview` takes it. */
export const documentPreviewInput = ({
  bundle,
  doc,
  contactId,
}: {
  readonly bundle: ImportBundle;
  readonly doc: ImportedDocument;
  readonly contactId: ContactId;
}): DocumentInput | null => documentInputs(bundle, doc, contactId)?.legacy ?? null;

type DocumentReplayMode = "historical" | "issue" | "issueImportNumber";

const replayDocumentAttempt = Effect.fnUntraced(function* (
  documents: Documents["Service"],
  caller: MemberCaller,
  bundle: ImportBundle,
  doc: ImportedDocument,
  contactId: ContactId,
  options: DocumentRequestOptions,
  mode: DocumentReplayMode,
) {
  const inputs = documentInputs(bundle, doc, contactId);
  if (inputs === null) return null;
  if (mode === "historical") {
    const document = yield* documents
      .importHistorical(caller, inputs.historical, options)
      .pipe(Effect.provideService(ReplayOnly, true));
    return { document, legacy: false } satisfies IssuedDocument;
  }
  const from =
    mode === "issueImportNumber"
      ? { input: inputs.legacy, importNumber: doc.number }
      : { input: inputs.legacy };
  const document = yield* documents
    .issue(caller, from, options)
    .pipe(Effect.provideService(ReplayOnly, true));
  return { document, legacy: true } satisfies IssuedDocument;
});

// Probe historical ReplayOnly against the legacy IČO contact before Documents.issue so
// workspace:write callers without document.issue still recover historical replays, and
// probe plain Documents.issue before importNumber so scoped callers without overrideNumber
// recover pre-#877 imports while #877 imports also replay cleanly.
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
  const attempts: ReadonlyArray<readonly [ContactId, DocumentReplayMode]> =
    legacyContactId !== undefined
      ? [
          [legacyContactId, "historical"],
          [contactId, "issue"],
          [contactId, "issueImportNumber"],
          [legacyContactId, "issue"],
          [legacyContactId, "issueImportNumber"],
        ]
      : [
          [contactId, "issue"],
          [contactId, "issueImportNumber"],
        ];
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
    if (mode === "issueImportNumber" && res.failure._tag === "Forbidden") continue;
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
  onReplayFallback?: () => void,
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
        ? Effect.sync(() => {
            onReplayFallback?.();
          }).pipe(
            Effect.andThen(
              replayDocumentFallback(
                documents,
                caller,
                bundle,
                doc,
                contactId,
                options,
                error,
                legacyContactId,
              ),
            ),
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
  if (current.number === Str.trim(doc.number)) return true;
  return current.number === replayed.number && current.status !== "cancelled";
};

const fetchAndRenumberLegacyDocument = Effect.fn("fetchAndRenumberLegacyDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  replayed: DocumentView,
  accounting: RunAccounting,
) {
  const { doc, ordinal } = item;
  const documents = yield* Documents;
  const getBase: OperationBase = {
    kind: "document",
    ordinal,
    operation: "document.get",
    recordId: replayed.id,
  };
  yield* accounting.emit({ ...getBase, disposition: "in_progress", effect: "started" });
  const fetched = yield* documents
    .get(caller, replayed.id)
    .pipe(Effect.tapError((error) => reportFatalFailure(accounting.emit, getBase, error, false)));
  if (!legacyStateMatches(doc, replayed, fetched)) {
    const mismatch = Conflict.make({ reason: "idempotency_mismatch" });
    yield* reportFatalFailure(accounting.emit, getBase, mismatch, false);
    return yield* mismatch;
  }
  yield* accounting.emit({
    kind: "document",
    ordinal,
    disposition: "in_progress",
    operation: "document.get",
    effect: "noop",
    recordId: fetched.id,
  });

  const editKey = makeWriteKey(bundle, "edit", doc.externalId);
  const afterEditDisposition: FinalDisposition = doc.cancelled ? "in_progress" : "fulfilled";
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

const reconcileLegacyDocument = Effect.fn("reconcileLegacyDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  replayed: DocumentView,
  accounting: RunAccounting,
) {
  const current = yield* fetchAndRenumberLegacyDocument(caller, bundle, item, replayed, accounting);
  let paymentsRecorded = 0;
  if (current.status === "issued") {
    paymentsRecorded = yield* recordDocumentPayments(
      caller,
      bundle,
      item.payments,
      current.id,
      accounting,
    );
  } else if (item.payments.length > 0) {
    yield* blockPayments(accounting.emit, item.payments, "document.blocked");
  }
  if (item.doc.cancelled) {
    yield* cancelImportedDocument(caller, bundle, item, current, accounting);
  }
  return paymentsRecorded;
});

const recordCachedDocument = Effect.fn("recordCachedDocument")(function* (
  accounting: RunAccounting,
  ordinal: number,
  issueKey: string,
  replayed: IssuedDocument,
) {
  yield* recordMutationOutcome(
    accounting,
    {
      kind: "document",
      ordinal,
      operation: "document.import",
      key: issueKey,
      finalDisposition: replayed.legacy ? "in_progress" : "fulfilled",
    },
    true,
    replayed.document.id,
    1,
  );
  return replayed;
});

const runDocumentImportMutation = Effect.fn("runDocumentImportMutation")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  contactId: ContactId,
  issueKey: RequestKey,
  warnings: ImportWarning[],
  accounting: RunAccounting,
  legacyContactId?: ContactId,
) {
  const { doc, ordinal } = item;
  let replayFallback = false;
  return yield* runSkippableMutation(
    accounting,
    {
      kind: "document",
      ordinal,
      operation: "document.import",
      key: issueKey,
      finalDisposition: (res) => (res.legacy ? "in_progress" : "fulfilled"),
      resultId: (res) => res.document.id,
      created: () => 1,
      isReplayProbe: () => replayFallback,
      execute: issueDocument(caller, bundle, doc, contactId, undefined, legacyContactId, () => {
        replayFallback = true;
      }).pipe(
        Effect.filterOrElse(
          (res): res is IssuedDocument => res !== null,
          () => Effect.die(new Error("documentInputs already validated lines")),
        ),
      ),
    },
    warnings,
    {
      entity: "document",
      externalId: doc.externalId,
      documentNumber: doc.number,
      date: doc.issuedOn,
    },
  );
});

const finishImportedDocument = Effect.fn("finishImportedDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  imported: IssuedDocument,
  accounting: RunAccounting,
) {
  if (imported.legacy) {
    return yield* reconcileLegacyDocument(caller, bundle, item, imported.document, accounting);
  }
  if (imported.document.status !== "issued") {
    if (item.payments.length > 0) {
      yield* blockPayments(accounting.emit, item.payments, "document.blocked");
    }
    return 0;
  }
  return yield* recordDocumentPayments(
    caller,
    bundle,
    item.payments,
    imported.document.id,
    accounting,
  );
});

export const importDocument = Effect.fn("importDocument")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedDocument,
  contactId: ContactId,
  warnings: ImportWarning[],
  accounting: RunAccounting,
  replayed?: IssuedDocument,
  legacyContactId?: ContactId,
) {
  const { doc, ordinal } = item;
  if (documentInputs(bundle, doc, contactId) === null) {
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
  if (replayed !== undefined) {
    const cached = yield* recordCachedDocument(accounting, ordinal, issueKey, replayed);
    return yield* finishImportedDocument(caller, bundle, item, cached, accounting);
  }
  const imported = yield* runDocumentImportMutation(
    caller,
    bundle,
    item,
    contactId,
    issueKey,
    warnings,
    accounting,
    legacyContactId,
  );
  if (imported === null) {
    yield* blockPayments(accounting.emit, item.payments, "document.skipped");
    return null;
  }
  return yield* finishImportedDocument(caller, bundle, item, imported, accounting);
});

export const recordExpensePayments = Effect.fn("recordExpensePayments")(function* (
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
  const replayed: ReplayedRows = {
    documents: new WeakMap(),
    expenses: new WeakMap(),
    legacyContacts: new Map(),
  };
  for (const item of contacts) {
    const resolved = yield* importContact(
      caller,
      bundle,
      item,
      warnings,
      include,
      replayed,
      accounting,
    );
    if (resolved === null) {
      rejected.add(item.contact.externalId);
      continue;
    }
    ids.set(item.contact.externalId, resolved.id);
    if (resolved.legacyId !== undefined) {
      replayed.legacyContacts.set(item.contact.externalId, {
        aliasId: resolved.id,
        legacyId: resolved.legacyId,
      });
    } else {
      replayed.legacyContacts.delete(item.contact.externalId);
    }
  }
  return { ids, rejected, replayed } satisfies ImportedContacts;
});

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

const replayPreviousExpense = Effect.fnUntraced(function* (
  expenses: Expenses["Service"],
  caller: MemberCaller,
  exp: ImportedExpense,
  matches: ContactMatches,
  options: {
    readonly requestKey: RequestKey;
    readonly onClaim: ReturnType<typeof observeClaim> | undefined;
  },
  error: Conflict,
  onReplayFallback?: () => void,
) {
  if (!canReplayLegacyExpense(exp, error) || exp.previousFields === undefined) {
    return yield* error;
  }
  onReplayFallback?.();
  const legacy = previousExpense(exp, exp.previousFields);
  return yield* expenses.record(caller, expenseInput(exp, legacy, matches), options).pipe(
    Effect.provideService(ReplayOnly, true),
    Effect.catchTag("Invalid", () => Effect.fail(error)),
  );
});

const recordExpense = Effect.fn("recordExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  exp: ImportedExpense,
  matches: ContactMatches,
  onExisting?: () => void,
  onReplayFallback?: () => void,
) {
  const expenses = yield* Expenses;
  const options = {
    requestKey: makeRequestKey(bundle, "expense", exp.externalId),
    onClaim: onExisting !== undefined ? observeClaim(onExisting) : undefined,
  };
  return yield* expenses
    .record(caller, expenseInput(exp, exp, matches), options)
    .pipe(
      Effect.catchTag("Conflict", (error) =>
        replayPreviousExpense(expenses, caller, exp, matches, options, error, onReplayFallback),
      ),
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
  const probeOutcome = yield* makeIsolatedOutcome;
  for (const doc of include.documents ? bundle.documents : []) {
    if (doc.contactExternalId !== externalId) continue;
    let sawExisting = false;
    const issued = yield* issueDocument(caller, bundle, doc, id, () => {
      sawExisting = true;
    }).pipe(
      Effect.provideService(ReplayOnly, true),
      Effect.provideService(RequestOutcome, probeOutcome),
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
      Effect.provideService(RequestOutcome, probeOutcome),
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
  onReplayFallback?: () => void,
) =>
  recordExpense(caller, bundle, exp, matches, undefined, onReplayFallback).pipe(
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
      return Effect.sync(() => {
        onReplayFallback?.();
      }).pipe(
        Effect.andThen(
          recordExpense(caller, bundle, exp, legacyMatches, undefined, onReplayFallback).pipe(
            Effect.provideService(ReplayOnly, true),
            Effect.catchTag("Invalid", () => Effect.fail(error)),
          ),
        ),
      );
    }),
  );

const recordCachedExpense = Effect.fn("recordCachedExpense")(function* (
  accounting: RunAccounting,
  ordinal: number,
  key: string,
  expense: ExpenseView,
) {
  yield* recordMutationOutcome(
    accounting,
    {
      kind: "expense",
      ordinal,
      operation: "expense.record",
      key,
      finalDisposition: "fulfilled",
    },
    true,
    expense.id,
    1,
  );
  return expense;
});

const matchedCachedExpense = (
  supplier: ReturnType<typeof resolveSupplier>,
  replayed?: { readonly supplierContactId: ContactId; readonly expense: ExpenseView },
): ExpenseView | undefined => {
  if (replayed === undefined || supplier === undefined || supplier === null) return undefined;
  return "contact" in supplier && supplier.contact === replayed.supplierContactId
    ? replayed.expense
    : undefined;
};

const runExpenseRecordMutation = Effect.fn("runExpenseRecordMutation")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedExpense,
  matches: ContactMatches,
  key: RequestKey,
  warnings: ImportWarning[],
  accounting: RunAccounting,
  legacyContactId?: ContactId,
) {
  const { exp, ordinal } = item;
  let replayFallback = false;
  return yield* runSkippableMutation(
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
      execute: recordExpenseWithLegacyFallback(
        caller,
        bundle,
        exp,
        matches,
        legacyContactId,
        () => {
          replayFallback = true;
        },
      ),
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
});

const rejectBlockedExpense = Effect.fn("rejectBlockedExpense")(function* (
  item: SelectedExpense,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  const { exp, ordinal } = item;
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
});

export const importExpense = Effect.fn("importExpense")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  item: SelectedExpense,
  matches: ContactMatches,
  warnings: ImportWarning[],
  accounting: RunAccounting,
  replayed?: { readonly supplierContactId: ContactId; readonly expense: ExpenseView },
  legacyContactId?: ContactId,
) {
  const { exp, ordinal } = item;
  const supplier = resolveSupplier(exp, matches);
  if (supplier === null) {
    yield* rejectBlockedExpense(item, warnings, accounting);
    return null;
  }

  const key = makeRequestKey(bundle, "expense", exp.externalId);
  const reused = matchedCachedExpense(supplier, replayed);
  if (reused !== undefined) {
    const cached = yield* recordCachedExpense(accounting, ordinal, key, reused);
    return yield* recordExpensePayments(caller, bundle, item.payments, cached.id, accounting);
  }
  const recorded = yield* runExpenseRecordMutation(
    caller,
    bundle,
    item,
    matches,
    key,
    warnings,
    accounting,
    legacyContactId,
  );
  if (recorded === null) {
    yield* blockPayments(accounting.emit, item.payments, "expense.skipped");
    return null;
  }
  return yield* recordExpensePayments(caller, bundle, item.payments, recorded.id, accounting);
});

const legacyContactFor = (
  matches: ImportedContacts,
  externalId: string | undefined,
): ContactId | undefined => {
  if (externalId === undefined) return undefined;
  const entry = matches.replayed.legacyContacts.get(externalId);
  if (entry === undefined) return undefined;
  return matches.ids.get(externalId) === entry.aliasId ? entry.legacyId : undefined;
};

const importDocuments = Effect.fn("importDocuments")(function* (
  caller: MemberCaller,
  bundle: ImportBundle,
  documents: ReadonlyArray<SelectedDocument>,
  matches: ImportedContacts,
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
    const cachedDoc = matches.replayed.documents.get(item.doc);
    const replayedDoc =
      cachedDoc !== undefined && cachedDoc.contactId === contactId ? cachedDoc.issued : undefined;
    const recorded = yield* importDocument(
      caller,
      bundle,
      item,
      contactId,
      warnings,
      accounting,
      replayedDoc,
      legacyContactFor(matches, item.doc.contactExternalId),
    );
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
  matches: ImportedContacts,
  warnings: ImportWarning[],
  accounting: RunAccounting,
) {
  let expensesImported = 0;
  let paymentsImported = 0;
  for (const item of expenses) {
    const recorded = yield* importExpense(
      caller,
      bundle,
      item,
      matches,
      warnings,
      accounting,
      matches.replayed.expenses.get(item.exp),
      legacyContactFor(matches, item.exp.supplierExternalId),
    );
    if (recorded === null) continue;
    paymentsImported += recorded;
    expensesImported += 1;
  }
  return { expensesImported, paymentsImported };
});

// Informational normalization notes do not indicate dropped rows; any other warning
// (parser rejection, invalid row, missing contact) prevents whole-request replay proof.
const INFORMATIONAL_WARNING_CODES: ReadonlySet<string> = new Set([
  "currency.defaulted",
  "currency.unrecognized",
  "country.defaulted",
  "country.unrecognized",
  "vat.rate_missing",
  "vat.historical_rate",
  "vat.rate_unrecognized",
]);

const markOuterReplayIfPure = Effect.fn("markOuterReplayIfPure")(function* (
  accounting: RunAccounting,
  warnings: ReadonlyArray<ImportWarning>,
) {
  if (
    accounting.committedMutations > 0 ||
    accounting.replayedMutations === 0 ||
    accounting.nonReplayOutcomes > 0 ||
    EffectArray.some(warnings, (warning) => !INFORMATIONAL_WARNING_CODES.has(warning.code))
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
