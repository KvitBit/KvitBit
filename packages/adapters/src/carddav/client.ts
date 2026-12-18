/**
 * Read-only CardDAV and `.vcf` URL client behind the core `RemoteAddressBook` port.
 * Listing: PROPFIND Depth 1 (getetag) then addressbook-multiget of changed hrefs; `.vcf`
 * files use a conditional GET. Every request goes through the egress guard.
 */
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import {
  type BookIndex,
  type BookIndexLimits,
  CARD_OVERHEAD,
  DEFAULT_LIMITS,
  entryBytes,
  type IndexEntry,
  makeBookIndex,
} from "./bookIndex";
import { parseCards } from "./cards";
import { defaultPolicy, type Egress, type EgressPolicy, makeEgress } from "./egress";
import {
  type BookConnection,
  CarddavRefused,
  CarddavUnavailable,
  type CardFetchResult,
  type RemoteCardData,
} from "./types";
import { type DavResponse, multigetBody, PROPFIND_ETAGS, parseMultistatus } from "./xml";

export interface CarddavClientOptions {
  readonly appOrigin: string;
  /** Overrides for tests (resolver, address policy, ports, CA). */
  readonly policy?: Partial<EgressPolicy>;
  readonly limits?: Partial<BookIndexLimits>;
  readonly now?: () => number;
}

export interface CardRef {
  readonly href: string;
  readonly uid: string;
  readonly etag: string | null;
}

type Failure = CarddavUnavailable | CarddavRefused;

export interface CarddavClientService {
  readonly probe: (book: BookConnection) => Effect.Effect<void, Failure>;
  readonly list: (
    workspaceId: string,
    bookId: string,
    book: BookConnection,
  ) => Effect.Effect<readonly RemoteCardData[], Failure>;
  readonly fetchCard: (
    book: BookConnection,
    ref: CardRef,
  ) => Effect.Effect<CardFetchResult, Failure>;
}

/** Adapter-level service; apps/server binds it to the core `RemoteAddressBook` port. */
export class CarddavClient extends Context.Service<CarddavClient, CarddavClientService>()(
  "@kvitbit/adapters/carddav/client/CarddavClient",
) {}

export const layer = (options: CarddavClientOptions): Layer.Layer<CarddavClient> =>
  Layer.sync(CarddavClient, () => makeCarddavClient(options));

export const makeCarddavClient = (options: CarddavClientOptions): CarddavClientService => {
  const ctx: Ctx = {
    egress: makeEgress({ ...defaultPolicy(options.appOrigin), ...options.policy }),
    index: makeBookIndex({ ...DEFAULT_LIMITS, ...options.limits }),
    now: options.now ?? Date.now,
  };
  return {
    probe: (book) => probe(ctx, book),
    list: (workspaceId, bookId, book) => list(ctx, `${workspaceId}|${bookId}`, book),
    fetchCard: (book, ref) => fetchCard(ctx, book, ref),
  };
};

interface Ctx {
  readonly egress: Egress;
  readonly index: BookIndex;
  readonly now: () => number;
}

const list = Effect.fn("CarddavClient.list")(function* (
  ctx: Ctx,
  key: string,
  book: BookConnection,
) {
  const cached = yield* Effect.sync(() => ctx.index.get(key));
  const previous = cached?.url === book.url ? cached : undefined;
  if (previous !== undefined && ctx.index.isFresh(previous, ctx.now(), book.url))
    return previous.cards;
  return yield* book.kind === "carddav"
    ? listCarddav(ctx, key, book, previous)
    : listVcf(ctx, key, book, previous);
});

const listCarddav = Effect.fn("CarddavClient.listCarddav")(function* (
  ctx: Ctx,
  key: string,
  book: BookConnection,
  previous: IndexEntry | undefined,
) {
  const response = yield* request(
    ctx,
    book,
    "PROPFIND",
    book.url,
    { depth: "1", "content-type": XML },
    PROPFIND_ETAGS,
  );
  if (response.status !== 207) return yield* statusError(response.status);
  const responses = yield* fromResult(parseMultistatus(response.body));
  const { changed, kept } = splitByEtag(Arr.filter(responses, isMember), previous?.cards ?? []);
  const fresh = yield* multiget(ctx, book, changed, entryBytes(kept));
  return yield* store(ctx, key, { url: book.url, etag: null, cards: [...kept, ...fresh] });
});

const listVcf = Effect.fn("CarddavClient.listVcf")(function* (
  ctx: Ctx,
  key: string,
  book: BookConnection,
  previous: IndexEntry | undefined,
) {
  const response = yield* request(ctx, book, "GET", book.url, conditional(previous?.etag ?? null));
  if (response.status === 304 && previous !== undefined) return yield* store(ctx, key, previous);
  if (response.status !== 200) return yield* statusError(response.status);
  const etag = response.headers.get("etag");
  const cards = yield* fromResult(parseCards({ text: response.body, href: book.url, etag }));
  return yield* store(ctx, key, { url: book.url, etag, cards });
});

/**
 * Fetches changed cards batch by batch, enforcing the per-book cap on the running total so a
 * hostile book is refused after at most one over-cap batch, not after the whole download.
 */
const multiget = Effect.fn("CarddavClient.multiget")(function* (
  ctx: Ctx,
  book: BookConnection,
  hrefs: readonly string[],
  keptBytes: number,
) {
  const cap = ctx.index.limits.perBookBytes;
  if (keptBytes + hrefs.length * CARD_OVERHEAD > cap) return yield* overCap();
  const result = yield* Effect.reduce(
    Arr.chunksOf(hrefs, MULTIGET_BATCH),
    (): Gathered => ({ bytes: keptBytes, cards: [] }),
    (acc, batch) =>
      Effect.flatMap(multigetBatch(ctx, book, batch), (cards) => {
        const bytes = acc.bytes + entryBytes(cards);
        return bytes > cap
          ? Effect.fail(overCap())
          : Effect.succeed({ bytes, cards: [...acc.cards, ...cards] });
      }),
  );
  return result.cards;
});

interface Gathered {
  readonly bytes: number;
  readonly cards: readonly RemoteCardData[];
}

const overCap = () => unavailable("too_large", "address book over the per-book size limit");

const multigetBatch = Effect.fn("CarddavClient.multigetBatch")(function* (
  ctx: Ctx,
  book: BookConnection,
  hrefs: readonly string[],
) {
  const headers = { depth: "1", "content-type": XML };
  const response = yield* request(ctx, book, "REPORT", book.url, headers, multigetBody(hrefs));
  if (response.status !== 207) return yield* statusError(response.status);
  const responses = yield* fromResult(parseMultistatus(response.body));
  const requested = new Set(hrefs);
  const found = Arr.filter(
    responses,
    (r) => r.status === 200 && r.addressData !== null && requested.has(r.href),
  );
  const parsed = yield* Effect.forEach(found, (r) => cardsOf(r), { concurrency: 1 });
  return Arr.flatten(parsed);
});

const cardsOf = (r: DavResponse) =>
  fromResult(parseCards({ text: r.addressData ?? "", href: r.href, etag: r.etag }));

const store = Effect.fn("CarddavClient.store")(function* (
  ctx: Ctx,
  key: string,
  entry: Omit<IndexEntry, "bytes" | "fetchedAt">,
) {
  const bytes = entryBytes(entry.cards);
  if (bytes > ctx.index.limits.perBookBytes) {
    yield* Effect.sync(() => ctx.index.delete(key));
    return yield* overCap();
  }
  yield* Effect.sync(() => ctx.index.set(key, { ...entry, bytes, fetchedAt: ctx.now() }));
  return entry.cards;
});

const probe = Effect.fn("CarddavClient.probe")(function* (ctx: Ctx, book: BookConnection) {
  const response =
    book.kind === "carddav"
      ? yield* request(
          ctx,
          book,
          "PROPFIND",
          book.url,
          { depth: "0", "content-type": XML },
          PROPFIND_ETAGS,
        )
      : yield* request(ctx, book, "HEAD", book.url, {});
  if (response.status < 200 || response.status >= 300) return yield* statusError(response.status);
});

const fetchCard = Effect.fn("CarddavClient.fetchCard")(function* (
  ctx: Ctx,
  book: BookConnection,
  ref: CardRef,
) {
  if (!URL.canParse(ref.href, book.url))
    return yield* CarddavRefused.make({ detail: "card href is not a URL" });
  const url = book.kind === "carddav" ? new URL(ref.href, book.url).href : ref.href;
  const response = yield* request(ctx, book, "GET", url, conditional(ref.etag));
  if (response.status === 304) return NOT_MODIFIED;
  // A 404 after a hop to another origin is not proof the card is gone (design §2, §5).
  if (isGone(response.status))
    return sameOrigin(response.url, book.url) ? MISSING : yield* statusError(response.status);
  if (response.status !== 200) return yield* statusError(response.status);
  const etag = response.headers.get("etag");
  const cards = yield* fromResult(parseCards({ text: response.body, href: ref.href, etag }));
  return pickCard(book, ref, cards);
});

/** CardDAV resources hold one card; a `.vcf` file is searched by uid. */
const pickCard = (
  book: BookConnection,
  ref: CardRef,
  cards: readonly RemoteCardData[],
): CardFetchResult => {
  const card =
    book.kind === "carddav" ? Arr.head(cards) : Arr.findFirst(cards, (c) => c.uid === ref.uid);
  return Option.match(card, {
    onNone: () => MISSING,
    onSome: (found) => ({ _tag: "Fresh", card: found }),
  });
};

const request = (
  ctx: Ctx,
  book: BookConnection,
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string,
) =>
  ctx.egress
    .request({
      method,
      url,
      headers,
      body,
      authorization: sameOrigin(url, book.url) ? basicAuth(book) : null,
    })
    .pipe(
      Effect.timeoutOrElse({
        duration: TIMEOUT[book.timeout],
        orElse: () => Effect.fail(unavailable("timeout", `${method} timed out`)),
      }),
    );

const TIMEOUT = { interactive: "5 seconds", workflow: "30 seconds" } as const;
const XML = "application/xml; charset=utf-8";
const MULTIGET_BATCH = 100;

const isGone = (status: number): boolean => status === 404 || status === 410;

/** Book credentials go only to the book's own origin, never to a foreign absolute href. */
const sameOrigin = (url: string, base: string): boolean =>
  URL.canParse(url) && URL.canParse(base) && new URL(url).origin === new URL(base).origin;
const MISSING: CardFetchResult = { _tag: "Missing" };
const NOT_MODIFIED: CardFetchResult = { _tag: "NotModified" };

const unavailable = (reason: CarddavUnavailable["reason"], detail: string) =>
  CarddavUnavailable.make({ reason, detail });

const statusError = (status: number): CarddavUnavailable =>
  status === 401 || status === 403
    ? unavailable("credentials", `server answered ${status}`)
    : unavailable("server", `unexpected status ${status}`);

const basicAuth = (book: BookConnection): string | null =>
  book.basic === null
    ? null
    : `Basic ${Buffer.from(`${book.basic.username}:${Redacted.value(book.basic.password)}`).toString("base64")}`;

const fromResult = <A>(result: Result.Result<A, string>): Effect.Effect<A, CarddavUnavailable> =>
  Result.isSuccess(result)
    ? Effect.succeed(result.success)
    : Effect.fail(unavailable("malformed", result.failure));

const isMember = (r: DavResponse): boolean => !r.collection && r.status === 200 && r.etag !== null;

const conditional = (etag: string | null): Record<string, string> =>
  etag === null ? {} : { "if-none-match": etag };

/** Cards of the previous listing that the PROPFIND reports with an unchanged ETag. */
const splitByEtag = (members: readonly DavResponse[], previous: readonly RemoteCardData[]) => {
  const known = new Map(Arr.map(previous, (card) => [card.href, card.etag] as const));
  const same = (m: DavResponse) => known.get(m.href) === m.etag;
  const keep = new Set(Arr.map(Arr.filter(members, same), (m) => m.href));
  const changed = Arr.map(
    Arr.filter(members, (m) => !same(m)),
    (m) => m.href,
  );
  return { changed, kept: Arr.filter(previous, (c) => keep.has(c.href)) };
};
