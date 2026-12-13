import { describe, expect, expectTypeOf, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import { SYNC_COLLECTIONS } from "@kvitbit/domain/contract";
import {
  COLLECTION_SCHEMAS,
  type ContractClient,
  GETTABLE_COLLECTIONS,
  INTENT_KINDS,
  INTENT_SPECS,
  LOCAL_POLICY,
  type LocalPolicy,
  type OnlineClient,
  policyFor,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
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
    for (const [endpoint, op] of Rec.toEntries<string, { method: string }>(definition.endpoints)) {
      const decision = policyFor({ group, endpoint });
      if (decision === undefined) throw new Error(`Unclassified ${group}.${endpoint}`);
      const target =
        "collection" in decision
          ? decision.collection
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
const localOperation = (d: Decision) => {
  if ("collection" in d) {
    const owner = d.collection === "priceListItems" ? "priceList" : d.collection;
    return `${owner}.${d.kind === "list" && owner === "contacts" ? "search" : d.kind}`;
  }
  if ("intent" in d)
    return Str.replace(
      "documents.editDraft",
      "documents.edit",
    )(Str.replace("account.", "me.")(d.intent));
  if (d.kind === "feed") return "sync.changes";
  if (d.kind === "stream") return "sync.subscribeChanges";
  return undefined;
};

const consistent = (key: string, method: string, d: Decision) => {
  const local = localOperation(d);
  if (local !== undefined && key !== local) return false;
  if ("authority" in d && Str.trim(d.reason) === "") return false;
  if ("issue" in d && !(Number.isInteger(d.issue) && d.issue > 0)) return false;
  if (method === "GET") return !["queue", "issued", "upload", "write"].includes(d.kind);
  return !["list", "get", "feed", "stream"].includes(d.kind);
};

const bindings = () => {
  const lists: string[] = [],
    gets: string[] = [],
    intents: string[] = [],
    online: string[] = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, { method: string }>(definition.endpoints)) {
      const key = `${group}.${endpoint}`;
      const d = policyFor({ group, endpoint });
      if (d === undefined) throw new Error(key);
      if (!consistent(key, op.method, d)) throw new Error(`Contradictory policy for ${key}`);
      if ("authority" in d) online.push(key);
      if ("collection" in d) (d.kind === "list" ? lists : gets).push(d.collection);
      if ("intent" in d) intents.push(d.intent);
    }
  }
  return {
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
    const { lists, gets, intents } = bindings();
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
  test("unclassified endpoints and missing mobile handlers break coverage", () => {
    type Extended = ContractClient & {
      contacts: ContractClient["contacts"] & { newOperation: () => void };
    };
    expectTypeOf<typeof LOCAL_POLICY>().not.toMatchTypeOf<LocalPolicy<Extended>>();
    expectTypeOf<OnlineClient["contacts"]>().not.toHaveProperty("newOperation");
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
