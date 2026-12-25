/**
 * `LocalLive`'s composition end to end: the engine over IndexedDB (fake-indexeddb), Web Locks
 * (a fake lock manager), connectivity events and the real typed client over a scripted fetch.
 */

import { describe, expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type CoordinationEnvironment,
  persistenceLayer,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import { SiteOrigin } from "@kvitbit/local-adapters/remote";
import { layer as apiLayer, sessionCookie } from "@kvitbit/ui-port/api/transport";
import { LocalPersistence, LocalSession, LocalStore, snapshotTime } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { LocalLayers } from "../../src/local/layers";
import { FakeBrowser, fakeIndexedDb, MemoryStorage } from "./fixtures";
import {
  BASE,
  CONTACT,
  contactJson,
  json,
  mockFetch,
  type Recorded,
  USER,
  WS,
} from "./remote/harness";

const OTHER = "0193a000-0000-7000-8000-000000000202";
const CONTACTS = `/api/v1/workspaces/${WS}/contacts`;
const CHANGES = `/api/v1/workspaces/${WS}/changes`;
const workspaceId = WorkspaceId.make(WS);
const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

interface ServerState {
  up: boolean;
  revision: number;
  head: string;
  forgetCursor: boolean;
}

/** A scripted server: one contact, a change feed whose cursor can be forgotten. */
const makeServer = () => {
  const state: ServerState = { up: false, revision: 0, head: "h1", forgetCursor: false };
  const contact = (id: string) => ({ ...contactJson, id, revision: state.revision });
  const feed = (request: Recorded) => {
    if (state.forgetCursor && request.url.searchParams.has("cursor")) {
      state.forgetCursor = false;
      state.head = "h2";
      return json(422)({
        _tag: "Invalid",
        issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }],
      });
    }
    return json(200)({
      changes: [],
      nextCursor: state.head,
      viewTag: state.head,
      hasMore: false,
      tag: `"${state.head}"`,
    });
  };
  const update = (request: Recorded) => {
    if (request.headers.get("if-match") !== `"${state.revision}"`) {
      return json(412)({ _tag: "PreconditionFailed", currentRevision: state.revision });
    }
    state.revision += 1;
    return json(200)(contact(CONTACT), { etag: `"${state.revision}"` });
  };
  const respond = (request: Recorded): Response | Promise<Response> => {
    if (!state.up) return Promise.reject(new TypeError("fetch failed"));
    const path = request.url.pathname;
    if (path === CHANGES) return feed(request);
    if (path === `/api/v1/workspaces/${WS}/members`) return json(200)([]);
    if (request.method === "POST" && path === CONTACTS) {
      state.revision = 1;
      return json(201)(contact(CONTACT), { etag: '"1"' });
    }
    if (request.method === "PUT" && path === `${CONTACTS}/${CONTACT}`) return update(request);
    if (request.method === "POST" && path === `${CONTACTS}/from-ico`) {
      state.revision += 1;
      return json(200)(contact(CONTACT), { etag: `"${state.revision}"` });
    }
    if (path === CONTACTS) return json(200)({ items: [contact(CONTACT)], nextCursor: null });
    if (path === `${CONTACTS}/${OTHER}`) return json(200)(contact(OTHER));
    return json(404)({ _tag: "NotFound", entity: "Contact", id: path });
  };
  return { state, respond };
};

const setup = () => {
  const server = makeServer();
  const fetch = mockFetch(server.respond);
  const idb = fakeIndexedDb();
  const connectivity = new EventTarget();
  const coordination: CoordinationEnvironment = {
    locks: FakeBrowser.locks().locks,
    channel: undefined,
    onLine: () => server.state.up,
    connectivity,
  };
  const transport = apiLayer({
    baseUrl: BASE,
    credentials: sessionCookie,
    acceptLanguage: () => "cs",
  }).pipe(Layer.provideMerge(FetchHttpClient.layer));
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const live = LocalLayers.live({
    persistence: idb.environment,
    coordination,
    keyValue: { local: () => local, session: () => session },
  }).pipe(Layer.provide(transport));
  const goOnline = Effect.sync(() => {
    server.state.up = true;
    connectivity.dispatchEvent(new Event("online"));
  });
  const run = <A, E>(program: Effect.Effect<A, E, LocalStore | LocalSession>) =>
    Effect.runPromise(
      program.pipe(
        Effect.provide(live),
        Effect.provideService(FetchHttpClient.Fetch, fetch.fetch),
        Effect.provideService(SiteOrigin, BASE),
      ),
    );
  return { server, calls: fetch.calls, idb, goOnline, run };
};

const outboxEmpty = Effect.gen(function* () {
  const store = yield* LocalStore;
  return yield* store.outbox({ _tag: "Workspace", workspaceId });
}).pipe(
  Effect.repeat({ schedule: Schedule.spaced("10 millis"), until: (rows) => rows.length === 0 }),
  Effect.timeout("3 seconds"),
);

describe("LocalLive over IndexedDB, Web Locks and the typed client", () => {
  test("a fresh engine can read a warmed roster from IndexedDB without a network", async () => {
    const { server, run } = setup();
    const roster = Effect.gen(function* () {
      const session = yield* LocalSession;
      const store = yield* LocalStore;
      yield* session.activate(USER);
      return yield* store.online((client) => client.team.listMembers({ params: { workspaceId } }));
    });
    server.state.up = true;
    const live = await run(roster);
    expect(snapshotTime(live)).toBeUndefined();
    server.state.up = false;
    const saved = await run(roster);
    expect(saved).toEqual([]);
    expect(snapshotTime(saved)).toBeDefined();
  });

  test("queues offline, drains on reconnect, and answers a 412 with Stale", async () => {
    const { server, calls, goOnline, run } = setup();
    const result = await run(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        const store = yield* LocalStore;
        yield* session.activate(USER);
        const queued = yield* store.write("contacts.create", {
          workspaceId,
          payload: { name: "Acme s.r.o." },
        });
        const pending = yield* store.outbox({ _tag: "Workspace", workspaceId });
        yield* goOnline;
        const drained = yield* outboxEmpty;
        const stale = yield* store.write("contacts.update", {
          workspaceId,
          contactId: CONTACT,
          expectedRevision: 0,
          payload: { name: "Mine" },
        });
        return { queued, pending, drained, stale };
      }),
    );
    expect(result.queued._tag).toBe("Queued");
    expect(Arr.map(result.pending, (row) => row.kind)).toEqual(["contacts.create"]);
    expect(result.drained).toEqual([]);
    expect(result.stale._tag).toBe("Stale");
    const create = Arr.findFirst(
      calls,
      (call) => call.method === "POST" && call.url.pathname === CONTACTS,
    );
    expect(Option.map(create, (call) => call.headers.get("idempotency-key"))).toEqual(
      Option.some(result.queued._tag === "Queued" ? result.queued.intent.requestKey : ""),
    );
    expect(server.state.revision).toBe(1);
  });

  test("a 422 cursor mismatch drops the cache and rehydrates from the new head", async () => {
    const { server, calls, idb, run } = setup();
    server.state.up = true;
    await run(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        const store = yield* LocalStore;
        yield* session.activate(USER);
        yield* store.get({ collection: "contacts", workspaceId, id: OTHER });
        yield* session.sync(workspaceId);
        server.state.forgetCursor = true;
        yield* session.sync(workspaceId);
      }),
    );
    const stored = await Effect.runPromise(
      Effect.gen(function* () {
        const persistence = yield* LocalPersistence;
        const storage = yield* persistence.open(scope);
        return {
          other: yield* storage.readRecord("contacts", OTHER),
          checkpoint: yield* storage.readCheckpoint,
        };
      }).pipe(
        Effect.provide(
          persistenceLayer({ namespace: WEB_NAMESPACE, environment: idb.environment }),
        ),
      ),
    );
    expect(stored.other).toEqual(Option.none());
    expect(Option.map(stored.checkpoint, (checkpoint) => checkpoint.cursor)).toEqual(
      Option.some("h2"),
    );
    // After the refused cursor the feed restarts from the beginning (no cursor).
    const mismatch = Arr.findFirstIndex(
      calls,
      (call) => call.url.searchParams.get("cursor") === "h1",
    );
    const restarted = Option.map(mismatch, (index) =>
      Arr.some(
        Arr.drop(calls, index + 1),
        (call) => call.url.pathname === CHANGES && !call.url.searchParams.has("cursor"),
      ),
    );
    expect(restarted).toEqual(Option.some(true));
  });
});

test("IndexedDB restart isolates a switched account and shared-device sessions", async () => {
  const { run, server, idb } = setup();
  const request = { collection: "contacts", workspaceId, id: CONTACT } as const;
  const outbox = { _tag: "Workspace", workspaceId } as const;
  server.state.up = true;
  await run(
    Effect.gen(function* () {
      const session = yield* LocalSession;
      yield* session.activate(USER);
      yield* session.sync(workspaceId);
    }),
  );
  server.state.up = false;
  await run(
    Effect.gen(function* () {
      const session = yield* LocalSession;
      const store = yield* LocalStore;
      yield* session.activate(USER);
      expect((yield* store.get(request)).source).toBe("cache");
      const queued = yield* store.write("contacts.create", {
        workspaceId,
        payload: { name: "Private" },
      });
      expect(queued._tag).toBe("Queued");
      const pending = yield* store.outbox(outbox);
      expect(pending).toHaveLength(1);
    }),
  );
  await run(
    Effect.gen(function* () {
      const session = yield* LocalSession;
      const store = yield* LocalStore;
      yield* session.activate(USER, { ephemeral: true });
      const result = yield* store.write("contacts.create", {
        workspaceId,
        payload: { name: "Shared" },
      });
      expect(result).toMatchObject({ _tag: "Rejected", intent: null, error: { _tag: "Offline" } });
      expect((yield* Effect.flip(store.get(request)))._tag).toBe("Offline");
    }),
  );
  // Shared sessions cannot see the earlier queue, but must preserve it on disk.
  const retained = await Effect.runPromise(
    Effect.gen(function* () {
      const persistence = yield* LocalPersistence;
      const storage = yield* persistence.open(scope);
      return yield* storage.readOutbox;
    }).pipe(
      Effect.provide(persistenceLayer({ namespace: WEB_NAMESPACE, environment: idb.environment })),
    ),
  );
  expect(Arr.map(retained, (row) => row.payload)).toMatchObject([{ name: "Private" }]);
  await run(
    Effect.gen(function* () {
      const session = yield* LocalSession;
      const store = yield* LocalStore;
      yield* session.activate("0193a000-0000-7000-8000-000000000002");
      expect((yield* Effect.flip(store.get(request)))._tag).toBe("Offline");
      const pending = yield* store.outbox(outbox);
      expect(pending).toEqual([]);
      yield* session.signOut("discardUnsynced");
    }),
  );
  await run(
    Effect.gen(function* () {
      const session = yield* LocalSession;
      const store = yield* LocalStore;
      yield* session.activate(USER);
      expect((yield* Effect.flip(store.get(request)))._tag).toBe("Offline");
      const pending = yield* store.outbox(outbox);
      expect(pending).toEqual([]);
    }),
  );
});

/**
 * ADR-0018 write-through: `contacts.fromIco` confirms a contact view. The contacts Cache notice
 * must reach mounted screens before the call resolves, whether or not the cache can store it.
 */
const fromIcoNotice = Effect.gen(function* () {
  const store = yield* LocalStore;
  let resolved = false;
  const notices = yield* store.changes.pipe(
    Stream.filter(
      (change) =>
        change._tag === "Cache" &&
        change.scope._tag === "Workspace" &&
        change.scope.workspaceId === WS &&
        change.collections.includes("contacts"),
    ),
    Stream.map(() => resolved),
    Stream.take(1),
    Stream.runCollect,
    Effect.forkChild({ startImmediately: true }),
  );
  const contact = yield* store.online((client) =>
    client.contacts.fromIco({ params: { workspaceId }, payload: { ico: "27082440" } }),
  );
  resolved = true;
  const seen = yield* Fiber.join(notices).pipe(Effect.timeout("2 seconds"));
  return { revision: contact.revision, resolvedBeforeNotice: seen };
});

describe("ADR-0018 online write-through", () => {
  test("an anchored session lands the confirmed view in the cache before the call resolves", async () => {
    const { run, server, calls } = setup();
    server.state.up = true;
    const result = await run(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        yield* session.activate(USER);
        yield* session.sync(workspaceId);
        const notice = yield* fromIcoNotice;
        const before = calls.length;
        const store = yield* LocalStore;
        const read = yield* store.get({
          collection: "contacts",
          workspaceId,
          id: CONTACT,
          policy: "cacheFirst",
        });
        return { notice, read, network: calls.length - before };
      }),
    );
    expect(result.notice).toEqual({ revision: 1, resolvedBeforeNotice: [false] });
    expect(result.read.value.revision).toBe(1);
    expect(result.read.source).toBe("cache");
    expect(result.network).toBe(0);
  });

  test("a shared-device (ephemeral) session announces in-tab without caching", async () => {
    const { run, server } = setup();
    server.state.up = true;
    const notice = await run(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        yield* session.activate(USER, { ephemeral: true });
        return yield* fromIcoNotice;
      }),
    );
    expect(notice).toEqual({ revision: 1, resolvedBeforeNotice: [false] });
  });

  test("an unanchored workspace (no checkpoint yet) announces in-tab instead of caching", async () => {
    const { run, server } = setup();
    server.state.up = true;
    const notice = await run(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        yield* session.activate(USER);
        return yield* fromIcoNotice;
      }),
    );
    expect(notice).toEqual({ revision: 1, resolvedBeforeNotice: [false] });
  });
});
