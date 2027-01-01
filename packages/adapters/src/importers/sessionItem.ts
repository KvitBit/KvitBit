/**
 * Writes one item of an import session with the bundle runner's own steps, so request keys and
 * recovery of older imports stay the same. A refusal is returned for the session to hold; only an
 * unreachable dependency fails (ADR 0019, rule I1).
 */
import type {
  ContactId,
  CoreError,
  DocumentId,
  ExpenseId,
  Invalid,
  MemberCaller,
} from "@kvitbit/domain/contract";
import { Conflict, Documents } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import type { PlanContact, PlanDocument, PlanExpense, PlanItem, PlanPayment } from "./plan";
import {
  documentPreviewInput,
  type ImportObserver,
  importContact,
  importDocument,
  importExpense,
  importWriteKey,
  type RunAccounting,
  recordDocumentPayments,
  recordExpensePayments,
  runMutation,
} from "./runner";
import type { ImportBundle, ImportEvent, ImportInclude, ImportProviderId } from "./types";

/** What happened to an item. `record` on a refusal is a saved record that could not be finished. */
export type ItemWrite =
  | { readonly _tag: "Added"; readonly record: string; readonly alias: string | null }
  | { readonly _tag: "Matched"; readonly record: string; readonly alias: string | null }
  | { readonly _tag: "Invalid"; readonly error: Invalid }
  | {
      readonly _tag: "Refused";
      readonly reason: string;
      readonly record: string | null;
    };

interface Tracker {
  saved: "added" | "matched" | null;
  record: string | null;
}

const CREATES: ReadonlySet<string> = new Set([
  "contact.save",
  "document.import",
  "expense.record",
  "payment.record",
]);

/** Effects that name a record which already existed, including one an edit has just changed. */
const SAVED: ReadonlySet<string> = new Set(["matched", "replayed", "committed"]);

const track = (tracker: Tracker, event: ImportEvent): void => {
  if (event.recordId === undefined) return;
  if (event.effect === "committed" && CREATES.has(event.operation ?? "")) {
    tracker.saved = "added";
    tracker.record = event.recordId;
  } else if (SAVED.has(event.effect ?? "")) {
    tracker.saved ??= "matched";
    tracker.record ??= event.recordId;
  }
};

// A session holds what a one-shot import stops on, so its evidence says blocked, not stopped.
const asHeld = (event: ImportEvent): ImportEvent =>
  event.disposition === "stopped" && event.effect === "rejected"
    ? { ...event, disposition: "blocked" }
    : event;

const runItem = Effect.fn("importSessionItem")(function* <R>(
  observe: ImportObserver,
  alias: () => string | null,
  write: (accounting: RunAccounting) => Effect.Effect<void, CoreError, R>,
) {
  const tracker: Tracker = { saved: null, record: null };
  const accounting: RunAccounting = {
    emit: (event) => {
      track(tracker, event);
      return observe(asHeld(event));
    },
    committedMutations: 0,
    replayedMutations: 0,
    nonReplayOutcomes: 0,
  };
  const refused = (reason: string): ItemWrite => ({
    _tag: "Refused",
    reason,
    record: tracker.record,
  });
  return yield* write(accounting).pipe(
    Effect.map((): ItemWrite => {
      if (accounting.invalid !== undefined) return { _tag: "Invalid", error: accounting.invalid };
      if (tracker.record === null || tracker.saved === null) return refused("not_found");
      return {
        _tag: tracker.saved === "added" ? "Added" : "Matched",
        record: tracker.record,
        alias: alias(),
      };
    }),
    Effect.catchTags({
      Invalid: (error) => Effect.succeed<ItemWrite>({ _tag: "Invalid", error }),
      Conflict: ({ reason }) => Effect.sync(() => refused(`conflict.${reason}`)),
      NotFound: () => Effect.sync(() => refused("not_found")),
      Forbidden: () => Effect.sync(() => refused("forbidden")),
    }),
  );
});

const bundleOf = (provider: ImportProviderId, items: ReadonlyArray<PlanItem>): ImportBundle => {
  const contacts: Array<NonNullable<PlanContact["row"]>> = [];
  const documents: Array<NonNullable<PlanDocument["row"]>> = [];
  const expenses: Array<NonNullable<PlanExpense["row"]>> = [];
  for (const item of items) {
    if (item.kind === "contact" && item.row !== null) contacts.push(item.row);
    if (item.kind === "document" && item.row !== null) documents.push(item.row);
    if (item.kind === "expense" && item.row !== null) expenses.push(item.row);
  }
  return { provider, sourceLabel: provider, contacts, documents, expenses, warnings: [] };
};

/** A supplier or customer the item depends on, once it is settled. */
export interface LinkedContact {
  readonly id: ContactId;
  readonly alias: ContactId | null;
}

type Row<Item extends PlanItem> = NonNullable<Item["row"]>;

interface ItemScope {
  readonly caller: MemberCaller;
  readonly bundle: ImportBundle;
  readonly include: ImportInclude;
  readonly observe: ImportObserver;
}

const NO_ALIAS = () => null;

const writeContact = (scope: ItemScope, row: Row<PlanContact>, ordinal: number) => {
  let alias: string | null = null;
  const caches = { documents: new WeakMap(), expenses: new WeakMap(), legacyContacts: new Map() };
  return runItem(
    scope.observe,
    () => alias,
    (accounting) =>
      importContact(
        scope.caller,
        scope.bundle,
        { contact: row, ordinal },
        [],
        scope.include,
        caches,
        accounting,
      ).pipe(
        Effect.tap((resolved) =>
          Effect.sync(() => {
            alias = resolved?.legacyId ?? null;
          }),
        ),
        Effect.asVoid,
      ),
  );
};

const writeDocument = (
  { caller, bundle, observe }: ItemScope,
  row: Row<PlanDocument>,
  customer: LinkedContact,
  ordinal: number,
) => {
  const alias = customer.alias ?? undefined;
  const item = { doc: row, ordinal, payments: [] };
  return runItem(observe, NO_ALIAS, (accounting) =>
    importDocument(caller, bundle, item, customer.id, [], accounting, undefined, alias).pipe(
      Effect.asVoid,
    ),
  );
};

const writeExpense = Effect.fn("importSessionExpense")(
  (
    { caller, bundle, observe }: ItemScope,
    row: Row<PlanExpense>,
    supplier: LinkedContact | null,
    ordinal: number,
  ) => {
    const id = row.supplierExternalId;
    const ids = new Map(supplier === null || id === undefined ? [] : [[id, supplier.id] as const]);
    const suppliers = { ids, rejected: new Set<string>() };
    const alias = supplier?.alias ?? undefined;
    const item = { exp: row, ordinal, payments: [] };
    return runItem(observe, NO_ALIAS, (accounting) =>
      importExpense(caller, bundle, item, suppliers, [], accounting, undefined, alias).pipe(
        Effect.asVoid,
      ),
    );
  },
);

type PaymentParent = { readonly document: DocumentId } | { readonly expense: ExpenseId };

const writePayment = (
  { caller, bundle, observe }: ItemScope,
  row: Row<PlanPayment>,
  target: PaymentParent,
  ordinal: number,
) => {
  const rows = [{ payment: row, ordinal }];
  return runItem(observe, NO_ALIAS, (accounting) =>
    ("document" in target
      ? recordDocumentPayments(caller, bundle, rows, target.document, accounting)
      : recordExpensePayments(caller, bundle, rows, target.expense, accounting)
    ).pipe(Effect.asVoid),
  );
};

interface Renumbering {
  readonly externalId: string;
  readonly document: DocumentId;
  readonly number: string;
}

const renumberDocument = Effect.fn("importSessionRenumber")(function* (
  { caller, bundle }: ItemScope,
  target: Renumbering,
  ordinal: number,
  accounting: RunAccounting,
) {
  const documents = yield* Documents;
  const current = yield* documents.get(caller, target.document);
  if (current.status === "cancelled") return yield* Conflict.make({ reason: "illegal_transition" });
  yield* runMutation(accounting, {
    kind: "document",
    ordinal,
    operation: "document.edit",
    key: importWriteKey({
      provider: bundle.provider,
      entity: "edit",
      externalId: target.externalId,
    }),
    recordId: current.id,
    finalDisposition: "fulfilled",
    resultId: (view) => view.id,
    created: () => 0,
    execute: documents.edit(caller, current.id, { number: target.number }, current.revision),
  });
});

/** Binds the per-item writes to one run. `items` lets a contact probe its own linked rows. */
export const makeSessionItems = ({
  caller,
  provider,
  include,
  items,
  observe,
}: {
  readonly caller: MemberCaller;
  readonly provider: ImportProviderId;
  readonly include: ImportInclude;
  readonly items: ReadonlyArray<PlanItem>;
  readonly observe: ImportObserver;
}) => {
  const scope: ItemScope = { caller, bundle: bundleOf(provider, items), include, observe };
  return {
    contact: (row: Row<PlanContact>, ordinal: number) => writeContact(scope, row, ordinal),
    document: (row: Row<PlanDocument>, customer: LinkedContact, ordinal: number) =>
      writeDocument(scope, row, customer, ordinal),
    expense: (row: Row<PlanExpense>, supplier: LinkedContact | null, ordinal: number) =>
      writeExpense(scope, row, supplier, ordinal),
    payment: (row: Row<PlanPayment>, target: PaymentParent, ordinal: number) =>
      writePayment(scope, row, target, ordinal),
    /** Changes the number of a document an earlier importer saved (rule I3). */
    renumber: (target: Renumbering, ordinal: number) =>
      runItem(observe, NO_ALIAS, (accounting) =>
        renumberDocument(scope, target, ordinal, accounting),
      ),
    /** The input the core computes an imported document's totals from, as issuing does. */
    previewInput: (row: Row<PlanDocument>, customer: ContactId) =>
      documentPreviewInput({ bundle: scope.bundle, doc: row, contactId: customer }),
  };
};
