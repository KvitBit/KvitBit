import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { type CachedCollection, CachePlanner, EMPTY_SNAPSHOT } from "../../src/local";
import { Fake, run, setup, USER, WS } from "./support";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

const field = (name: "name" | "id") => {
  const decode = Schema.decodeUnknownOption(Schema.Struct({ [name]: Schema.String }));
  return (rows: ReadonlyArray<unknown>) =>
    Arr.map(rows, (row) =>
      decode(row).pipe(
        Option.map((fields) => fields[name]),
        Option.getOrNull,
      ),
    );
};
const named = field("name");
const ids = field("id");

/** Stores one list page under `query`'s key, as a read-through or the bootstrap would. */
const seed = (
  tab: Effect.Success<ReturnType<typeof setup>>["tab"],
  collection: CachedCollection,
  query: Readonly<Record<string, string | number>>,
  body: Schema.Json,
) =>
  Effect.gen(function* () {
    const now = yield* tab.engine.clock.now;
    const storage = yield* tab.engine.persistence.open(scope);
    yield* storage.commitCache(
      CachePlanner.planList(
        collection,
        CachePlanner.listKey(query),
        { _tag: "Fresh", body, ids: [], revisions: [], tag: null },
        now,
      ),
    );
  });

describe("LocalStore.snapshot", () => {
  test("serves the synced contacts and queued creates offline, without a request", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Řezník s.r.o.");
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Acme");
        yield* tab.session.sync(WS);
        server.up = false;
        yield* Ref.set(origin.online, false);
        const queued = yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Offline Ltd" },
        });
        const sent = server.sent.length;
        yield* Ref.set(tab.engine.active, new Set());
        const snapshot = yield* tab.store.snapshot(WS);
        const active = yield* Ref.get(tab.engine.active);
        return { queued: queued._tag, snapshot, requests: server.sent.length - sent, active };
      }),
    );
    expect(result.queued).toBe("Queued");
    expect(named(result.snapshot.contacts)).toEqual(["Řezník s.r.o.", "Acme"]);
    expect(
      Arr.map(result.snapshot.pendingCreates, (p) => [
        p._tag,
        p._tag === "Contact" ? named([p.input])[0] : null,
      ]),
    ).toEqual([["Contact", "Offline Ltd"]]);
    expect(result.requests).toBe(0);
    // The fake server bootstraps contacts and documents only.
    expect(result.snapshot.incomplete).toEqual(["expenses", "priceListItems"]);
    // A snapshot is read-only: it does not enrol the Workspace in the periodic sync.
    expect(result.active.size).toBe(0);
  });

  test("follows stored cursors across pages and reads every cached collection", async () => {
    const D1 = "01932f5e-7b6a-7c3d-8e9f-000000000d01";
    const D2 = "01932f5e-7b6a-7c3d-8e9f-000000000d02";
    const E1 = "01932f5e-7b6a-7c3d-8e9f-000000000e01";
    const P1 = "01932f5e-7b6a-7c3d-8e9f-000000000f01";
    const C = "01932f5e-7b6a-7c3d-8e9f-000000000001";
    const snapshot = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const doc = (id: string, number: string) => ({
          id,
          kind: "invoice",
          number,
          status: "issued",
          locked: false,
          settlement: "unpaid",
          overdue: false,
          revision: 1,
          contact: { id: C, name: "Acme" },
          issuedOn: "2026-01-01",
          dueOn: "2026-01-15",
          total: { amount: "1000", currency: "CZK" },
        });
        yield* seed(
          tab,
          "documents",
          { limit: 100 },
          { items: [doc(D1, "2026-001")], nextCursor: "p2" },
        );
        yield* seed(
          tab,
          "documents",
          { limit: 100, cursor: "p2" },
          {
            items: [doc(D2, "2026-002")],
            nextCursor: null,
          },
        );
        yield* seed(
          tab,
          "expenses",
          { limit: 100 },
          {
            items: [
              {
                id: E1,
                revision: 1,
                status: "complete",
                supplierContactId: null,
                supplierName: "Shell",
                supplierDocumentNumber: null,
                variableSymbol: null,
                issuedOn: null,
                total: null,
                currency: null,
                category: null,
                tags: [],
                attachments: 0,
                settlement: "unpaid",
              },
            ],
            nextCursor: null,
          },
        );
        yield* seed(tab, "priceListItems", {}, [
          {
            id: P1,
            name: "Hodina práce",
            description: null,
            unit: null,
            unitPrice: "1000",
            currency: "CZK",
            vat: null,
            archived: false,
            revision: 1,
          },
        ]);
        return yield* tab.store.snapshot(WS);
      }),
    );
    expect(ids(snapshot.documents)).toEqual([D1, D2]);
    expect(snapshot.expenses).toHaveLength(1);
    expect(named(snapshot.priceListItems)).toEqual(["Hodina práce"]);
    expect(snapshot.contacts).toEqual([]);
    expect(snapshot.incomplete).toEqual(["contacts"]);
  });

  test("a page that points at a missing page is incomplete, keeping what it read", async () => {
    const E1 = "01932f5e-7b6a-7c3d-8e9f-000000000e01";
    const snapshot = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        yield* seed(
          tab,
          "expenses",
          { limit: 100 },
          {
            items: [
              {
                id: E1,
                revision: 1,
                status: "complete",
                supplierContactId: null,
                supplierName: null,
                supplierDocumentNumber: null,
                variableSymbol: null,
                issuedOn: null,
                total: null,
                currency: null,
                category: null,
                tags: [],
                attachments: 0,
                settlement: "unpaid",
              },
            ],
            nextCursor: "p2",
          },
        );
        return yield* tab.store.snapshot(WS);
      }),
    );
    expect(ids(snapshot.expenses)).toEqual([E1]);
    expect(snapshot.incomplete).toContain("expenses");
  });

  test("a feed tombstone drops the contact page: the snapshot reports contacts incomplete", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Řezník s.r.o.");
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Acme");
        yield* tab.session.sync(WS);
        const before = yield* tab.store.snapshot(WS);
        Fake.serverDelete(server, "01932f5e-7b6a-7c3d-8e9f-000000000001");
        yield* tab.session.sync(WS);
        const after = yield* tab.store.snapshot(WS);
        return { before, after };
      }),
    );
    expect(named(result.before.contacts)).toEqual(["Řezník s.r.o.", "Acme"]);
    expect(result.before.incomplete).not.toContain("contacts");
    expect(ids(result.after.contacts)).not.toContain("01932f5e-7b6a-7c3d-8e9f-000000000001");
    expect(result.after.incomplete).toContain("contacts");
  });

  test("paused (lost session): the empty snapshot, without reading storage", async () => {
    const snapshot = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        yield* Ref.update(tab.engine.session, (state) => ({ ...state, paused: true }));
        return yield* tab.store.snapshot(WS);
      }),
    );
    expect(snapshot).toEqual(EMPTY_SNAPSHOT);
  });

  test("an undecodable page ends the walk without failing the snapshot", async () => {
    const snapshot = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        yield* seed(tab, "expenses", { limit: 100 }, { items: [{ id: "e-1" }], nextCursor: null });
        yield* seed(tab, "priceListItems", {}, { not: "an array" });
        return yield* tab.store.snapshot(WS);
      }),
    );
    expect(snapshot.expenses).toEqual([]);
    expect(snapshot.priceListItems).toEqual([]);
    expect(snapshot.incomplete).toEqual(["contacts", "documents", "expenses", "priceListItems"]);
  });

  test("signed out: the empty snapshot", async () => {
    const snapshot = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        yield* tab.session.signOut("discardUnsynced");
        return yield* tab.store.snapshot(WS);
      }),
    );
    expect(snapshot).toEqual(EMPTY_SNAPSHOT);
  });
});
