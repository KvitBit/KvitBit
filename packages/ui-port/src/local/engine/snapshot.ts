/**
 * `LocalStore.snapshot`: what this device already holds for one Workspace, read without the
 * network (the command palette searches it while the server answers). It walks the list pages
 * the sync bootstrap stored and adds the outbox's queued creates. It never writes, publishes or
 * marks the Workspace active, so it cannot change what the drain or the feed do.
 */

import { ContactInput, DocumentInput, type Page, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import { CachePlanner } from "../cache";
import type { ScopeStorage } from "../ports";
import type { CachedCollection, Intent } from "../schema";
import type { ListQuery } from "../specs";
import { EMPTY_SNAPSHOT, type LocalSnapshot, type PendingCreate } from "../store";
import { decodeList } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { FEED_PAGE_LIMIT } from "./sync";

/** Pages followed per collection; the bootstrap stores ten, read-through may add later ones. */
const MAX_SNAPSHOT_PAGES = 50;

type PagedCollection = Exclude<CachedCollection, "priceListItems">;

const CACHED: ReadonlyArray<CachedCollection> = [
  "contacts",
  "documents",
  "expenses",
  "priceListItems",
];

/** The key the bootstrap (sync.ts `defaultQuery`) stored a page under. */
const pageKey = (collection: CachedCollection, cursor: string | null): string => {
  const paging = cursor === null ? { limit: FEED_PAGE_LIMIT } : { limit: FEED_PAGE_LIMIT, cursor };
  const query: ListQuery<CachedCollection> = collection === "priceListItems" ? {} : paging;
  return CachePlanner.listKey(query);
};

const readBody = (
  storage: ScopeStorage,
  collection: CachedCollection,
  cursor: string | null,
): Effect.Effect<Option.Option<Schema.Json>> =>
  storage.readList(collection, pageKey(collection, cursor)).pipe(
    Effect.map(Option.map((list) => list.body)),
    Effect.orElseSucceed(() => Option.none<Schema.Json>()),
  );

interface Walked<A> {
  readonly items: ReadonlyArray<A>;
  /** The walk reached a page with no `nextCursor`. */
  readonly complete: boolean;
}

/**
 * Follows `nextCursor` through the stored pages. A missing or undecodable page ends the walk
 * incomplete: a tombstone dropped it, or the bootstrap never stored it.
 */
const pagedItems = Effect.fn("LocalEngine.snapshotPages")(function* <A>(
  storage: ScopeStorage,
  collection: PagedCollection,
  decode: (body: Schema.Json) => Effect.Effect<Page<A>, Schema.SchemaError>,
) {
  const items: Array<A> = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SNAPSHOT_PAGES; page++) {
    const body: Option.Option<Schema.Json> = yield* readBody(storage, collection, cursor);
    if (Option.isNone(body)) break;
    const decoded: Option.Option<Page<A>> = yield* Effect.option(decode(body.value));
    if (Option.isNone(decoded)) break;
    items.push(...decoded.value.items);
    if (decoded.value.nextCursor === null) return { items, complete: true };
    cursor = decoded.value.nextCursor;
  }
  const walked: Walked<A> = { items, complete: false };
  return walked;
});

/** Price list items are one unpaged read: complete when it is stored and decodes. */
const priceListItems = (
  storage: ScopeStorage,
): Effect.Effect<Walked<LocalSnapshot["priceListItems"][number]>> =>
  readBody(storage, "priceListItems", null).pipe(
    Effect.flatMap((body) =>
      Option.isSome(body)
        ? Effect.map(decodeList.priceListItems(body.value), (items) => ({ items, complete: true }))
        : Effect.succeed({ items: [], complete: false }),
    ),
    Effect.orElseSucceed(() => ({ items: [], complete: false })),
  );

const decodeContactInput = Schema.decodeUnknownOption(Schema.toCodecJson(ContactInput));
const decodeDocumentInput = Schema.decodeUnknownOption(Schema.toCodecJson(DocumentInput));

/** A queued create as the palette shows it; other kinds and undecodable payloads are skipped. */
const pendingCreate = (intent: Intent): Option.Option<PendingCreate> => {
  switch (intent.kind) {
    case "contacts.create":
      return Option.map(decodeContactInput(intent.payload), (input) => ({
        _tag: "Contact" as const,
        intentId: intent.id,
        input,
      }));
    case "documents.createDraft":
      return Option.map(decodeDocumentInput(intent.payload), (input) => ({
        _tag: "Document" as const,
        intentId: intent.id,
        input,
      }));
    default:
      return Option.none();
  }
};

const bySeq = Order.mapInput(Order.Number, (intent: Intent) => intent.seq);

const pendingCreates = (storage: ScopeStorage) =>
  storage.readOutbox.pipe(
    Effect.map((rows) => Arr.getSomes(Arr.map(Arr.sort(rows, bySeq), pendingCreate))),
    Effect.orElseSucceed((): ReadonlyArray<PendingCreate> => []),
  );

const readSnapshot = (storage: ScopeStorage): Effect.Effect<LocalSnapshot> =>
  Effect.map(
    Effect.all(
      {
        contacts: pagedItems(storage, "contacts", decodeList.contacts),
        documents: pagedItems(storage, "documents", decodeList.documents),
        expenses: pagedItems(storage, "expenses", decodeList.expenses),
        priceListItems: priceListItems(storage),
        pendingCreates: pendingCreates(storage),
      },
      { concurrency: "unbounded" },
    ),
    ({ pendingCreates: queued, ...walks }): LocalSnapshot => ({
      contacts: walks.contacts.items,
      documents: walks.documents.items,
      expenses: walks.expenses.items,
      priceListItems: walks.priceListItems.items,
      pendingCreates: queued,
      incomplete: Arr.filter(CACHED, (collection) => !walks[collection].complete),
    }),
  );

/** Signed out, paused, or storage unusable: the empty snapshot (the palette then searches online). */
export const snapshot = Effect.fn("LocalEngine.snapshot")(function* (
  engine: Engine,
  workspaceId: WorkspaceId,
) {
  const scope = yield* EngineContext.workspaceScope(engine, workspaceId);
  if (Option.isNone(scope)) return EMPTY_SNAPSHOT;
  const storage = yield* Effect.option(EngineContext.cacheStorage(engine, scope.value));
  if (Option.isNone(storage)) return EMPTY_SNAPSHOT;
  return yield* readSnapshot(storage.value);
});
