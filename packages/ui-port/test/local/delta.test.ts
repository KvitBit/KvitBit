import { expect, test } from "bun:test";
import { ContactId } from "@kvitbit/domain/contract";
import { pragueDate } from "@kvitbit/domain/engines";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  type CachedList,
  CachePlanner,
  type CollectionProgress,
  emptyCache,
  emptyPlan,
  type LocalRemoteService,
} from "../../src/local";
import { Backfill } from "../../src/local/engine/backfill";
import { repairDelta } from "../../src/local/engine/delta";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, USER, WS } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS, userId: USER } as const;
const CX = ContactId.make("01932f5e-7b6a-7c3d-8e9f-000000000011");
const CY = ContactId.make("01932f5e-7b6a-7c3d-8e9f-000000000012");
const initial = {
  id: CX,
  revision: 1,
  name: "Acme",
  archived: false,
  roles: ["customer" as const] as const,
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [] as const,
  phone: null,
  note: null,
  registryFetchedAt: null,
  defaults: {},
};
const other = { ...initial, id: CY, name: "Beta" };
const marker: CollectionProgress = {
  collection: "contacts",
  tag: "old",
  cursor: null,
  pending: [],
  delta: null,
  storedAt: 1,
  stale: false,
};
const pageBase: Omit<CachedList, "key" | "ids" | "body"> = {
  collection: "contacts",
  tag: "old",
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
    putProgress: marker,
  });
  const first = CachePlanner.applyCachePlan(base, edit);
  const previous = first.progress.get("contacts") ?? null;
  expect(previous?.stale).toBe(true);
  const later = CachePlanner.applyCachePlan(first, edit);
  const repair = CachePlanner.readAt(
    {
      ...emptyPlan,
      backfill: "page",
      progressAfter: { collection: "contacts", previous },
      putProgress: marker,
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
        ...CachePlanner.planRecord("contacts", CY, 1, other, 1),
        putProgress: marker,
        putLists: [
          { ...pageBase, key: first, ids: [CX], body: { items: [initial], nextCursor: "next" } },
          { ...pageBase, key: second, ids: [CY], body: { items: [other], nextCursor: null } },
        ],
      });
      const updated = { ...other, revision: 2, note: "updated" };
      server.contacts.set(CY, { revision: 2, body: updated });
      server.feed.push({ seq: 1, collection: "contacts", id: CY, revision: 2, op: "upsert" });
      const next = yield* Fake.openTab(origin, server, clock);
      const calls: string[] = [];
      const remote: LocalRemoteService = {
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
      const session = LocalEngineTesting.makeSession(engine);
      yield* session.activate(USER);
      yield* session.sync(WS);
      yield* LocalEngineTesting.tick(engine);
      yield* LocalEngineTesting.tick(engine);
      server.up = false;
      const contacts = yield* LocalEngineTesting.makeStore(engine).list({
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
    calls: [CY],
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
  variableSymbol: "20260001",
  issuedOn,
  total: "200",
  currency: "CZK",
  category: null,
  tags: ["travel"],
  attachments: [{ name: "receipt" }],
  payment: { settlement: "paid" },
};
const movement = {
  id: "x",
  revision: 2,
  bankAccountId: "01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e5a",
  bankProvider: "fio",
  direction: "in",
  amount: { amount: "1000", currency: "CZK" },
  allocatedAmount: { amount: "1000", currency: "CZK" },
  ignoredAmount: { amount: "0", currency: "CZK" },
  remainingAmount: { amount: "0", currency: "CZK" },
  bookedOn: issuedOn,
  variableSymbol: "20260001",
  counterpartyAccount: "123456/2010",
  counterpartyName: "Acme",
  message: "Invoice 1",
  status: "matched",
  reviewReason: null,
  linkedCount: 1,
  primaryTargetLabel: "2026-0001",
  createdAt: "2026-01-03T10:00:00Z",
  updatedAt: "2026-01-03T10:05:00Z",
  constantSymbol: "0308",
  specificSymbol: null,
  providerRef: "fio-123",
  ignoreReason: null,
  allocations: [],
  candidates: [],
  possibleDuplicate: null,
};

const maintain = Effect.fn("Test.maintain")(function* (
  collection: "documents" | "expenses" | "bankMovements",
  body: typeof invoice | typeof expense | typeof movement,
  oldDate = issuedOn,
) {
  const { tab } = yield* setup();
  yield* tab.session.sync(WS);
  const storage = yield* tab.engine.persistence.open(scope);
  const key = CachePlanner.listKey(CachePlanner.defaultQuery(collection));
  const items = [
    collection === "bankMovements"
      ? { id: "x", revision: 1, bookedOn: oldDate }
      : { id: "x", revision: 1, issuedOn: oldDate },
  ];
  const now = yield* tab.engine.clock.now;
  const validForDate = collection === "documents" ? pragueDate(now) : null;
  yield* storage.commitCache({
    ...emptyPlan,
    putProgress: { ...marker, collection, validForDate },
    putLists: [
      { ...pageBase, collection, key, ids: ["x"], validForDate, body: { items, nextCursor: null } },
    ],
  });
  yield* storage.commitCache({
    ...CachePlanner.planRecord(collection, "x", 2, body, 2),
    staleLists: [collection],
  });
  const calls: string[] = [];
  const remote: LocalRemoteService = {
    ...tab.engine.remote,
    list: (...args) => {
      calls.push(args[1]);
      return tab.engine.remote.list(...args);
    },
  };
  yield* LocalEngineTesting.tick({ ...tab.engine, remote });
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
          supplierContactId: null,
          supplierName: "Supplier",
          supplierDocumentNumber: null,
          variableSymbol: "20260001",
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

test("a confirmed bank movement update refreshes its summary without detail-only fields", async () => {
  expect(await run(maintain("bankMovements", movement))).toEqual({
    calls: [],
    stale: false,
    body: {
      items: [
        {
          id: "x",
          revision: 2,
          bankAccountId: movement.bankAccountId,
          bankProvider: "fio",
          direction: "in",
          amount: movement.amount,
          allocatedAmount: movement.allocatedAmount,
          ignoredAmount: movement.ignoredAmount,
          remainingAmount: movement.remainingAmount,
          bookedOn: issuedOn,
          variableSymbol: "20260001",
          counterpartyAccount: "123456/2010",
          counterpartyName: "Acme",
          message: "Invoice 1",
          status: "matched",
          reviewReason: null,
          linkedCount: 1,
          primaryTargetLabel: "2026-0001",
          createdAt: movement.createdAt,
          updatedAt: movement.updatedAt,
        },
      ],
      nextCursor: null,
    },
  });
  expect((await run(maintain("bankMovements", movement, "2025-01-01"))).calls).toEqual([
    "bankMovements",
  ]);
});

test("a changed invoice sort key requires the server's page boundaries", async () => {
  expect((await run(maintain("documents", invoice, "2025-01-01"))).calls).toEqual(["documents"]);
});

test("a create needs a list read, and a concurrent edit silently retries the rejected page", async () => {
  await run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* tab.session.sync(WS);
      const storage = yield* tab.engine.persistence.open(scope);
      const create = {
        ...CachePlanner.planRecord("contacts", "x", 1, initial, 1),
        staleLists: ["contacts"],
      } as const;
      yield* storage.commitCache(create);
      server.contacts.set("x", { revision: 1, body: initial });
      let requests = 0;
      const remote: LocalRemoteService = {
        ...tab.engine.remote,
        list: (...args) =>
          tab.engine.remote.list(...args).pipe(
            Effect.tap(() => {
              requests += 1;
              if (requests !== 1) return Effect.void;
              server.contacts.set("x", { revision: 2, body: { ...initial, revision: 2 } });
              return storage.commitCache(edit).pipe(Effect.orDie);
            }),
          ),
      };
      const job: Backfill = {
        engine: { ...tab.engine, remote },
        storage,
        scope,
        generation: yield* Ref.get(tab.engine.push.sessionGeneration),
        request: (request) => request,
      };
      const retry = yield* Backfill.batch(job, "0");
      const status = yield* SubscriptionRef.get(tab.engine.status);
      expect({ requests, retry, state: status.backfill }).toEqual({
        requests: 1,
        retry: true,
        state: "incomplete",
      });
      const more = yield* Backfill.batch(job, "0");
      expect(more).toBe(false);
      const page = yield* storage.readList(
        "contacts",
        CachePlanner.listKey(CachePlanner.defaultQuery("contacts")),
      );
      expect(Option.getOrThrow(page).body).toEqual({
        items: [{ ...initial, revision: 2 }],
        nextCursor: null,
      });
    }),
  );
});

for (const reason of ["renamed", "anchor", "stale", "raced", "different tag"] as const) {
  test(`cannot restore an invalid contact page from a delta: ${reason}`, async () => {
    await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const storage = yield* tab.engine.persistence.open(scope);
        const key = CachePlanner.listKey(CachePlanner.defaultQuery("contacts"));
        const nextCursor = reason === "anchor" ? "more" : null;
        const first = {
          ...pageBase,
          key,
          tag: reason === "different tag" ? "different" : marker.tag,
          ids: ["x"],
          body: { items: [initial], nextCursor },
        };
        const last = {
          ...pageBase,
          key: CachePlanner.listKey(CachePlanner.defaultQuery("contacts", "more")),
          ids: ["y"],
          body: { items: [other], nextCursor: null },
        };
        yield* storage.commitCache({ ...emptyPlan, putProgress: marker, putLists: [first, last] });
        yield* storage.commitCache({
          ...edit,
          putRecords: [
            {
              collection: "contacts",
              id: "x",
              revision: 2,
              storedAt: 2,
              body: {
                ...initial,
                name: reason === "renamed" ? "Other" : initial.name,
                revision: 2,
              },
              stale: reason === "stale",
              raced: reason === "raced",
            },
          ],
        });
        const saved = yield* storage.readProgress("contacts");
        const repaired = yield* repairDelta(storage, Option.getOrThrow(saved), 3);
        expect(repaired).toBeUndefined();
      }),
    );
  });
}
