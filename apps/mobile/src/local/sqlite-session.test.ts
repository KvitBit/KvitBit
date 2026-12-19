import { expect, test } from "bun:test";
import {
  LocalClock,
  LocalMemory,
  LocalPersistence,
  LocalRemote,
  RETAIN_AFTER_LOSS_MS,
  RETAIN_AFTER_NEWEST_MS,
} from "@kvitbit/ui-port/local";
import {
  LocalEngineTesting,
  makeServer,
  clock as makeTestClock,
  remoteOf,
  USER,
  WS,
  WS2,
} from "@kvitbit/ui-port/testing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";
import { database } from "../testing/sqlite";
import { sqlitePersistence } from "./sqlite-persistence";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const create = (workspaceId = WS) => ({ workspaceId, payload: { name: "Sample" } });

const fixture = Effect.fnUntraced(function* (a: SqlClient.SqlClient, b: SqlClient.SqlClient) {
  const origin = yield* LocalMemory.makeOrigin;
  const clock = yield* makeTestClock(1_700_000_000_000);
  const server = makeServer();
  const remote = yield* remoteOf(server);
  const open = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
    const persistence = yield* sqlitePersistence(sql);
    const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provideService(LocalPersistence, persistence),
      Effect.provideService(LocalClock, clock),
      Effect.provideService(LocalRemote, remote),
      Effect.provide(ports),
    );
    return {
      engine,
      session: LocalEngineTesting.makeSession(engine),
      store: LocalEngineTesting.makeStore(engine),
    };
  });
  const parent = yield* Scope.Scope;
  const lifetime = yield* Scope.fork(parent);
  const first = yield* open(a).pipe(Effect.provideService(Scope.Scope, lifetime));
  const disk = yield* sqlitePersistence(b);
  const queue = Effect.gen(function* () {
    yield* Ref.set(origin.online, false);
    server.up = false;
    yield* first.store.write("contacts.create", create());
  });
  const restart = Effect.gen(function* () {
    // Stop the previous activation's background drainer before restoring connectivity.
    yield* Scope.close(lifetime, Exit.void);
    server.up = true;
    yield* Ref.set(origin.online, true);
    return yield* open(b);
  });
  return { ...first, disk, clock, server, queue, restart, sql: b };
});

const exercise = <E>(
  run: (env: Effect.Success<ReturnType<typeof fixture>>) => Effect.Effect<void, E, Scope.Scope>,
) => database((a, b) => fixture(a, b).pipe(Effect.flatMap(run), Effect.scoped));

test("an anonymous boot stamps old work once and expires it at the loss deadline", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, restart, clock, disk }) {
      yield* session.activate(USER);
      yield* queue;
      yield* clock.advance(RETAIN_AFTER_NEWEST_MS);
      const boot = yield* restart;
      yield* boot.session.onSessionLost;
      const lost = yield* clock.now;
      yield* clock.advance(RETAIN_AFTER_LOSS_MS - 1);
      yield* boot.session.onSessionLost;
      const warned = yield* boot.store.deviceUnsynced;
      expect(warned).toBe(true);
      const stamp = yield* (yield* disk.open(scope)).readLostAt;
      expect(stamp).toEqual(Option.some(lost));
      yield* clock.advance(1);
      yield* (yield* restart).session.onSessionLost;
      const remaining = yield* disk.scopes;
      expect(remaining).toEqual([]);
    }),
  ));

test("a clock rollback clamps both persisted timestamps before the newest-intent deadline", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, engine, clock, disk }) {
      yield* session.activate(USER);
      yield* queue;
      yield* session.onSessionLost;
      yield* clock.advance(-RETAIN_AFTER_NEWEST_MS);
      const now = yield* clock.now;
      yield* LocalEngineTesting.tick(engine);
      const stored = yield* disk.open(scope);
      const stamp = yield* stored.readLostAt;
      expect(stamp).toEqual(Option.some(now));
      expect((yield* stored.readOutbox)[0]?.createdAt).toBe(now);
      yield* clock.advance(RETAIN_AFTER_NEWEST_MS - 1);
      yield* LocalEngineTesting.tick(engine);
      const inside = yield* disk.scopes;
      expect(inside).toEqual([scope]);
      yield* clock.advance(1);
      yield* LocalEngineTesting.tick(engine);
      const remaining = yield* disk.scopes;
      expect(remaining).toEqual([]);
    }),
  ));

test("a 401 pauses delivery until the same user resumes with the original request key", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, store, server, engine, disk, clock, restart }) {
      yield* session.activate(USER);
      server.next.push({ _tag: "Http", status: 401, code: null, lostWorkspace: false });
      yield* store.write("contacts.create", create());
      const stored = yield* disk.open(scope);
      const now = yield* clock.now;
      const stamp = yield* stored.readLostAt;
      expect(stamp).toEqual(Option.some(now));
      const rows = yield* stored.readOutbox;
      const pending = Option.getOrThrow(Arr.head(rows));
      expect(pending.state._tag).toBe("NeedsSignIn");
      const paused = (yield* Ref.get(engine.session)).paused;
      expect(paused).toBe(true);
      yield* LocalEngineTesting.tick(engine);
      expect(server.sent).toHaveLength(1);
      const next = yield* restart;
      yield* next.session.activate(USER);
      yield* LocalEngineTesting.drainAll(next.engine);
      expect(Arr.map(server.sent, (row) => row.requestKey)).toEqual([
        pending.requestKey,
        pending.requestKey,
      ]);
      const cleared = yield* stored.readLostAt;
      expect(cleared).toEqual(Option.none());
      const drained = yield* stored.readOutbox;
      expect(drained).toEqual([]);
    }),
  ));

test("another account retires the previous user's pending work without sending it", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, restart, disk, server }) {
      yield* session.activate(USER);
      yield* queue;
      const before = yield* disk.scopes;
      expect(before).toEqual([scope]);
      const next = yield* restart;
      yield* next.session.activate("user-2");
      yield* LocalEngineTesting.drainAll(next.engine);
      const after = yield* disk.scopes;
      expect(after).toEqual([]);
      expect(server.sent).toEqual([]);
    }),
  ));

test("workspace access loss persists a blocked intent and leaves other workspaces usable", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, store, server, disk }) {
      yield* session.activate(USER);
      server.next.push({ _tag: "Http", status: 404, code: null, lostWorkspace: true });
      yield* store.write("contacts.create", create());
      expect((yield* store.write("contacts.create", create(WS2)))._tag).toBe("Confirmed");
      const stored = yield* disk.open(scope);
      expect((yield* stored.readOutbox)[0]?.state).toMatchObject({
        _tag: "Blocked",
        reason: "lostAccess",
      });
      const stamp = yield* stored.readLostAt;
      expect(stamp).toEqual(Option.none());
    }),
  ));

test("sign-out refuses to lose pending work until discard is explicit", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, disk }) {
      yield* session.activate(USER);
      yield* queue;
      const refusal = yield* Effect.flip(session.signOut("keepUnsynced"));
      expect(refusal).toEqual({
        _tag: "UnsyncedIntents",
        count: 1,
      });
      const retained = yield* (yield* disk.open(scope)).readOutbox;
      expect(retained).toHaveLength(1);
      yield* session.signOut("discardUnsynced");
      const remaining = yield* disk.scopes;
      expect(remaining).toEqual([]);
    }),
  ));

test("shared-device writes go directly to the server and leave retained work untouched", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, disk, restart, server, clock }) {
      yield* session.activate(USER);
      yield* queue;
      yield* session.onSessionLost;
      const stored = yield* disk.open(scope);
      const retained = yield* stored.readOutbox;
      expect(retained).toHaveLength(1);
      const lost = yield* clock.now;
      yield* clock.advance(1000);
      const next = yield* restart;
      yield* next.session.activate(USER, { ephemeral: true });
      expect((yield* next.store.write("contacts.create", create(WS2)))._tag).toBe("Confirmed");
      yield* LocalEngineTesting.tick(next.engine);
      yield* next.session.signOut("keepUnsynced");
      expect(Arr.map(server.sent, (row) => row.scope)).toEqual([{ ...scope, workspaceId: WS2 }]);
      const remaining = yield* disk.scopes;
      expect(remaining).toEqual([scope]);
      const after = yield* stored.readOutbox;
      expect(after).toEqual(retained);
      const stamp = yield* stored.readLostAt;
      expect(stamp).toEqual(Option.some(lost));
    }),
  ));

test("unreadable work blocks online mutations and new enqueues", () =>
  exercise(
    Effect.fnUntraced(function* ({ session, queue, engine, sql, store }) {
      yield* session.activate(USER);
      yield* queue;
      yield* sql`UPDATE local_intent SET body='unreadable'`;
      const denied = yield* LocalEngineTesting.guard(engine, {
        group: "contacts",
        endpoint: "archive",
        method: "POST",
        request: { params: { workspaceId: WS, contactId: "c-9" } },
      }).pipe(Effect.flip);
      expect(denied._tag).toBe("PendingSync");
      const refused = yield* store.write("contacts.create", create()).pipe(Effect.exit);
      expect(Exit.isFailure(refused)).toBe(true);
      const saved = yield* sql`SELECT body FROM local_intent`;
      expect(saved).toEqual([{ body: "unreadable" }]);
    }),
  ));
