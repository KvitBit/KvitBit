/** ADR-0014. Only operations with an explicit online decision reach a page. */
import type { DocumentId, ExpenseId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type { LOCAL_POLICY } from "./policy";
import { policyFor } from "./policy";
import type { CachedCollection } from "./schema";
import { aggregateKey, type ContractClient } from "./specs";

type Policy = typeof LOCAL_POLICY;
declare const edit: ContractClient["documents"]["edit"];
export type IssuedEdit = Parameters<typeof edit<"decoded-only">>[0] & { readonly status: "issued" };
declare const removePayment: ContractClient["payments"]["remove"];
type PaymentRemoval = Parameters<typeof removePayment<"decoded-only">>[0] & {
  readonly parent: { readonly expenseId: ExpenseId } | { readonly documentId: DocumentId };
};
type Approved<Group, Operations> = {
  readonly [K in keyof Operations & keyof Group as Operations[K] extends { authority: string }
    ? K
    : never]: Operations[K] extends { kind: "issued" }
    ? (request: IssuedEdit) => ReturnType<typeof edit<"decoded-only">>
    : Operations[K] extends { kind: "paymentRemoval" }
      ? (request: PaymentRemoval) => ReturnType<typeof removePayment<"decoded-only">>
      : Group[K];
};
export type OnlineClient<Client = ContractClient> = {
  readonly [G in keyof Policy & keyof Client]: Approved<Client[G], Policy[G]>;
};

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
  ["templateId", aggregateKey.template],
  ["documentId", (id: string) => aggregateKey.document({ _tag: "Server", id })],
  ["document", (id: string) => aggregateKey.document({ _tag: "Server", id })],
  ["itemId", (id: string) => aggregateKey.item({ _tag: "Server", id })],
  ["expense", (id: string) => aggregateKey.expense({ _tag: "Server", id })],
  ["expenseId", (id: string) => aggregateKey.expense({ _tag: "Server", id })],
  ["contactId", (id: string) => aggregateKey.contact({ _tag: "Server", id })],
  ["contact", (id: string) => aggregateKey.contact({ _tag: "Server", id })],
  ["bankAccountId", aggregateKey.bankMailFeed],
  ["webhookId", aggregateKey.webhook],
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

export const isReadOnly = (call: OnlineCall): boolean => {
  const kind = policyFor(call)?.kind;
  return (
    call.method === "GET" ||
    call.method === "HEAD" ||
    (call.method === "POST" && (kind === "read" || kind === "download"))
  );
};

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
    case "bankMovements":
      return "bankMovements";
    default:
      return null;
  }
};
