/**
 * Replays LocalCache.tla on the real local-first engine: TLC generates the shortest behaviour to
 * each witness predicate (W_* in the spec), and the harness plays it step by step on two tabs of
 * one in-memory origin (LocalMemory ports, the real LocalEngine, CachePlanner and Drainer),
 * comparing the real cache, outbox, session flags, in-flight calls and server with the model's
 * variables after every step.
 *
 * Interleavings come from the remote: every feed, head, get and contacts-list request waits in
 * its tab's queue until the model lands it, and is answered from the server as it stood after
 * the event the model chose (Land(t, e)). A send applies on the server when it goes out and its
 * reply waits for DrainLand. A sign-out waits at its first database drop until SignOutDrop.
 * The other tab's "session" or "signedOut" notice is delivered when the model hears it (Hear).
 * An online write-through (ADR-0018) is a real `LocalStore.online` call to `contacts.fromIco` on
 * the typed contract client: it applies on the server when it goes out (OnlineWriteStart) and its
 * reply waits for OnlineWriteLand. The two-step collection read (ReadBegin, ReadEnd) changes no
 * state; the comparison after each of its steps checks that.
 */

import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as VirtualClock from "effect/testing/TestClock";
import { Api } from "../../packages/api-contract/src/index";
import { NotFound } from "../../packages/domain/src/contract";

import { UiError } from "../../packages/ui-port/src/api/errors";
import { stringifyJson } from "../../packages/ui-port/src/json";
import {
  type CachedList,
  CachePlanner,
  type ChangesReply,
  databaseName,
  emptyCache,
  emptyPlan,
  type GetReply,
  type ListReply,
  LocalClock,
  LocalCoordination,
  LocalMemory,
  LocalPersistence,
  type LocalPersistenceService,
  LocalRemote,
  type LocalRemoteService,
  type Origin,
  onlineClient,
  type RemotePushEvent,
  type Reply,
  type SendResult,
  type StoreNotice,
} from "../../packages/ui-port/src/local";
import { Backfill } from "../../packages/ui-port/src/local/engine/backfill";
import {
  Fake,
  LocalEngineTesting,
  clock as makeTestClock,
  remoteOf,
  setup,
  makeServer as supportServer,
  type TestClock,
  USER,
  WS,
  WS2,
} from "../../packages/ui-port/src/testing";
import { ToolchainServicesLive } from "../toolchain/toolchain";
import {
  bool,
  field,
  int,
  items,
  type TlaValue,
  type TraceState,
  text,
  witnessTrace,
} from "./tlcTrace.testkit";

const SPEC = Bun.fileURLToPath(new URL("./LocalCache.tla", import.meta.url));
const CONFIG = Bun.fileURLToPath(new URL("./LocalCache_witness.cfg", import.meta.url));
const READER_CONFIG = Bun.fileURLToPath(
  new URL("./LocalCache_reader_witness.cfg", import.meta.url),
);
const T0 = 1_700_000_000_000;
const X = "01932f5e-7b6a-7c3d-8e9f-000000000001";
const TABS = ["a", "b"] as const;
const SCOPE = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

type TabName = (typeof TABS)[number];
type Kind = "feed" | "head" | "get" | "list";

/** The real engine left the model's behaviour; the message names the step. */
class Diverged extends Schema.TaggedError<Diverged, { readonly brand: unique symbol }>()(
  "Diverged",
  { message: Schema.String },
) {}

const diverged = (message: string) => Effect.fail(Diverged.make({ message }));

/** A read request waiting for the model to land it at some server event. */
interface Call {
  readonly kind: Kind;
  readonly cursor: string | null;
  readonly land: (e: number) => Effect.Effect<void>;
}

/** A send the server already applied; its reply waits for DrainLand. */
interface Sent {
  readonly tab: TabName;
  readonly result: SendResult;
  readonly answer: Deferred.Deferred<SendResult>;
}

/** An online write-through the server already applied; its reply waits for OnlineWriteLand. */
interface Online {
  readonly tab: TabName;
  readonly answer: Deferred.Deferred<void>;
}

/** The server as the model's variables describe it: x at revision 1 before the first change. */
interface Server {
  clock: number;
  readonly feed: Array<{
    readonly op: "upsert" | "delete";
    readonly rev: number;
    readonly at: number;
  }>;
  forgot: { readonly at: number; readonly below: number };
  lostAt: number;
}

interface DropGate {
  readonly dropping: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

interface Tab {
  readonly name: TabName;
  readonly engine: Effect.Success<typeof LocalEngineTesting.makeEngine>;
  readonly store: ReturnType<typeof LocalEngineTesting.makeStore>;
  /**
   * The same engine for `LocalStore.online`, without the reconciliation sync it forks afterwards
   * (its background scope is closed): the model's SyncStart stands for that sync.
   */
  readonly onlineStore: ReturnType<typeof LocalEngineTesting.makeStore>;
  readonly session: ReturnType<typeof LocalEngineTesting.makeSession>;
  readonly scope: Scope.Closeable;
  readonly calls: Queue.Queue<Call>;
  /** Notices other tabs published through the origin, delivered at the model's Hear. */
  readonly inbox: Queue.Queue<StoreNotice>;
  pending: Call | null;
  sync: Fiber.Fiber<void> | null;
  /** Armed by SignOutCount; the tab's next drop takes it. */
  gate: DropGate | null;
  /** The sign-out waiting at its drop, with the gate it took. */
  signOut: { readonly fiber: Fiber.Fiber<void, unknown>; readonly gate: DropGate } | null;
}

interface World {
  readonly origin: Origin;
  readonly server: Server;
  readonly tabs: Map<TabName, Tab>;
  readonly sends: Queue.Queue<Sent>;
  sent: Sent | null;
  drain: Fiber.Fiber<void> | null;
  readonly onlines: Queue.Queue<Online>;
  /** The write-through waiting for its reply, and the `LocalStore.online` call awaiting it. */
  online: { readonly sent: Online; readonly fiber: Fiber.Fiber<unknown, unknown> } | null;
  /** Model intent names (i1, i2, in queue order) by real intent id. */
  readonly names: Map<string, string>;
}

// --- The server after event e (FeedLen, SrvAt, CookieAt, ForgotAt in the spec).

const feedLen = (s: Server, e: number) => Arr.filter(s.feed, (c) => c.at <= e).length;

const srvAt = (s: Server, e: number) => {
  const last = s.feed[feedLen(s, e) - 1];
  if (last === undefined) return 1;
  return last.op === "delete" ? 0 : last.rev;
};

const cookieAt = (s: Server, e: number) => s.lostAt === 0 || e < s.lostAt;
const forgotAt = (s: Server, e: number) =>
  s.forgot.at > 0 && e >= s.forgot.at ? s.forgot.below : 0;
const unauthorized = UiError.signedOut;

const body = (revision: number) => Fake.contactBody(X, revision, `x${revision}`);

const changesAt = (
  s: Server,
  cursor: string | null,
  e: number,
): Effect.Effect<ChangesReply, UiError> => {
  if (!cookieAt(s, e)) return Effect.fail(unauthorized);
  const n = feedLen(s, e);
  const page = (from: number): ChangesReply => ({
    _tag: "Page",
    changes: Arr.map(s.feed.slice(from, n), (c, i) => ({
      seq: from + i + 1,
      collection: "contacts",
      id: X,
      op: c.op,
      revision: c.rev,
    })),
    nextCursor: String(n),
    hasMore: false,
    tag: `f${n}`,
  });
  if (cursor === null) return Effect.succeed(page(n));
  const start = Number(cursor);
  if (start < forgotAt(s, e)) return Effect.succeed({ _tag: "CursorMismatch" });
  return Effect.succeed(start === n ? { _tag: "NotModified" } : page(start));
};

const getAt = (s: Server, e: number): Effect.Effect<GetReply, UiError> => {
  if (!cookieAt(s, e)) return Effect.fail(unauthorized);
  const rev = srvAt(s, e);
  return Effect.succeed(
    rev === 0
      ? { _tag: "Gone", error: UiError.unexpected(404) }
      : { _tag: "Found", revision: rev, body: body(rev) },
  );
};

const listAt = (s: Server, e: number): Effect.Effect<ListReply, UiError> => {
  if (!cookieAt(s, e)) return Effect.fail(unauthorized);
  const rev = srvAt(s, e);
  const held = rev === 0 ? [] : [rev];
  return Effect.succeed({
    _tag: "Fresh",
    body: { items: Arr.map(held, body), nextCursor: null },
    ids: Arr.map(held, () => X),
    revisions: held,
    tag: `l${e}`,
  });
};

const emptyList: ListReply = {
  _tag: "Fresh",
  body: { items: [], nextCursor: null },
  ids: [],
  revisions: [],
  tag: null,
};

const http = (status: number): Reply => ({
  _tag: "Http",
  status,
  code: null,
  lostWorkspace: false,
});

/** Send(t, it, rd): the update applies when it goes out (a new revision, 404 or 401). */
const apply = (s: Server): SendResult => {
  if (!cookieAt(s, s.clock)) return { reply: http(401), error: unauthorized };
  const rev = srvAt(s, s.clock);
  if (rev === 0) return { reply: http(404), error: UiError.unexpected(404) };
  s.clock += 1;
  s.feed.push({ op: "upsert", rev: rev + 1, at: s.clock });
  return { reply: { _tag: "Ok", id: X, revision: rev + 1, body: body(rev + 1) }, error: null };
};

/** OnlineWriteStart: the write-through applies on the server when it goes out. */
const applyOnline = (s: Server) => {
  const rev = srvAt(s, s.clock) + 1;
  s.clock += 1;
  s.feed.push({ op: "upsert", rev, at: s.clock });
  return rev;
};

const jsonReply = (
  request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  status: number,
  value: Schema.Json,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(stringifyJson(value), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

/** The typed contract client of tab `name`: only `contacts.fromIco` answers, and only at OnlineWriteLand. */
const contractClient = (world: World, name: TabName) =>
  HttpApiClient.make(Api, { baseUrl: "http://replay" }).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.gen(function* () {
          if (!Str.endsWith("/contacts/from-ico")(new URL(request.url).pathname))
            return jsonReply(request, 404, {});
          const rev = applyOnline(world.server);
          const answer = yield* Deferred.make<void>();
          yield* Queue.offer(world.onlines, { tab: name, answer });
          yield* Deferred.await(answer);
          return jsonReply(request, 200, body(rev));
        }),
      ),
    ),
  );

/** A read the model lands later: queued on the tab, answered from the server at event e. */
const held = <A>(
  calls: Queue.Queue<Call>,
  kind: Kind,
  cursor: string | null,
  reply: (e: number) => Effect.Effect<A, UiError>,
) =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<A, UiError>();
    yield* Queue.offer(calls, {
      kind,
      cursor,
      land: (e) => answer.pipe(Deferred.complete(reply(e)), Effect.asVoid),
    });
    return yield* Deferred.await(answer);
  });

/** The first drop of a sign-out waits while a gate is armed (SignOutCount .. SignOutDrop). */
const gatedDrop = (inner: LocalPersistenceService, tab: () => Tab): LocalPersistenceService => ({
  ...inner,
  drop: (scope) =>
    Effect.suspend(() => {
      const gate = tab().gate;
      if (gate === null) return inner.drop(scope);
      tab().gate = null;
      return Deferred.succeed(gate.dropping, undefined).pipe(
        Effect.andThen(Deferred.await(gate.release)),
        Effect.andThen(inner.drop(scope)),
      );
    }),
});

const makeTab = (world: World, name: TabName, clock: TestClock) =>
  Effect.gen(function* () {
    const calls = yield* Queue.unbounded<Call>();
    const ports = yield* LocalMemory.tab(world.origin, { locksAvailable: true });
    const inner = yield* LocalPersistence.pipe(Effect.service, Effect.provide(ports));
    const base = yield* remoteOf(supportServer());
    const s = world.server;
    const client = yield* contractClient(world, name);
    const remote: LocalRemoteService = {
      ...base,
      changes: (_ws: string, cursor: string | null) =>
        held(calls, cursor === null ? "head" : "feed", cursor, (e) => changesAt(s, cursor, e)),
      get: () => held(calls, "get", null, (e) => getAt(s, e)),
      list: (_ws: string, collection: string) =>
        collection === "contacts"
          ? held(calls, "list", null, (e) => listAt(s, e))
          : Effect.succeed(emptyList),
      send: () =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<SendResult>();
          yield* Queue.offer(world.sends, { tab: name, result: apply(s), answer });
          return yield* Deferred.await(answer);
        }),
      online: (guard, intercept) => onlineClient(guard)(client, intercept),
    };
    const lookup = () => world.tabs.get(name) ?? tab;
    const layer = Layer.mergeAll(
      ports,
      Layer.succeed(LocalPersistence, gatedDrop(inner, lookup)),
      Layer.succeed(LocalClock, clock),
      Layer.succeed(LocalRemote, remote),
    );
    const scope = yield* Scope.make();
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provide(layer),
      Effect.provideService(Scope.Scope, scope),
    );
    const coordination = yield* LocalCoordination.pipe(Effect.service, Effect.provide(ports));
    const inbox = yield* Queue.unbounded<StoreNotice>();
    yield* coordination.notices.pipe(
      Stream.runForEach((notice) => Queue.offer(inbox, notice)),
      Effect.forkIn(scope),
    );
    const closed = yield* Scope.make();
    yield* Scope.close(closed, Exit.void);
    const tab: Tab = {
      name,
      engine,
      store: LocalEngineTesting.makeStore(engine),
      onlineStore: LocalEngineTesting.makeStore({ ...engine, fibers: closed }),
      session: LocalEngineTesting.makeSession(engine),
      scope,
      calls,
      inbox,
      pending: null,
      sync: null,
      gate: null,
      signOut: null,
    };
    return tab;
  });

/** Lets forked work (activation's drain) run to its next suspension. */
const quiesce = Effect.repeat(Effect.yieldNow, { times: 50 });

const makeWorld = Effect.gen(function* () {
  const origin = yield* LocalMemory.makeOrigin;
  // one Workspace database from the start, so every sign-out reaches its drop
  yield* Ref.update(origin.databases, (all) =>
    new Map(all).set(databaseName(SCOPE), { cache: emptyCache, outbox: [], lostAt: Option.none() }),
  );
  // writes queue and drain only when the model sends them
  yield* Ref.set(origin.online, false);
  const clock = yield* makeTestClock(T0);
  const world: World = {
    origin,
    server: { clock: 0, feed: [], forgot: { at: 0, below: 0 }, lostAt: 0 },
    tabs: new Map(),
    sends: yield* Queue.unbounded<Sent>(),
    sent: null,
    drain: null,
    onlines: yield* Queue.unbounded<Online>(),
    online: null,
    names: new Map(),
  };
  for (const name of TABS) {
    const tab = yield* makeTab(world, name, clock);
    world.tabs.set(name, tab);
  }
  yield* Effect.forEach(world.tabs.values(), (tab) => tab.session.activate(USER), {
    concurrency: 1,
    discard: true,
  });
  yield* quiesce;
  return world;
});

/** The next queued item, or none once `fiber` ended without queueing one. */
const settle = <A, B, E>(queue: Queue.Queue<A>, fiber: Fiber.Fiber<B, E>) =>
  Queue.take(queue).pipe(
    Effect.asSome,
    Effect.raceFirst(fiber.pipe(Fiber.await, Effect.as(Option.none<A>()))),
  );

const tabOf = (world: World, name: string | undefined) =>
  Effect.suspend(() => {
    const tab = world.tabs.get(name === "b" ? "b" : "a");
    return tab === undefined || (name !== "a" && name !== "b")
      ? diverged(`no tab ${name}`)
      : Effect.succeed(tab);
  });

const settleSync = (tab: Tab) =>
  Effect.gen(function* () {
    if (tab.sync === null) return;
    const next = yield* settle(tab.calls, tab.sync);
    tab.pending = Option.getOrNull(next);
    if (tab.pending === null) tab.sync = null;
  });

const settleDrain = (world: World) =>
  Effect.gen(function* () {
    if (world.drain === null) return;
    const next = yield* settle(world.sends, world.drain);
    world.sent = Option.getOrNull(next);
    if (world.sent === null) world.drain = null;
  });

const LAND_KIND: Readonly<Record<string, Kind>> = {
  FeedLand: "feed",
  HeadLand: "head",
  GetLand: "get",
  ListLand: "list",
};

const land = (tab: Tab, step: string, e: number) =>
  Effect.gen(function* () {
    const call = tab.pending;
    if (call === null || call.kind !== LAND_KIND[step])
      return yield* diverged(`${step}: ${tab.name} waits on ${call?.kind}`);
    tab.pending = null;
    yield* call.land(e);
    yield* settleSync(tab);
  });

const startSync = (tab: Tab) =>
  Effect.gen(function* () {
    tab.sync = yield* Effect.forkChild(tab.session.sync(WS));
    yield* settleSync(tab);
  });

const enqueue = (world: World, tab: Tab) =>
  Effect.gen(function* () {
    const written = yield* tab.store.write("contacts.update", {
      workspaceId: WS,
      contactId: X,
      expectedRevision: 1,
      payload: { name: `w${world.names.size + 1}` },
    });
    if (written._tag !== "Queued") return yield* diverged(`Enqueue answered ${written._tag}`);
    world.names.set(written.intent.id, `i${world.names.size + 1}`);
  });

const drainSend = (world: World, tab: Tab) =>
  Effect.gen(function* () {
    world.drain = yield* Effect.forkChild(LocalEngineTesting.drainAll(tab.engine));
    yield* settleDrain(world);
  });

const drainLand = (world: World) =>
  Effect.gen(function* () {
    const sent = world.sent;
    if (sent === null) return yield* diverged("DrainLand with no send in flight");
    world.sent = null;
    yield* Deferred.succeed(sent.answer, sent.result);
    yield* settleDrain(world);
  });

const onlineWriteStart = (world: World, tab: Tab) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      tab.onlineStore.online((api) =>
        api.contacts.fromIco({ params: { workspaceId: WS }, payload: { ico: "12345678" } }),
      ),
    );
    const sent = yield* settle(world.onlines, fiber);
    if (Option.isNone(sent))
      return yield* diverged(`${tab.name}: the write-through never went out`);
    world.online = { sent: sent.value, fiber };
  });

const onlineWriteLand = (world: World) =>
  Effect.gen(function* () {
    const waiting = world.online;
    if (waiting === null) return yield* diverged("OnlineWriteLand with no write-through in flight");
    world.online = null;
    yield* Deferred.succeed(waiting.sent.answer, undefined);
    const exit = yield* Fiber.await(waiting.fiber);
    if (Exit.isFailure(exit))
      return yield* diverged(`${waiting.sent.tab}: the write-through failed: ${exit.cause}`);
  });

const signOutCount = (tab: Tab, mode: string) =>
  Effect.gen(function* () {
    const gate = { dropping: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
    tab.gate = gate;
    const fiber = yield* Effect.forkChild(
      tab.session.signOut(mode === "keep" ? "keepUnsynced" : "discardUnsynced"),
    );
    const reached = yield* gate.dropping.pipe(
      Deferred.await,
      Effect.as(true),
      Effect.raceFirst(fiber.pipe(Fiber.await, Effect.as(false))),
    );
    if (!reached) return yield* diverged(`${tab.name}: sign-out ended before its drop`);
    tab.signOut = { fiber, gate };
  });

const signOutDrop = (tab: Tab) =>
  Effect.gen(function* () {
    const waiting = tab.signOut;
    if (waiting === null) return yield* diverged(`${tab.name}: no sign-out waits at its drop`);
    tab.signOut = null;
    yield* Deferred.succeed(waiting.gate.release, undefined);
    const exit = yield* Fiber.await(waiting.fiber);
    if (Exit.isFailure(exit)) return yield* diverged(`${tab.name}: sign-out failed`);
  });

/** Another device's write, a compaction or the cookie loss: one server event each. */
const serverEvent = (s: Server, step: string) =>
  Effect.sync(() => {
    s.clock += 1;
    const rev = srvAt(s, s.clock - 1);
    if (step === "OtherUpsert") s.feed.push({ op: "upsert", rev: rev + 1, at: s.clock });
    if (step === "OtherDelete") s.feed.push({ op: "delete", rev, at: s.clock });
    if (step === "Compact") s.forgot = { at: s.clock, below: s.feed.length };
    if (step === "LoseCookie") s.lostAt = s.clock;
  });

const SESSION_NOTICES = new Set(["session", "signedOut"]);

/** The session or sign-out notice another tab really published reaches this tab's handler. */
const hear = (tab: Tab) =>
  Effect.flatMap(Queue.clear(tab.inbox), (notices) =>
    Option.match(
      Arr.findLast(notices, (notice) => SESSION_NOTICES.has(notice.store)),
      {
        onNone: () => diverged(`tab ${tab.name} heard no session notice`),
        onSome: (notice) => LocalEngineTesting.onNotice(tab.engine, notice),
      },
    ),
  );

const SERVER_STEPS = new Set(["OtherUpsert", "OtherDelete", "Compact", "LoseCookie"]);
/** The two steps of a collection read, which commit nothing (ADR-0018 OverlayMonotone). */
const READ_STEPS = new Set(["ReadBegin", "ReadEnd"]);

/** Plays one model step (act = <<step, tab, detail, event>>) on the real engine. */
const play = (world: World, act: ReadonlyArray<TlaValue>) =>
  Effect.gen(function* () {
    const step = text(act[0]) ?? "";
    yield* Ref.set(world.origin.online, step === "DrainSend" || step === "DrainLand");
    if (SERVER_STEPS.has(step)) return yield* serverEvent(world.server, step);
    if (READ_STEPS.has(step)) return;
    if (step === "DrainLand") return yield* drainLand(world);
    if (step === "OnlineWriteLand") return yield* onlineWriteLand(world);
    const tab = yield* tabOf(world, text(act[1]));
    if (step in LAND_KIND) return yield* land(tab, step, int(act[3]) ?? -1);
    switch (step) {
      case "SyncStart":
        return yield* startSync(tab);
      case "Enqueue":
        return yield* enqueue(world, tab);
      case "DrainSend":
        return yield* drainSend(world, tab);
      case "OnlineWriteStart":
        return yield* onlineWriteStart(world, tab);
      case "SessionLost":
        return yield* tab.session.onSessionLost;
      case "Hear":
        return yield* hear(tab);
      case "SignOutCount":
        return yield* signOutCount(tab, text(act[2]) ?? "");
      case "SignOutDrop":
        return yield* signOutDrop(tab);
      default:
        return yield* diverged(`unknown step ${step}`);
    }
  });

// --- One state in the model's vocabulary, read off the real engine or the trace.

interface Observed {
  readonly cache: {
    readonly rec: number;
    readonly stale: boolean;
    readonly raced: boolean;
    readonly list: number;
    readonly cp: number;
  };
  readonly outbox: ReadonlyArray<string>;
  readonly blocked: ReadonlyArray<string>;
  readonly user: ReadonlyArray<boolean>;
  readonly paused: ReadonlyArray<boolean>;
  readonly sy: ReadonlyArray<string>;
  readonly dr: string;
  readonly ow: string;
  readonly so: string;
  readonly server: {
    readonly clock: number;
    readonly feed: ReadonlyArray<string>;
    readonly forgot: string;
    readonly lostAt: number;
  };
}

const BLOCKED = new Set(["Blocked", "NeedsSignIn"]);

const syncLabel = (call: Tab["pending"]) => {
  if (call === null) return "idle";
  return call.kind === "feed" ? `feed:${call.cursor}` : call.kind;
};

const observeTab = (tab: Tab) =>
  Effect.gen(function* () {
    const call = tab.pending;
    const state = yield* Ref.get(tab.engine.session);
    return {
      user: state._tag === "Active",
      paused: state.paused,
      sy: syncLabel(call),
    };
  });

const listRevision = (lists: ReadonlyArray<CachedList>) => {
  const match = Arr.findFirst(lists, (row) => row.ids.includes(X));
  if (Option.isNone(match)) return 0;
  const list = match.value;
  if (list.stale === true) return -1;
  const parsed = Schema.decodeUnknownOption(
    Schema.Struct({ items: Schema.Array(Schema.Struct({ revision: Schema.Finite })) }),
  )(list.body);
  return Option.isSome(parsed) ? (parsed.value.items[0]?.revision ?? -9) : -9;
};

const observe = (world: World) =>
  Effect.gen(function* () {
    const db = (yield* Ref.get(world.origin.databases)).get(databaseName(SCOPE));
    const cache = db?.cache ?? emptyCache;
    const record = cache.records.get(CachePlanner.recordKey("contacts", X));
    const lists = Arr.filter([...cache.lists.values()], (l) => l.collection === "contacts");
    const outbox = db?.outbox ?? [];
    const name = (id: string) => world.names.get(id) ?? id;
    const tabs = yield* Effect.forEach(TABS, (t) => Effect.flatMap(tabOf(world, t), observeTab), {
      concurrency: 1,
    });
    const waiting = Arr.findFirst([...world.tabs.values()], (t) => t.signOut !== null);
    const s = world.server;
    const observed: Observed = {
      cache: {
        rec: record?.revision ?? 0,
        stale: record?.stale ?? false,
        raced: record?.raced === true,
        list: listRevision(lists),
        cp: Option.match(cache.checkpoint, { onNone: () => -1, onSome: (c) => Number(c.cursor) }),
      },
      outbox: Arr.map(outbox, (i) => name(i.id)),
      blocked: Arr.sort(
        Arr.map(
          Arr.filter(outbox, (i) => BLOCKED.has(i.state._tag)),
          (i) => name(i.id),
        ),
        Order.String,
      ),
      user: Arr.map(tabs, (t) => t.user),
      paused: Arr.map(tabs, (t) => t.paused),
      sy: Arr.map(tabs, (t) => t.sy),
      dr: world.sent === null ? "idle" : `sent:${world.sent.tab}`,
      ow: world.online === null ? "idle" : `sent:${world.online.sent.tab}`,
      so: Option.match(waiting, { onNone: () => "idle", onSome: (t) => `drop:${t.name}` }),
      server: {
        clock: s.clock,
        feed: Arr.map(s.feed, (c) => `${c.op}/${c.rev}/${c.at}`),
        forgot: `${s.forgot.at}/${s.forgot.below}`,
        lostAt: s.lostAt,
      },
    };
    return observed;
  });

const modelSy = (sy: TlaValue | undefined) => {
  const pc = text(field(sy, "pc")) ?? "";
  return pc === "feed" ? `feed:${int(field(sy, "cur"))}` : pc;
};

const modelFn = (vars: ReadonlyMap<string, TlaValue>, name: string) =>
  Arr.map(TABS, (t) => field(vars.get(name), t));

/** The model state in the same shape. */
const expected = (vars: ReadonlyMap<string, TlaValue>): Observed => {
  const cache = vars.get("cache");
  const names = (v: TlaValue | undefined) => Arr.map(items(v), (i) => text(i) ?? "");
  const outbox = names(vars.get("outbox"));
  const blocked = new Set(names(vars.get("blocked")));
  const dr = vars.get("dr");
  const ow = vars.get("ow");
  const so = vars.get("so");
  const forgot = vars.get("forgot");
  return {
    cache: {
      rec: int(field(cache, "rec")) ?? -9,
      stale: bool(field(cache, "stale")) ?? false,
      raced: bool(field(cache, "raced")) ?? false,
      list: int(field(cache, "list")) ?? -9,
      cp: int(field(cache, "cp")) ?? -9,
    },
    outbox,
    blocked: Arr.sort(
      Arr.filter(outbox, (i) => blocked.has(i)),
      Order.String,
    ),
    user: Arr.map(modelFn(vars, "user"), (v) => bool(v) ?? false),
    paused: Arr.map(modelFn(vars, "paused"), (v) => bool(v) ?? false),
    sy: Arr.map(modelFn(vars, "sy"), modelSy),
    dr: text(field(dr, "pc")) === "sent" ? `sent:${text(field(dr, "tab"))}` : "idle",
    ow: text(field(ow, "pc")) === "sent" ? `sent:${text(field(ow, "tab"))}` : "idle",
    so: text(field(so, "pc")) === "drop" ? `drop:${text(field(so, "tab"))}` : "idle",
    server: {
      clock: int(vars.get("clock")) ?? -9,
      feed: Arr.map(
        items(vars.get("feed")),
        (c) => `${text(field(c, "op"))}/${int(field(c, "rev"))}/${int(field(c, "at"))}`,
      ),
      forgot: `${int(field(forgot, "at"))}/${int(field(forgot, "below"))}`,
      lostAt: int(vars.get("lostAt")) ?? -9,
    },
  };
};

const actLabel = (act: ReadonlyArray<TlaValue>) =>
  Arr.join(
    Arr.map(act, (v) => text(v) ?? String(int(v))),
    " ",
  );

const compare = (n: number, label: string, vars: ReadonlyMap<string, TlaValue>, world: World) =>
  Effect.gen(function* () {
    const observed = yield* observe(world);
    const real = JSON.stringify(observed);
    const model = JSON.stringify(expected(vars));
    if (real !== model)
      return yield* diverged(`step ${n} (${label}):\n  real  ${real}\n  model ${model}`);
  });

/** Replays a trace; succeeds with the steps played. */
const replay = (states: ReadonlyArray<TraceState>) =>
  Effect.gen(function* () {
    const [first, ...rest] = states;
    if (first === undefined) return yield* diverged("empty trace");
    const world = yield* makeWorld;
    yield* compare(0, "Init", first.vars, world);
    const played: Array<string> = [];
    for (const [n, state] of rest.entries()) {
      const act = items(state.vars.get("act"));
      yield* play(world, act);
      played.push(actLabel(act));
      yield* compare(n + 1, actLabel(act), state.vars, world);
    }
    yield* Effect.forEach(world.tabs.values(), (tab) => Scope.close(tab.scope, Exit.void), {
      concurrency: 1,
      discard: true,
    });
    return played;
  });

/** The steps played, or the divergence. */
const witness = (name: string, config = CONFIG) =>
  Effect.runPromise(
    witnessTrace(SPEC, config, `NotW_${name}`).pipe(
      Effect.flatMap(replay),
      Effect.match({
        onSuccess: (steps) => ({ steps, divergence: null }),
        onFailure: (error) => ({ steps: [], divergence: String(error) }),
      }),
      Effect.provide(ToolchainServicesLive),
    ),
  );

const WITNESSES: ReadonlyArray<readonly [string, string]> = [
  ["ExpiredFeed", "an expired session at reconnect wipes the cache and pauses the tab"],
  ["Invalidated", "a feed page invalidates the previously confirmed list and record together"],
  ["RefetchFresh", "a feed upsert marks x stale and the refetch, still anchored, lands it fresh"],
  ["CasRaced", "a feed page whose base cursor another tab moved keeps the newer checkpoint"],
  ["MismatchResync", "a cursor_mismatch wipes, takes the head and rehydrates the list fresh"],
  ["ListRaced", "a rehydrate list read overtaken by another tab's feed page lands stale"],
  ["HearWipes", "the session notice wipes what this tab committed after the other tab's wipe"],
  ["DrainDropped", "a write reply that lands after the session was lost writes no cache"],
  ["DrainStale", "a write reply sent before the head cursor was set lands stale"],
  ["DrainUnanchored", "a write reply before the first checkpoint leaves the cache empty"],
  ["ListAfterSignOut", "a rehydrate list reply that lands after sign-out recreates no cache"],
  ["Drain401", "a 401 on a send pauses, wipes the caches and keeps the intent"],
  ["SignOutDiscard", "a discarding sign-out drops the outbox it counted"],
  ["EnqueueAfterSignOut", "the other tab still queues once the first tab signed out"],
  ["HearSignedOut", "the other tab hears the sign-out, pauses, wipes and forgets the user"],
  ["WriteThroughFresh", "a LocalStore.online write-through lands its confirmed record fresh"],
  ["WriteThroughStale", "a write-through overtaken by a feed page since its sentAt lands stale"],
  ["WriteThroughDropped", "a write-through reply after the session was lost writes no cache"],
];

for (const [name, what] of WITNESSES) {
  test(`W_${name}: ${what}`, async () => {
    const result = await witness(name);
    expect(result).toEqual({ steps: expect.any(Array), divergence: null });
    expect(result.steps.length).toBeGreaterThan(0);
  }, 120_000);
}

test("W_OutboxFirstRead: outbox-first two-step read (ReadBegin -> ReadEnd) is reachable and holds OverlayMonotone", async () => {
  const result = await witness("OutboxFirstRead", READER_CONFIG);
  expect(result).toEqual({ steps: expect.any(Array), divergence: null });
  expect(Arr.some(result.steps, (step) => Str.startsWith("ReadBegin")(step))).toBe(true);
  expect(Arr.some(result.steps, (step) => Str.startsWith("ReadEnd")(step))).toBe(true);
}, 120_000);

// Exhaust every placement of one external change relative to one foreground HTTP read.
// The later offline read must not expose a tombstone or a row from a lost session.
for (const event of ["edit", "delete", "expire"] as const) {
  for (const kind of ["list", "get"] as const) {
    for (const phase of ["before", "during", "after"] as const) {
      test(`foreground ${kind}: ${event} ${phase} the read`, async () => {
        await Effect.runPromise(
          Effect.gen(function* () {
            const { tab, server, origin } = yield* setup();
            Fake.serverPut(server, X, "old");
            yield* tab.session.sync(WS);
            const change = Effect.suspend(() => {
              if (event === "expire") return tab.session.onSessionLost;
              if (event === "delete") Fake.serverDelete(server, X);
              else Fake.serverPut(server, X, "new");
              return tab.session.sync(WS);
            });
            const remote = tab.engine.remote;
            const during = phase === "during" ? change : Effect.void;
            const store = LocalEngineTesting.makeStore({
              ...tab.engine,
              remote: {
                ...remote,
                list: (ws, collection, query) =>
                  remote.list(ws, collection, query, null).pipe(Effect.tap(() => during)),
                get: (ws, collection, id) =>
                  remote.get(ws, collection, id).pipe(Effect.tap(() => during)),
              },
            });
            if (phase === "before") yield* change;
            const request = {
              collection: "contacts",
              workspaceId: WS,
              policy: "networkFirst",
            } as const;
            if (kind === "list")
              yield* Effect.ignore(store.list({ ...request, query: { limit: 100 } }));
            else yield* Effect.ignore(store.get({ ...request, id: X }));
            if (phase === "after") yield* change;
            server.up = false;
            yield* Ref.set(origin.online, false);
            const database = (yield* Ref.get(origin.databases)).get(databaseName(SCOPE));
            const cache = database?.cache ?? emptyCache;
            expect(Option.isNone(cache.checkpoint)).toBe(event === "expire");
            expect(cache.records.size === 0 || event !== "expire").toBe(true);
            const lists = Arr.filter(
              [...cache.lists.values()],
              (row) => row.collection === "contacts",
            );
            const revision = listRevision(lists);
            expect(event === "edit" ? [-1, 2] : [0]).toContain(revision);
            const detail = yield* Effect.option(
              tab.store.get({ collection: "contacts", workspaceId: WS, id: X }),
            );
            expect(Option.map(detail, (value) => value.value.revision)).toEqual(
              event === "edit" ? Option.some(2) : Option.none(),
            );
          }),
        );
      });
    }
  }
}

// A first read can race a denial before a head exists. A pre-existing unanchored
// row (for example a confirmed write) must disappear along with the late reply.
for (const kind of ["list", "get"] as const) {
  test(`foreground ${kind}: workspace access revoked before the initial checkpoint`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, X, "old");
        const storage = yield* tab.engine.persistence.open(SCOPE);
        yield* storage.commitCache(CachePlanner.planRecord("contacts", "other", 1, {}, 0));
        const remote = tab.engine.remote;
        const denied = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...remote,
            changes: () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS })),
          },
        });
        const store = LocalEngineTesting.makeStore({
          ...tab.engine,
          remote: {
            ...remote,
            list: (ws, collection, query) =>
              remote.list(ws, collection, query, null).pipe(Effect.tap(() => denied.sync(WS))),
            get: (ws, collection, id) =>
              remote.get(ws, collection, id).pipe(Effect.tap(() => denied.sync(WS))),
          },
        });
        const request = { collection: "contacts", workspaceId: WS } as const;
        if (kind === "list") yield* Effect.ignore(store.list({ ...request, query: {} }));
        else yield* Effect.ignore(store.get({ ...request, id: X }));
        server.up = false;
        const old = yield* storage.readRecord("contacts", "other");
        const late = yield* storage.readRecord("contacts", X);
        const offline = yield* Effect.option(tab.store.get({ ...request, id: X }));
        expect(Option.isNone(old)).toBe(true);
        expect(Option.isNone(late)).toBe(true);
        expect(Option.isNone(offline)).toBe(true);
      }),
    );
  });
}

for (const kind of ["create", "conflict"] as const) {
  test(`outbox ${kind}: workspace denial during an unanchored reply`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        // Let activation finish its initial drain before opening the workspace.
        yield* quiesce;
        const remote = tab.engine.remote;
        const denied = LocalEngineTesting.makeSession({
          ...tab.engine,
          remote: {
            ...remote,
            changes: () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS })),
          },
        });
        let wiped = false;
        const revoke = () =>
          denied.sync(WS).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                wiped = true;
              }),
            ),
          );
        const store = LocalEngineTesting.makeStore({
          ...tab.engine,
          remote: {
            ...remote,
            send: (intent, id) =>
              remote
                .send(intent, id)
                .pipe(Effect.tap(() => (kind === "create" ? revoke() : Effect.void))),
            get: (ws, collection, id) => remote.get(ws, collection, id).pipe(Effect.tap(revoke)),
          },
        });
        if (kind === "create") {
          yield* store.write("contacts.create", { workspaceId: WS, payload: { name: "private" } });
        } else {
          Fake.serverPut(server, X, "old");
          Fake.serverPut(server, X, "private");
          yield* store.write("contacts.update", {
            workspaceId: WS,
            contactId: X,
            expectedRevision: 1,
            payload: { name: "mine" },
          });
        }
        expect(wiped).toBe(true);
        server.up = false;
        const storage = yield* tab.engine.persistence.open(SCOPE);
        const late = yield* storage.readRecord("contacts", X);
        const offline = yield* Effect.option(
          tab.store.get({ collection: "contacts", workspaceId: WS, id: X }),
        );
        expect(Option.isNone(late)).toBe(true);
        expect(Option.isNone(offline)).toBe(true);
      }),
    );
  });
}

for (const path of ["recovery401", "recovery404", "direct404"] as const) {
  test(`${path}: a write-side denial clears the warm workspace`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { tab, server } = yield* setup({ locksAvailable: path !== "direct404" });
        yield* quiesce;
        Fake.serverPut(server, X, "private");
        yield* tab.session.sync(WS);
        const request = { collection: "contacts", workspaceId: WS, id: X } as const;
        const warm = yield* tab.store.get(request);
        expect(warm.source).toBe("cache");
        Fake.serverPut(server, X, "newer");
        const denied = NotFound.make({ entity: "Workspace", id: WS });
        const remote = tab.engine.remote;
        const store = LocalEngineTesting.makeStore({
          ...tab.engine,
          remote: {
            ...remote,
            send:
              path === "direct404"
                ? () =>
                    Effect.succeed({
                      reply: { _tag: "Http", status: 404, lostWorkspace: true, code: null },
                      error: denied,
                    })
                : remote.send,
            get: () => Effect.fail(path === "recovery401" ? unauthorized : denied),
          },
        });
        yield* store.write("contacts.update", {
          workspaceId: WS,
          contactId: X,
          expectedRevision: 1,
          payload: { name: "mine" },
        });
        server.up = false;
        const storage = yield* tab.engine.persistence.open(SCOPE);
        const checkpoint = yield* storage.readCheckpoint;
        const record = yield* storage.readRecord("contacts", X);
        const offline = yield* Effect.option(tab.store.get(request));
        expect(Option.isNone(checkpoint)).toBe(true);
        expect(Option.isNone(record)).toBe(true);
        expect(Option.isNone(offline)).toBe(true);
      }),
    );
  });
}

test("lookup reply after workspace revocation is neither returned nor stored", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      yield* quiesce;
      yield* tab.session.sync(WS);
      const remote = tab.engine.remote;
      const revoked = LocalEngineTesting.makeSession({
        ...tab.engine,
        remote: {
          ...remote,
          changes: () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS })),
        },
      });
      const denied = { _tag: "Denied" } as const;
      const store = LocalEngineTesting.makeStore({
        ...tab.engine,
        remote: {
          ...remote,
          lookups: () =>
            revoked.sync(WS).pipe(
              Effect.as({
                workspace: denied,
                branding: denied,
                taxDefaults: denied,
                bankAccounts: denied,
                series: denied,
                templates: { _tag: "Fresh", tag: "before", value: [] },
              } as const),
            ),
        },
      });
      const result = yield* Effect.flip(store.lookup({ workspaceId: WS, kind: "templates" }));
      expect(result._tag).toBe("Forbidden");
      const storage = yield* tab.engine.persistence.open(SCOPE);
      const row = yield* storage.readLookup("v1");
      expect(Option.isNone(row)).toBe(true);
    }),
  );
});

// A push witness exposes environmental inputs between complete pulls. The ordinary
// feed replay above checks the individual calls inside a pull.
const pushWorld = Effect.gen(function* () {
  const { origin, server, clock, tab } = yield* setup();
  const other = yield* Fake.openTab(origin, server, clock);
  yield* other.session.activate(USER);
  yield* quiesce;
  Fake.serverPut(server, X, "initial");
  server.feed.length = 0;
  yield* tab.session.sync(WS);
  const storage = yield* tab.engine.persistence.open(SCOPE);
  const sibling = yield* tab.engine.persistence.open({ ...SCOPE, workspaceId: WS2 });
  yield* sibling.commitCache(CachePlanner.planCheckpoint("untouched", null, T0));
  const connections: Array<readonly [string, string, string | null]> = [];
  const pulls: Array<string | null> = [];
  const open = Effect.fn("Replay.pushTab")(function* (name: string, current: typeof tab) {
    const events = yield* Queue.unbounded<RemotePushEvent>();
    const visible = yield* Queue.unbounded<boolean>();
    const { remote, coordination } = current.engine;
    const engine = {
      ...current.engine,
      coordination: { ...coordination, foreground: Stream.fromQueue(visible) },
      remote: {
        ...remote,
        changes: (...args: Parameters<typeof remote.changes>) => {
          pulls.push(args[1]);
          return remote.changes(...args);
        },
        subscribeChanges: (id: string, cursor: string | null) => {
          connections.push([name, id, cursor]);
          return Stream.fromQueue(events);
        },
      },
    };
    yield* Ref.set(engine.push.foreground, false);
    yield* Ref.set(engine.active, new Set([WS]));
    yield* Effect.forkScoped(LocalEngineTesting.background(engine));
    yield* quiesce;
    return { events, visible, store: LocalEngineTesting.makeStore(engine), engine };
  });
  const a = yield* open("a", tab);
  const b = yield* open("b", other);
  return { a, b, server, storage, sibling, connections, pulls, origin };
});

type PushWorld = Effect.Success<typeof pushWorld>;

const checkObservation = <A, B>(state: TraceState, actual: A, model: B) =>
  Bun.deepEquals(actual, model, true)
    ? Effect.void
    : diverged(
        `${actLabel(items(state.vars.get("act")))}: real ${Bun.inspect(actual)}, model ${Bun.inspect(model)}`,
      );

const pushInput = Effect.fn("Replay.pushInput")(function* (world: PushWorld, state: TraceState) {
  const act = items(state.vars.get("act"));
  const action = text(act[0]);
  const name = text(act[1]);
  const tab = name === "a" ? world.a : world.b;
  switch (action) {
    case "Acquire":
      if (text(field(state.vars.get("sse"), "reason")) === "Reconnect")
        yield* VirtualClock.adjust("2 seconds");
      else yield* Queue.offer(tab.visible, true);
      break;
    case "Hide":
      yield* Queue.offer(tab.visible, false);
      break;
    case "OtherUpsert":
      Fake.serverPut(world.server, X, "updated");
      break;
    case "Compact":
      world.server.forgottenBefore = world.server.feed.length;
      break;
    case "Nudge":
    case "Reconnect":
    case "AccessLost":
      yield* Queue.offer(tab.events, { _tag: action });
      break;
    case "ReadFirst": {
      const row = yield* tab.store.get({ workspaceId: WS, collection: "contacts", id: X });
      yield* checkObservation(state, [row.source, row.value.revision], ["cache", int(act[2])]);
      break;
    }
    default:
      return;
  }
  yield* quiesce;
});

const checkPush = Effect.fn("Replay.checkPush")(function* (world: PushWorld, state: TraceState) {
  const act = items(state.vars.get("act"));
  const action = text(act[0]);
  const cache = state.vars.get("cache");
  const cp = int(field(cache, "cp"));
  const tab = text(act[1]) === "a" ? world.a : world.b;
  if (action === "AccessLost") {
    const checkpoint = yield* world.storage.readCheckpoint;
    const record = yield* world.storage.readRecord("contacts", X);
    const sibling = yield* world.sibling.readCheckpoint;
    const active = yield* Ref.get(tab.engine.active);
    const paused = (yield* Ref.get(tab.engine.session)).paused;
    const outbox = yield* world.storage.readOutbox;
    yield* checkObservation(
      state,
      {
        wiped: Option.isNone(checkpoint) && Option.isNone(record),
        sibling: Option.getOrThrow(sibling).cursor,
        active: active.has(WS),
        paused,
        rows: Arr.map(outbox, (row) => row.state),
      },
      {
        wiped: true,
        sibling: "untouched",
        active: false,
        paused: false,
        rows: [{ _tag: "Blocked", reason: "lostAccess", status: 404, code: null }],
      },
    );
    return;
  }
  if (action === "Acquire")
    yield* checkObservation(state, world.connections.shift(), [
      text(act[1]),
      WS,
      String(world.server.feed.length),
    ]);
  if (action === "SyncStart") yield* checkObservation(state, world.pulls.shift(), String(cp));
  if (action === "HeadLand") yield* checkObservation(state, world.pulls.shift(), null);
  if (action === "GetLand" || action === "ListLand" || action === "OtherUpsert") {
    const checkpoint = yield* world.storage.readCheckpoint;
    const record = yield* world.storage.readRecord("contacts", X);
    const row = Option.getOrThrow(record);
    yield* checkObservation(
      state,
      [Option.getOrThrow(checkpoint).cursor, row.revision, row.stale],
      [String(cp), int(field(cache, "rec")), bool(field(cache, "stale"))],
    );
  }
});

for (const name of ["Handoff", "Reconnect", "PushMismatch", "AccessLost"]) {
  test(`W_${name}: replay the push stream`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const states = yield* witnessTrace(SPEC, CONFIG, `NotW_${name}`, "PushWitnessSpec");
        const world = yield* pushWorld;
        if (name === "AccessLost") {
          yield* Ref.set(world.origin.online, false);
          yield* world.a.store.write("contacts.create", {
            workspaceId: WS,
            payload: { name: "queued" },
          });
          yield* quiesce;
          yield* Ref.set(world.origin.online, true);
        }
        for (const state of states) {
          yield* pushInput(world, state);
          yield* checkPush(world, state);
        }
        expect(world.connections).toEqual([]);
        expect(world.pulls).toEqual([]);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(VirtualClock.layer(), ToolchainServicesLive)),
      ),
    );
  }, 60_000);
}

// Exhaust the placements of one event around a resumed summary-to-detail batch.
// A raced batch must publish neither the old detail nor a completed marker.
for (const event of ["delete", "edit", "expire"] as const) {
  for (const phase of ["before", "during", "after"] as const) {
    test(`backfill detail: ${event} ${phase} the read`, async () => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { tab, server } = yield* setup();
          const storage = yield* tab.engine.persistence.open(SCOPE);
          yield* Ref.set(tab.engine.push.foreground, false);
          Fake.serverPut(server, X, "old");
          const engine = {
            ...tab.engine,
            remote: {
              ...tab.engine.remote,
              list: (
                ws: string,
                collection:
                  | "contacts"
                  | "documents"
                  | "expenses"
                  | "priceListItems"
                  | "bankMovements",
              ) =>
                collection === "expenses"
                  ? tab.engine.remote.list(ws, collection, {}, null)
                  : Effect.succeed(emptyList),
            },
          };
          yield* LocalEngineTesting.makeSession(engine).sync(WS);
          const change = Effect.suspend(() => {
            if (event === "expire") return tab.session.onSessionLost;
            return storage.commitCache(
              CachePlanner.planChanges(
                {
                  _tag: "Page",
                  changes: [
                    {
                      seq: 2,
                      collection: "expenses",
                      op: event === "delete" ? "delete" : "upsert",
                      id: X,
                      revision: 2,
                    },
                  ],
                  nextCursor: "2",
                  hasMore: false,
                  tag: "new",
                },
                "1",
                2,
              ),
            );
          });
          const job = {
            engine,
            storage,
            scope: SCOPE,
            generation: yield* Ref.get(tab.engine.push.sessionGeneration),
            request: <A>(remote: Effect.Effect<A, UiError>) =>
              phase === "during" ? remote.pipe(Effect.tap(() => Effect.orDie(change))) : remote,
          };
          if (phase === "before") yield* change;
          yield* Backfill.batch(job, "1");
          if (phase === "after") yield* change;
          const row = yield* storage.readRecord("expenses", X);
          const marker = yield* storage.readList("expenses", "backfill:v1");
          expect(Option.exists(row, (record) => !record.stale)).toBe(false);
          expect(Option.isNone(row) || event === "edit").toBe(true);
          expect(Option.exists(marker, (record) => record.stale === false)).toBe(false);
        }),
      );
    });
  }
}

// Exhaust both orders of one anchored view reply and a single invalidation.
// The feed can advance without an entity reference, including on a role change.
for (const invalidation of ["advance", "partial", "wipe", "deny"] as const) {
  for (const order of ["before", "after"] as const) {
    test(`view reply ${order} ${invalidation} cannot survive it`, () => {
      const commitPlan = CachePlanner.applyCachePlan;
      const start = commitPlan(emptyCache, CachePlanner.planCheckpoint("a", null, 0, "1"));
      const view = { cursor: "a", tag: "1", value: { key: "roster", savedAt: 1, body: [] } };
      const save = { ...emptyPlan, view };
      const before = order === "before" ? commitPlan(start, save) : start;
      expect([...before.views.values()]).toEqual(order === "before" ? [view.value] : []);
      const advance = CachePlanner.planChanges(
        {
          _tag: "Page",
          changes: [],
          nextCursor: "b",
          tag: "next",
          viewTag: "2",
          hasMore: invalidation === "partial",
        },
        "a",
        2,
      );
      const deny = { ...emptyPlan, view: { ...view, value: null } };
      const after =
        invalidation === "wipe"
          ? emptyCache
          : commitPlan(before, invalidation === "deny" ? deny : advance);
      const result = order === "before" ? after : commitPlan(after, save);
      const cp = Option.getOrNull(result.checkpoint);
      expect(result.views.size).toBe(0);
      expect(cp?.viewTag).toBe(invalidation === "advance" ? "2" : undefined);
      let expectedCursor: string | undefined = "b";
      if (invalidation === "wipe") expectedCursor = undefined;
      else if (invalidation === "deny") expectedCursor = "a";
      expect(cp?.cursor).toBe(expectedCursor);
    });
  }
}
// A write reply can invalidate a completed collection without moving the feed head.
// Place a second write on each side of the guarded repair transaction.
for (const phase of ["before", "after"] as const) {
  test(`backfill delta: same-id edit ${phase} the repair commit`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        yield* tab.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(SCOPE);
        const contact = (revision: number) => ({
          ...Fake.contactBody(X, revision, "Name"),
          archived: false,
        });
        const key = CachePlanner.listKey(CachePlanner.defaultQuery("contacts"));
        yield* storage.commitCache(
          CachePlanner.planList(
            "contacts",
            key,
            {
              _tag: "Fresh",
              tag: "t0",
              ids: [X],
              revisions: [1],
              body: { items: [contact(1)], nextCursor: null },
            },
            1,
          ),
        );
        const edit = (revision: number) =>
          storage.commitCache({
            ...CachePlanner.planRecord("contacts", X, revision, contact(revision), revision),
            staleLists: ["contacts"],
          });
        yield* edit(2);
        let repairs = 0;
        const retry = yield* Backfill.batch(
          {
            engine: tab.engine,
            scope: SCOPE,
            generation: yield* Ref.get(tab.engine.push.sessionGeneration),
            request: (remote) => remote,
            storage: {
              ...storage,
              commitCache: (plan) =>
                Effect.gen(function* () {
                  if (Arr.some(plan.putLists, (row) => row.derived === true)) {
                    repairs += 1;
                    if (phase === "before") yield* edit(3);
                    yield* storage.commitCache(plan);
                    if (phase === "after") yield* edit(3);
                  } else yield* storage.commitCache(plan);
                }),
            },
          },
          "0",
        );
        expect(repairs).toBe(1);
        expect(retry).toBe(true);
        const foundList = yield* storage.readList("contacts", key);
        expect(Option.getOrThrow(foundList).stale).toBe(true);
        const foundProgress = yield* storage.readProgress("contacts");
        expect(Option.getOrThrow(foundProgress).stale).toBe(true);
      }),
    );
  });
}
