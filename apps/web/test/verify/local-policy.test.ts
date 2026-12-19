import { describe, expect, expectTypeOf, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import { SYNC_COLLECTIONS, WORKSPACE_LOOKUPS } from "@kvitbit/domain/contract";
import {
  COLLECTION_SCHEMAS,
  type ContractClient,
  GETTABLE_COLLECTIONS,
  INTENT_KINDS,
  INTENT_SPECS,
  LOCAL_POLICY,
  LOOKUP_SCHEMAS,
  type LocalPolicy,
  type OnlineClient,
  policyFor,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import * as Mobile from "../../../mobile/src/local/remote/reads";
import { SENDERS as mobileSenders } from "../../../mobile/src/local/remote/send";
import * as Web from "../../src/local/remote/reads";
import { SENDERS as webSenders } from "../../src/local/remote/send";
import { json, withRemote } from "../local/remote/harness";

const names = <T extends object>(record: T) =>
  Arr.map(Reflect.ownKeys(record), String).sort(Order.String);
const inventory = (groups: Readonly<Record<string, { endpoints: object }>>) =>
  Arr.flatMap(Rec.toEntries(groups), ([group, value]) =>
    Arr.map(names(value.endpoints), (endpoint) => `${group}.${endpoint}`),
  ).sort(Order.String);
const policyNames = Arr.flatMap(Rec.toEntries(LOCAL_POLICY), ([group, ops]) =>
  Arr.map(names(ops), (endpoint) => `${group}.${endpoint}`),
).sort(Order.String);
const contract = inventory(Api.groups);

const coverage = () => {
  const rows: string[] = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, Endpoint>(definition.endpoints)) {
      const decision = policyFor({ group, endpoint });
      if (decision === undefined) throw new Error(`Unclassified ${group}.${endpoint}`);
      const target =
        "collection" in decision
          ? decision.collection
          : "lookup" in decision
            ? decision.lookup
            : "intent" in decision
              ? decision.intent
              : "";
      const reason =
        "authority" in decision
          ? `${decision.authority === "server" ? "server" : `migration #${decision.issue}`} — ${decision.reason}`
          : "store";
      rows.push(
        `${group}.${endpoint} | ${op.method} | ${Str.trim(`${decision.kind} ${target}`)} | ${reason}`,
      );
    }
  }
  return Arr.join(rows, "\n");
};

type Decision = NonNullable<ReturnType<typeof policyFor>>;
const localOperation = (d: Decision): string | undefined => {
  if ("collection" in d) {
    const owner = d.collection === "priceListItems" ? "priceList" : d.collection;
    return `${owner}.${d.kind === "list" && owner === "contacts" ? "search" : d.kind}`;
  }
  if ("intent" in d)
    return Str.replace(
      "documents.editDraft",
      "documents.edit",
    )(Str.replace("account.", "me.")(d.intent));
  if (d.kind === "lookupSync") return "sync.lookups";
  if (d.kind === "templateDetail") return "templates.get";
  if (d.kind === "lookup")
    return {
      workspace: "workspace.current",
      series: "workspace.listSeries",
      bankAccounts: "workspace.listBankAccounts",
      templates: "templates.list",
      branding: "branding.getBranding",
      preferences: "me.getPreferences",
      taxProfile: "taxProfile.get",
      taxDefaults: "taxProfile.defaults",
    }[d.lookup];
  if (d.kind === "feed") return "sync.changes";
  if (d.kind === "stream") return "sync.subscribeChanges";
};

type Endpoint = Pick<typeof Api.groups.contacts.endpoints.get, "payload" | "success"> & {
  readonly method: string;
};

// HTTP alone cannot distinguish a lookup with a body from a mutation. Verify
// the read-only POSTs against their semantics independently of the snapshot.
const readPosts = new Set([
  "themes.resolve",
  "imports.inspect",
  "documents.preview",
  "documents.previewSend",
  "documents.previewCorrection",
  "documents.previewFinalInvoice",
  "reports.taxExportPreview",
  "reports.taxExport",
  "branding.previewPdf",
  "templates.previewUse",
]);

const compatible = (key: string, op: Endpoint, kind: Decision["kind"]) => {
  const read = op.method === "GET" || (op.method === "POST" && readPosts.has(key));
  const responses = Arr.fromIterable(op.success);
  if (op.payload.has("multipart/form-data"))
    return kind === "upload" && (op.method === "POST" || op.method === "PUT");
  if (Arr.some(responses, Predicate.isTagged("StreamUint8Array")))
    return read && kind === "download";
  if (
    Arr.some(
      responses,
      (schema) =>
        Predicate.isTagged(schema, "StreamSse") || Predicate.isTagged(schema, "StreamNdjson"),
    )
  )
    return op.method === "GET" && kind === "stream";
  if (read)
    return (
      kind === "read" ||
      (op.method === "GET" &&
        ["list", "get", "feed", "lookup", "lookupSync", "templateDetail"].includes(kind))
    );
  if (kind === "paymentRemoval" || key === "payments.remove")
    return kind === "paymentRemoval" && key === "payments.remove";
  if (kind === "bankMovementAllocate" || key === "bankMovements.allocate")
    return kind === "bankMovementAllocate" && key === "bankMovements.allocate";
  return ["write", "queue", "scheduled", "issued"].includes(kind);
};

const consistent = (key: string, op: Endpoint, d: Decision) => {
  const local = localOperation(d);
  if (local !== undefined && key !== local) return false;
  if ("authority" in d && Str.trim(d.reason) === "") return false;
  if ("issue" in d && !(Number.isInteger(d.issue) && d.issue > 0)) return false;
  return compatible(key, op, d.kind);
};

const bindings = () => {
  const lists: string[] = [],
    gets: string[] = [],
    lookups: string[] = [],
    intents: string[] = [],
    online: string[] = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, Endpoint>(definition.endpoints)) {
      const key = `${group}.${endpoint}`;
      const d = policyFor({ group, endpoint });
      if (d === undefined) throw new Error(key);
      if (!consistent(key, op, d)) throw new Error(`Contradictory policy for ${key}`);
      if ("authority" in d) online.push(key);
      if ("collection" in d) (d.kind === "list" ? lists : gets).push(d.collection);
      if ("lookup" in d) lookups.push(d.lookup);
      if ("intent" in d) intents.push(d.intent);
    }
  }
  return {
    lookups: lookups.sort(Order.String),
    lists: lists.sort(Order.String),
    gets: gets.sort(Order.String),
    intents: intents.sort(Order.String),
    online: online.sort(Order.String),
  };
};

const exposed = (client: OnlineClient) =>
  Arr.flatMap(Rec.toEntries<string, object>(client), ([g, ops]) =>
    Arr.map(names(ops), (k) => `${g}.${k}`),
  ).sort(Order.String);
describe("ADR-0014 operation coverage", () => {
  test("every contract operation has a reviewed policy", () => {
    expect(contract).toEqual(policyNames);
    expect(coverage()).toMatchSnapshot();
    expect(policyFor({ group: "sync", endpoint: "changes" })?.kind).toBe("feed");
    expect(policyFor({ group: "sync", endpoint: "subscribeChanges" })?.kind).toBe("stream");
    expect(policyFor({ group: "documents", endpoint: "edit" })?.kind).toBe("issued");
  });
  test("local decisions match feed, codecs and both adapter dispatch tables", () => {
    const { lists, gets, intents, lookups } = bindings();
    expect(lookups).toEqual(names(LOOKUP_SCHEMAS));
    expect(lookups).toEqual([...WORKSPACE_LOOKUPS, "preferences"].sort(Order.String));
    expect(LOCAL_POLICY.sync.lookups.kind).toBe("lookupSync");
    expect(LOCAL_POLICY.templates.get.kind).toBe("templateDetail");
    expect(lists).toEqual([...SYNC_COLLECTIONS].sort(Order.String));
    expect(lists).toEqual(names(COLLECTION_SCHEMAS));
    expect(gets).toEqual([...GETTABLE_COLLECTIONS].sort(Order.String));
    expect(intents).toEqual([...INTENT_KINDS].sort(Order.String));
    expect(intents).toEqual(names(INTENT_SPECS));
    for (const adapter of [Web, Mobile]) {
      expect(names(adapter.LISTS)).toEqual(lists);
      expect(names(adapter.GETS)).toEqual(gets);
    }
    for (const senders of [webSenders, mobileSenders]) expect(names(senders)).toEqual(intents);
  });
  test("the facade exposes exactly the approved operations", async () => {
    const client = await withRemote(() => json(500)({})).run((r) =>
      Effect.succeed(r.online(() => Effect.void)),
    );
    expect(exposed(client)).toEqual(bindings().online);
    const leaked = { ...client, contacts: { ...client.contacts, create: () => Effect.void } };
    expect(exposed(leaked)).not.toEqual(bindings().online);
  });
  test("a regenerated report cannot authorize contradictory read or file classifications", () => {
    const groups = Api.groups;
    const read = { kind: "read", authority: "server", reason: "fixture" } as const;
    expect(
      consistent("workspace.removeBankAccount", groups.workspace.endpoints.removeBankAccount, read),
    ).toBe(false);
    expect(compatible("imports.execute", groups.imports.endpoints.execute, "read")).toBe(false);
    expect(compatible("themes.resolve", groups.themes.endpoints.resolve, "write")).toBe(false);
    expect(compatible("contacts.search", groups.contacts.endpoints.search, "download")).toBe(false);
    expect(compatible("expenses.attach", groups.expenses.endpoints.attach, "write")).toBe(false);
    expect(compatible("documents.pdf", groups.documents.endpoints.pdf, "read")).toBe(false);
  });
  test("unclassified endpoints and missing mobile handlers break coverage", () => {
    type Extended = ContractClient & {
      contacts: ContractClient["contacts"] & { newOperation: () => void };
    };
    expectTypeOf<typeof LOCAL_POLICY>().not.toMatchTypeOf<LocalPolicy<Extended>>();
    expectTypeOf<OnlineClient<Extended>["contacts"]>().not.toHaveProperty("newOperation");
    expectTypeOf<
      Parameters<OnlineClient["documents"]["edit"]>[0]["status"]
    >().toEqualTypeOf<"issued">();
    expect(
      inventory({
        ...Api.groups,
        contacts: { endpoints: { ...Api.groups.contacts.endpoints, newOperation: {} } },
      }),
    ).not.toEqual(policyNames);
    const { "contacts.create": _missing, ...partial } = mobileSenders;
    expect(names(partial)).not.toEqual(bindings().intents);
  });
});
