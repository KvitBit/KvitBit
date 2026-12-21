import { describe, expect, test } from "bun:test";
import { BankAccountId, NotFound, WebhookId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { UiError } from "../../src/api/errors";
import {
  CachePlanner,
  EditConflicts,
  type Origin,
  OutboxReducer,
  REPLAY_WINDOW_MS,
} from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, type Server, setup, USER, WS, WS2 } from "./support";

const workspace = { _tag: "Workspace", workspaceId: WS } as const;
const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

const create = (name: string) => ({ workspaceId: WS, payload: { name } });

const goOffline = (origin: Origin, server: Server) =>
  Effect.sync(() => {
    server.up = false;
  }).pipe(Effect.andThen(Ref.set(origin.online, false)));

const goOnline = (origin: Origin, server: Server) =>
  Effect.sync(() => {
    server.up = true;
  }).pipe(Effect.andThen(Ref.set(origin.online, true)));

/** A record's `name` (open structs keep it behind an index signature). */
const nameOf = Fn.flow(
  Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String })),
  Option.map((named) => named.name),
  Option.getOrNull,
);

const kinds = (rows: ReadonlyArray<{ readonly kind: string }>) => Arr.map(rows, (row) => row.kind);

describe("LocalStore writes", () => {
  test("an online write drains at once and answers Confirmed", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const written = yield* tab.store.write("contacts.create", create("Acme"));
        const outbox = yield* tab.store.outbox(workspace);
        return { written, outbox, sent: server.sent.length };
      }),
    );
    expect(result.written._tag).toBe("Confirmed");
    expect(result.outbox).toEqual([]);
    expect(result.sent).toBe(1);
  });

  test("offline writes queue; the drain sends them in order with the create's id and revision", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        const created = yield* tab.store.write("contacts.create", create("Acme"));
        if (created._tag !== "Queued") return yield* Effect.die("create not queued");
        const updated = yield* tab.store.write("contacts.update", {
          workspaceId: WS,
          contactId: { pendingIntentId: created.intent.id },
          expectedRevision: null,
          payload: { name: "Acme Ltd" },
        });
        const pending = yield* tab.store.outbox(workspace);
        const queued = kinds(pending);
        yield* goOnline(origin, server);
        yield* LocalEngineTesting.drainAll(tab.engine);
        const after = yield* tab.store.outbox(workspace);
        const contact = server.contacts.get("01932f5e-7b6a-7c3d-8e9f-000000000001");
        return { updated: updated._tag, queued, after, contact };
      }),
    );
    expect(result.updated).toBe("Queued");
    expect(result.queued).toEqual(["contacts.create", "contacts.update"]);
    expect(result.after).toEqual([]);
    expect(result.contact?.revision).toBe(2);
    expect(nameOf(result.contact?.body)).toBe("Acme Ltd");
  });

  test("a 412 answers Stale and keeps the intent; the user resolves it with the new revision", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const c9 = "01932f5e-7b6a-7c3d-8e9f-000000000009";
        Fake.serverPut(server, c9, "Old");
        Fake.serverPut(server, c9, "Changed elsewhere");
        const written = yield* tab.store.write("contacts.update", {
          workspaceId: WS,
          contactId: c9,
          expectedRevision: 1,
          payload: { name: "Mine" },
        });
        const stale = yield* tab.store.outbox(workspace);
        const id = stale[0]?.id ?? "";
        yield* tab.store.resolve(workspace, id, 2);
        const review = yield* EditConflicts.read(tab.store, WS, "contacts.update", c9);
        if (review === null) return yield* Effect.die("revision alone must not replace an edit");
        yield* EditConflicts.submit(tab.store, review, review.suggested);
        yield* LocalEngineTesting.drainAll(tab.engine);
        const after = yield* tab.store.outbox(workspace);
        return { written: written._tag, stale: stale[0]?.state._tag, after, server };
      }),
    );
    expect(result.written).toBe("Stale");
    expect(result.stale).toBe("Stale");
    expect(result.after).toEqual([]);
    expect(nameOf(result.server.contacts.get("01932f5e-7b6a-7c3d-8e9f-000000000009")?.body)).toBe(
      "Mine",
    );
  });

  test("a refused write answers Rejected and stays Blocked until discarded", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        server.next.push({ _tag: "Http", status: 422, code: "invalid", lostWorkspace: false });
        const written = yield* tab.store.write("contacts.create", create("Bad"));
        const blocked = yield* tab.store.outbox(workspace);
        if (written._tag !== "Rejected" || written.intent === null) {
          return yield* Effect.die("expected a Rejected intent");
        }
        yield* tab.store.discard(workspace, written.intent.id);
        const after = yield* tab.store.outbox(workspace);
        return { state: blocked[0]?.state._tag, after };
      }),
    );
    expect(result.state).toBe("Blocked");
    expect(result.after).toEqual([]);
  });

  test("an update of a server record without an expected revision fails before queueing", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        return yield* Effect.exit(
          tab.store.write("contacts.update", {
            workspaceId: WS,
            contactId: "01932f5e-7b6a-7c3d-8e9f-000000000001",
            expectedRevision: null,
            payload: { name: "x" },
          }),
        );
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a caller's requestKey becomes the intent's Idempotency-Key", async () => {
    const key = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        yield* tab.store.write("contacts.create", {
          ...create("Keyed"),
          requestKey: "agent-key-1",
        });
        return server.sent[0]?.requestKey;
      }),
    );
    expect(key).toBe("agent-key-1");
  });
});

describe("interactive wait", () => {
  test("a slow send outlives the caller's wait: the write answers Queued and still confirms", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        server.sendDelay = "15 seconds";
        const writing = yield* Effect.forkChild(tab.store.write("contacts.create", create("Acme")));
        yield* TestClock.adjust("11 seconds");
        const written = yield* Fiber.join(writing);
        yield* TestClock.adjust("5 seconds");
        const outbox = yield* tab.store.outbox(workspace);
        return { written: written._tag, outbox: outbox.length, contacts: server.contacts.size };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(result).toEqual({ written: "Queued", outbox: 0, contacts: 1 });
  });
});

describe("recovery", () => {
  test("a create left in flight past the replay window shows as needing attention", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin, clock } = yield* setup();
        yield* goOffline(origin, server);
        const created = yield* tab.store.write("contacts.create", create("Acme"));
        if (created._tag !== "Queued") return yield* Effect.die("create not queued");
        const storage = yield* tab.engine.persistence.open(scope);
        const sentAt = yield* clock.now;
        // a tab died mid-send: the row stays in flight with its first send recorded
        yield* storage.updateOutbox(
          (rows) => [OutboxReducer.begin(rows, created.intent.id, sentAt), undefined] as const,
        );
        yield* clock.advance(REPLAY_WINDOW_MS);
        yield* goOnline(origin, server);
        server.sent.length = 0;
        yield* LocalEngineTesting.drainAll(tab.engine);
        const status = yield* SubscriptionRef.get(tab.engine.status);
        return { attention: status.attention, sent: server.sent.length };
      }),
    );
    expect(result).toEqual({ attention: 1, sent: 0 });
  });
});

describe("write admission", () => {
  test("a create retried with the same requestKey reuses the queued intent", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        const input = { ...create("Keyed"), requestKey: "agent-key-2" };
        const first = yield* tab.store.write("contacts.create", input);
        const second = yield* tab.store.write("contacts.create", input);
        const outbox = yield* tab.store.outbox(workspace);
        const idOf = (written: typeof first) =>
          written._tag === "Queued" ? written.intent.id : written._tag;
        return { first: idOf(first), second: idOf(second), size: outbox.length };
      }),
    );
    expect(result.size).toBe(1);
    expect(result.second).toBe(result.first);
    expect(result.first).not.toBe("Confirmed");
  });

  test("an edit naming a pending create that already left the outbox is Rejected", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        const created = yield* tab.store.write("contacts.create", create("Acme"));
        if (created._tag !== "Queued") return yield* Effect.die("create not queued");
        yield* goOnline(origin, server);
        yield* LocalEngineTesting.drainAll(tab.engine);
        const settled = yield* Ref.get(tab.engine.settled);
        const late = yield* tab.store.write("contacts.update", {
          workspaceId: WS,
          contactId: { pendingIntentId: created.intent.id },
          expectedRevision: null,
          payload: { name: "Too late" },
        });
        return {
          late: late._tag,
          outbox: (yield* tab.store.outbox(workspace)).length,
          remembered: settled.get(created.intent.id)?.outcome._tag,
        };
      }),
    );
    expect(result).toEqual({ late: "Rejected", outbox: 0, remembered: "Confirmed" });
  });
});

describe("fail closed", () => {
  test("without Web Locks nothing is persisted and an offline write is Rejected", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup({ locksAvailable: false });
        yield* goOffline(origin, server);
        const written = yield* tab.store.write("contacts.create", create("Acme"));
        const databases = yield* Ref.get(origin.databases);
        return { written, databases: databases.size };
      }),
    );
    expect(result.written._tag).toBe("Rejected");
    expect(result.written._tag === "Rejected" && result.written.intent).toBe(null);
    expect(result.databases).toBe(0);
  });

  test("a second tab finds the drain lock busy while the first holds it", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const { tab, server, origin, clock } = yield* setup();
        const other = yield* Fake.openTab(origin, server, clock);
        const name = `kvitbit-web:${USER}:${WS}`;
        return yield* tab.engine.coordination.withLock(
          name,
          { wait: true },
          other.engine.coordination.withLock(name, { wait: false }, Effect.void),
        );
      }),
    );
    expect(outcome).toEqual({ _tag: "Acquired", value: { _tag: "Busy" } });
  });

  test("an online-only write touching a queued aggregate fails PendingSync", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "c-9", "Old");
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.update", {
          workspaceId: WS,
          contactId: "c-9",
          expectedRevision: 1,
          payload: { name: "Queued" },
        });
        const guard = (workspaceId: string, contactId: string) =>
          Effect.exit(
            LocalEngineTesting.guard(tab.engine, {
              group: "contacts",
              endpoint: "archive",
              method: "POST",
              request: { params: { workspaceId, contactId } },
            }),
          );
        return {
          same: yield* guard(WS, "c-9"),
          otherWorkspace: yield* guard(WS2, "01932f5e-7b6a-7c3d-8e9f-000000000001"),
          read: yield* Effect.exit(
            LocalEngineTesting.guard(tab.engine, {
              group: "contacts",
              endpoint: "get",
              method: "GET",
              request: { params: { workspaceId: WS, contactId: "c-9" } },
            }),
          ),
        };
      }),
    );
    expect(Exit.isFailure(result.same)).toBe(true);
    expect(Exit.isSuccess(result.otherWorkspace)).toBe(true);
    expect(Exit.isSuccess(result.read)).toBe(true);
  });

  test("an unreadable outbox refuses sign-out and the online guard instead of reading as empty", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        yield* Ref.set(origin.available, false);
        const signedOut = yield* Effect.exit(tab.session.signOut("keepUnsynced"));
        const guarded = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "contacts",
            endpoint: "archive",
            method: "POST",
            request: {
              params: { workspaceId: WS, contactId: "01932f5e-7b6a-7c3d-8e9f-000000000001" },
            },
          }),
        );
        const databases = yield* Ref.get(origin.databases);
        return { signedOut, guarded, databases: databases.size };
      }),
    );
    expect(Exit.isFailure(result.signedOut)).toBe(true);
    expect(Exit.isFailure(result.guarded)).toBe(true);
    expect(result.databases).toBe(1);
  });

  test("site refuses contract writes and allows contract downloads", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        return {
          read: yield* Effect.exit(
            tab.store.site({ method: "GET", path: "/api/v1/workspaces/w/contacts" }),
          ),
          post: yield* Effect.exit(tab.store.site({ method: "POST", path: "/api/v1/workspaces" })),
          get: yield* Effect.exit(
            tab.store.site({ method: "GET", path: "/api/v1/workspaces/w/exports/x/file" }),
          ),
          auth: yield* Effect.exit(tab.store.site({ method: "POST", path: "/api/auth/sign-out" })),
        };
      }),
    );
    expect(Exit.isFailure(result.read)).toBe(true);
    expect(Exit.isFailure(result.post)).toBe(true);
    expect(Exit.isSuccess(result.get)).toBe(true);
    expect(Exit.isSuccess(result.auth)).toBe(true);
  });
});

describe("reads and sync", () => {
  test("a positive local offset never returns the cached first page or asks HTTP for page one", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const storage = yield* tab.engine.persistence.open(scope);
        const key = CachePlanner.listKey({ limit: 100 });
        const now = yield* tab.engine.clock.now;
        yield* storage.commitCache(
          CachePlanner.planList(
            "contacts",
            key,
            {
              _tag: "Fresh",
              body: {
                items: [
                  {
                    id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
                    name: "Acme",
                    ico: null,
                    dic: null,
                    billingEmails: [],
                    roles: ["supplier"],
                    archived: false,
                  },
                ],
                nextCursor: "opaque-next-page",
              },
              ids: ["01932f5e-7b6a-7c3d-8e9f-000000000001"],
              revisions: [1],
              tag: "contacts-v1",
            },
            now,
          ),
        );
        const calls = yield* Ref.make(0);
        const store = LocalEngineTesting.makeStore({
          ...tab.engine,
          remote: {
            ...tab.engine.remote,
            list: () =>
              Ref.update(calls, (count) => count + 1).pipe(
                Effect.andThen(Effect.fail(UiError.offline)),
              ),
          },
        });
        const read = yield* Effect.exit(
          store.list({
            collection: "contacts",
            workspaceId: WS,
            query: { limit: 25 },
            localOffset: 25,
          }),
        );
        return { failed: Exit.isFailure(read), calls: yield* Ref.get(calls) };
      }),
    );
    expect(result).toEqual({ failed: true, calls: 0 });
  });

  test("a warm page, a different page size and a detail read complete while HTTP is stalled", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        const store = LocalEngineTesting.makeStore({
          ...tab.engine,
          remote: { ...tab.engine.remote, list: () => Effect.never, get: () => Effect.never },
        });
        const requests = yield* Effect.forEach(
          [100, 25, 50],
          (limit) => store.list({ collection: "contacts", workspaceId: WS, query: { limit } }),
          { concurrency: 1 },
        );
        const detail = yield* store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        return [...Arr.map(requests, (page) => page.source), detail.source, nameOf(detail.value)];
      }).pipe(Effect.timeout("2 seconds")),
    );
    expect(result).toEqual(["cache", "cache", "cache", "cache", "Acme"]);
  });

  test("an edit on another tab invalidates the first page and a warm read repairs it in the background", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin, clock } = yield* setup();
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Updated");
        yield* other.session.sync(WS);
        const request = { collection: "contacts", workspaceId: WS, query: { limit: 100 } } as const;
        const waiting = yield* Stream.runHead(tab.store.changes).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const old = yield* tab.store.list(request);
        yield* Fiber.join(waiting);
        const next = yield* tab.store.list(request);
        return [
          old.source,
          old.stale,
          nameOf(old.value.items[0]),
          next.source,
          next.stale,
          nameOf(next.value.items[0]),
        ];
      }).pipe(Effect.timeout("3 seconds")),
    );
    expect(result).toEqual(["cache", true, "Updated", "cache", false, "Updated"]);
  });

  test("a deletion wakes subscribers before another record's stalled refetch", async () => {
    const deleted = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Delete");
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Update");
        yield* tab.session.sync(WS);
        Fake.serverDelete(server, "01932f5e-7b6a-7c3d-8e9f-000000000001");
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Updated");
        const session = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: { ...tab.engine.remote, get: () => Effect.never },
        });
        const changed = yield* Stream.runHead(tab.store.changes).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Effect.forkChild(session.sync(WS));
        yield* Fiber.join(changed);
        const storage = yield* tab.engine.persistence.open(scope);
        return yield* storage.readRecord("contacts", "01932f5e-7b6a-7c3d-8e9f-000000000001");
      }).pipe(Effect.timeout("3 seconds")),
    );
    expect(deleted).toEqual(Option.none());
  });

  test("an upserted cached record publishes Cache only after refetch commits the fresh revision", async () => {
    const observed = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const id = "01932f5e-7b6a-7c3d-8e9f-000000000001";
        Fake.serverPut(server, id, "Old");
        yield* tab.session.sync(WS);
        Fake.serverPut(server, id, "New");

        const getStarted = yield* Deferred.make<void>();
        const releaseGet = yield* Deferred.make<void>();
        const storage = yield* tab.engine.persistence.open(scope);
        const seen: Array<{ readonly revision: number | null; readonly stale: boolean | null }> =
          [];

        const watcher = yield* Stream.runForEach(tab.store.changes, (change) =>
          Effect.gen(function* () {
            if (change._tag !== "Cache") return;
            const cached = yield* storage.readRecord("contacts", id);
            seen.push({
              revision: Option.match(cached, { onNone: () => null, onSome: (r) => r.revision }),
              stale: Option.match(cached, { onNone: () => null, onSome: (r) => r.stale }),
            });
          }),
        ).pipe(Effect.forkChild({ startImmediately: true }));

        const session = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...tab.engine.remote,
            get: (workspaceId, collection, recordId) =>
              Effect.gen(function* () {
                if (collection === "contacts" && recordId === id) {
                  yield* Deferred.succeed(getStarted, undefined);
                  yield* Deferred.await(releaseGet);
                }
                return yield* tab.engine.remote.get(workspaceId, collection, recordId);
              }),
          },
        });

        const syncing = yield* Effect.forkChild(session.sync(WS), { startImmediately: true });
        yield* Deferred.await(getStarted);
        yield* Effect.yieldNow;
        const whileStale = [...seen];
        yield* Deferred.succeed(releaseGet, undefined);
        yield* Fiber.join(syncing);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(watcher);
        return { whileStale, afterRefetch: seen };
      }).pipe(Effect.timeout("3 seconds")),
    );
    expect(observed.whileStale).toEqual([]);
    expect(observed.afterRefetch).toEqual([{ revision: 2, stale: false }]);
  });

  test("an interrupted refetch still publishes Cache for committed upserts", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const id = "01932f5e-7b6a-7c3d-8e9f-000000000001";
        Fake.serverPut(server, id, "Old");
        yield* tab.session.sync(WS);
        Fake.serverPut(server, id, "New");

        const getStarted = yield* Deferred.make<void>();
        const published: Array<ReadonlyArray<string>> = [];
        const watcher = yield* Stream.runForEach(tab.store.changes, (change) =>
          Effect.sync(() => {
            if (change._tag === "Cache") published.push(change.collections);
          }),
        ).pipe(Effect.forkChild({ startImmediately: true }));

        const stalledSession = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...tab.engine.remote,
            get: () => Deferred.succeed(getStarted, undefined).pipe(Effect.andThen(Effect.never)),
          },
        });

        const syncing = yield* Effect.forkChild(stalledSession.sync(WS), {
          startImmediately: true,
        });
        yield* Deferred.await(getStarted);
        yield* Fiber.interrupt(syncing);
        yield* Effect.yieldNow;
        const afterInterrupt = [...published];

        // A subsequent sync receives 304 because the cursor already moved; the stale cache
        // read triggered by the wake refreshes the record to revision 2.
        yield* tab.session.sync(WS);
        const first = yield* tab.store.get({ collection: "contacts", workspaceId: WS, id });
        yield* Effect.sleep("50 millis");
        const refreshed = yield* tab.store.get({ collection: "contacts", workspaceId: WS, id });
        yield* Fiber.interrupt(watcher);
        return {
          afterInterrupt,
          firstRev: first.value.revision,
          refreshedName: refreshed.value.name,
          refreshedRev: refreshed.value.revision,
        };
      }).pipe(Effect.timeout("3 seconds")),
    );
    expect(result.afterInterrupt).toEqual([["contacts"]]);
    expect(result.firstRev).toBe(1);
    expect(result.refreshedRev).toBe(2);
    expect(result.refreshedName).toBe("New");
  });

  test("an omitted limit reads the warmed default page with its opaque cursor", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        for (let i = 0; i < 51; i++) {
          Fake.serverPut(
            server,
            `01932f5e-7b6a-7c3d-8e9f-${Str.padStart(12, "0")(String(i))}`,
            "Acme",
          );
        }
        yield* tab.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const rows = Arr.take([...server.contacts.values()], 50);
        const page = CachePlanner.planList(
          "contacts",
          CachePlanner.listKey({ limit: 50 }),
          {
            _tag: "Fresh",
            tag: "short",
            ids: Arr.take([...server.contacts.keys()], 50),
            revisions: Arr.map(rows, (row) => row.revision),
            body: { items: Arr.map(rows, (row) => row.body), nextCursor: "opaque" },
          },
          0,
        );
        yield* storage.commitCache(page);
        yield* goOffline(origin, server);
        const answer = yield* tab.store.list({
          collection: "contacts",
          workspaceId: WS,
          query: {},
        });
        const validated = yield* Effect.option(
          tab.store.get({
            collection: "contacts",
            workspaceId: WS,
            id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
            policy: "serverOnly",
          }),
        );
        return [
          answer.source,
          answer.value.items.length,
          answer.value.nextCursor,
          Option.isNone(validated),
        ];
      }),
    );
    expect(result).toEqual(["cache", 50, "opaque", true]);
  });

  test("a reconnect tick follows a workspace activated before any page read", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.session.sync(WS);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Missed");
        yield* goOnline(origin, server);
        yield* LocalEngineTesting.tick(tab.engine);
        const storage = yield* tab.engine.persistence.open(scope);
        return yield* storage.readList("contacts", CachePlanner.listKey({ limit: 100 }));
      }),
    );
    expect(Option.map(result, (list) => list.ids)).toEqual(
      Option.some(["01932f5e-7b6a-7c3d-8e9f-000000000001"]),
    );
  });

  test("session expiry on a shorter bootstrap page also wipes the workspace", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        for (let i = 0; i < 26; i++) Fake.serverPut(server, `c-${i}`, "Acme");
        const session = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...tab.engine.remote,
            list: (workspaceId, collection, query, tag) =>
              "limit" in query && query.limit === 25
                ? Effect.fail(UiError.signedOut)
                : tab.engine.remote.list(workspaceId, collection, query, tag),
          },
        });
        yield* session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const checkpoint = yield* storage.readCheckpoint;
        return [(yield* Ref.get(tab.engine.session)).paused, Option.isNone(checkpoint)];
      }),
    );
    expect(result).toEqual([true, true]);
  });

  test("a tick repairs the bootstrap after an interrupted list response and an unchanged feed", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        const interrupted = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: { ...tab.engine.remote, list: () => Effect.fail(UiError.offline) },
        });
        yield* interrupted.sync(WS);
        yield* tab.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const key = CachePlanner.listKey({ limit: 100 });
        const before = yield* storage.readList("contacts", key);
        yield* LocalEngineTesting.tick(tab.engine);
        const after = yield* storage.readList("contacts", key);
        return [Option.isNone(before), Option.isSome(after)];
      }),
    );
    expect(result).toEqual([true, true]);
  });

  test("workspace revocation wipes confirmed data and a late anchored read cannot recreate it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        const denied = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...tab.engine.remote,
            changes: () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS })),
          },
        });
        yield* denied.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        yield* storage.commitCache(
          CachePlanner.readAt(
            CachePlanner.planRecord("contacts", "01932f5e-7b6a-7c3d-8e9f-000000000001", 1, {}, 0),
            "1",
          ),
        );
        const after = yield* storage.readRecord("contacts", "01932f5e-7b6a-7c3d-8e9f-000000000001");
        const page = yield* storage.readList("contacts", CachePlanner.listKey({ limit: 100 }));
        return [Option.isNone(after), Option.isNone(page)];
      }),
    );
    expect(result).toEqual([true, true]);
  });

  test("a delayed GET cannot make a tombstoned record readable again offline", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        Fake.serverDelete(server, "01932f5e-7b6a-7c3d-8e9f-000000000001");
        yield* tab.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const late = CachePlanner.planRecord(
          "contacts",
          "01932f5e-7b6a-7c3d-8e9f-000000000001",
          1,
          Fake.contactBody("01932f5e-7b6a-7c3d-8e9f-000000000001", 1, "Acme"),
          0,
        );
        yield* storage.commitCache(CachePlanner.readAt(late, "1"));
        yield* goOffline(origin, server);
        return yield* Effect.result(
          tab.store.get({
            collection: "contacts",
            workspaceId: WS,
            id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          }),
        );
      }),
    );
    expect(result._tag).toBe("Failure");
  });

  test("a read falls back to the cache when the server is unreachable", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        const online = yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          policy: "networkFirst",
        });
        yield* goOffline(origin, server);
        const offline = yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        return { online: online.source, offline: offline.source, name: nameOf(offline.value) };
      }),
    );
    expect(result).toEqual({ online: "server", offline: "cache", name: "Acme" });
  });

  test("a list answers NotModified from the cache for a matching tag", async () => {
    const sources = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        // a read anchored to a checkpoint stores its list (an unanchored one lands stale)
        yield* tab.session.sync(WS);
        const request = {
          collection: "contacts",
          workspaceId: WS,
          query: {},
          policy: "networkFirst",
        } as const;
        const first = yield* tab.store.list(request);
        const second = yield* tab.store.list(request);
        return [first.source, second.source, second.value.items.length];
      }),
    );
    expect(sources).toEqual(["server", "notModified", 1]);
  });

  test("sync follows the feed and marks changed records stale, then refetches them", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Renamed");
        yield* tab.session.sync(WS);
        yield* goOffline(origin, server);
        const cached = yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        return nameOf(cached.value);
      }),
    );
    expect(result).toBe("Renamed");
  });

  test("422 cursor mismatch drops the cache and rehydrates from the head", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Beta");
        server.forgottenBefore = server.feed.length + 1;
        yield* tab.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const checkpoint = yield* storage.readCheckpoint;
        yield* goOffline(origin, server);
        // rehydration reads the default first page (`limit: 100`) and stores each record
        const list = yield* tab.store.list({
          collection: "contacts",
          workspaceId: WS,
          query: { limit: 100 },
        });
        const record = yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000002",
        });
        return {
          cursor: Option.map(checkpoint, (c) => c.cursor),
          names: Arr.map(list.value.items, (item) => nameOf(item)),
          source: record.source,
        };
      }),
    );
    expect(result.cursor).toEqual(Option.some("2"));
    expect(result.names).toEqual(["Acme", "Beta"]);
    expect(result.source).toBe("cache");
  });
});

describe("session", () => {
  test("sign-out keeping unsynced work refuses; discarding deletes every database", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Acme"));
        const kept = yield* Effect.exit(tab.session.signOut("keepUnsynced"));
        yield* tab.session.signOut("discardUnsynced");
        const databases = yield* Ref.get(origin.databases);
        return { kept, databases: databases.size };
      }),
    );
    expect(Exit.isFailure(result.kept)).toBe(true);
    expect(result.databases).toBe(0);
  });

  test("a lost session wipes caches, keeps the outbox and stops the drainer", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        yield* tab.session.onSessionLost;
        yield* goOnline(origin, server);
        server.sent.length = 0;
        yield* LocalEngineTesting.drainAll(tab.engine);
        const storage = yield* tab.engine.persistence.open(scope);
        return {
          record: yield* storage.readRecord("contacts", "01932f5e-7b6a-7c3d-8e9f-000000000001"),
          outbox: (yield* storage.readOutbox).length,
          sent: server.sent.length,
          paused: (yield* Ref.get(tab.engine.session)).paused,
        };
      }),
    );
    expect(Option.isNone(result.record)).toBe(true);
    expect(result.outbox).toBe(1);
    expect(result.sent).toBe(0);
    expect(result.paused).toBe(true);
  });

  test("another tab signing in a different user pauses this tab and forgets its user", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin, clock } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        const other = yield* Fake.openTab(origin, server, clock);
        yield* tab.engine.coordination.notices.pipe(
          Stream.runForEach((notice) => LocalEngineTesting.onNotice(tab.engine, notice)),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* goOnline(origin, server);
        yield* other.session.activate("user-2");
        yield* Effect.yieldNow;
        server.sent.length = 0;
        yield* LocalEngineTesting.tick(tab.engine);
        const state = yield* Ref.get(tab.engine.session);
        const whileOther = { paused: state.paused, sent: server.sent.length };
        const written = yield* Effect.exit(tab.store.write("contacts.create", create("Late")));
        // the tab forgot its user: only its own sign-in resumes it, never another tab's
        yield* other.session.activate(USER);
        yield* Effect.yieldNow;
        return {
          whileOther,
          user: state._tag === "SignedOut",
          refused: Exit.isFailure(written),
          resumed: !(yield* Ref.get(tab.engine.session)).paused,
        };
      }),
    );
    expect(result).toEqual({
      whileOther: { paused: true, sent: 0 },
      user: true,
      refused: true,
      resumed: false,
    });
  });

  test("a 401 from the drainer wipes the caches like a lost session and stops caching reads", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        server.next.push({ _tag: "Http", status: 401, code: null, lostWorkspace: false });
        const written = yield* tab.store.write("contacts.create", create("Beta"));
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const storage = yield* tab.engine.persistence.open(scope);
        const record = yield* storage.readRecord(
          "contacts",
          "01932f5e-7b6a-7c3d-8e9f-000000000001",
        );
        return {
          written: written._tag,
          record: Option.isSome(record),
          outbox: (yield* storage.readOutbox).length,
          paused: (yield* Ref.get(tab.engine.session)).paused,
        };
      }),
    );
    expect(result).toEqual({ written: "Queued", record: false, outbox: 1, paused: true });
  });

  test("activating another user drops the old user's databases, unsynced outbox included", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.session.sync(WS);
        yield* tab.session.sync(WS2);
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        const before = yield* Ref.get(origin.databases);
        yield* tab.session.activate("user-2");
        const databases = yield* Ref.get(origin.databases);
        return { before: before.size, names: [...databases.keys()] };
      }),
    );
    expect(result.before).toBe(2);
    expect(result.names).toEqual([]);
  });
});

describe("unrevisioned config PATCH writes", () => {
  const bankAccountId = BankAccountId.make("01940000-0000-7000-8000-000000000001");
  const webhookId = WebhookId.make("01940000-0000-7000-8000-000000000002");

  const feedBody = (enabled: boolean) => ({
    id: "01940000-0000-7000-8000-000000000003",
    bankAccountId,
    configured: true,
    enabled,
    address: "feed@mail.kvitbit.test",
    tokenEpoch: 1,
    allowForwarded: false,
    allowedSenders: [],
    lastReceivedAt: null,
    lastOutcome: null,
    revision: 2,
  });

  const webhookBody = (enabled: boolean) => ({
    id: webhookId,
    name: "Accounting",
    url: "https://hooks.example.test/kvitbit",
    topics: ["document.delivery_failed"],
    enabled,
    lastDeliveredAt: null,
    lastError: null,
    previousSecretExpiresAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  });

  const accountPrefsBody = {
    preferences: [
      {
        topic: "document.delivery_failed",
        channel: "email",
        enabled: true,
        mandatory: false,
        digestMode: "instant",
      },
    ],
    timeZone: "Europe/Prague",
    quietHours: { enabled: false, start: "22:00", end: "07:00" },
  };

  const workspacePrefsBody = {
    preferences: [
      {
        topic: "document.delivery_failed",
        channel: "email",
        enabled: false,
        digestMode: "instant",
        mandatory: false,
        inherited: false,
      },
    ],
  };

  test("online writes confirm all four unrevisioned PATCH kinds without an expectedRevision", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        server.next.push(
          { _tag: "Ok", id: bankAccountId, revision: 2, body: feedBody(true) },
          { _tag: "Ok", id: webhookId, revision: null, body: webhookBody(false) },
          { _tag: "Ok", id: "account", revision: null, body: accountPrefsBody },
          { _tag: "Ok", id: WS, revision: null, body: workspacePrefsBody },
        );
        const feed = yield* tab.store.write("bankMovements.updateFeed", {
          workspaceId: WS,
          bankAccountId,
          payload: { enabled: true },
        });
        const webhook = yield* tab.store.write("workspaceWebhooks.updateWebhook", {
          workspaceId: WS,
          webhookId,
          payload: { enabled: false },
        });
        const accountPrefs = yield* tab.store.write("notifications.updatePreferences", {
          payload: {
            preferences: [{ topic: "document.delivery_failed", channel: "email", enabled: true }],
          },
        });
        const workspacePrefs = yield* tab.store.write("workspaceNotifications.updatePreferences", {
          workspaceId: WS,
          payload: {
            preferences: [{ topic: "document.delivery_failed", channel: "email", enabled: false }],
          },
        });
        return {
          feed: feed._tag === "Confirmed" ? feed.value.enabled : feed._tag,
          webhook: webhook._tag === "Confirmed" ? webhook.value.enabled : webhook._tag,
          accountPrefs:
            accountPrefs._tag === "Confirmed" ? accountPrefs.value.timeZone : accountPrefs._tag,
          workspacePrefs:
            workspacePrefs._tag === "Confirmed"
              ? workspacePrefs.value.preferences[0]?.enabled
              : workspacePrefs._tag,
          sentKinds: Arr.map(server.sent, (entry) => entry.kind),
          sentTargets: Arr.map(server.sent, (entry) =>
            entry.target?._tag === "Server" ? entry.target.id : null,
          ),
        };
      }),
    );
    expect(result).toEqual({
      feed: true,
      webhook: false,
      accountPrefs: "Europe/Prague",
      workspacePrefs: false,
      sentKinds: [
        "bankMovements.updateFeed",
        "workspaceWebhooks.updateWebhook",
        "notifications.updatePreferences",
        "workspaceNotifications.updatePreferences",
      ],
      sentTargets: [bankAccountId, webhookId, null, null],
    });
  });

  test("offline feed and webhook edits queue, guard conflicting online calls, and drain FIFO on reconnect", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server, origin } = yield* setup();
        yield* goOffline(origin, server);
        const feedFirst = yield* tab.store.write("bankMovements.updateFeed", {
          workspaceId: WS,
          bankAccountId,
          payload: { enabled: false },
        });
        const feedSecond = yield* tab.store.write("bankMovements.updateFeed", {
          workspaceId: WS,
          bankAccountId,
          payload: { enabled: true },
        });
        const webhookQueued = yield* tab.store.write("workspaceWebhooks.updateWebhook", {
          workspaceId: WS,
          webhookId,
          payload: { enabled: false },
        });
        const rotateBlocked = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "bankMovements",
            endpoint: "rotateFeed",
            method: "POST",
            request: { params: { workspaceId: WS, bankAccountId } },
          }),
        );
        const deleteBlocked = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "workspaceWebhooks",
            endpoint: "deleteWebhook",
            method: "DELETE",
            request: { params: { workspaceId: WS, webhookId } },
          }),
        );
        server.next.push(
          { _tag: "Ok", id: bankAccountId, revision: 2, body: feedBody(false) },
          { _tag: "Ok", id: bankAccountId, revision: 3, body: feedBody(true) },
          { _tag: "Ok", id: webhookId, revision: null, body: webhookBody(false) },
        );
        yield* goOnline(origin, server);
        yield* LocalEngineTesting.tick(tab.engine);
        return {
          tags: [feedFirst._tag, feedSecond._tag, webhookQueued._tag],
          rotateBlocked: Exit.isFailure(rotateBlocked),
          deleteBlocked: Exit.isFailure(deleteBlocked),
          outboxAfter: (yield* tab.store.outbox(workspace)).length,
          sent: Arr.map(server.sent, (entry) => ({
            kind: entry.kind,
            targetId: entry.target?._tag === "Server" ? entry.target.id : null,
            payload: entry.payload,
          })),
        };
      }),
    );
    expect(result).toEqual({
      tags: ["Queued", "Queued", "Queued"],
      rotateBlocked: true,
      deleteBlocked: true,
      outboxAfter: 0,
      sent: [
        { kind: "bankMovements.updateFeed", targetId: bankAccountId, payload: { enabled: false } },
        { kind: "bankMovements.updateFeed", targetId: bankAccountId, payload: { enabled: true } },
        {
          kind: "workspaceWebhooks.updateWebhook",
          targetId: webhookId,
          payload: { enabled: false },
        },
      ],
    });
  });
});
