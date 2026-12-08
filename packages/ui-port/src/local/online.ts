/**
 * The online-only pass-through (ADR-0014 guarding layer 1). Pages reach every endpoint that is
 * not cached or queued through `LocalStore.online`, which hands them the typed client without
 * the endpoints the store owns, and refuses a write that touches an aggregate with queued edits.
 */

import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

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
  documents: ["list", "get", "createDraft", "edit", "discardDraft"],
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

/** Groups whose writes change the Workspace row or what it feeds (numbering, VAT, payments). */
const WORKSPACE_GROUPS: ReadonlySet<string> = new Set([
  "workspace",
  "branding",
  "team",
  "apiKeys",
  "connectedApps",
  "addressBooks",
]);
/** Document actions that issue, number or lock from the Workspace's settings. */
const ISSUING_GROUPS: ReadonlySet<string> = new Set(["documents", "payments", "shareLinks"]);

export interface OnlineCall {
  readonly group: string;
  readonly endpoint: string;
  readonly method: string;
  /** The endpoint's request argument (`{ params, payload, ... }`), as the page passed it. */
  readonly request: unknown;
}

const RequestIds = Schema.Struct({
  params: Schema.optional(
    Schema.Struct({
      documentId: Schema.optional(Schema.String),
      contactId: Schema.optional(Schema.String),
    }),
  ),
  payload: Schema.optional(Schema.Struct({ documentId: Schema.optional(Schema.String) })),
});
const decodeIds = Schema.decodeUnknownOption(RequestIds);

const idsOf = (call: OnlineCall) =>
  Option.match(decodeIds(call.request), {
    onNone: () => ({ documentId: undefined, contactId: undefined }),
    onSome: (ids) => ({
      documentId: ids.params?.documentId ?? ids.payload?.documentId,
      contactId: ids.params?.contactId,
    }),
  });

/**
 * The aggregates an online-only write touches (ADR-0014: "The client refuses an online-only
 * action while the document or Workspace it touches has undrained intents"). Reads touch none.
 */
export const touchedAggregates = (call: OnlineCall): ReadonlyArray<string> => {
  if (call.method === "GET" || call.method === "HEAD") return [];
  if (WORKSPACE_GROUPS.has(call.group)) return [aggregateKey.workspace];
  if (call.group === "me") return [aggregateKey.account];
  const { documentId, contactId } = idsOf(call);
  if (ISSUING_GROUPS.has(call.group)) {
    const document =
      documentId === undefined ? [] : [aggregateKey.document({ _tag: "Server", id: documentId })];
    return [...document, aggregateKey.workspace];
  }
  return contactId === undefined ? [] : [aggregateKey.contact({ _tag: "Server", id: contactId })];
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
