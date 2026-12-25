/**
 * Replays LocalSession.tla on the real local-first engine: TLC generates the shortest behaviour to
 * each witness predicate (W_* in the spec), and the harness plays it step by step on two tabs of
 * one in-memory origin (LocalMemory ports, the real LocalEngine, Revoke, Session, Writes and
 * Drainer), comparing the origin's databases, each tab's session flags and unhandled session
 * notices, the cookie, the clock and the server with the model's variables after every step.
 * Session epochs compare by rank: each tab's sessionAt and each pending notice's epoch, ranked
 * among all of them, match the model's sat and ep ranks, so a stale notice is stale in both.
 *
 * Each model step is one engine entry point run to completion, forked work included (activate's
 * and onActivated's drain): the fake server answers every send at once, by the cookie the model
 * holds. Session notices queue per tab and reach its handler at the model's Hear, in order; the
 * outbox and cache change notices are dropped (they only refresh subscribers). Only DrainSend, Activated
 * and Hear can drain. Writes queue offline and TabTick only sweeps.
 * A model day is 24 h on the shared test clock.
 */

import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { UiError } from "../../packages/ui-port/src/api/errors";
import {
  databaseName,
  type Intent,
  LocalClock,
  LocalCoordination,
  LocalMemory,
  LocalPersistence,
  LocalRemote,
  type OnlineCall,
  type Origin,
  type RemotePushEvent,
  type Reply,
  type SendResult,
  type StorageScope,
  type StoreNotice,
} from "../../packages/ui-port/src/local";
import {
  Fake,
  LocalEngineTesting,
  clock as makeTestClock,
  remoteOf,
  makeServer as supportServer,
  type TestClock,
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

const SPEC = Bun.fileURLToPath(new URL("./LocalSession.tla", import.meta.url));
const SESSIONS = Bun.fileURLToPath(new URL("./LocalSession_witness.cfg", import.meta.url));
const RETENTION = Bun.fileURLToPath(
  new URL("./LocalSession_witness_retention.cfg", import.meta.url),
);
const T0 = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const X = "c-1";
const TABS = ["a", "b"] as const;
const USERS = ["u", "v"] as const;
const USER_ID: Readonly<Record<string, string>> = { u: "user-u", v: "user-v" };
const WORKSPACE: Readonly<Record<string, typeof WS>> = { u: WS, v: WS2 };
const SESSION_NOTICES = new Set(["session", "signedOut", "activated", "activatedEphemeral"]);
/** A non-read online call that touches no aggregate: only guard's session check applies. */
const ONLINE_WRITE: OnlineCall = {
  group: "workspaces",
  endpoint: "rename",
  method: "PATCH",
  request: {},
};

type TabName = (typeof TABS)[number];

/** The real engine left the model's behaviour; the message names the step. */
class Diverged extends Schema.TaggedError<Diverged, { readonly brand: unique symbol }>()(
  "Diverged",
  { message: Schema.String },
) {}

const diverged = (message: string) => Effect.fail(Diverged.make({ message }));

const modelUser = (userId: string | undefined): string =>
  Option.getOrElse(
    Arr.findFirst(USERS, (u) => USER_ID[u] === userId),
    () => "none",
  );

const scopeOf = (u: string): StorageScope => ({
  _tag: "Workspace",
  userId: USER_ID[u] ?? u,
  workspaceId: WORKSPACE[u] ?? WS,
});

/** The server: the origin's cookie, the intents it applied and the cross-user writes it saw. */
interface Server {
  cookie: string | null;
  readonly applied: Set<string>;
  readonly flags: Set<string>;
}

interface Tab {
  readonly name: TabName;
  readonly engine: Effect.Success<typeof LocalEngineTesting.makeEngine>;
  readonly store: ReturnType<typeof LocalEngineTesting.makeStore>;
  readonly session: ReturnType<typeof LocalEngineTesting.makeSession>;
  readonly scope: Scope.Closeable;
  readonly notices: Queue.Queue<StoreNotice>;
  /** Session notices published by other tabs, not yet handled, oldest first. */
  readonly pending: Array<StoreNotice>;
  /** Holds an activate after adopt, at its first origin listing, until the model's Activated. */
  readonly gate: Gate;
}

interface Gate {
  armed: boolean;
  arrived: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
  activation: Fiber.Fiber<void, UiError> | null;
}

interface World {
  readonly origin: Origin;
  readonly clock: TestClock;
  readonly server: Server;
  readonly tabs: Map<TabName, Tab>;
  /** Model intent ids (1, 2, in queue order) by real intent id. */
  readonly names: Map<string, number>;
}

const http = (status: number): Reply => ({
  _tag: "Http",
  status,
  code: null,
  lostWorkspace: false,
});

/** Moves the session notices that reached a tab into its pending list. */
const collect = (tab: Tab) =>
  Effect.map(Queue.clear(tab.notices), (notices) => {
    for (const notice of notices) if (SESSION_NOTICES.has(notice.store)) tab.pending.push(notice);
  });

/**
 * A request leaving `tab` for `owner` under another user's cookie, from a tab that is current:
 * it handled every notice, and no other tab's activation (whose notices are still to come) is in
 * flight.
 */
const crossWire = (world: World, tab: Tab | undefined, owner: string | null) =>
  Effect.gen(function* () {
    if (tab === undefined) return;
    yield* collect(tab);
    const cookie = world.server.cookie;
    const activating = Arr.some(
      [...world.tabs.values()],
      (other) => other !== tab && other.gate.activation !== null,
    );
    if (cookie !== null && cookie !== owner && tab.pending.length === 0 && !activating)
      world.server.flags.add("xwire");
  });

/** Send: 401 without a cookie, 403 under another user's, else the create applies. */
const send = (world: World, name: TabName, intent: Intent) =>
  Effect.gen(function* () {
    const owner = intent.scope.userId;
    yield* crossWire(world, world.tabs.get(name), owner);
    const cookie = world.server.cookie;
    if (cookie === null) return { reply: http(401), error: UiError.unexpected(401) };
    if (cookie !== owner) return { reply: http(403), error: UiError.unexpected(403) };
    world.server.applied.add(intent.id);
    const id = `srv-${intent.id}`;
    const result: SendResult = {
      reply: { _tag: "Ok", id, revision: 1, body: Fake.contactBody(id, 1, "n") },
      error: null,
    };
    return result;
  });

const makeTab = (world: World, name: TabName) =>
  Effect.gen(function* () {
    const ports = yield* LocalMemory.tab(world.origin, { locksAvailable: true });
    const persistence = yield* LocalPersistence.pipe(Effect.service, Effect.provide(ports));
    const gate: Gate = {
      armed: false,
      arrived: yield* Deferred.make<void>(),
      release: yield* Deferred.make<void>(),
      activation: null,
    };
    // activate lists the origin first after adopt (sweepExpired): the armed gate holds it there
    const gated = {
      ...persistence,
      scopes: Effect.suspend(() => {
        if (!gate.armed) return persistence.scopes;
        gate.armed = false;
        return Deferred.succeed(gate.arrived, undefined).pipe(
          Effect.andThen(Deferred.await(gate.release)),
          Effect.andThen(persistence.scopes),
        );
      }),
    };
    const base = yield* remoteOf(supportServer());
    const remote = {
      ...base,
      send: (intent: Intent) => send(world, name, intent),
      get: (workspaceId: string) =>
        Effect.suspend(() => {
          const owner =
            USER_ID[
              Arr.findFirst(USERS, (u) => WORKSPACE[u] === workspaceId).pipe(
                Option.getOrElse(() => "u"),
              )
            ];
          const cookie = world.server.cookie;
          if (cookie === null) return Effect.fail(UiError.unexpected(401));
          if (cookie !== owner) return Effect.fail(UiError.unexpected(403));
          return Effect.succeed({
            _tag: "Found" as const,
            revision: 1,
            body: Fake.contactBody(X, 1, "x"),
          });
        }),
    };
    const layer = Layer.mergeAll(
      ports,
      Layer.succeed(LocalPersistence, gated),
      Layer.succeed(LocalClock, world.clock),
      Layer.succeed(LocalRemote, remote),
    );
    const scope = yield* Scope.make();
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provide(layer),
      Effect.provideService(Scope.Scope, scope),
    );
    const coordination = yield* LocalCoordination.pipe(Effect.service, Effect.provide(ports));
    const notices = yield* Queue.unbounded<StoreNotice>();
    yield* coordination.notices.pipe(
      Stream.runForEach((notice) => Queue.offer(notices, notice)),
      Effect.forkIn(scope),
    );
    const tab: Tab = {
      name,
      engine,
      store: LocalEngineTesting.makeStore(engine),
      session: LocalEngineTesting.makeSession(engine),
      scope,
      notices,
      pending: [],
      gate,
    };
    return tab;
  });

/** Lets forked work (a drain after activation) and notice delivery run to completion. */
const quiesce = Effect.repeat(Effect.yieldNow, { times: 50 });

const makeWorld = Effect.gen(function* () {
  const origin = yield* LocalMemory.makeOrigin;
  // writes queue without draining; DrainSend drains them
  yield* Ref.set(origin.online, false);
  const world: World = {
    origin,
    clock: yield* makeTestClock(T0),
    server: { cookie: null, applied: new Set(), flags: new Set() },
    tabs: new Map(),
    names: new Map(),
  };
  for (const name of TABS) {
    const tab = yield* makeTab(world, name);
    world.tabs.set(name, tab);
  }
  return world;
});

const tabOf = (world: World, name: string | undefined) =>
  Effect.suspend(() => {
    const tab = name === "a" || name === "b" ? world.tabs.get(name) : undefined;
    return tab === undefined ? diverged(`no tab ${name}`) : Effect.succeed(tab);
  });

/** The value as a one-element array, or none when it is missing. */
const present = <A>(value: A | undefined): ReadonlyArray<A> => (value === undefined ? [] : [value]);

const userOf = (tab: Tab) =>
  tab.engine.session.pipe(
    Ref.get,
    Effect.map((state) => (state._tag === "Active" ? state.userId : undefined)),
  );

/** The outcome the model names for a write or an online call. */
const outcome = <A>(effect: Effect.Effect<A, UiError>, ok: (a: A) => string) =>
  Effect.match(effect, {
    onSuccess: ok,
    onFailure: (error) => (error._tag === "Unauthorized" ? "unauthorized" : "direct"),
  });

const write = (world: World, tab: Tab, modelSays: string) =>
  Effect.gen(function* () {
    const held = yield* userOf(tab);
    const u = modelUser(held);
    const written = yield* outcome(
      tab.store.write("contacts.create", {
        workspaceId: WORKSPACE[u] ?? WS,
        payload: { name: `w${world.names.size + 1}` },
      }),
      (w) => {
        if (w._tag !== "Queued") return "direct";
        world.names.set(w.intent.id, world.names.size + 1);
        return "queued";
      },
    );
    if (written !== modelSays)
      return yield* diverged(`Write answered ${written}, model ${modelSays}`);
  });

const onlineWrite = (world: World, tab: Tab, modelSays: string) =>
  Effect.gen(function* () {
    const sent = yield* outcome(LocalEngineTesting.guard(tab.engine, ONLINE_WRITE), () => "sent");
    if (sent === "sent") yield* crossWire(world, tab, (yield* userOf(tab)) ?? null);
    if (sent !== modelSays)
      return yield* diverged(`OnlineWrite answered ${sent}, model ${modelSays}`);
  });

const signOut = (world: World, tab: Tab, mode: string) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      tab.session.signOut(mode === "keep" ? "keepUnsynced" : "discardUnsynced"),
    );
    if (Exit.isFailure(exit)) return yield* diverged(`${tab.name}: sign-out failed`);
    world.server.cookie = null;
  });

/** The oldest session notice another tab really published reaches this tab's handler. */
const hear = (tab: Tab, kind: string) =>
  Effect.gen(function* () {
    yield* collect(tab);
    const notice = tab.pending.shift();
    if (notice === undefined) return yield* diverged(`tab ${tab.name} has no notice to hear`);
    const real = notice.store === "activatedEphemeral" ? "activated" : notice.store;
    if (real !== kind)
      return yield* diverged(`tab ${tab.name} heard ${notice.store}, model ${kind}`);
    yield* LocalEngineTesting.onNotice(tab.engine, notice);
  });

/** The shell sets the cookie and activate runs up to its cleanup: adopt only. */
const startActivation = (world: World, tab: Tab, w: string, ephemeral: boolean) =>
  Effect.gen(function* () {
    world.server.cookie = USER_ID[w] ?? null;
    tab.gate.arrived = yield* Deferred.make<void>();
    tab.gate.release = yield* Deferred.make<void>();
    tab.gate.armed = true;
    tab.gate.activation = yield* Effect.forkIn(
      tab.session.activate(USER_ID[w] ?? w, { ephemeral }),
      tab.scope,
    );
    yield* Deferred.await(tab.gate.arrived);
  });

/** activate's cleanup, the notices it posts and the drain it forks, to completion. */
const finishActivation = (tab: Tab) =>
  Effect.gen(function* () {
    const activation = tab.gate.activation;
    if (activation === null) return yield* diverged(`tab ${tab.name} has no activation in flight`);
    tab.gate.activation = null;
    yield* Deferred.succeed(tab.gate.release, undefined);
    yield* Fiber.join(activation);
  });

const setDay = (world: World, day: number) =>
  Effect.flatMap(world.clock.now, (now) => world.clock.advance(T0 + day * DAY - now));

/** Plays one model step (act = <<step, tab, detail, detail, ...>>) on the real engine. */
const play = (world: World, act: ReadonlyArray<TlaValue>, day: number) =>
  Effect.gen(function* () {
    const step = text(act[0]) ?? "";
    yield* Ref.set(
      world.origin.online,
      step === "DrainSend" || step === "Activated" || step === "Hear",
    );
    if (step === "LoseCookie") {
      world.server.cookie = null;
      return;
    }
    if (step === "Tick" || step === "ClockBack") return yield* setDay(world, day);
    const tab = yield* tabOf(world, text(act[1]));
    switch (step) {
      case "SignIn":
        return yield* startActivation(world, tab, text(act[2]) ?? "", text(act[3]) === "ephemeral");
      case "Activated":
        return yield* finishActivation(tab);
      case "SessionLost":
        return yield* tab.session.onSessionLost;
      case "SignOut":
        return yield* signOut(world, tab, text(act[2]) ?? "");
      case "Hear":
        return yield* hear(tab, text(act[3]) ?? "");
      case "Write":
        return yield* write(world, tab, text(act[2]) ?? "");
      case "OnlineWrite":
        return yield* onlineWrite(world, tab, text(act[2]) ?? "");
      case "Read": {
        const user = yield* userOf(tab);
        const workspaceId = WORKSPACE[modelUser(user)] ?? WS;
        // The fake feed is available only under the matching cookie. The real
        // engine still guards paused and shared-device sessions.
        if (user !== null && world.server.cookie === user) yield* tab.session.sync(workspaceId);
        return yield* Effect.ignore(tab.store.get({ collection: "contacts", workspaceId, id: X }));
      }
      case "DrainSend":
        return yield* LocalEngineTesting.drainAll(tab.engine);
      case "TabTick":
        return yield* LocalEngineTesting.tick(tab.engine);
      default:
        return yield* diverged(`unknown step ${step}`);
    }
  });

// --- One state in the model's vocabulary, read off the real engine or the trace.

const STATE: Readonly<Record<string, string>> = {
  Queued: "q",
  NeedsSignIn: "signin",
  Blocked: "blocked",
};

const days = (millis: number) => (millis - T0) / DAY;

const observeDatabase = (world: World, u: string) =>
  world.origin.databases.pipe(
    Ref.get,
    Effect.map((all) => {
      const db = all.get(databaseName(scopeOf(u)));
      if (db === undefined) return "gone";
      const cache = db.cache.records.size > 0 || db.cache.lists.size > 0;
      const out = Arr.sort(
        Arr.map(
          db.outbox,
          (i) =>
            `${world.names.get(i.id) ?? i.id}:${STATE[i.state._tag] ?? i.state._tag}@${days(i.createdAt)}`,
        ),
        Order.String,
      );
      const lost = Option.match(db.lostAt, { onNone: () => -1, onSome: days });
      return `cache=${cache} lost=${lost} out=[${Arr.join(out, ",")}]`;
    }),
  );

/** One tab's session state with its epochs raw; `ranked` turns epochs into ranks. */
interface TabView {
  readonly head: string;
  readonly sat: number;
  readonly inbox: ReadonlyArray<readonly [string, number]>;
}

/** Each epoch's rank among all the tabs hold (sessionAt and pending notices). */
const ranked = (views: ReadonlyArray<TabView>) => {
  const all = Arr.flatMap(views, (v) => [v.sat, ...Arr.map(v.inbox, ([, ep]) => ep)]);
  const distinct = Arr.sort(Arr.dedupe(all), Order.Number);
  const rank = (ep: number) => distinct.indexOf(ep);
  return Arr.map(views, (v) => {
    const inbox = Arr.map(v.inbox, ([k, ep]) => `${k}@${rank(ep)}`);
    return `${v.head} sat=${rank(v.sat)} inbox=[${Arr.join(inbox, ",")}]`;
  });
};

const observeTab = (tab: Tab) =>
  Effect.gen(function* () {
    yield* collect(tab);
    const state = yield* Ref.get(tab.engine.session);
    const user = modelUser(state._tag === "Active" ? state.userId : undefined);
    const eph = state._tag === "Active" && state.mode === "ephemeral";
    const paused = state.paused;
    const sat = state.sessionAt;
    const inbox = Arr.map(tab.pending, (n): readonly [string, number] => [
      n.store === "activatedEphemeral" ? "activated+e" : n.store,
      n.epoch ?? Number.NaN,
    ]);
    return { head: `${user} eph=${eph} paused=${paused}`, sat, inbox } satisfies TabView;
  });

const observe = (world: World) =>
  Effect.gen(function* () {
    const dbs = yield* Effect.forEach(USERS, (u) => observeDatabase(world, u), { concurrency: 1 });
    const views = yield* Effect.forEach(TABS, (t) => Effect.flatMap(tabOf(world, t), observeTab), {
      concurrency: 1,
    });
    const tabs = ranked(views);
    const now = yield* world.clock.now;
    return {
      now: days(now),
      cookie: modelUser(world.server.cookie ?? undefined),
      dbs,
      tabs,
      applied: Arr.sort(
        Arr.flatMap([...world.server.applied], (id) => present(world.names.get(id))),
        Order.Number,
      ),
      flags: Arr.sort([...world.server.flags], Order.String),
    };
  });

const modelFn = (vars: ReadonlyMap<string, TlaValue>, name: string, key: string) =>
  field(vars.get(name), key);

/** The model state in the same shape. */
const expected = (vars: ReadonlyMap<string, TlaValue>, users: ReadonlyArray<string>) => {
  const wr = items(vars.get("wr"));
  const intent = (i: number) => wr[i - 1];
  const dbs = Arr.map(USERS, (u) => {
    if (!users.includes(u)) return "gone";
    const db = modelFn(vars, "db", u);
    if (!(bool(field(db, "ex")) ?? false)) return "gone";
    const out = Arr.sort(
      Arr.map(items(field(db, "out")), (v) => {
        const i = int(v) ?? 0;
        return `${i}:${text(field(intent(i), "st"))}@${int(field(intent(i), "at"))}`;
      }),
      Order.String,
    );
    return `cache=${bool(field(db, "cache"))} lost=${int(field(db, "lost"))} out=[${Arr.join(out, ",")}]`;
  });
  const tabs = ranked(
    Arr.map(TABS, (t): TabView => {
      const inbox = Arr.map(items(modelFn(vars, "inbox", t)), (n): readonly [string, number] => {
        const k = text(field(n, "k")) ?? "";
        const kind = k === "activated" && bool(field(n, "e")) === true ? "activated+e" : k;
        return [kind, int(field(n, "ep")) ?? Number.NaN];
      });
      const user = text(modelFn(vars, "user", t)) ?? "none";
      const head = `${user} eph=${bool(modelFn(vars, "eph", t))} paused=${bool(modelFn(vars, "paused", t))}`;
      return { head, sat: int(modelFn(vars, "sat", t)) ?? Number.NaN, inbox };
    }),
  );
  const applied = Arr.flatMap(wr, (w, i) => (text(field(w, "fate")) === "drained" ? [i + 1] : []));
  return {
    now: int(vars.get("now")) ?? -9,
    cookie: text(vars.get("cookie")) ?? "none",
    dbs,
    tabs,
    applied,
    flags: Arr.sort(
      Arr.flatMap(items(vars.get("flags")), (f) => present(text(f))),
      Order.String,
    ),
  };
};

const actLabel = (act: ReadonlyArray<TlaValue>) =>
  Arr.join(
    Arr.map(act, (v) => text(v) ?? String(int(v))),
    " ",
  );

const compare = (
  n: number,
  label: string,
  vars: ReadonlyMap<string, TlaValue>,
  world: World,
  users: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    yield* quiesce;
    const observed = yield* observe(world);
    const real = JSON.stringify(observed);
    const model = JSON.stringify(expected(vars, users));
    if (real !== model)
      return yield* diverged(`step ${n} (${label}):\n  real  ${real}\n  model ${model}`);
  });

/** Replays a trace; succeeds with the steps played. */
const replay = (states: ReadonlyArray<TraceState>, users: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [first, ...rest] = states;
    if (first === undefined) return yield* diverged("empty trace");
    const world = yield* makeWorld;
    yield* compare(0, "Init", first.vars, world, users);
    const played: Array<string> = [];
    for (const [n, state] of rest.entries()) {
      const act = items(state.vars.get("act"));
      yield* play(world, act, int(state.vars.get("now")) ?? 0);
      yield* quiesce;
      played.push(actLabel(act));
      yield* compare(n + 1, actLabel(act), state.vars, world, users);
    }
    yield* Effect.forEach(world.tabs.values(), (tab) => Scope.close(tab.scope, Exit.void), {
      concurrency: 1,
      discard: true,
    });
    return played;
  });

/** The steps played, or the divergence. */
const witness = (name: string, config: string, users: ReadonlyArray<string>) =>
  Effect.runPromise(
    witnessTrace(SPEC, config, `NotW_${name}`).pipe(
      Effect.flatMap((states) => replay(states, users)),
      Effect.match({
        onSuccess: (steps) => ({ steps, divergence: null }),
        onFailure: (error) => ({ steps: [], divergence: String(error) }),
      }),
      Effect.provide(ToolchainServicesLive),
    ),
  );

const BOTH = ["u", "v"];
const ONE = ["u"];

const WITNESSES: ReadonlyArray<readonly [string, string, string, ReadonlyArray<string>]> = [
  ["StampOnce", "a second loss keeps the first stamp", RETENTION, ONE],
  ["ClampBack", "a paused tab's tick clamps a createdAt ahead of a clock set back", RETENTION, ONE],
  ["Expired", "a paused tab's tick drops an outbox past its retention", RETENTION, ONE],
  [
    "Resume",
    "the same user's sign-in unstamps, requeues a 401 intent and drains it",
    SESSIONS,
    BOTH,
  ],
  ["Drain401", "a drain's 401 pauses, stamps and notifies", RETENTION, ONE],
  ["RetireOutbox", "another user's sign-in drops a non-empty outbox", SESSIONS, BOTH],
  [
    "ActivatedForgets",
    "another user's activation pauses the tab and forgets its user",
    SESSIONS,
    BOTH,
  ],
  ["SignedOutForgets", "the sign-out notice pauses the tab and forgets its user", SESSIONS, BOTH],
  [
    "SignedOutStamps",
    "a tab that queued into the signed-out user's dropped database stamps it on the notice",
    SESSIONS,
    BOTH,
  ],
  [
    "ActivatedStamps",
    "a tab that queued after another user's sign-in stamps its user's database on the notice",
    SESSIONS,
    BOTH,
  ],
  ["ForgotRefused", "a tab that forgot its user refuses an online write", SESSIONS, BOTH],
  ["WriteRefused", "a tab that forgot its user refuses a write: Unauthorized", SESSIONS, BOTH],
  [
    "HeardAfterActivation",
    "a sign-out posted during the tab's activation waits for it, then stamps the resumed database",
    SESSIONS,
    BOTH,
  ],
  ["EphemeralWipesCache", "a shared-device activation wipes the user's cache", SESSIONS, BOTH],
  [
    "EphemeralDirect",
    "a shared-device write goes out directly, with no outbox row",
    SESSIONS,
    BOTH,
  ],
  [
    "EphemeralKeepsStamp",
    "a shared-device sign-in keeps the user's stamped outbox",
    SESSIONS,
    BOTH,
  ],
  ["EphemeralSignOut", "a shared-device sign-out stamps the user's earlier outbox", SESSIONS, BOTH],
  ["ResumedDrain", "the same user's activation notice resumes the tab and drains", SESSIONS, BOTH],
  ["HeldAgain", "cookie expiry keeps both drains held under a peer marker", SESSIONS, BOTH],
  ["StaleHeld", "a visible peer account change keeps the old edit queued", SESSIONS, BOTH],
  [
    "StaleRefused",
    "a tab that has not heard another sign-in sends under that cookie: 403",
    SESSIONS,
    BOTH,
  ],
  [
    "LostSweeps",
    "a tab that reports the lost session drops an outbox past its retention",
    RETENTION,
    ONE,
  ],
  [
    "PausedDirectRefused",
    "a paused shared-device tab refuses a write: Unauthorized",
    SESSIONS,
    BOTH,
  ],
  [
    "AdoptsFlag",
    "the same user's activation notice hands the tab the session's shared-device flag",
    SESSIONS,
    BOTH,
  ],
  ["StaleSession", "a loss notice posted before the tab's sign-in is ignored", SESSIONS, BOTH],
  ["StaleSignedOut", "a sign-out posted before the tab's sign-in is ignored", SESSIONS, BOTH],
  [
    "StaleActivated",
    "another user's activation posted before the tab's sign-in is ignored",
    SESSIONS,
    BOTH,
  ],
  [
    "SignedOutAfterLoss",
    "a sign-out posted before the tab's own loss still forgets the user",
    SESSIONS,
    BOTH,
  ],
  ["PauseStamps", "a loss notice stamps the database the tab queued into", SESSIONS, BOTH],
  ["PausedQueueStamps", "a paused tab stamps the database it queues into", SESSIONS, BOTH],
  [
    "EphemeralNoticeWipes",
    "the same user's shared-device notice wipes the cache the tab wrote",
    SESSIONS,
    BOTH,
  ],
  [
    "HeardResumes",
    "the same user's stored activation notice clears a stamp the tab set while paused",
    SESSIONS,
    BOTH,
  ],
];

// PR CI runs every formal task at once on 2 vCPUs, so a retention witness's search can take minutes.
for (const [name, what, config, users] of WITNESSES) {
  test(`W_${name}: ${what}`, async () => {
    const result = await witness(name, config, users);
    expect(result).toEqual({ steps: expect.any(Array), divergence: null });
    expect(result.steps.length).toBeGreaterThan(0);
  }, 600_000);
}

test("W_PushUnauthorized: session loss arrives on an open stream", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const states = yield* witnessTrace(
        SPEC,
        SESSIONS,
        "NotW_PushUnauthorized",
        "PushWitnessSpec",
      );
      const origin = yield* LocalMemory.makeOrigin;
      const clock = yield* makeTestClock(T0);
      const tab = yield* Fake.openTab(origin, supportServer(), clock);
      const events = yield* Queue.unbounded<RemotePushEvent>();
      const cursors: Array<string | null> = [];
      const engine = {
        ...tab.engine,
        remote: {
          ...tab.engine.remote,
          subscribeChanges: (_id: string, cursor: string | null) => {
            cursors.push(cursor);
            return Stream.fromQueue(events);
          },
        },
      };
      const session = LocalEngineTesting.makeSession(engine);
      yield* Effect.forkScoped(LocalEngineTesting.background(engine));
      yield* quiesce;
      let user = "";
      for (const state of states) {
        const act = items(state.vars.get("act"));
        const step = text(act[0]);
        if (step === "SignIn") user = text(act[2]) ?? "";
        if (step === "Activated") yield* session.activate(user);
        if (step === "Read") yield* session.sync(WS);
        if (step === "SessionLost") yield* Queue.offer(events, { _tag: "Unauthorized" });
        yield* quiesce;
        if (step !== "Read" && step !== "SessionLost") continue;

        const storage = yield* engine.persistence.open({
          _tag: "Workspace",
          workspaceId: WS,
          userId: user,
        });
        const db = field(state.vars.get("db"), user);
        const checkpoint = yield* storage.readCheckpoint;
        const paused = (yield* Ref.get(engine.session)).paused;
        expect({
          cached: bool(field(db, "cache")),
          paused: bool(field(state.vars.get("paused"), text(act[1]) ?? "")),
          cursors,
        }).toEqual({
          cached: Option.isSome(checkpoint),
          paused,
          cursors: ["0"],
        });
      }
    }).pipe(Effect.scoped, Effect.provide(ToolchainServicesLive)),
  );
}, 60_000);
