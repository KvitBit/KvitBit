import { expect, test } from "bun:test";
import { IdempotencyKey } from "@kvitbit/api-contract";
import { PriceListItemInput } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";
import { type Reply, type ScopeStorage, touchedAggregates } from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, USER, WS, WS2 } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS } as const;
const CAPTURE_ID = "01932f5e-7b6a-7c3d-8e9f-0000000000c1";
const expenseOk = (id: string, revision: number): Reply => ({
  _tag: "Ok",
  id,
  revision,
  body: {
    id,
    revision,
    status: "incomplete",
    supplier: null,
    supplierDocumentNumber: null,
    variableSymbol: null,
    issuedOn: null,
    taxableSupplyOn: null,
    dueOn: null,
    currency: null,
    total: null,
    vat: null,
    totals: null,
    selfAssessed: [],
    fx: null,
    totalCzk: null,
    deductibility: "full",
    deductibleVat: null,
    deductibleVatCzk: null,
    category: null,
    tags: [],
    note: "first",
    attachments: [],
    payment: { settlement: "unpaid", paid: null, payments: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
});
const ok = (id: string, revision: number): Reply => ({
  _tag: "Ok",
  id,
  revision,
  body: { id, revision, status: "incomplete" },
});
const stale: Reply = { _tag: "Http", status: 412, code: null, lostWorkspace: false };
const item = (name: string) => PriceListItemInput.make({ name });
const receipt = { status: "incomplete", note: "first" } as const;

test("restart preserves a price edit behind its create and a lost reply reuses the key", async () => {
  await run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      yield* Ref.set(origin.online, false);
      const created = yield* tab.store.write("priceList.create", {
        workspaceId: WS,
        payload: item("first"),
      });
      if (created._tag !== "Queued") return yield* Effect.die("expected queued create");
      const pending = { pendingIntentId: created.intent.id };
      const wrong = yield* tab.store.write("expenses.edit", {
        workspaceId: WS,
        expenseId: pending,
        expectedRevision: null,
        payload: receipt,
      });
      expect(wrong._tag).toBe("Rejected");
      yield* tab.store.write("priceList.update", {
        workspaceId: WS,
        itemId: pending,
        expectedRevision: null,
        payload: item("second"),
      });
      const restored = yield* Fake.openTab(origin, server, clock);
      yield* restored.session.activate(USER);
      const otherWorkspace = yield* restored.store.outbox({ ...scope, workspaceId: WS2 });
      expect(otherWorkspace).toEqual([]);
      const pendingRows = yield* restored.store.outbox(scope);
      expect(pendingRows).toHaveLength(2);
      server.next.push({ _tag: "Network" }, ok("item", 4), stale);
      yield* Ref.set(origin.online, true);
      yield* LocalEngineTesting.drainAll(restored.engine);
      yield* clock.advance(60000);
      yield* LocalEngineTesting.drainAll(restored.engine);
      expect(Arr.map(server.sent, (row) => row.kind)).toEqual([
        "priceList.create",
        "priceList.create",
        "priceList.update",
      ]);
      expect(server.sent[1]?.requestKey).toBe(created.intent.requestKey);
      const [edit] = yield* restored.store.outbox(scope);
      expect(edit).toMatchObject({
        aggregate: "item:item",
        expectedRevision: 4,
        target: { _tag: "Server", id: "item" },
        state: { _tag: "Stale" },
        payload: { name: "second" },
      });
      if (edit !== undefined) yield* restored.store.discard(scope, edit.id);
      const afterDiscard = yield* restored.store.outbox(scope);
      expect(afterDiscard).toEqual([]);
    }),
  );
});

test("expense edits preserve user input on conflict until explicit retry", async () => {
  await run(
    Effect.gen(function* () {
      const { tab, origin, server } = yield* setup();
      yield* Ref.set(origin.online, false);
      const created = yield* tab.store.write("expenses.record", {
        workspaceId: WS,
        payload: receipt,
      });
      if (created._tag !== "Queued") return yield* Effect.die("expected queued create");
      yield* tab.store.write("expenses.edit", {
        workspaceId: WS,
        expenseId: { pendingIntentId: created.intent.id },
        expectedRevision: null,
        payload: { note: "second" },
      });
      server.next.push(ok("expense", 5), stale);
      yield* Ref.set(origin.online, true);
      yield* LocalEngineTesting.drainAll(tab.engine);
      const [edit] = yield* tab.store.outbox(scope);
      expect(edit).toMatchObject({
        aggregate: "expense:expense",
        expectedRevision: 5,
        state: { _tag: "Stale" },
        payload: { note: "second" },
      });
      server.next.push(ok("expense", 7));
      if (edit !== undefined) yield* tab.store.resolve(scope, edit.id, 6);
      yield* LocalEngineTesting.drainAll(tab.engine);
      expect(server.sent.at(-1)?.expectedRevision).toBe(6);
      if (edit === undefined) return yield* Effect.die("expected expense edit");
      const acknowledged = yield* tab.store.confirmation(scope, edit.id);
      expect(acknowledged).toEqual({ id: "expense", revision: 7 });
      const other = yield* tab.store.confirmation({ ...scope, workspaceId: WS2 }, edit.id);
      expect(other).toBeNull();
      yield* tab.session.onSessionLost;
      const paused = yield* tab.store.confirmation(scope, edit.id);
      expect(paused).toBeNull();
      const afterRetry = yield* tab.store.outbox(scope);
      expect(afterRetry).toEqual([]);
    }),
  );
});

test("only the capture job retries its create, including after a lost reply", async () => {
  await run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      const key = IdempotencyKey.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e5f");
      const request = {
        params: { workspaceId: WS },
        headers: { "idempotency-key": key },
        payload: receipt,
      };
      server.next.push({ _tag: "Network" }, expenseOk(CAPTURE_ID, 1));
      const lost = yield* Effect.flip(tab.store.recordForCapture(request));
      expect(lost).toBeDefined();
      const outbox = yield* tab.store.outbox(scope);
      expect(outbox).toEqual([]);
      const confirmed = yield* tab.store.recordForCapture(request);
      expect(confirmed).toMatchObject({ id: CAPTURE_ID });
      expect(Arr.map(server.sent, (row) => row.requestKey)).toEqual([key, key]);
      yield* tab.session.onSessionLost;
      const paused = yield* Effect.flip(tab.store.recordForCapture(request));
      expect(paused).toBeDefined();
      expect(server.sent).toHaveLength(2);
    }),
  );
});

test("archive, removal and expense payments guard their record aggregates", () => {
  const touched = (group: string, endpoint: string, request: Schema.Json) =>
    touchedAggregates({ group, endpoint, method: "POST", request }).aggregates;
  expect(touched("priceList", "archive", { params: { itemId: "i" } })).toContain("item:i");
  expect(touched("expenses", "remove", { params: { expenseId: "e" } })).toContain("expense:e");
  expect(touched("payments", "record", { payload: { target: { expense: "e" } } })).toContain(
    "expense:e",
  );
});

for (const price of [true, false]) {
  test(`a peer drains the ${price ? "price" : "expense"} chain between editor lookup and admission`, async () => {
    await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const peer = yield* Fake.openTab(origin, server, clock);
        yield* peer.session.activate(USER);
        // Let activation finish its initial drain before staging offline work.
        yield* Effect.yieldNow;
        yield* Ref.set(origin.online, false);
        const created = yield* price
          ? tab.store.write("priceList.create", { workspaceId: WS, payload: item("first") })
          : tab.store.write("expenses.record", { workspaceId: WS, payload: receipt });
        if (created._tag !== "Queued") return yield* Effect.die("expected queued create");
        const pending = { pendingIntentId: created.intent.id };
        const save = (afterIntentId: string, note: string) =>
          price
            ? tab.store.write("priceList.update", {
                workspaceId: WS,
                itemId: pending,
                expectedRevision: null,
                afterIntentId,
                payload: item(note),
              })
            : tab.store.write("expenses.edit", {
                workspaceId: WS,
                expenseId: pending,
                expectedRevision: null,
                afterIntentId,
                payload: { note },
              });
        // The 200-entry history will retain the follower but evict the create.
        const intervening = Arr.range(1, 199);
        yield* Effect.forEach(
          intervening,
          () => tab.store.write("expenses.record", { workspaceId: WS, payload: receipt }),
          { discard: true, concurrency: 1 },
        );
        const edited = yield* save(created.intent.id, "second");
        if (edited._tag !== "Queued") return yield* Effect.die("expected queued edit");
        const before = yield* tab.store.confirmation(scope, edited.intent.id);
        expect(before).toBeNull();
        const next = save(edited.intent.id, "third");
        server.next.push(
          ok("record", 1),
          ...Arr.map(intervening, (n) => ok(`other-${n}`, 1)),
          ok("record", 2),
          stale,
        );
        yield* Ref.set(origin.online, true);
        yield* LocalEngineTesting.drainAll(peer.engine);
        yield* LocalEngineTesting.drainAll(peer.engine);
        const expired = yield* tab.store.confirmation(scope, created.intent.id);
        expect(expired).toBeNull();
        const after = yield* tab.store.confirmation(scope, edited.intent.id);
        expect(after).toEqual({
          id: "record",
          revision: 2,
        });
        const result = yield* next;
        expect(result._tag).toBe("Stale");
        expect(Arr.map(server.sent.slice(-2), (row) => row.expectedRevision)).toEqual([1, 2]);
        expect(server.sent.at(-1)?.target).toEqual({ _tag: "Server", id: "record" });
      }),
    );
  });
}

for (const stage of ["backoff", "confirmed", "evicted before admission"] as const) {
  const confirmed = stage !== "backoff";
  test(`restart keeps the latest expense after the create expires (${stage})`, async () => {
    await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* Effect.yieldNow;
        yield* Ref.set(origin.online, false);
        const created = yield* tab.store.write("expenses.record", {
          workspaceId: WS,
          payload: receipt,
        });
        if (created._tag !== "Queued") return yield* Effect.die("expected create");
        const createIntentId = created.intent.id;
        const pending = { pendingIntentId: createIntentId };
        const replay = Effect.gen(function* () {
          yield* Ref.set(origin.online, true);
          yield* LocalEngineTesting.drainAll(tab.engine);
          yield* Ref.set(origin.online, false);
        });
        server.next.push(ok("record", 1));
        const storage = yield* tab.engine.persistence.open({ ...scope, userId: USER });
        if (confirmed) yield* replay;
        const resolved = yield* tab.store.confirmation(scope, createIntentId);
        expect(resolved).toEqual(confirmed ? { id: "record", revision: 1 } : null);
        if (stage === "evicted before admission") {
          yield* storage.updateOutbox((current) => [current, undefined, []]);
        }
        const edit = yield* tab.store.write("expenses.edit", {
          workspaceId: WS,
          expenseId: confirmed ? "record" : pending,
          expectedRevision: confirmed ? 1 : null,
          afterIntentId: createIntentId,
          resolvedCreateId: stage === "evicted before admission" ? createIntentId : undefined,
          payload: { note: "second" },
        });
        if (edit._tag !== "Queued") return yield* Effect.die("expected edit");
        if (!confirmed) {
          server.next.push({ _tag: "Network" });
          yield* replay;
        }
        // The next save can rely only on the follower, even across a restart.
        yield* storage.updateOutbox((current) => [current, undefined, []]);
        if (confirmed) {
          server.next.push(ok("record", 2));
          yield* replay;
        }
        const last = yield* tab.store.write("expenses.edit", {
          workspaceId: WS,
          expenseId: pending,
          expectedRevision: null,
          afterIntentId: edit.intent.id,
          payload: { note: "latest" },
        });
        expect(last._tag).toBe("Queued");
        const reopened = yield* Fake.openTab(origin, server, clock);
        yield* reopened.session.activate(USER);
        const rows = yield* reopened.store.outbox(scope);
        expect(rows.at(-1)).toMatchObject({
          createIntentId,
          target: { _tag: "Server", id: "record" },
          expectedRevision: confirmed ? 2 : null,
          payload: { note: "latest" },
        });
        expect(Arr.map(rows.slice(0, -1), (row) => row.state._tag)).toEqual(
          confirmed ? [] : ["Backoff"],
        );
      }),
    );
  });
}

test("offline activation leaves unsent creates eligible after a day without connectivity", async () => {
  await run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      yield* Ref.set(origin.online, false);
      server.up = false;
      yield* tab.store.write("expenses.record", { workspaceId: WS, payload: receipt });
      yield* tab.store.write("priceList.create", { workspaceId: WS, payload: item("offline") });
      const restored = yield* Fake.openTab(origin, server, clock);
      yield* restored.session.activate(USER);
      yield* LocalEngineTesting.drainAll(restored.engine);
      const rows = yield* restored.store.outbox(scope);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({ attempts: 0, firstSentAt: null, state: { _tag: "Queued" } });
      }
      expect(server.sent).toHaveLength(0);
      yield* clock.advance(24 * 60 * 60 * 1000);
      server.up = true;
      server.next.push(ok("expense", 1), ok("item", 1));
      yield* Ref.set(origin.online, true);
      yield* LocalEngineTesting.drainAll(restored.engine);
      expect(Arr.map(server.sent, (row) => row.requestKey)).toEqual(
        Arr.map(rows, (row) => row.requestKey),
      );
      const remaining = yield* restored.store.outbox(scope);
      expect(remaining).toEqual([]);
    }),
  );
});

test.each(["expenses.record", "priceList.create"] as const)(
  "%s keeps its original key when connectivity drops during activation's pick",
  (kind) =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* Ref.set(origin.online, false);
        if (kind === "expenses.record") {
          yield* tab.store.write(kind, { workspaceId: WS, payload: receipt });
        } else {
          yield* tab.store.write(kind, { workspaceId: WS, payload: item("offline") });
        }
        const restored = yield* Fake.openTab(origin, server, clock);
        const storage = yield* restored.engine.persistence.open({ ...scope, userId: USER });
        const queued = yield* storage.readOutbox;
        const online = yield* Ref.make(false);
        const picked = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const delayed: ScopeStorage = {
          ...storage,
          updateOutbox: (update) =>
            storage.updateOutbox(update).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  const rows = yield* storage.readOutbox;
                  if (rows[0]?.state._tag !== "InFlight") return;
                  yield* Deferred.succeed(picked, undefined);
                  yield* Deferred.await(release);
                }),
              ),
            ),
        };
        const engine = {
          ...restored.engine,
          coordination: { ...restored.engine.coordination, online: Ref.get(online) },
          persistence: { ...restored.engine.persistence, open: () => Effect.succeed(delayed) },
        };
        yield* Ref.set(online, true);
        yield* LocalEngineTesting.makeSession(engine).activate(USER);
        yield* Deferred.await(picked);
        server.up = false;
        yield* Ref.set(online, false);
        yield* Deferred.succeed(release, undefined);
        yield* engine.drainGate.withPermits(1)(Effect.void);
        const [row] = yield* storage.readOutbox;
        expect(row).toMatchObject({ attempts: 0, firstSentAt: null, state: { _tag: "Queued" } });
        expect(server.sent).toHaveLength(0);
        yield* clock.advance(24 * 60 * 60 * 1000);
        server.up = true;
        server.next.push(ok("record", 1));
        yield* Ref.set(online, true);
        yield* LocalEngineTesting.drainAll(engine);
        expect(Arr.map(server.sent, (sent) => sent.requestKey)).toEqual(
          Arr.map(queued, (entry) => entry.requestKey),
        );
        const remaining = yield* storage.readOutbox;
        expect(remaining).toEqual([]);
      }),
    ),
);

test("cancelling an offline retry preserves the replay cutoff of a lost reply", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, clock } = yield* setup();
      server.next.push({ _tag: "Network" });
      yield* tab.store.write("expenses.record", { workspaceId: WS, payload: receipt });
      const [original] = yield* tab.store.outbox(scope);
      expect(original?.attempts).toBe(1);
      yield* clock.advance(60000);
      const connected = yield* Ref.make(true);
      yield* LocalEngineTesting.drainAll({
        ...tab.engine,
        coordination: { ...tab.engine.coordination, online: Ref.getAndSet(connected, false) },
      });
      const [cancelled] = yield* tab.store.outbox(scope);
      expect(cancelled).toEqual(original);
      yield* clock.advance(24 * 60 * 60 * 1000);
      yield* LocalEngineTesting.drainAll(tab.engine);
      const [expired] = yield* tab.store.outbox(scope);
      expect(expired?.state._tag).toBe("Unconfirmed");
      expect(server.sent).toHaveLength(1);
    }),
  ));

test.each(["discardUnsynced", "sessionLost"] as const)(
  "a pending connectivity probe cannot dispatch after %s",
  (action) =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* Ref.set(origin.online, false);
        yield* tab.store.write("expenses.record", { workspaceId: WS, payload: receipt });
        const storage = yield* tab.engine.persistence.open({ ...scope, userId: USER });
        const probing = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const online = Effect.gen(function* () {
          const [row] = yield* storage.readOutbox.pipe(Effect.orDie);
          if (row?.state._tag === "InFlight") {
            yield* Deferred.succeed(probing, undefined);
            yield* Deferred.await(release);
          }
          return true;
        });
        const engine = {
          ...tab.engine,
          coordination: { ...tab.engine.coordination, online },
        };
        const draining = yield* Effect.forkChild(LocalEngineTesting.drainAll(engine));
        yield* Deferred.await(probing);
        const session = LocalEngineTesting.makeSession(engine);
        if (action === "sessionLost") yield* session.onSessionLost;
        else yield* session.signOut(action);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(draining);
        expect(server.sent).toHaveLength(0);
        const scopes = yield* engine.persistence.scopes;
        expect(scopes).toHaveLength(action === "discardUnsynced" ? 0 : 1);
        if (action === "discardUnsynced") return;
        const [paused] = yield* storage.readOutbox;
        expect(paused).toMatchObject({ firstSentAt: null, attempts: 0 });
        yield* clock.advance(24 * 60 * 60 * 1000);
        server.next.push(ok("expense", 1));
        yield* session.activate(USER);
        yield* LocalEngineTesting.drainAll(engine);
        expect(server.sent).toHaveLength(1);
        expect(server.sent[0]?.requestKey).toBe(paused?.requestKey);
        const remaining = yield* storage.readOutbox;
        expect(remaining).toEqual([]);
      }),
    ),
);
