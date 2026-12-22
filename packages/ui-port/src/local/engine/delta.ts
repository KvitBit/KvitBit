import { pragueDate } from "@kvitbit/domain/engines";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { CachePlanner } from "../cache";
import type { ScopeStorage } from "../ports";
import { LocalQuery } from "../query";
import type { CachedCollection, CachedList, CachedRecord, CollectionProgress } from "../schema";

const identity = { id: Schema.String, revision: Schema.Int };
const document = Schema.decodeUnknownOption(
  Schema.Struct({
    ...identity,
    kind: Schema.String,
    number: Schema.NullOr(Schema.String),
    status: Schema.String,
    locked: Schema.Boolean,
    settlement: Schema.String,
    overdue: Schema.Boolean,
    contact: Schema.Struct({ contactId: Schema.String, name: Schema.String }),
    dates: Schema.Struct({ issuedOn: Schema.String, dueOn: Schema.String }),
    totals: Schema.Struct({ gross: Schema.Json }),
  }),
);
const expense = Schema.decodeUnknownOption(
  Schema.Struct({
    ...identity,
    status: Schema.String,
    supplier: Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        contactId: Schema.String.pipe(Schema.NullOr, Schema.optional),
      }),
    ),
    supplierDocumentNumber: Schema.NullOr(Schema.String),
    variableSymbol: Schema.NullOr(Schema.String),
    issuedOn: Schema.NullOr(Schema.String),
    total: Schema.Json,
    currency: Schema.NullOr(Schema.String),
    category: Schema.NullOr(Schema.String),
    tags: Schema.Array(Schema.String),
    attachments: Schema.Array(Schema.Json),
    payment: Schema.Struct({ settlement: Schema.String }),
  }),
);
const bankMovement = Schema.decodeUnknownOption(
  Schema.Struct({
    ...identity,
    bankAccountId: Schema.String,
    bankProvider: Schema.String,
    direction: Schema.String,
    amount: Schema.Json,
    allocatedAmount: Schema.Json,
    ignoredAmount: Schema.Json,
    remainingAmount: Schema.Json,
    bookedOn: Schema.String,
    variableSymbol: Schema.NullOr(Schema.String),
    counterpartyAccount: Schema.NullOr(Schema.String),
    counterpartyName: Schema.NullOr(Schema.String),
    message: Schema.NullOr(Schema.String),
    status: Schema.String,
    reviewReason: Schema.NullOr(Schema.String),
    linkedCount: Schema.Int,
    primaryTargetLabel: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
    updatedAt: Schema.String,
  }),
);
const record = Schema.is(Schema.Record(Schema.String, Schema.Json));
const contact = Schema.is(
  Schema.Struct({ ...identity, name: Schema.String, archived: Schema.Literal(false) }),
);
const page = Schema.decodeUnknownOption(
  Schema.Struct({
    items: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
    nextCursor: Schema.NullOr(Schema.String),
  }),
);
type Item = Readonly<Record<string, Schema.Json>>;

// Mirror documents/view.toSummary and expenses/model.summaryFields. Never copy
// detail-only data into a list or assume a partial write reply is a complete view.
const summary = (row: CachedRecord): Item | undefined => {
  switch (row.collection) {
    case "contacts":
      return record(row.body) && contact(row.body) ? row.body : undefined;
    case "documents": {
      const decoded = document(row.body);
      if (Option.isNone(decoded)) return;
      const { contact: party, dates, totals, ...fields } = decoded.value;
      return {
        ...fields,
        ...dates,
        contact: { id: party.contactId, name: party.name },
        total: totals.gross,
      };
    }
    case "expenses": {
      const decoded = expense(row.body);
      if (Option.isNone(decoded)) return;
      const { supplier, attachments, payment, ...fields } = decoded.value;
      return {
        ...fields,
        supplierContactId: supplier?.contactId ?? null,
        supplierName: supplier?.name ?? null,
        attachments: attachments.length,
        settlement: payment.settlement,
      };
    }
    case "bankMovements": {
      const decoded = bankMovement(row.body);
      return Option.isSome(decoded) ? decoded.value : undefined;
    }
    default:
      return;
  }
};

/** Projects a confirmed cached record to its list item shape (including unpaged price list items). */
export const listSummaryOf = (row: CachedRecord): Item | undefined => {
  if (row.collection === "priceListItems") return record(row.body) ? row.body : undefined;
  return summary(row);
};

const replacements = Effect.fn("Backfill.replacements")(function* (
  storage: ScopeStorage,
  collection: CachedCollection,
  ids: readonly string[],
) {
  const rows = new Map<string, Item>();
  for (const id of ids) {
    const saved = yield* storage.readRecord(collection, id);
    if (Option.isNone(saved) || saved.value.stale || saved.value.raced === true) return;
    const item = summary(saved.value);
    if (item?.["id"] !== id || item["revision"] !== saved.value.revision) return;
    rows.set(id, item);
  }
  return rows;
});

// Keep the server's opaque cursor chain only when membership and order are
// unchanged. A contact cursor also binds the last contact's revision.
const stable = (list: CachedList, old: Item, item: Item, anchor: boolean) => {
  const before = old["revision"];
  const after = item["revision"];
  if (!(Predicate.isNumber(before) && Predicate.isNumber(after)) || after < before) return false;
  if (list.collection === "documents") return old["issuedOn"] === item["issuedOn"];
  if (list.collection === "bankMovements") return old["bookedOn"] === item["bookedOn"];
  if (list.collection === "contacts")
    return old["name"] === item["name"] && (!anchor || before === after);
  return list.collection === "expenses";
};

const replaceItems = (list: CachedList, rows: Map<string, Item>, seenIds: Set<string>) => {
  const decoded = page(list.body);
  if (Option.isNone(decoded)) return;
  const { items, nextCursor } = decoded.value;
  if (items.length !== list.ids.length) return;
  const updated: Item[] = [];
  for (const [index, old] of items.entries()) {
    const id = list.ids[index];
    if (id === undefined || old["id"] !== id || seenIds.has(id)) return;
    seenIds.add(id);
    const item = rows.get(id);
    if (item !== undefined) {
      if (!stable(list, old, item, nextCursor !== null && index === items.length - 1)) return;
      rows.delete(id);
    }
    updated.push(item ?? old);
  }
  return { items: updated, nextCursor };
};

export const repairDelta = Effect.fn("Backfill.repairDelta")(function* (
  storage: ScopeStorage,
  marker: CollectionProgress,
  now: number,
) {
  const delta = marker.delta;
  if (delta === null || !CachePlanner.isProgressFresh({ ...marker, stale: false }, now)) return;
  const rows = yield* replacements(storage, marker.collection, delta.changed);
  if (rows === undefined) return;
  const lists: CachedList[] = [];
  const seen = new Set<string>();
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  do {
    const key = LocalQuery.cachedPageKey(marker.collection, cursor);
    if (seen.has(key)) return;
    seen.add(key);
    const saved = yield* storage.readList(marker.collection, key);
    if (Option.isNone(saved) || saved.value.stale !== true || saved.value.tag !== marker.tag)
      return;
    const list = { ...saved.value, stale: false };
    if (!CachePlanner.isListFresh(list, now)) return;
    const body = replaceItems(list, rows, seenIds);
    if (body === undefined) return;
    lists.push({
      ...list,
      body,
      derived: true,
      validForDate: marker.collection === "documents" ? pragueDate(now) : null,
      storedAt: Math.max(now, list.storedAt + 1),
    });
    cursor = body.nextCursor;
  } while (cursor !== null);
  return rows.size === 0 ? lists : undefined;
});
