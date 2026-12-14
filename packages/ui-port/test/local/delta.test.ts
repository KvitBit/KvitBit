import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  type CachedList,
  CachePlanner,
  emptyCache,
  emptyPlan,
  LocalEngine,
  type LocalRemoteShape,
} from "../../src/local";
import { Fake, run, setup, USER, WS } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS, userId: USER } as const;
const initial = {
  id: "x",
  revision: 1,
  name: "Acme",
  archived: false,
  roles: ["customer"],
  ico: null,
  dic: null,
  billingEmails: [],
  defaults: {},
};
const other = { ...initial, id: "y", name: "Beta" };
const marker: CachedList = {
  collection: "contacts",
  key: CachePlanner.backfillKey,
  tag: "old",
  body: { cursor: null, pending: [] },
  ids: [],
  storedAt: 1,
  stale: false,
};
const edit = {
  ...CachePlanner.planRecord("contacts", "x", 2, { ...initial, revision: 2 }, 2),
  staleLists: ["contacts"],
} as const;

test("another edit of the same record at the same feed head cancels a late repair", () => {
  const base = CachePlanner.applyCachePlan(emptyCache, {
    ...CachePlanner.planCheckpoint("head", null, 1),
    putLists: [marker],
  });
  const first = CachePlanner.applyCachePlan(base, edit);
  const previous = first.lists.get(CachePlanner.recordKey("contacts", marker.key)) ?? null;
  expect(previous?.stale).toBe(true);
  const later = CachePlanner.applyCachePlan(first, edit);
  const repair = CachePlanner.readAt(
    {
      ...emptyPlan,
      backfill: "page",
      progressAfter: { collection: "contacts", key: marker.key, previous },
      putLists: [marker],
    },
    "head",
  );
  expect(CachePlanner.applyCachePlan(later, repair)).toEqual(later);
});

test("reopening a completed cache fetches just the edited contact and keeps both pages offline", async () => {
  const result = await run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      yield* tab.session.sync(WS);
      const storage = yield* tab.engine.persistence.open(scope);
      const first = CachePlanner.listKey(CachePlanner.defaultQuery("contacts"));
      const second = CachePlanner.listKey(CachePlanner.defaultQuery("contacts", "next"));
      yield* storage.commitCache({
        ...CachePlanner.planRecord("contacts", "y", 1, other, 1),
        putLists: [
          marker,
          { ...marker, key: first, ids: ["x"], body: { items: [initial], nextCursor: "next" } },
          { ...marker, key: second, ids: ["y"], body: { items: [other], nextCursor: null } },
        ],
      });
      const updated = { ...other, revision: 2, note: "updated" };
      server.contacts.set("y", { revision: 2, body: updated });
      server.feed.push({ seq: 1, collection: "contacts", id: "y", revision: 2, op: "upsert" });
      const next = yield* Fake.openTab(origin, server, clock);
      const calls: string[] = [];
      const remote: LocalRemoteShape = {
        ...next.engine.remote,
        list: (...args) => {
          calls.push(args[1]);
          return next.engine.remote.list(...args);
        },
        get: (...args) => {
          calls.push(args[2]);
          return next.engine.remote.get(...args);
        },
      };
      const engine = { ...next.engine, remote };
      const session = LocalEngine.makeSession(engine);
      yield* session.activate(USER);
      yield* session.sync(WS);
      yield* LocalEngine.tick(engine);
      yield* LocalEngine.tick(engine);
      server.up = false;
      const contacts = yield* LocalEngine.makeStore(engine).list({
        collection: "contacts",
        workspaceId: WS,
        query: {},
        localAll: true,
      });
      return {
        calls,
        items: contacts.value.items,
        source: contacts.source,
        status: (yield* SubscriptionRef.get(engine.status)).backfill,
      };
    }),
  );
  expect(result).toEqual({
    calls: ["y"],
    items: [initial, { ...other, revision: 2, note: "updated" }],
    source: "cache",
    status: "complete",
  });
});

const issuedOn = "2026-01-03";
const invoice = {
  id: "x",
  revision: 2,
  kind: "invoice",
  status: "issued",
  number: "1",
  locked: false,
  overdue: false,
  settlement: "paid",
  contact: { contactId: "party", name: "Acme", private: "omit" },
  dates: { issuedOn, dueOn: "2026-01-17", taxableSupplyOn: null },
  totals: { gross: { currency: "CZK", amount: "20" } },
};
const expense = {
  id: "x",
  revision: 2,
  status: "complete",
  supplier: { name: "Supplier" },
  supplierDocumentNumber: null,
  issuedOn,
  total: "200",
  currency: "CZK",
  category: null,
  tags: ["travel"],
  attachments: [{ name: "receipt" }],
  payment: { settlement: "paid" },
};

const maintain = Effect.fn("Test.maintain")(function* (
  collection: "documents" | "expenses",
  body: typeof invoice | typeof expense,
  oldDate = issuedOn,
) {
  const { tab } = yield* setup();
  yield* tab.session.sync(WS);
  const storage = yield* tab.engine.persistence.open(scope);
  const key = CachePlanner.listKey(CachePlanner.defaultQuery(collection));
  const items = [{ id: "x", revision: 1, issuedOn: oldDate }];
  yield* storage.commitCache({
    ...emptyPlan,
    putLists: [
      { ...marker, collection },
      { ...marker, collection, key, ids: ["x"], body: { items, nextCursor: null } },
    ],
  });
  yield* storage.commitCache({
    ...CachePlanner.planRecord(collection, "x", 2, body, 2),
    staleLists: [collection],
  });
  const calls: string[] = [];
  const remote: LocalRemoteShape = {
    ...tab.engine.remote,
    list: (...args) => {
      calls.push(args[1]);
      return tab.engine.remote.list(...args);
    },
  };
  yield* LocalEngine.tick({ ...tab.engine, remote });
  const page = yield* storage.readList(collection, key);
  const saved = Option.getOrThrow(page);
  return { calls, body: saved.body, stale: saved.stale };
});

test("a confirmed invoice edit updates the offline summary without copying private detail fields", async () => {
  expect(await run(maintain("documents", invoice))).toEqual({
    calls: [],
    stale: false,
    body: {
      items: [
        {
          id: "x",
          revision: 2,
          kind: "invoice",
          status: "issued",
          number: "1",
          locked: false,
          overdue: false,
          settlement: "paid",
          issuedOn,
          dueOn: "2026-01-17",
          contact: { id: "party", name: "Acme" },
          total: invoice.totals.gross,
        },
      ],
      nextCursor: null,
    },
  });
});

test("a confirmed expense edit refreshes payment and attachment summaries locally", async () => {
  expect(await run(maintain("expenses", expense))).toEqual({
    calls: [],
    stale: false,
    body: {
      items: [
        {
          id: "x",
          revision: 2,
          status: "complete",
          supplierName: "Supplier",
          supplierDocumentNumber: null,
          issuedOn,
          total: "200",
          currency: "CZK",
          category: null,
          tags: ["travel"],
          attachments: 1,
          settlement: "paid",
        },
      ],
      nextCursor: null,
    },
  });
});

test("a changed invoice sort key requires the server's page boundaries", async () => {
  expect((await run(maintain("documents", invoice, "2025-01-01"))).calls).toEqual(["documents"]);
});
