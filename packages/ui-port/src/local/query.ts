/**
 * Read the server's cached cursor chain for one collection. Local offsets walk these stored pages
 * only. The cursor sent to the server is always the opaque cursor returned by the preceding page.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CachePlanner } from "./cache";
import type { ScopeStorage } from "./ports";
import type { CachedCollection, CachedList } from "./schema";
import type { ListQuery } from "./specs";

const cachedPageKey = (collection: CachedCollection, cursor: string | null) =>
  CachePlanner.listKey(CachePlanner.defaultQuery(collection, cursor));

const PageBody = Schema.Struct({
  items: Schema.Array(Schema.Json),
  nextCursor: Schema.NullOr(Schema.String),
});

export interface CachedPageChain {
  readonly pages: ReadonlyArray<CachedList>;
  readonly complete: boolean;
}

const incomplete = (pages: ReadonlyArray<CachedList>): CachedPageChain => ({
  pages,
  complete: false,
});

/** Read one contiguous collection chain. Missing, malformed, stale or cyclic chains stay incomplete. */
export const readCachedPageChain = Effect.fn("LocalQuery.readCachedPageChain")(function* (
  storage: ScopeStorage,
  collection: Exclude<CachedCollection, "priceListItems">,
) {
  const pages: CachedList[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  while (true) {
    const key = cachedPageKey(collection, cursor);
    if (seen.has(key)) return incomplete(pages);
    seen.add(key);
    const read = yield* Effect.option(storage.readList(collection, key));
    const found = Option.flatten(read);
    if (Option.isNone(found)) return incomplete(pages);
    const page = found.value;
    const decoded = Schema.decodeUnknownOption(PageBody)(page.body);
    if (
      Option.isNone(decoded) ||
      page.collection !== collection ||
      page.key !== key ||
      page.stale !== false
    )
      return incomplete(pages);
    pages.push(page);
    if (decoded.value.nextCursor === null) return { pages, complete: true };
    cursor = decoded.value.nextCursor;
  }
});

/** Price-list reads have no cursor and return the full list in one server response. */
export const readCachedCollection = Effect.fn("LocalQuery.readCachedCollection")(function* (
  storage: ScopeStorage,
  collection: CachedCollection,
) {
  if (collection === "priceListItems") {
    const read = yield* Effect.option(
      storage.readList(collection, CachePlanner.listKey({} satisfies ListQuery<typeof collection>)),
    );
    const page = Option.flatten(read);
    return Option.match(page, {
      onNone: () => incomplete([]),
      onSome: (value) => ({
        pages: [value],
        complete:
          value.collection === collection &&
          value.key === CachePlanner.listKey({}) &&
          value.stale === false,
      }),
    });
  }
  return yield* readCachedPageChain(storage, collection);
});

export const LocalQuery = { cachedPageKey, readCachedPageChain, readCachedCollection } as const;
