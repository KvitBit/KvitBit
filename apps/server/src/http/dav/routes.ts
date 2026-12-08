/**
 * Read-only CardDAV server at /dav (design section 7): discovery, one address book per Workspace,
 * multiget and conditional GET. Writes answer 405 until the write track lands.
 */

import { serializeVCard3 } from "@kvitbit/adapters/vcard";
import { RATE_LIMITS } from "@kvitbit/api-contract";
import {
  type ContactId,
  type Unavailable,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PrincipalResolver, type PrincipalResolverShape } from "../../auth/PrincipalResolver";
import { HttpConfig } from "../config";
import { RateLimiter, type RateLimiterShape } from "../edge/RateLimiter";
import { isRequestBodyTooLarge } from "../edge/request";
import { authenticateDav, DAV_REALM, type DavAccess, type DavKey, enterDavWorkspace } from "./auth";
import {
  bookPath,
  cardPath,
  DAV_ROOT,
  type DavTarget,
  isCanonicalDavPath,
  PRINCIPAL_PATH,
  parseDavPath,
} from "./paths";
import { cardEtag, type DavCard, type DavStore, makeDavStore } from "./store";
import {
  davNotFound,
  davResponse,
  extractHrefs,
  hasDoctype,
  hrefProp,
  isAddressbookMultiget,
  multistatus,
  textProp,
} from "./xml";

const BODY_MAX_BYTES = 64 * 1024;
const ALLOW = "OPTIONS, GET, HEAD, PROPFIND, REPORT";
const READ_METHODS = new Set(["GET", "HEAD", "PROPFIND", "REPORT"]);

const empty = (status: number, headers: Record<string, string> = {}) =>
  HttpServerResponse.empty({ status, headers });
const notFound = empty(404);
const xml = (body: string) =>
  HttpServerResponse.text(body, { status: 207, contentType: "application/xml; charset=utf-8" });

const COLLECTION = "<d:resourcetype><d:collection/></d:resourcetype>";
const ADDRESSBOOK = "<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>";
const PRIVILEGES =
  "<d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>";
const REPORTS =
  "<d:supported-report-set><d:supported-report><d:report><card:addressbook-multiget/></d:report></d:supported-report></d:supported-report-set>";
const ADDRESS_DATA =
  '<card:supported-address-data><card:address-data-type content-type="text/vcard" version="3.0"/></card:supported-address-data>';

const principalProps = () => [
  hrefProp("d:current-user-principal", PRINCIPAL_PATH),
  hrefProp("d:principal-URL", PRINCIPAL_PATH),
  hrefProp("card:addressbook-home-set", DAV_ROOT),
];

const rootResponse = () => davResponse(DAV_ROOT, [COLLECTION, ...principalProps()]);

const principalResponse = (key: DavKey) =>
  davResponse(PRINCIPAL_PATH, [
    "<d:resourcetype><d:principal/></d:resourcetype>",
    textProp("d:displayname", key.keyName),
    ...principalProps(),
  ]);

const cardProps = (revision: number) => [
  textProp("d:getetag", cardEtag(revision)),
  textProp("d:getcontenttype", "text/vcard; charset=utf-8"),
  "<d:resourcetype/>",
];

const bookResponse = Effect.fn("Dav.bookResponse")(function* (
  store: DavStore,
  workspaceId: WorkspaceId,
) {
  const name = yield* store.bookName(workspaceId);
  const ctag = yield* store.ctag(workspaceId);
  return davResponse(bookPath(workspaceId), [
    ADDRESSBOOK,
    textProp("d:displayname", name),
    textProp("cs:getctag", ctag),
    PRIVILEGES,
    REPORTS,
    ADDRESS_DATA,
    ...principalProps(),
  ]);
});

/** `Depth: 0` stays 0; `1`, `infinity` and a missing header list one level. */
const listsChildren = (depth: string | undefined) => Str.trim(depth ?? "infinity") !== "0";

const denied = (access: DavAccess) =>
  access === "allowed" ? undefined : access === "forbidden" ? empty(403) : notFound;

interface DavContext {
  readonly store: DavStore;
  readonly key: DavKey;
  readonly enter: (workspaceId: WorkspaceId) => Effect.Effect<DavAccess, Unavailable>;
  readonly depth: string | undefined;
}

const propfindBook = Effect.fn("Dav.propfindBook")(function* (
  ctx: DavContext,
  workspaceId: WorkspaceId,
) {
  const refusal = yield* Effect.map(ctx.enter(workspaceId), denied);
  if (refusal !== undefined) return refusal;
  const book = yield* bookResponse(ctx.store, workspaceId);
  if (!listsChildren(ctx.depth)) return xml(multistatus([book]));
  const etags = yield* ctx.store.etags(workspaceId);
  const cards = Arr.map(etags, (row) =>
    davResponse(cardPath(workspaceId, row.id), cardProps(row.revision)),
  );
  return xml(multistatus([book, ...cards]));
});

const propfindRoot = Effect.fn("Dav.propfindRoot")(function* (ctx: DavContext) {
  if (!listsChildren(ctx.depth)) return xml(multistatus([rootResponse()]));
  const access = yield* ctx.enter(ctx.key.workspaceId);
  if (access === "forbidden") return empty(403);
  if (access === "notFound") return xml(multistatus([rootResponse()]));
  const book = yield* bookResponse(ctx.store, ctx.key.workspaceId);
  return xml(multistatus([rootResponse(), book]));
});

const propfindCard = Effect.fn("Dav.propfindCard")(function* (
  ctx: DavContext,
  workspaceId: WorkspaceId,
  contactId: ContactId,
) {
  const refusal = yield* Effect.map(ctx.enter(workspaceId), denied);
  if (refusal !== undefined) return refusal;
  const cards = yield* ctx.store.cards(workspaceId, [contactId]);
  const card = cards[0];
  if (card === undefined) return notFound;
  return xml(multistatus([davResponse(cardPath(workspaceId, card.id), cardProps(card.revision))]));
});

const propfind = (ctx: DavContext, target: DavTarget) => {
  switch (target._tag) {
    case "Root":
      return propfindRoot(ctx);
    case "Principal":
      return Effect.succeed(xml(multistatus([principalResponse(ctx.key)])));
    case "Book":
      return propfindBook(ctx, target.workspaceId);
    case "Card":
      return propfindCard(ctx, target.workspaceId, target.contactId);
    case "Unknown":
      return Effect.succeed(notFound);
  }
};

const cardResponse = (workspaceId: WorkspaceId, card: DavCard) =>
  davResponse(cardPath(workspaceId, card.id), [
    textProp("d:getetag", cardEtag(card.revision)),
    textProp("card:address-data", serializeVCard3(card.vcard)),
  ]);

/** The Contact ids of multiget hrefs that name a card of this book; other hrefs answer 404. */
const multigetIds = (hrefs: ReadonlyArray<string>, workspaceId: WorkspaceId, origin: string) =>
  Arr.map(hrefs, (href) => {
    // A malformed or foreign-origin href answers 404 for itself, never failing the REPORT.
    const url = URL.canParse(href, origin) ? new URL(href, origin) : undefined;
    const target = parseDavPath(url?.origin === new URL(origin).origin ? url.pathname : "");
    return target._tag === "Card" && target.workspaceId === workspaceId
      ? Option.some(target.contactId)
      : Option.none<ContactId>();
  });

const report = Effect.fn("Dav.report")(function* (
  ctx: DavContext,
  target: DavTarget,
  body: string,
  origin: string,
) {
  if (target._tag !== "Book") return notFound;
  const refusal = yield* Effect.map(ctx.enter(target.workspaceId), denied);
  if (refusal !== undefined) return refusal;
  if (!isAddressbookMultiget(body)) return empty(403);
  const hrefs = extractHrefs(body);
  const ids = multigetIds(hrefs, target.workspaceId, origin);
  const cards = yield* ctx.store.cards(target.workspaceId, Arr.dedupe(Arr.getSomes(ids)));
  const byId = new Map(Arr.map(cards, (card) => [card.id, card] as const));
  const responses = Arr.map(hrefs, (href, index) => {
    const card = Option.flatMap(Option.fromNullishOr(ids[index]), (id) =>
      Option.flatMap(id, (contactId) => Option.fromNullishOr(byId.get(contactId))),
    );
    return Option.match(card, {
      onNone: () => davNotFound(href),
      onSome: (found) => cardResponse(target.workspaceId, found),
    });
  });
  return xml(multistatus(responses));
});

const matchesIfNoneMatch = (header: string | undefined, etag: string) =>
  header !== undefined &&
  Arr.some(Str.split(header, ","), (tag) => {
    const trimmed = Str.trim(tag);
    return trimmed === "*" || trimmed === etag || trimmed === `W/${etag}`;
  });

const getCard = Effect.fn("Dav.getCard")(function* (
  ctx: DavContext,
  target: DavTarget,
  ifNoneMatch: string | undefined,
) {
  if (target._tag === "Unknown") return notFound;
  if (target._tag !== "Card") return empty(405, { allow: "OPTIONS, PROPFIND, REPORT" });
  const refusal = yield* Effect.map(ctx.enter(target.workspaceId), denied);
  if (refusal !== undefined) return refusal;
  const cards = yield* ctx.store.cards(target.workspaceId, [target.contactId]);
  const card = cards[0];
  if (card === undefined) return notFound;
  const etag = cardEtag(card.revision);
  if (matchesIfNoneMatch(ifNoneMatch, etag)) return empty(304, { etag });
  return HttpServerResponse.text(serializeVCard3(card.vcard), {
    contentType: "text/vcard; charset=utf-8",
    headers: { etag },
  });
});

const readBody = Effect.fn("Dav.readBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  if (Number(request.headers["content-length"] ?? "0") > BODY_MAX_BYTES) return empty(413);
  const text = yield* request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(BODY_MAX_BYTES)),
    Effect.result,
  );
  if (Result.isSuccess(text)) return text.success;
  return isRequestBodyTooLarge(text.failure) ? empty(413) : empty(400);
});

const optionsResponse = empty(200, {
  allow: ALLOW,
  dav: "1, 3, addressbook",
});

interface DavDeps {
  readonly origin: string;
  readonly resolver: PrincipalResolverShape;
  readonly workspaces: Workspaces["Service"];
  readonly limiter: RateLimiterShape;
  readonly store: DavStore;
}

const dispatch = Effect.fn("Dav.dispatch")(function* (
  request: HttpServerRequest.HttpServerRequest,
  ctx: DavContext,
  origin: string,
) {
  const target = parseDavPath(new URL(request.url, origin).pathname);
  if (request.method === "GET" || request.method === "HEAD") {
    return yield* getCard(ctx, target, request.headers["if-none-match"]);
  }
  const body = yield* readBody(request);
  if (!Predicate.isString(body)) return body;
  if (hasDoctype(body)) return empty(400);
  if (request.method === "PROPFIND") return yield* propfind(ctx, target);
  return yield* report(ctx, target, body, origin);
});

const contextFor = (deps: DavDeps, key: DavKey, depth: string | undefined): DavContext => ({
  store: deps.store,
  key,
  depth,
  enter: (workspaceId) => enterDavWorkspace(deps.workspaces, key, workspaceId),
});

const handleDav = Effect.fn("Dav.handle")(function* (deps: DavDeps) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method === "OPTIONS") return optionsResponse;
  if (!READ_METHODS.has(request.method)) return empty(405, { allow: ALLOW });
  if (!isCanonicalDavPath(new URL(request.url, deps.origin).pathname)) return notFound;
  const key = yield* authenticateDav(deps.resolver, deps.origin, request.headers["authorization"]);
  if (Option.isNone(key)) return empty(401, { "www-authenticate": DAV_REALM });
  const decision = yield* deps.limiter.consume(`dav:${key.value.keyId}`, RATE_LIMITS.dav);
  if (!decision.allowed) return empty(503, { "retry-after": String(decision.retryAfterSeconds) });
  const ctx = contextFor(deps, key.value, request.headers["depth"]);
  return yield* dispatch(request, ctx, deps.origin).pipe(
    Effect.catchTag("Unavailable", () => Effect.succeed(empty(503, { "retry-after": "30" }))),
  );
});

export const DavRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const config = yield* HttpConfig;
    const sql = yield* SqlClient.SqlClient;
    const deps: DavDeps = {
      origin: config.appOrigin,
      resolver: yield* PrincipalResolver,
      workspaces: yield* Workspaces,
      limiter: yield* RateLimiter,
      store: makeDavStore(sql),
    };
    const handler = handleDav(deps).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("CardDAV request failed", cause).pipe(Effect.as(empty(500))),
      ),
    );
    yield* router.add("*", "/dav/*", handler);
    yield* router.add(
      "*",
      "/.well-known/carddav",
      Effect.succeed(empty(301, { location: DAV_ROOT })),
    );
  }),
);
