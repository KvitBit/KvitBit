/**
 * Replays LocalOutbox.tla on the real local-first engine: TLC generates the shortest behaviour
 * to each witness predicate (W_* in the spec), and the harness plays it step by step on two
 * tabs of one in-memory origin (LocalMemory ports, the real LocalEngine, OutboxReducer and
 * Drainer), comparing the real outbox, server, cache, lock holders and wire with the model's
 * variables after every step. Skill: .agents/skills/verify-local-outbox.
 *
 * Interleavings come from seams the engine already has. Inside a drain (the effect the tab's
 * Web Lock runs) the harness gates the lock grant and every outbox transaction, and the remote
 * holds each send until the model serves and delivers it; user actions run ungated. A lost
 * reply is the send's 30 s timeout (a Network reply); a crash closes the tab's scope, which
 * interrupts its drain and releases its lock while its request stays on the wire.
 * The real clock is T0 + tick * 11 h + one millisecond per step, so sends are distinct
 * instants inside a tick, as in a browser. A done online-only call is followed by the page's
 * re-read, played as a cache commit of the server's record.
 */

import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { UiError } from "../../packages/ui-port/src/api/errors";
import {
  CachePlanner,
  databaseName,
  type Intent,
  KeyValue,
  LocalClock,
  LocalCoordination,
  type LocalCoordinationService,
  LocalMemory,
  LocalPersistence,
  type LocalPersistenceService,
  LocalRemote,
  type Origin,
  type Reply,
  type ScopeStorage,
  type SendResult,
} from "../../packages/ui-port/src/local";
import { Drainer } from "../../packages/ui-port/src/local/engine/drain";
import {
  LocalEngineTesting,
  clock as makeTestClock,
  remoteOf,
  makeServer as supportServer,
  type TestClock,
  USER,
  WS,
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

const SPEC = Bun.fileURLToPath(new URL("./LocalOutbox.tla", import.meta.url));
const CONFIG = Bun.fileURLToPath(new URL("./LocalOutbox_witness.cfg", import.meta.url));
const T0 = 1_700_000_000_000;
const TICK = 11 * 60 * 60 * 1000;
const KEY_TTL = 24 * 60 * 60 * 1000;
const RECS = ["e", "n1", "n2"] as const;
const INTENTS = [1, 2, 3, 4] as const;
const UNDRAINED = new Set(["Queued", "InFlight", "Backoff", "Stale", "Blocked", "Unconfirmed"]);
const SCOPE = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const OUTBOX_SCOPE = { _tag: "Workspace", workspaceId: WS } as const;
const STALE_REASON = { rev: "revisionChanged", head: "headResolved" } as const;

type TabName = "a" | "b";
type Event = "gate" | "send" | "end";

/** Marks the effect a tab's drain lock runs, so its outbox transactions are gated. */
class InDrain extends Context.Service<InDrain, TabName>()(
  "kvitbit/formal/local-outbox/localOutbox.replay.test/InDrain",
) {}

/** The real engine left the model's behaviour; the message names the step. */
class Diverged extends Schema.TaggedError<Diverged, { readonly brand: unique symbol }>()(
  "Diverged",
  { message: Schema.String },
) {}

const diverged = (message: string) => Effect.fail(Diverged.make({ message }));

interface Io {
  readonly name: TabName;
  readonly events: Queue.Queue<Event>;
  readonly locks: Array<Deferred.Deferred<void>>;
  readonly gates: Array<Deferred.Deferred<void>>;
  holding: boolean;
  alive: boolean;
}

interface Wire {
  readonly i: number;
  readonly att: number;
  readonly tab: TabName | null;
  readonly reply: Reply | null;
  readonly intent: Intent;
  /** The target id the drainer put on the wire (null for a create). */
  readonly targetId: string | null;
  /** The request key's generation, as the model numbers keys. */
  readonly gen: number;
  readonly answer: Deferred.Deferred<SendResult>;
}

interface Tab {
  readonly io: Io;
  readonly engine: Effect.Success<typeof LocalEngineTesting.makeEngine>;
  readonly scope: Scope.Closeable;
}

interface World {
  readonly origin: Origin;
  readonly clock: TestClock;
  readonly storage: ScopeStorage;
  readonly tabs: Map<TabName, Tab>;
  wire: ReadonlyArray<Wire>;
  readonly revs: Map<string, number>;
  readonly claims: Map<string, { readonly at: number; readonly id: string }>;
  readonly created: Array<number>;
  readonly applied: Array<number>;
  /** Real intent ids by model intent index, and every request key each one used. */
  readonly ids: Map<number, string>;
  createAggregate: string | null;
  readonly keys: Map<number, Array<string>>;
}

/** One state in the model's vocabulary, from the trace or read off the real engine. */
interface Observed {
  readonly intents: ReadonlyArray<{
    readonly st: string;
    readonly why: string;
    readonly gen: number | undefined;
    readonly exp: number | undefined;
    readonly tgt: string | undefined;
    readonly aggregate: string;
    readonly first: number | undefined;
    readonly att: number | undefined;
  } | null>;
  readonly srv: Readonly<Record<string, number>>;
  readonly cache: Readonly<Record<string, number>>;
  readonly created: ReadonlyArray<number>;
  readonly applied: ReadonlyArray<number>;
  readonly holders: ReadonlyArray<string>;
  readonly wire: ReadonlyArray<string>;
  /** Every outbox row, so a row the model does not have shows up. */
  readonly rows: number;
}

const body = (id: string, revision: number) => ({ id, name: id, revision, defaults: {} });
const http = (status: number, code: string): Reply => ({
  _tag: "Http",
  status,
  code,
  lostWorkspace: false,
});

const indexOf = (world: World, id: string): number =>
  Arr.findFirst([...world.ids.entries()], ([, value]) => value === id).pipe(
    Option.map(([i]) => i),
    Option.getOrElse(() => 0),
  );

const gate = (io: Io) =>
  InDrain.pipe(
    Effect.serviceOption,
    Effect.flatMap((inDrain) =>
      Option.isNone(inDrain)
        ? Effect.void
        : Effect.gen(function* () {
            const permit = yield* Deferred.make<void>();
            io.gates.push(permit);
            yield* Queue.offer(io.events, "gate");
            yield* Deferred.await(permit);
          }),
    ),
  );

const gatedPersistence = (base: LocalPersistenceService, io: Io): LocalPersistenceService => ({
  ...base,
  open: (scope) =>
    Effect.map(
      base.open(scope),
      (storage): ScopeStorage => ({
        ...storage,
        updateOutbox: (f) => Effect.andThen(gate(io), storage.updateOutbox(f)),
        settle: (f, cachePlan) => Effect.andThen(gate(io), storage.settle(f, cachePlan)),
      }),
    ),
});

/** The scope's drain lock waits for the model's Acquire; other locks (admission) pass through. */
const gatedCoordination = (base: LocalCoordinationService, io: Io): LocalCoordinationService => ({
  ...base,
  // Queue writes offline. The model grants a connected drain at Acquire.
  online: InDrain.pipe(Effect.serviceOption, Effect.map(Option.isSome)),
  withLock: (database, options, effect) =>
    database === databaseName(SCOPE)
      ? Effect.gen(function* () {
          const permit = yield* Deferred.make<void>();
          io.locks.push(permit);
          yield* Deferred.await(permit);
          const release = Effect.andThen(
            Effect.sync(() => {
              io.holding = false;
            }),
            Queue.offer(io.events, "end"),
          );
          // holding only once the real lock is granted, so a broken lock shows as two holders
          const held = Effect.sync(() => {
            io.holding = true;
          }).pipe(
            Effect.andThen(effect),
            Effect.provideService(InDrain, io.name),
            Effect.ensuring(release),
          );
          return yield* base.withLock(database, options, held);
        })
      : base.withLock(database, options, effect),
});

const replyTo = (world: World, wire: Wire, at: number): Reply => {
  const intent = wire.intent;
  if (intent.kind === "contacts.create") {
    const claim = world.claims.get(intent.requestKey);
    if (claim !== undefined && at - claim.at < KEY_TTL)
      return { _tag: "Ok", id: claim.id, revision: 1, body: body(claim.id, 1) };
    const id = Option.getOrElse(
      Arr.findFirst(RECS, (rec) => !world.revs.has(rec)),
      () => "none",
    );
    world.revs.set(id, 1);
    world.claims.set(intent.requestKey, { at, id });
    world.created[wire.i] = (world.created[wire.i] ?? 0) + 1;
    return { _tag: "Ok", id, revision: 1, body: body(id, 1) };
  }
  const target = wire.targetId ?? "none";
  const revision = world.revs.get(target) ?? 0;
  if (revision !== intent.expectedRevision) return http(412, "precondition_failed");
  world.revs.set(target, revision + 1);
  world.applied[wire.i] = (world.applied[wire.i] ?? 0) + 1;
  return { _tag: "Ok", id: target, revision: revision + 1, body: body(target, revision + 1) };
};

/** The server handles a request: rule C3 key replay with a 24 h claim, rule C2 If-Match. */
const serve = (world: World, wire: Wire, reject: boolean) =>
  Effect.map(world.clock.now, (at) => {
    const reply = reject ? http(422, "validation") : replyTo(world, wire, at);
    const rest = Arr.filter(world.wire, (w) => w !== wire);
    world.wire = wire.tab === null ? rest : Arr.append(rest, { ...wire, reply });
  });

const fakeSend = (world: World, io: Io) => (intent: Intent, targetId: string | null) =>
  InDrain.pipe(
    Effect.serviceOption,
    Effect.flatMap((inDrain) =>
      Option.isNone(inDrain)
        ? Effect.succeed<SendResult>({ reply: { _tag: "Network" }, error: UiError.offline })
        : Effect.gen(function* () {
            const answer = yield* Deferred.make<SendResult>();
            // the drainer sends the row as picked, before `begin` counted this attempt
            const i = indexOf(world, intent.id);
            const wire: Wire = {
              i,
              gen: keyGen(world, i, intent.requestKey),
              targetId,
              att: intent.attempts + 1,
              tab: io.name,
              reply: null,
              intent,
              answer,
            };
            world.wire = Arr.append(world.wire, wire);
            yield* Queue.offer(io.events, "send");
            return yield* Deferred.await(answer);
          }),
    ),
  );

const openTab = (world: World, name: TabName, locksAvailable: boolean) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<Event>();
    const io: Io = { name, events, locks: [], gates: [], holding: false, alive: true };
    const ports = yield* LocalMemory.tab(world.origin, { locksAvailable });
    const base = yield* Effect.provide(
      Effect.all(
        {
          persistence: Effect.service(LocalPersistence),
          coordination: Effect.service(LocalCoordination),
          keyValue: Effect.service(KeyValue),
        },
        { concurrency: 1 },
      ),
      ports,
    );
    const fake = yield* remoteOf(supportServer());
    const get = (_workspaceId: string, _collection: string, id: string) =>
      Effect.succeed({
        _tag: "Found" as const,
        revision: world.revs.get(id) ?? 0,
        body: body(id, world.revs.get(id) ?? 0),
      });
    const layer = Layer.mergeAll(
      Layer.succeed(LocalPersistence, gatedPersistence(base.persistence, io)),
      Layer.succeed(LocalCoordination, gatedCoordination(base.coordination, io)),
      Layer.succeed(KeyValue, base.keyValue),
      Layer.succeed(LocalRemote, { ...fake, send: fakeSend(world, io), get }),
      Layer.succeed(LocalClock, world.clock),
    );
    const scope = yield* Scope.make();
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provide(layer),
      Effect.provideService(Scope.Scope, scope),
    );
    yield* LocalEngineTesting.makeSession(engine).activate(USER);
    world.tabs.set(name, { io, engine, scope });
  });

const makeWorld = (locksAvailable: boolean) =>
  Effect.gen(function* () {
    const origin = yield* LocalMemory.makeOrigin;
    const clock = yield* makeTestClock(T0);
    const ports = yield* LocalMemory.tab(origin, { locksAvailable });
    const persistence = yield* LocalPersistence.pipe(Effect.service, Effect.provide(ports));
    const storage = yield* persistence.open(SCOPE);
    const world: World = {
      origin,
      clock,
      storage,
      tabs: new Map(),
      wire: [],
      revs: new Map([["e", 1]]),
      claims: new Map(),
      created: [0, 0, 0, 0, 0],
      applied: [0, 0, 0, 0, 0],
      ids: new Map(),
      createAggregate: null,
      keys: new Map(),
    };
    // LocalOutbox starts with a confirmed contact. LocalCache separately covers
    // replies before bootstrap and after a workspace wipe.
    yield* storage.commitCache(CachePlanner.planCheckpoint("1", null, T0));
    yield* storage.commitCache(CachePlanner.planRecord("contacts", "e", 1, body("e", 1), T0));
    yield* openTab(world, "a", locksAvailable);
    yield* openTab(world, "b", locksAvailable);
    return world;
  });

const tabOf = (world: World, name: string | undefined) => {
  const tab = world.tabs.get(name === "b" ? "b" : "a");
  return tab === undefined ? diverged(`no tab ${name}`) : Effect.succeed(tab);
};

/** Lets every runnable fiber reach its next gate. */
const settle = Effect.sleep("15 millis");

const expectEvent = (io: Io, event: Event) =>
  Queue.take(io.events).pipe(
    Effect.timeoutOption("2 seconds"),
    Effect.flatMap((got) =>
      Option.contains(got, event)
        ? Effect.void
        : diverged(
            `tab ${io.name}: expected ${event}, got ${Option.getOrElse(got, () => "nothing")}`,
          ),
    ),
  );

const release = (pending: Array<Deferred.Deferred<void>>, what: string) => {
  const permit = pending.shift();
  return permit === undefined ? diverged(`no ${what}`) : Deferred.succeed(permit, undefined);
};

const acquire = (tab: Tab) =>
  Effect.gen(function* () {
    yield* settle;
    if (tab.io.locks.length === 0) {
      yield* Effect.forkIn(Drainer.drainScope(tab.engine, SCOPE, { wait: false }), tab.scope);
      yield* settle;
    }
    yield* release(tab.io.locks, "lock request");
    yield* expectEvent(tab.io, "gate"); // recover + expire
    yield* release(tab.io.gates, "recover transaction");
    yield* expectEvent(tab.io, "gate"); // the first pick
  });

const pick = (tab: Tab, sends: boolean) =>
  Effect.andThen(
    release(tab.io.gates, "pick transaction"),
    expectEvent(tab.io, sends ? "send" : "end"),
  );

const deliver = (world: World, tab: Tab, lost: boolean) =>
  Effect.gen(function* () {
    const found = Arr.findFirst(world.wire, (w) => w.tab === tab.io.name);
    if (Option.isNone(found)) return yield* diverged(`tab ${tab.io.name} has nothing on the wire`);
    const wire = found.value;
    const result: SendResult =
      lost || wire.reply === null
        ? { reply: { _tag: "Network" }, error: UiError.timeout }
        : { reply: wire.reply, error: null };
    const rest = Arr.filter(world.wire, (w) => w !== wire);
    world.wire = lost && wire.reply === null ? Arr.append(rest, { ...wire, tab: null }) : rest;
    yield* Deferred.succeed(wire.answer, result);
    yield* expectEvent(tab.io, "gate"); // settle
    yield* release(tab.io.gates, "settle transaction");
    yield* expectEvent(tab.io, lost ? "end" : "gate");
  });

/** The tab dies: its unanswered requests stay on the wire as orphans, answered ones are lost. */
const crash = (world: World, tab: Tab) =>
  Effect.gen(function* () {
    world.wire = Arr.flatMap(world.wire, (w) => {
      if (w.tab !== tab.io.name) return [w];
      return w.reply === null ? [{ ...w, tab: null }] : [];
    });
    tab.io.alive = false;
    yield* Scope.close(tab.scope, Exit.void);
    yield* settle;
  });

const anyTab = (world: World) =>
  Option.match(
    Arr.findFirst([...world.tabs.values()], (tab) => tab.io.alive),
    { onNone: () => diverged("every tab crashed"), onSome: Effect.succeed },
  );

/** The page's edit: of the pending create (by intent id), or of a record at its cached revision. */
const update = (world: World, tab: Tab, i: number, model: ReadonlyMap<string, TlaValue>) => {
  const createdId = text(model.get("createdId")) ?? "none";
  const pending = i === 2 && world.ids.has(1) && createdId === "none";
  const target = i === 2 ? createdId : "e";
  return LocalEngineTesting.makeStore(tab.engine).write("contacts.update", {
    workspaceId: WS,
    contactId: pending ? { pendingIntentId: world.ids.get(1) ?? "" } : target,
    expectedRevision: pending ? null : (int(field(model.get("cacheRev"), target)) ?? 0),
    payload: { name: `w${i}` },
  });
};

const write = (world: World, tab: Tab, i: number, model: ReadonlyMap<string, TlaValue>) =>
  Effect.map(
    i === 1
      ? LocalEngineTesting.makeStore(tab.engine).write("contacts.create", {
          workspaceId: WS,
          payload: { name: "n" },
        })
      : update(world, tab, i, model),
    (written) => {
      if (written._tag !== "Confirmed" && written.intent !== null) {
        world.ids.set(i, written.intent.id);
        if (i === 1) world.createAggregate = written.intent.aggregate;
      }
    },
  );

/** An online-only call; a done one is followed by the page's re-read of the server record. */
const online = (world: World, id: string, done: boolean) =>
  Effect.gen(function* () {
    const tab = yield* anyTab(world);
    const exit = yield* Effect.exit(
      LocalEngineTesting.guard(tab.engine, {
        group: "contacts",
        endpoint: "archive",
        method: "POST",
        request: { params: { workspaceId: WS, contactId: id } },
      }),
    );
    if (Exit.isSuccess(exit) !== done)
      return yield* diverged(`guard on ${id}: the model says ${done ? "done" : "refused"}`);
    if (!done) return;
    const revision = (world.revs.get(id) ?? 0) + 1;
    world.revs.set(id, revision);
    const at = yield* world.clock.now;
    yield* world.storage.commitCache(
      CachePlanner.planRecord("contacts", id, revision, body(id, revision), at),
    );
  });

const resolve = (world: World, i: number, rev: number) =>
  Effect.gen(function* () {
    world.created[i] = 0;
    world.applied[i] = 0;
    const tab = yield* anyTab(world);
    const store = LocalEngineTesting.makeStore(tab.engine);
    const intentId = world.ids.get(i) ?? "";
    const rows = yield* store.outbox(OUTBOX_SCOPE);
    const row = Option.getOrNull(Arr.findFirst(rows, (candidate) => candidate.id === intentId));
    if (row?.state._tag === "Stale" && row.target?._tag === "Server") {
      const id = row.target.id;
      const payload = { name: "reviewed" };
      yield* store.resolve(OUTBOX_SCOPE, intentId, rev, {
        kind: "contacts.update",
        scope: SCOPE,
        id,
        previousKey: row.requestKey,
        payload,
        base: body(id, rev),
      });
      const after = yield* store.outbox(OUTBOX_SCOPE);
      const changed = Option.getOrNull(
        Arr.findFirst(after, (candidate) => candidate.id === intentId),
      );
      if (!Equal.equals(changed?.payload, payload)) return yield* diverged("review lost payload");
    } else yield* store.resolve(OUTBOX_SCOPE, intentId, rev === 0 ? null : rev);
    yield* settle;
  });

const discard = (world: World, i: number) =>
  Effect.gen(function* () {
    const tab = yield* anyTab(world);
    yield* LocalEngineTesting.makeStore(tab.engine).discard(OUTBOX_SCOPE, world.ids.get(i) ?? "");
    yield* settle;
  });

const serveStep = (world: World, i: number, att: number, reject: boolean) =>
  Option.match(
    Arr.findFirst(world.wire, (w) => w.i === i && w.att === att && w.reply === null),
    {
      onNone: () => diverged(`no request ${i}/${att} on the wire`),
      onSome: (wire) => serve(world, wire, reject),
    },
  );

const dropOrphan = (world: World, i: number) =>
  Option.match(
    Arr.findFirst(world.wire, (w) => w.tab === null && w.i === i),
    {
      onNone: () => diverged(`no orphan of ${i}`),
      onSome: (orphan) =>
        Effect.sync(() => {
          world.wire = Arr.filter(world.wire, (w) => w !== orphan);
        }),
    },
  );

/** Plays a step on one tab. */
const playOnTab = (
  world: World,
  label: string,
  tab: Tab,
  p2: TlaValue | undefined,
  model: ReadonlyMap<string, TlaValue>,
) => {
  switch (label) {
    case "Write":
      return write(world, tab, int(p2) ?? 0, model);
    case "Acquire":
      return acquire(tab);
    case "Pick":
      return pick(tab, (int(p2) ?? 0) !== 0);
    case "Deliver":
      return deliver(world, tab, false);
    case "LoseReply":
      return deliver(world, tab, true);
    default:
      return crash(world, tab);
  }
};

const TAB_STEPS = new Set(["Write", "Acquire", "Pick", "Deliver", "LoseReply", "Crash"]);

/** Plays a step that is not tied to one tab. */
const playShared = (
  world: World,
  label: string,
  p1: TlaValue | undefined,
  p2: TlaValue | undefined,
  model: ReadonlyMap<string, TlaValue>,
) => {
  switch (label) {
    case "Serve":
    case "Reject":
      return serveStep(world, int(p1) ?? 0, int(p2) ?? 0, label === "Reject");
    case "DropOrphan":
      return dropOrphan(world, int(p1) ?? 0);
    case "Discard":
      return discard(world, int(p1) ?? 0);
    case "Resolve":
      return resolve(world, int(p1) ?? 0, int(p2) ?? 0);
    case "Online": {
      const id = text(p1) === "e" ? "e" : (text(model.get("createdId")) ?? "none");
      return online(world, id, text(p2) === "done");
    }
    case "Foreign":
      return Effect.sync(() => world.revs.set("e", (world.revs.get("e") ?? 0) + 1));
    case "Tick":
      return world.clock.advance(TICK);
    case "ClockBack":
      return world.clock.advance(-TICK);
    default:
      return diverged(`unknown step ${label}`);
  }
};

/** Plays one model step: the `act` label of the state it leads to, from the state before it. */
const play = (world: World, act: ReadonlyArray<TlaValue>, model: ReadonlyMap<string, TlaValue>) =>
  Effect.gen(function* () {
    const label = text(act[0]) ?? "";
    yield* world.clock.advance(1);
    if (!TAB_STEPS.has(label)) return yield* playShared(world, label, act[1], act[2], model);
    const tab = yield* tabOf(world, text(act[1]));
    return yield* playOnTab(world, label, tab, act[2], model);
  });

const tickOf = (millis: number | null): number =>
  millis === null ? -1 : Math.floor((millis - T0) / TICK);

const keyGen = (world: World, i: number, key: string): number => {
  const seen = world.keys.get(i) ?? [];
  if (!seen.includes(key)) seen.push(key);
  world.keys.set(i, seen);
  return seen.indexOf(key);
};

const targetOf = (row: Intent): string => {
  if (row.target === null) return "none";
  return row.target._tag === "Server" ? row.target.id : "pending";
};

const observeIntent = (world: World, rows: ReadonlyArray<Intent>, i: number) =>
  Arr.findFirst(rows, (r) => r.id === world.ids.get(i)).pipe(
    Option.map((row) => ({
      st: row.state._tag,
      why: row.state._tag === "Stale" ? row.state.reason : "",
      gen: keyGen(world, i, row.requestKey),
      exp: row.expectedRevision ?? 0,
      tgt: targetOf(row),
      aggregate: row.aggregate === world.createAggregate ? "pending" : row.aggregate,
      first: tickOf(row.firstSentAt),
      att: row.attempts,
    })),
    Option.getOrNull,
  );

const wireKey = (w: Wire) =>
  `${w.i}/${w.gen}/${w.intent.expectedRevision ?? 0}/${w.targetId ?? "none"}/${w.att}/${w.tab ?? "none"}/${w.reply === null ? "sent" : "answered"}`;

/** The real state, in the model's vocabulary. */
const observe = (world: World) =>
  Effect.gen(function* () {
    const rows = yield* world.storage.readOutbox;
    const cached = yield* Effect.forEach(
      RECS,
      (rec) =>
        Effect.map(world.storage.readRecord("contacts", rec), (record) =>
          Option.match(record, { onNone: () => 0, onSome: (r) => r.revision }),
        ),
      { concurrency: 1 },
    );
    const holding = Arr.filter([...world.tabs.values()], (t) => t.io.holding);
    const observed: Observed = {
      intents: Arr.map(INTENTS, (i) => observeIntent(world, rows, i)),
      srv: Rec.fromEntries(Arr.map(RECS, (rec) => [rec, world.revs.get(rec) ?? 0] as const)),
      cache: Rec.fromEntries(Arr.zip(RECS, cached)),
      created: Arr.drop(world.created, 1),
      applied: Arr.drop(world.applied, 1),
      holders: Arr.sort(
        Arr.map(holding, (t) => t.io.name),
        Order.String,
      ),
      wire: Arr.sort(Arr.map(world.wire, wireKey), Order.String),
      rows: rows.length,
    };
    return observed;
  });

const expectedIntent = (row: TlaValue) => {
  const st = text(field(row, "st")) ?? "";
  if (!UNDRAINED.has(st)) return null;
  const why = text(field(row, "why")) ?? "";
  const target = text(field(row, "tgt"));
  return {
    st,
    why: why === "rev" || why === "head" ? STALE_REASON[why] : "",
    gen: int(field(row, "gen")),
    exp: int(field(row, "exp")),
    tgt: target,
    // Both the create and its followers share one key until confirmation.
    aggregate: target === "none" || target === "pending" ? "pending" : `contact:${target}`,
    first: int(field(row, "first")),
    att: int(field(row, "att")),
  };
};

const modelWire = (m: TlaValue) =>
  `${int(field(m, "i"))}/${int(field(m, "gen"))}/${int(field(m, "exp"))}/${text(field(m, "tgt"))}/${int(field(m, "att"))}/${text(field(m, "tab"))}/${text(field(m, "st"))}`;

/** The model state in the same shape. */
const expected = (vars: ReadonlyMap<string, TlaValue>): Observed => {
  const perRec = (name: string) =>
    Rec.fromEntries(Arr.map(RECS, (r) => [r, int(field(vars.get(name), r)) ?? 0] as const));
  const ints = (name: string) => Arr.map(items(vars.get(name)), (v) => int(v) ?? 0);
  return {
    intents: Arr.map(items(vars.get("ob")), expectedIntent),
    srv: perRec("srv"),
    cache: perRec("cacheRev"),
    created: ints("created"),
    applied: ints("applied"),
    holders: Arr.sort(
      Arr.map(items(vars.get("holders")), (v) => text(v) ?? ""),
      Order.String,
    ),
    wire: Arr.sort(Arr.map(items(vars.get("msgs")), modelWire), Order.String),
    rows: Arr.filter(items(vars.get("ob")), (row) => UNDRAINED.has(text(field(row, "st")) ?? ""))
      .length,
  };
};

const compare = (step: number, act: string, vars: ReadonlyMap<string, TlaValue>, world: World) =>
  Effect.gen(function* () {
    const observed = yield* observe(world);
    const real = JSON.stringify(observed);
    const model = JSON.stringify(expected(vars));
    if (real !== model)
      return yield* diverged(`step ${step} (${act}):\n  real  ${real}\n  model ${model}`);
  });

const actLabel = (act: ReadonlyArray<TlaValue>) =>
  Arr.join(
    Arr.map(act, (v) => text(v) ?? String(int(v))),
    " ",
  );

/** Replays a trace; succeeds with the number of steps played. */
const replay = (states: ReadonlyArray<TraceState>) =>
  Effect.gen(function* () {
    const [first, ...rest] = states;
    if (first === undefined) return yield* diverged("empty trace");
    const world = yield* makeWorld(bool(first.vars.get("locks")) ?? true);
    yield* compare(0, "Init", first.vars, world);
    let before = first.vars;
    for (const [n, state] of rest.entries()) {
      const act = items(state.vars.get("act"));
      yield* play(world, act, before);
      yield* compare(n + 1, actLabel(act), state.vars, world);
      before = state.vars;
    }
    yield* Effect.forEach([...world.tabs.values()], (tab) => Scope.close(tab.scope, Exit.void), {
      concurrency: 1,
      discard: true,
    });
    return rest.length;
  });

/** Steps played, or the divergence. */
const witness = (name: string) =>
  Effect.runPromise(
    witnessTrace(SPEC, CONFIG, `NotW_${name}`).pipe(
      Effect.flatMap(replay),
      Effect.match({
        onSuccess: (steps) => ({ steps, divergence: null }),
        onFailure: (error) => ({ steps: 0, divergence: String(error) }),
      }),
      Effect.provide(ToolchainServicesLive),
    ),
  );

const WITNESSES: ReadonlyArray<readonly [string, string]> = [
  ["ChainedCreate", "an edit behind a pending create drains after it, with its id and revision"],
  [
    "Reviewed",
    "a reviewed stale edit binds its replacement to the observed revision and a fresh key",
  ],
  ["LostUpdateStale", "a lost-reply update retries with If-Match and lands Stale, applied once"],
  ["CrashResend", "after a crash mid-send the other tab recovers the create and resends its key"],
  ["Unconfirmed", "a create first sent 22 h ago without a reply turns Unconfirmed, not resent"],
  ["UnconfirmedResent", "the user resends an Unconfirmed create with a fresh key"],
  ["GuardRefused", "an online-only call on an aggregate with a queued edit fails PendingSync"],
  ["GuardStale", "an online-only call on an aggregate whose only edit is Stale fails PendingSync"],
  ["FollowerStale", "resolving a Stale head turns the edit behind it Stale"],
  ["BlockedCreateWindow", "a 422 on a create's only send restarts its replay window"],
  ["ForeignStale", "another device's edit makes a queued update Stale with the server copy cached"],
  ["NoLocks", "without Web Locks writes are refused offline and nothing is persisted"],
];

for (const [name, what] of WITNESSES) {
  test(`W_${name}: ${what}`, async () => {
    const result = await witness(name);
    expect(result).toEqual({ steps: expect.any(Number), divergence: null });
    expect(result.steps).toBeGreaterThan(0);
  }, 120_000);
}
