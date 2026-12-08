/**
 * The online-only pass-through (ADR-0014 guarding layer 1). Pages reach every endpoint that is
 * not cached or queued through `LocalStore.online`, which hands them the typed client without
 * the endpoints the store owns, and refuses a write that touches an aggregate with queued edits.
 */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { CachedCollection } from "./schema";
import { aggregateKey, type ContractClient } from "./specs";

/**
 * Endpoints only the store calls: cached reads (served through `list` and `get`), queued writes
 * (through `write`) and the change feed. The runtime facade drops exactly these.
 */
export const STORE_ENDPOINTS = {
  contacts: ["search", "get", "create", "update"],
  priceList: ["list"],
  expenses: ["list", "get"],
  documents: ["list", "get", "createDraft", "discardDraft"],
  workspace: ["updateSettings"],
  branding: ["updateBranding"],
  me: ["updatePreferences"],
  sync: ["changes"],
} as const satisfies {
  readonly [G in keyof ContractClient]?: ReadonlyArray<keyof ContractClient[G]>;
};

type StoreEndpoints = typeof STORE_ENDPOINTS;

/** The typed client a page may use: every group, minus the endpoints the store owns. */
export type OnlineClient = {
  readonly [G in keyof ContractClient]: G extends keyof StoreEndpoints
    ? Omit<ContractClient[G], StoreEndpoints[G][number]>
    : ContractClient[G];
};

const OWNED: ReadonlyMap<string, ReadonlyArray<string>> = new Map(
  Rec.toEntries<string, ReadonlyArray<string>>(STORE_ENDPOINTS),
);

export const isStoreEndpoint: {
  (endpoint: string): (group: string) => boolean;
  (group: string, endpoint: string): boolean;
} = Fn.dual(
  2,
  (group: string, endpoint: string): boolean => OWNED.get(group)?.includes(endpoint) ?? false,
);

export interface OnlineCall {
  readonly group: string;
  readonly endpoint: string;
  readonly method: string;
  /** The endpoint's request argument (`{ params, payload, ... }`), as the page passed it. */
  readonly request: unknown;
}

/** What an online-only write may collide with in the outbox. */
export interface Touched {
  /** The Workspace the call names, or `null`: then every Workspace scope counts. */
  readonly workspaceId: string | null;
  readonly aggregates: ReadonlyArray<string>;
}

const NOTHING: Touched = { workspaceId: null, aggregates: [] };

/** Keys whose string values name a record; a scan finds them anywhere in the request. */
const ID_KEYS: ReadonlyMap<string, (id: string) => string> = new Map([
  ["documentId", (id: string) => aggregateKey.document({ _tag: "Server", id })],
  ["document", (id: string) => aggregateKey.document({ _tag: "Server", id })],
  ["contactId", (id: string) => aggregateKey.contact({ _tag: "Server", id })],
  ["contact", (id: string) => aggregateKey.contact({ _tag: "Server", id })],
]);
const MAX_SCAN_DEPTH = 6;

interface Scan {
  readonly workspaceIds: Array<string>;
  readonly aggregates: Array<string>;
}

const scanEntry = (scan: Scan, key: string, value: Schema.Json, depth: number): void => {
  if (Predicate.isString(value)) {
    if (key === "workspaceId") scan.workspaceIds.push(value);
    const toKey = ID_KEYS.get(key);
    if (toKey !== undefined) scan.aggregates.push(toKey(value));
    return;
  }
  scanValue(scan, value, depth + 1);
};

const isJsonArray = Schema.is(Schema.Array(Schema.Json));

const scanValue = (scan: Scan, value: Schema.Json, depth: number): void => {
  if (depth > MAX_SCAN_DEPTH || value === null) return;
  if (Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)) return;
  if (isJsonArray(value)) {
    for (const item of value) scanValue(scan, item, depth + 1);
    return;
  }
  for (const [key, entry] of Rec.toEntries(value)) scanEntry(scan, key, entry, depth);
};

/** The request as JSON; a multipart body (files) is not JSON, so then only its params count. */
const decodeRequest = Schema.decodeUnknownOption(Schema.Json);
const decodeParams = Schema.decodeUnknownOption(
  Schema.Struct({ params: Schema.optional(Schema.Json) }),
);
const requestJson = (request: OnlineCall["request"]): Schema.Json =>
  Option.getOrElse(decodeRequest(request), () =>
    Option.match(decodeParams(request), {
      onNone: () => null,
      onSome: (decoded) => decoded.params ?? null,
    }),
  );

/** Read-only POSTs (previews render without writing). */
const isReadOnly = (call: OnlineCall): boolean =>
  call.method === "GET" || call.method === "HEAD" || Str.startsWith("preview")(call.endpoint);

/**
 * The aggregates an online-only write touches (ADR-0014: "The client refuses an online-only
 * action while the document or Workspace it touches has undrained intents"). Fail closed: every
 * write touches its Workspace aggregate plus each document or contact id found in the request,
 * so a new endpoint is guarded without a table entry. `me` writes touch the account aggregate.
 */
export const touchedAggregates = (call: OnlineCall): Touched => {
  if (isReadOnly(call)) return NOTHING;
  if (call.group === "me") return { workspaceId: null, aggregates: [aggregateKey.account] };
  const scan: Scan = { workspaceIds: [], aggregates: [] };
  scanValue(scan, requestJson(call.request), 0);
  const workspaces = Arr.dedupe(scan.workspaceIds);
  return {
    workspaceId: workspaces.length === 1 ? (workspaces[0] ?? null) : null,
    aggregates: Arr.dedupe([aggregateKey.workspace, ...scan.aggregates]),
  };
};

/** The cached collection a record id lives in, for invalidation after an online write. */
export const collectionOfGroup = (group: string): CachedCollection | null => {
  switch (group) {
    case "contacts":
      return "contacts";
    case "priceList":
      return "priceListItems";
    case "expenses":
      return "expenses";
    case "documents":
    case "payments":
      return "documents";
    default:
      return null;
  }
};
