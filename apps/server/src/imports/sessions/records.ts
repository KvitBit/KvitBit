/** Reads of existing records that decide whether an item can be saved or needs the person. */
import {
  importWriteKey,
  makeSessionItems,
  type PlanDocument,
  type PlanItem,
  type PlanPayment,
} from "@kvitbit/adapters/importers";
import {
  ContactId,
  Contacts,
  type DocumentId,
  type DocumentKind,
  Documents,
  type DocumentView,
  ExpenseId,
  Expenses,
  type MemberCaller,
  type Money,
  Payments,
  type PaymentView,
} from "@kvitbit/domain/contract";
import { isSimilarDocument, type PaymentMatch, splitPayments } from "@kvitbit/domain/engines";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { decodeStored, StoredUuid } from "../../persistence/codec";
import type { DbRow } from "../../persistence/table";
import { digest } from "../commit";
import { documentId, type ItemRow, type SessionRow } from "./model";
import { orUnavailable, type SessionStore } from "./store";

const decodeUuid = decodeStored(StoredUuid);
export const contactId = (id: string) => ContactId.make(decodeUuid(id), { disableChecks: true });
export const expenseId = (id: string) => ExpenseId.make(decodeUuid(id), { disableChecks: true });

export type PlanRow<Item extends PlanItem> = NonNullable<Item["row"]>;

/** What a committed import write left behind. `record` is null for one before import sessions. */
interface Proof {
  readonly attempt: string;
  readonly record: string | null;
}

/** The entity part of an item's request key. */
const entityOf = ({
  item,
  parent,
}: {
  readonly item: Pick<PlanItem, "kind">;
  readonly parent: Pick<ItemRow, "kind"> | null;
}) => (item.kind === "payment" && parent?.kind === "expense" ? "expense-payment" : item.kind);

/** Payments of a target that this session has not already accounted for (rule I4). */
export interface PaymentTarget {
  readonly outstanding: Money;
  readonly existing: ReadonlyArray<PaymentView>;
}

export interface PlannedPayment {
  readonly key: string;
  readonly row: PlanRow<PlanPayment>;
}

export const paymentAmount = (row: PlanRow<PlanPayment>): Money => ({
  amount: BigDecimal.fromStringUnsafe(row.amount),
  currency: row.currency,
});

export const split = ({
  payments,
  target,
}: {
  readonly payments: ReadonlyArray<PlannedPayment>;
  readonly target: PaymentTarget;
}): {
  readonly matches: ReadonlyArray<PaymentMatch<string>>;
  readonly outstandingAfter: Money;
} =>
  splitPayments<string>({
    imported: Arr.map(payments, ({ key, row }) => ({
      key,
      amount: paymentAmount(row),
      paidOn: row.paidOn,
    })),
    existing: target.existing,
    outstanding: target.outstanding,
  });

/** Record ids this session created or tied to an item, so no other item can claim them. */
const claimedIds = (items: ReadonlyMap<string, ItemRow>, kind: ItemRow["kind"]) =>
  new Set(
    Arr.flatMap(Arr.fromIterable(items.values()), (item) =>
      item.kind === kind && item.recordId !== null && item.outcome !== "held"
        ? [item.recordId]
        : [],
    ),
  );

const isForeign = (view: Pick<DocumentView, "status" | "kind">, kind: DocumentKind): boolean =>
  view.status !== "draft" && view.kind === kind;

interface ReadContext {
  readonly sql: SessionStore["sql"];
  readonly caller: MemberCaller;
  readonly session: SessionRow;
  readonly reads: ReturnType<typeof makeSessionItems>;
}

type SavedKind = "contact" | "document" | "expense";

const proof = Effect.fn("ImportSessions.proof")(function* (
  { sql, session }: ReadContext,
  key: string,
) {
  const [row] = yield* sql<DbRow>`select attempt,record_id from import_effects
 where workspace_id=${session.workspaceId} and identity=${digest(key)}`.pipe(orUnavailable);
  if (row === undefined) return null;
  const recordId = row["record_id"];
  return {
    attempt: decodeUuid(row["attempt"]),
    record: recordId === null ? null : decodeUuid(recordId),
  } satisfies Proof;
});

/** The document a number belongs to, including one that has been renumbered since. */
const numberHolder = Effect.fn("ImportSessions.numberHolder")(function* (
  { sql, session }: ReadContext,
  kind: DocumentKind,
  number: string,
) {
  const [row] = yield* sql<DbRow>`select document_id from number_reservations
 where workspace_id=${session.workspaceId} and kind=${kind} and number=${Str.trim(number)}
 and document_id is not null`.pipe(orUnavailable);
  return row === undefined ? null : documentId(decodeUuid(row["document_id"]));
});

/** The document as the core would compute it (rule I2); nothing is saved. */
const preview = Effect.fn("ImportSessions.preview")(function* (
  { reads, caller }: ReadContext,
  row: PlanRow<PlanDocument>,
  customer: ContactId,
) {
  const input = reads.previewInput(row, customer);
  if (input === null) return yield* Effect.die("import_document_without_lines");
  return yield* (yield* Documents).preview(caller, input);
});

/** An existing document with the same customer, currency, total and issue date. */
const similar = Effect.fn("ImportSessions.similar")(function* (
  { caller }: ReadContext,
  imported: DocumentView,
  items: ReadonlyMap<string, ItemRow>,
) {
  const added = new Set(
    Arr.flatMap(Arr.fromIterable(items.values()), (item) =>
      item.outcome === "added" && item.recordId !== null ? [item.recordId] : [],
    ),
  );
  const { contactId: customer } = imported.contact;
  const { issuedOn } = imported.dates;
  const documents = yield* Documents;
  let cursor: string | undefined;
  do {
    const page = yield* documents.list(caller, {
      kind: imported.kind,
      contact: customer,
      from: issuedOn,
      to: issuedOn,
      limit: 100,
      ...(cursor !== undefined && { cursor }),
    });
    const match = Arr.findFirst(
      page.items,
      (row) =>
        isForeign(row, imported.kind) &&
        !added.has(row.id) &&
        isSimilarDocument({
          imported: { customer, issuedOn, total: imported.totals.gross },
          existing: { customer: row.contact.id, issuedOn: row.issuedOn, total: row.total },
        }),
    );
    if (Option.isSome(match)) return match.value.id;
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return null;
});

const unclaimed = (payments: ReadonlyArray<PaymentView>, items: ReadonlyMap<string, ItemRow>) => {
  const claimed = claimedIds(items, "payment");
  return Arr.filter(payments, ({ id }) => !claimed.has(id));
};

const documentPayments = Effect.fn("ImportSessions.documentPayments")(function* (
  { caller }: ReadContext,
  view: DocumentView,
  items: ReadonlyMap<string, ItemRow>,
) {
  const payments = yield* (yield* Payments).listFor(caller, { document: view.id });
  const { currency } = view.totals.gross;
  return {
    outstanding: view.amountDue ?? { amount: BigDecimal.fromBigInt(0n), currency },
    existing: unclaimed(payments, items),
  } satisfies PaymentTarget;
});

const expensePayments = Effect.fn("ImportSessions.expensePayments")(function* (
  { caller }: ReadContext,
  id: ExpenseId,
  fallback: Money,
  items: ReadonlyMap<string, ItemRow>,
) {
  const view = yield* (yield* Expenses).get(caller, id);
  const payments = yield* (yield* Payments).listFor(caller, { expense: id });
  const zero = BigDecimal.fromBigInt(0n);
  const total = view.total ?? fallback.amount;
  const left = total.pipe(BigDecimal.subtract(view.payment.paid?.amount ?? zero));
  return {
    outstanding: {
      amount: BigDecimal.isNegative(left) ? zero : BigDecimal.normalize(left),
      currency: view.currency ?? fallback.currency,
    },
    existing: unclaimed(payments, items),
  } satisfies PaymentTarget;
});

/** Whether the record an earlier import saved is still there. */
const exists = Effect.fn("ImportSessions.exists")(
  function* ({ caller }: ReadContext, kind: SavedKind, id: string) {
    if (kind === "contact") yield* (yield* Contacts).get(caller, contactId(id));
    else if (kind === "document") yield* (yield* Documents).get(caller, documentId(id));
    else yield* (yield* Expenses).get(caller, expenseId(id));
    return true;
  },
  Effect.catchTag("NotFound", () => Effect.succeed(false)),
);

const nameOf = Effect.fn("ImportSessions.nameOf")(function* (
  { caller }: ReadContext,
  kind: SavedKind,
  id: string,
) {
  if (kind === "contact") return (yield* (yield* Contacts).get(caller, contactId(id))).name;
  if (kind === "document") return (yield* (yield* Documents).get(caller, documentId(id))).number;
  return (yield* (yield* Expenses).get(caller, expenseId(id))).supplierDocumentNumber;
});

/**
 * Whether an earlier import of a row without its own id was this row. Its key only says where
 * the row stood in that file, so the record must carry the same name or number too.
 */
const isSameRow = (context: ReadContext, item: PlanItem, kind: SavedKind, id: string) =>
  nameOf(context, kind, id).pipe(
    Effect.map((name) => name === (kind === "contact" ? item.label.name : item.label.number)),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

/** The only contact with exactly this name, for a save that left no record id. */
const contactNamed = Effect.fn("ImportSessions.contactNamed")(function* (
  { caller }: ReadContext,
  name: string,
) {
  const page = yield* (yield* Contacts).search(caller, { text: name, limit: 100 });
  const [first, ...rest] = Arr.filter(page.items, (contact) => contact.name === name);
  return first !== undefined && rest.length === 0 ? first.id : null;
});

/** Binds the reads to one session and its member. */
export const makeRecords = ({
  store,
  caller,
  session,
}: {
  readonly store: SessionStore;
  readonly caller: MemberCaller;
  readonly session: SessionRow;
}) => {
  const { provider, include } = session;
  const reads = makeSessionItems({
    caller,
    provider,
    include,
    items: [],
    observe: () => Effect.void,
  });
  const context: ReadContext = { sql: store.sql, caller, session, reads };
  type Items = ReadonlyMap<string, ItemRow>;
  return {
    proof: (key: string) => proof(context, key),
    contactKey: (externalId: string) => importWriteKey({ provider, entity: "contact", externalId }),
    numberHolder: (kind: DocumentKind, number: string) => numberHolder(context, kind, number),
    preview: (row: PlanRow<PlanDocument>, customer: ContactId) => preview(context, row, customer),
    similar: (imported: DocumentView, items: Items) => similar(context, imported, items),
    documentPayments: (view: DocumentView, items: Items) => documentPayments(context, view, items),
    expensePayments: (id: ExpenseId, fallback: Money, items: Items) =>
      expensePayments(context, id, fallback, items),
    exists: (kind: SavedKind, id: string) => exists(context, kind, id),
    isSameRow: (item: PlanItem, kind: SavedKind, id: string) => isSameRow(context, item, kind, id),
    contactNamed: (name: string) => contactNamed(context, name),
    keyOf: (item: PlanItem, externalId: string, parent: ItemRow | null) =>
      importWriteKey({ provider, entity: entityOf({ item, parent }), externalId }),
    get: (id: DocumentId) => Effect.flatMap(Documents, (documents) => documents.get(caller, id)),
  };
};
export type Records = ReturnType<typeof makeRecords>;
