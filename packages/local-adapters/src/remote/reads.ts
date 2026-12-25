/**
 * Cached reads (ADR-0014 "Server read-sync contract"): conditional list reads keyed by the
 * collection tag, record gets, and the change feed. Bodies leave here encoded as JSON.
 */

import { type IfNoneMatchHeaders, type NotModified, strongTag } from "@kvitbit/api-contract";
import {
  BankMovementId,
  type ChangeFeedPage,
  ContactId,
  DocumentId,
  ExpenseId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  isCursorMismatch,
  type ObservedResponse,
  observedResponseOf,
  toUiError,
  UiError,
} from "@kvitbit/ui-port/api";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import {
  type CachedCollection,
  type ChangesReply,
  COLLECTION_SCHEMAS,
  type GetReply,
  type GettableCollection,
  type ListQuery,
  type ListReply,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ItemStamp, stampOf, type UnexpectedBody } from "./reply";
import { callFailure, encodeResponse, ifNoneMatchHeaders } from "./wire";

const WITH_RESPONSE = "decoded-and-response" as const;
type ConditionalHeaders = typeof IfNoneMatchHeaders.Type;
type EncodedReply = readonly [Schema.Json, ObservedResponse];

/** `LocalRemote.list`: a 304 for the tag sent, else the encoded page with its ids and tag. */
export const listWith =
  (api: KvitbitApiClient) =>
  <C extends CachedCollection>(
    workspaceId: string,
    collection: C,
    query: ListQuery<C>,
    ifNoneMatch: string | null,
  ): Effect.Effect<ListReply, UiError> =>
    decodeId(WorkspaceId, workspaceId).pipe(
      Effect.flatMap((workspace) => {
        const lister: Lister[C] = LISTS[collection];
        return lister(api, workspace, query, ifNoneMatchHeaders(ifNoneMatch));
      }),
      Effect.flatMap(([body, response]) => freshList(body, response)),
      Effect.catchTag("NotModified", () => Effect.succeed<ListReply>({ _tag: "NotModified" })),
      Effect.mapError(uiErrorOf),
      Effect.withSpan("LocalRemote.list"),
    );

/** `LocalRemote.get`: the record, or `Gone` when the server answers 404 for it. */
export const getWith = (api: KvitbitApiClient) =>
  Effect.fn("LocalRemote.get")(function* (
    workspaceId: string,
    collection: GettableCollection,
    id: string,
  ) {
    const workspace = yield* decodeId(WorkspaceId, workspaceId);
    return yield* GETS[collection](api, workspace, id).pipe(
      Effect.flatMap(([body, response]) => found(body, response)),
      Effect.catch((failure) => gone(uiErrorOf(failure))),
    );
  });

/** `LocalRemote.changes`: every collection from `cursor`; 304 and cursor mismatch are replies. */
export const changesWith = (api: KvitbitApiClient) =>
  Effect.fn("LocalRemote.changes")(function* (
    workspaceId: string,
    cursor: string | null,
    limit: number,
    ifNoneMatch: string | null,
  ) {
    const workspace = yield* decodeId(WorkspaceId, workspaceId);
    const query = cursor === null ? { limit } : { cursor, limit };
    const headers = ifNoneMatchHeaders(ifNoneMatch);
    const call = api.sync.changes({
      params: { workspaceId: workspace },
      query,
      headers,
      responseMode: WITH_RESPONSE,
    });
    return yield* call.pipe(
      Effect.mapBoth({
        onFailure: callFailure,
        onSuccess: ([page, response]) => changesPage(page, observedResponseOf(response)),
      }),
      Effect.catch(changesFailure),
    );
  });

type Lister = {
  readonly [C in CachedCollection]: (
    api: KvitbitApiClient,
    workspaceId: WorkspaceId,
    query: ListQuery<C>,
    headers: ConditionalHeaders,
  ) => Effect.Effect<EncodedReply, NotModified | UiError | UnexpectedBody>;
};

export const LISTS: Lister = {
  contacts: (api, workspaceId, query, headers) =>
    api.contacts
      .search({ params: { workspaceId }, headers, query, responseMode: WITH_RESPONSE })
      .pipe(
        Effect.mapError(callFailure),
        Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.contacts.list)),
      ),
  priceListItems: (api, workspaceId, query, headers) =>
    api.priceList
      .list({ params: { workspaceId }, headers, query, responseMode: WITH_RESPONSE })
      .pipe(
        Effect.mapError(callFailure),
        Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.priceListItems.list)),
      ),
  expenses: (api, workspaceId, query, headers) =>
    api.expenses
      .list({ params: { workspaceId }, headers, query, responseMode: WITH_RESPONSE })
      .pipe(
        Effect.mapError(callFailure),
        Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.expenses.list)),
      ),
  documents: (api, workspaceId, query, headers) =>
    api.documents
      .list({ params: { workspaceId }, headers, query, responseMode: WITH_RESPONSE })
      .pipe(
        Effect.mapError(callFailure),
        Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.documents.list)),
      ),
  bankMovements: (api, workspaceId, query, headers) =>
    api.bankMovements
      .list({ params: { workspaceId }, headers, query, responseMode: WITH_RESPONSE })
      .pipe(
        Effect.mapError(callFailure),
        Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.bankMovements.list)),
      ),
};

type Getter = {
  readonly [C in GettableCollection]: (
    api: KvitbitApiClient,
    workspaceId: WorkspaceId,
    id: string,
  ) => Effect.Effect<EncodedReply, UiError | UnexpectedBody>;
};

export const GETS: Getter = {
  contacts: (api, workspaceId, id) =>
    decodeId(ContactId, id).pipe(
      Effect.flatMap((contactId) =>
        Effect.mapError(
          api.contacts.get({ params: { workspaceId, contactId }, responseMode: WITH_RESPONSE }),
          toUiError,
        ),
      ),
      Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.contacts.record)),
    ),
  expenses: (api, workspaceId, id) =>
    decodeId(ExpenseId, id).pipe(
      Effect.flatMap((expenseId) =>
        Effect.mapError(
          api.expenses.get({ params: { workspaceId, expenseId }, responseMode: WITH_RESPONSE }),
          toUiError,
        ),
      ),
      Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.expenses.record)),
    ),
  documents: (api, workspaceId, id) =>
    decodeId(DocumentId, id).pipe(
      Effect.flatMap((documentId) =>
        Effect.mapError(
          api.documents.get({ params: { workspaceId, documentId }, responseMode: WITH_RESPONSE }),
          toUiError,
        ),
      ),
      Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.documents.record)),
    ),
  bankMovements: (api, workspaceId, id) =>
    decodeId(BankMovementId, id).pipe(
      Effect.flatMap((movementId) =>
        Effect.mapError(
          api.bankMovements.get({
            params: { workspaceId, movementId },
            responseMode: WITH_RESPONSE,
          }),
          toUiError,
        ),
      ),
      Effect.flatMap(encodeResponse(COLLECTION_SCHEMAS.bankMovements.record)),
    ),
};

/** A malformed id names no server record: a client defect, not a network outcome. */
function decodeId<T, E>(schema: Schema.Codec<T, E>, id: string): Effect.Effect<T, UiError> {
  return Effect.catch(Schema.decodeUnknownEffect(schema)(id), (error) =>
    Effect.logWarning("Remote read id did not decode", error).pipe(
      Effect.andThen(Effect.fail(UiError.unexpected())),
    ),
  );
}

/** A 2xx whose body did not encode back to JSON is unexpected, like one that did not decode. */
const uiErrorOf = (failure: UiError | UnexpectedBody): UiError =>
  failure._tag === "UnexpectedBody" ? UiError.unexpected(failure.status ?? 200) : failure;

const ListStamps = Schema.Union([
  Schema.Array(ItemStamp),
  Schema.Struct({ items: Schema.Array(ItemStamp) }),
]);
const decodeStamps = Schema.decodeUnknownOption(ListStamps);

/** The raw `ETag`, when the response sent a non-empty one. */
const tagOf = (response: ObservedResponse): string | null =>
  response.tag === "" ? null : response.tag;

/**
 * Item ids and revisions in body order (`Page` has items; the price list is an array). An item
 * without both is unexpected: the cache keys records by them and must not invent any.
 */
const freshList = (
  body: Schema.Json,
  response: ObservedResponse,
): Effect.Effect<ListReply, UiError> =>
  Option.match(decodeStamps(body), {
    onNone: () => Effect.fail(UiError.unexpected(response.status)),
    onSome: (list) => {
      const stamps = "items" in list ? list.items : list;
      return Effect.succeed({
        _tag: "Fresh",
        body,
        ids: Arr.map(stamps, (stamp) => stamp.id),
        revisions: Arr.map(stamps, (stamp) => stamp.revision),
        tag: tagOf(response),
      });
    },
  });

/** The body's revision, else the strong `ETag`; a record without either is unexpected. */
const found = (body: Schema.Json, response: ObservedResponse): Effect.Effect<GetReply, UiError> => {
  const revision = stampOf(body).revision ?? response.etag ?? null;
  return revision === null
    ? Effect.fail(UiError.unexpected(response.status))
    : Effect.succeed({ _tag: "Found", revision, body });
};

/** 404 on the record is a tombstone; 404 on the Workspace is lost access, not a deletion. */
const gone = (error: UiError): Effect.Effect<GetReply, UiError> =>
  error._tag === "NotFound" && error.entity !== "Workspace"
    ? Effect.succeed({ _tag: "Gone", error })
    : Effect.fail(error);

/** The page's tag as sent back in `If-None-Match`: the response `ETag`, else the quoted body tag. */
const changesPage = (page: ChangeFeedPage, response: ObservedResponse): ChangesReply => ({
  _tag: "Page",
  changes: Arr.map(page.changes, ({ seq, collection, id, op, revision }) => ({
    seq,
    collection,
    id,
    op,
    revision,
  })),
  nextCursor: page.nextCursor,
  viewTag: page.viewTag,
  hasMore: page.hasMore,
  tag: tagOf(response) ?? strongTag(page.tag),
});

const changesFailure = (failure: NotModified | UiError): Effect.Effect<ChangesReply, UiError> => {
  if (failure._tag === "NotModified") return Effect.succeed({ _tag: "NotModified" });
  return isCursorMismatch(failure)
    ? Effect.succeed({ _tag: "CursorMismatch" })
    : Effect.fail(failure);
};
