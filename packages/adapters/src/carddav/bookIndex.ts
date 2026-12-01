/**
 * Per-instance browse index (design §4): per (workspace, book) cards with a 2-minute TTL,
 * byte-capped per book (over the cap is refused) and globally with LRU eviction.
 */
import * as Arr from "effect/Array";
import type { RemoteCardData } from "./types";

export interface IndexEntry {
  readonly url: string;
  readonly fetchedAt: number;
  /** File ETag for `.vcf` conditional GETs; null for CardDAV collections. */
  readonly etag: string | null;
  readonly cards: readonly RemoteCardData[];
  readonly bytes: number;
}

export interface BookIndexLimits {
  readonly ttlMillis: number;
  readonly perBookBytes: number;
  readonly globalBytes: number;
}

export const DEFAULT_LIMITS: BookIndexLimits = {
  ttlMillis: 2 * 60 * 1000,
  perBookBytes: 20 * 1024 * 1024,
  globalBytes: 128 * 1024 * 1024,
};

const textBytes = (values: readonly (string | null)[]): number =>
  Arr.reduce(values, 0, (sum, value) => sum + (value?.length ?? 0) * 2);

/** Fixed per-card allowance for object headers, arrays and map slots. */
export const CARD_OVERHEAD = 256;

/** Approximate in-memory size of one card (UTF-16 string payload plus overhead). */
const cardBytes = (card: RemoteCardData): number =>
  CARD_OVERHEAD +
  textBytes([
    card.uid,
    card.href,
    card.etag,
    card.fn,
    card.org,
    card.phone,
    card.note,
    card.ico,
    card.dic,
  ]) +
  textBytes(card.emails) +
  textBytes([
    card.address?.street ?? null,
    card.address?.city ?? null,
    card.address?.postalCode ?? null,
    card.address?.country ?? null,
  ]);

export const entryBytes = (cards: readonly RemoteCardData[]): number =>
  Arr.reduce(cards, 0, (sum, card) => sum + cardBytes(card));

/** Mutable LRU map; callers run every method inside `Effect.sync`. */
export const makeBookIndex = (limits: BookIndexLimits) => {
  const books = new Map<string, IndexEntry>();
  const state = { total: 0 };
  const drop = (key: string) => {
    state.total -= books.get(key)?.bytes ?? 0;
    books.delete(key);
  };
  const evictFor = (bytes: number) => {
    for (const oldest of books.keys()) {
      if (state.total + bytes <= limits.globalBytes) return;
      drop(oldest);
    }
  };
  return {
    /** The entry for `key`, touched as most recent; stale entries stay for revalidation. */
    get: (key: string): IndexEntry | undefined => {
      const entry = books.get(key);
      if (entry !== undefined) {
        books.delete(key);
        books.set(key, entry);
      }
      return entry;
    },
    isFresh: (entry: IndexEntry, now: number, url: string): boolean =>
      entry.url === url && now - entry.fetchedAt < limits.ttlMillis,
    set: (key: string, entry: IndexEntry): void => {
      drop(key);
      evictFor(entry.bytes);
      books.set(key, entry);
      state.total += entry.bytes;
    },
    delete: drop,
    totalBytes: (): number => state.total,
    limits,
  };
};

export type BookIndex = ReturnType<typeof makeBookIndex>;
