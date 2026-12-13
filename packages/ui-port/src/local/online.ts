/**
 * The online-only pass-through (ADR-0014 guarding layer 1). Pages reach every endpoint that is
 * not cached or queued through `LocalStore.online`, which hands them the typed client without
 * the endpoints the store owns, and refuses a write that touches an aggregate with queued edits.
 */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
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
  sync: ["changes", "subscribeChanges"],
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

/** What a refinement narrows to. */
type Guarded<G> = G extends Predicate.Refinement<infer _A, infer T> ? T : never;
/** A non-array object of the request: a payload struct, params, or a decoded domain value. */
type Node = Guarded<typeof Predicate.isReadonlyObject>;

const record = (scan: Scan, key: string, value: string): void => {
  if (key === "workspaceId") scan.workspaceIds.push(value);
  const toKey = ID_KEYS.get(key);
  if (toKey !== undefined) scan.aggregates.push(toKey(value));
};

/** The objects directly inside an entry: itself, or the objects of an array (one level). */
/** The objects under an entry, through nested arrays too (bounded, in case of a cycle). */
const childNodes = (entry: Node[string], depth = 0): ReadonlyArray<Node> => {
  if (Predicate.isReadonlyObject(entry)) return [entry];
  if (!Arr.isArray(entry) || depth > MAX_SCAN_DEPTH) return [];
  return Arr.flatMap(entry, (item) => childNodes(item, depth + 1));
};

/**
 * Walks the request as the page passed it (decoded values such as `BigDecimal` included, so a
 * JSON decode cannot drop a branch), collecting string ids under the known keys.
 */
const scanNode = (scan: Scan, node: Node, depth: number): void => {
  if (depth > MAX_SCAN_DEPTH) return;
  for (const [key, entry] of Rec.toEntries(node)) {
    if (Predicate.isString(entry)) record(scan, key, entry);
    for (const child of childNodes(entry)) scanNode(scan, child, depth + 1);
  }
};

const requestNode = (request: OnlineCall["request"]): Node =>
  Predicate.isReadonlyObject(request) ? request : {};

/**
 * POSTs that write nothing but carry their input as a body: the tax export sends the earlier EPO
 * files. Listed by name so any other write stays fail closed.
 */
const READ_ONLY_POSTS = {
  reports: ["taxExportPreview", "taxExport"],
} as const satisfies {
  readonly [G in keyof ContractClient]?: ReadonlyArray<keyof ContractClient[G]>;
};
const READ_ONLY_POST_NAMES: ReadonlyMap<string, ReadonlyArray<string>> = new Map(
  Rec.toEntries<string, ReadonlyArray<string>>(READ_ONLY_POSTS),
);

/** Reads, previews (they render without writing) and the read-only POSTs listed above. */
export const isReadOnly = (call: OnlineCall): boolean =>
  call.method === "GET" ||
  call.method === "HEAD" ||
  Str.startsWith("preview")(call.endpoint) ||
  (READ_ONLY_POST_NAMES.get(call.group)?.includes(call.endpoint) ?? false);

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
  scanNode(scan, requestNode(call.request), 0);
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
