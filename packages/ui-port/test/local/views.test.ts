import { expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import { DocumentId, IsoDate, NotFound, UserId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { attempt } from "../../src/api/result";
import { stringifyJson } from "../../src/json";
import {
  type LocalPersistenceService,
  type LocalRemoteService,
  onlineClient,
  StorageAborted,
  StorageQuota,
  snapshotTime,
} from "../../src/local";
import { CachePlanner, emptyCache, emptyPlan } from "../../src/local/cache";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, type Tab, USER, WS, WS2 } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS, userId: USER } as const;
const members = [
  {
    userId: UserId.make(WS),
    name: "User",
    email: "user@example.test",
    role: "admin" as const,
    joinedAt: "2026-01-02",
  },
];

const withViews = (
  tab: Tab,
  state: {
    online: boolean;
    version: number;
    revoked?: boolean;
    forbidden?: boolean;
    deleted?: boolean;
    hang?: boolean;
  },
) =>
  Effect.gen(function* () {
    const http = HttpClient.make((request) => {
      if (state.hang === true) return Effect.never;
      if (!state.online)
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        );
      const resolveBody = () => {
        if (state.deleted === true) return { _tag: "NotFound", entity: "Document", id: WS };
        if (state.forbidden === true) return { _tag: "Forbidden", action: "member.read" };
        if (Str.includes(request.url, "/members")) return members;
        if (Str.includes(request.url, "/reports/")) {
          return {
            report: "revenue",
            period: { from: "2026-01-01", to: "2026-01-31" },
            groupBy: "month",
            rows: [],
            totals: {
              count: 0,
              net: { amount: "0", currency: "CZK" },
              vat: { amount: "0", currency: "CZK" },
              gross: { amount: "0", currency: "CZK" },
            },
          };
        }
        return [];
      };
      const resolveStatus = () => {
        if (state.deleted === true) return 404;
        return state.forbidden === true ? 403 : 200;
      };
      const body = resolveBody();
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(stringifyJson(body), {
            status: resolveStatus(),
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    });
    const client = yield* HttpApiClient.make(Api, { baseUrl: "http://fake" }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    const remote: LocalRemoteService = {
      ...tab.engine.remote,
      online: (guard, read) => onlineClient(guard)(client, read),
      changes: () =>
        state.revoked === true
          ? Effect.fail(NotFound.make({ entity: "Workspace", id: WS }))
          : Effect.succeed({
              _tag: "Page",
              changes: [],
              nextCursor: String(state.version),
              hasMore: false,
              tag: String(state.version),
              viewTag: String(state.version),
            }),
    };
    const engine = { ...tab.engine, remote };
    const store = LocalEngineTesting.makeStore(engine);
    const session = LocalEngineTesting.makeSession(engine);
    return {
      session,
      roster: (workspaceId = WS) =>
        store.online((api) => api.team.listMembers({ params: { workspaceId } })),
      invitations: store.online((api) => api.team.listInvitations({ params: { workspaceId: WS } })),
      feeds: store.online((api) => api.bankMovements.listFeeds({ params: { workspaceId: WS } })),
      apiKeys: store.online((api) => api.apiKeys.listApiKeys({ params: { workspaceId: WS } })),
      report: (from: string) =>
        store.online((api) =>
          api.reports.run({
            params: { workspaceId: WS, report: "revenue" },
            query: { from: IsoDate.make(from), to: IsoDate.make("2026-02-28") },
          }),
        ),
      payments: store.online((api) =>
        api.payments.listForDocument({
          params: { workspaceId: WS, documentId: DocumentId.make(WS) },
        }),
      ),
    };
  });

test("view quota preserves collections unless a denied reply cannot be removed", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const state = { online: true, version: 1, forbidden: false };
      const api = yield* withViews(tab, state);
      yield* api.roster();
      const storage = yield* tab.engine.persistence.open(scope);
      const persistence: LocalPersistenceService = {
        ...tab.engine.persistence,
        open: (owner) =>
          tab.engine.persistence.open(owner).pipe(
            Effect.map((db) => ({
              ...db,
              commitCache: (plan) =>
                plan.view === undefined ? db.commitCache(plan) : Effect.fail(StorageQuota.make({})),
            })),
          ),
      };
      const full = yield* withViews({ ...tab, engine: { ...tab.engine, persistence } }, state);
      yield* full.roster();
      const marker = yield* storage.readList("contacts", "backfill:v1");
      expect(Option.isSome(marker)).toBe(true);
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).toBe("quota");
      state.forbidden = true;
      const denied = yield* Effect.isFailure(full.roster());
      expect(denied).toBe(true);
      state.online = false;
      const unavailable = yield* Effect.isFailure(api.roster());
      expect(unavailable).toBe(true);
    }),
  ));

test.each([true, false])(
  "a deleted document stays unavailable across tabs after failed cleanup (marker saved: %s)",
  (saved) =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const state = { online: true, version: 1, deleted: false };
        const api = yield* withViews(tab, state);
        yield* api.payments;
        const storage = yield* tab.engine.persistence.open(scope);
        const peer = yield* Fake.openTab(origin, server, clock);
        yield* peer.session.activate(USER);
        const other = yield* withViews(peer, state);
        state.online = false;
        const warmed = yield* other.payments;
        expect(snapshotTime(warmed)).toBeDefined();
        server.up = false;
        yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Pending" },
        });
        const queued = yield* storage.readOutbox;
        expect(queued.length).toBe(1);
        const persistence: LocalPersistenceService = {
          ...tab.engine.persistence,
          open: (owner) =>
            tab.engine.persistence.open(owner).pipe(
              Effect.map((db) => ({
                ...db,
                wipeCache: Effect.fail(
                  StorageAborted.make({ reason: "write transaction aborted" }),
                ),
                commitCache: (plan) =>
                  plan.view === undefined
                    ? db.commitCache(plan)
                    : Effect.fail(StorageQuota.make({})),
              })),
            ),
        };
        const keyValue = saved
          ? tab.engine.keyValue
          : { ...tab.engine.keyValue, set: () => Effect.void };
        const full = yield* withViews(
          { ...tab, engine: { ...tab.engine, persistence, keyValue } },
          state,
        );
        state.online = true;
        state.deleted = true;
        const peerNotice = yield* peer.engine.coordination.notices.pipe(
          Stream.filter((item) => item.store === "cache" && item.eviction !== undefined),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        const denied = yield* Effect.flip(full.payments);
        expect(denied).toMatchObject({ _tag: "NotFound", entity: "Document" });
        state.online = false;
        const notice = yield* Fiber.join(peerNotice).pipe(Effect.timeout("5 seconds"));
        const event = Option.getOrThrow(notice);
        expect(event).toMatchObject({ eviction: saved ? "quota" : "quarantine" });
        yield* LocalEngineTesting.onNotice(peer.engine, event);
        expect((yield* SubscriptionRef.get(peer.engine.status)).backfill).toBe(
          saved ? "quota" : "interrupted",
        );
        const unavailable = yield* Effect.isFailure(api.payments);
        const peerBlocked = yield* Effect.isFailure(other.payments);
        const status = (yield* SubscriptionRef.get(tab.engine.status)).backfill;
        expect({ unavailable, peerBlocked, status }).toEqual({
          unavailable: true,
          peerBlocked: true,
          status: "quota",
        });
        yield* full.session.sync(WS);
        const stillBlocked = yield* Effect.isFailure(api.payments);
        expect(stillBlocked).toBe(true);
        server.up = true;
        yield* other.session.sync(WS);
        const afterCleanup = yield* Effect.isFailure(api.payments);
        expect(afterCleanup).toBe(true);
        const after = yield* storage.readOutbox;
        expect(after).toEqual(queued);
        if (!saved) yield* api.session.sync(WS);
        state.online = true;
        state.deleted = false;
        yield* api.payments;
        state.online = false;
        const refreshed = yield* other.payments;
        expect(snapshotTime(refreshed)).toBeDefined();
      }).pipe(Effect.scoped),
    ),
);

test("confirmed workspace replies survive restart and retain the original fetch time", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      const state = { online: true, version: 1 };
      const live = yield* withViews(tab, state);
      const roster = yield* live.roster();
      expect(snapshotTime(roster)).toBeUndefined();
      yield* live.payments;
      yield* live.invitations;
      yield* live.feeds;
      yield* live.apiKeys;
      yield* live.session.sync(WS);
      state.online = false;
      const restart = yield* Fake.openTab(origin, server, clock);
      yield* restart.session.activate(USER);
      const offline = yield* withViews(restart, state);
      const saved = yield* offline.roster();
      expect(saved).toEqual(members);
      expect(snapshotTime(saved)).toBe(1_700_000_000_000);
      expect(snapshotTime(saved[0])).toBe(snapshotTime(saved));
      const payments = yield* offline.payments;
      expect(snapshotTime(payments)).toBeDefined();
      const invitations = yield* offline.invitations;
      expect(snapshotTime(invitations)).toBeDefined();
      const feeds = yield* offline.feeds;
      expect(snapshotTime(feeds)).toBeDefined();
      const missedApiKeys = yield* Effect.isFailure(offline.apiKeys);
      expect(missedApiKeys).toBe(true);
      const missedWorkspace = yield* Effect.isFailure(offline.roster(WS2));
      expect(missedWorkspace).toBe(true);
      yield* restart.session.activate("other");
      const missedAccount = yield* Effect.isFailure(offline.roster());
      expect(missedAccount).toBe(true);
    }),
  ));

test("reconnect invalidates views on a projection-only change and revocation wipes the scope", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const state = { online: true, version: 1, revoked: false };
      const api = yield* withViews(tab, state);
      yield* api.roster();
      state.version++;
      yield* api.session.sync(WS);
      state.online = false;
      const changed = yield* Effect.isFailure(api.roster());
      expect(changed).toBe(true);
      state.online = true;
      yield* api.roster();
      state.revoked = true;
      yield* api.session.sync(WS);
      state.online = false;
      const removed = yield* Effect.isFailure(api.roster());
      expect(removed).toBe(true);
      const storage = yield* tab.engine.persistence.open(scope);
      const checkpoint = yield* storage.readCheckpoint;
      expect(Option.isNone(checkpoint)).toBe(true);
    }),
  ));

test("shared-device reads never warm a workspace view", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      yield* tab.session.activate(USER, { ephemeral: true });
      const state = { online: true, version: 1 };
      const api = yield* withViews(tab, state);
      yield* api.roster();
      state.online = false;
      const missed = yield* Effect.isFailure(api.roster());
      expect(missed).toBe(true);
      const scopes = yield* tab.engine.persistence.scopes;
      expect(scopes).toEqual([]);
    }),
  ));

test("an offline report requires the complete server response for the requested period", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const state = { online: true, version: 1 };
      const api = yield* withViews(tab, state);
      yield* api.report("2026-01-01");
      state.online = false;
      const same = yield* api.report("2026-01-01");
      const other = yield* Effect.isFailure(api.report("2026-02-01"));
      expect(snapshotTime(same)).toBeDefined();
      expect(other).toBe(true);
    }),
  ));

test("an explicit denial removes warmed data before the next offline read", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const state = { online: true, version: 1, forbidden: false };
      const api = yield* withViews(tab, state);
      yield* api.roster();
      state.forbidden = true;
      const rejected = yield* Effect.isFailure(api.roster());
      state.online = false;
      const missed = yield* Effect.isFailure(api.roster());
      expect(rejected).toBe(true);
      expect(missed).toBe(true);
    }),
  ));

test("reconnect wakes a mounted view even when the feed is unchanged", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin } = yield* setup({ locksAvailable: false });
      yield* tab.session.sync(WS);
      yield* tab.session.sync(WS);
      yield* Effect.forkChild(LocalEngineTesting.background(tab.engine), {
        startImmediately: true,
      });
      const waiting = yield* Effect.forkChild(Stream.runHead(tab.store.changes), {
        startImmediately: true,
      });
      yield* PubSub.publish(origin.reconnects, undefined);
      const change = yield* Fiber.join(waiting).pipe(Effect.timeout("2 seconds"));
      expect(Option.getOrNull(change)).toEqual({ _tag: "Cache", scope, collections: [] });
    }),
  ));

test("an oversized replacement evicts its stale reply and preserves other warmed screens", () => {
  const save = (key: string, body: string) => ({
    ...emptyPlan,
    view: { cursor: "a", tag: "1", value: { key, savedAt: 1, body } },
  });
  const apply = CachePlanner.applyCachePlan;
  let cache = apply(emptyCache, CachePlanner.planCheckpoint("a", null, 0, "1"));
  for (let i = 0; i < 33; i++) cache = apply(cache, save(String(i), "small"));
  const rows = Option.getOrThrow(cache.checkpoint).views;
  expect(rows?.length).toBe(32);
  expect(rows?.at(-1)?.key).toBe("1");
  const replaced = apply(cache, save("32", Str.repeat("x", 512 * 1024)));
  expect(Option.getOrThrow(replaced.checkpoint).views).toEqual(rows?.slice(1));
});

test("a hung warmed request restores the exact reply before the mobile operation times out", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const state = { online: true, version: 1, hang: false };
      const api = yield* withViews(tab, state);
      yield* api.roster();
      state.hang = true;
      const pending = yield* Effect.forkChild(attempt(api.roster()), { startImmediately: true });
      yield* TestClock.adjust("20 seconds");
      const result = yield* Fiber.join(pending);
      expect(result._tag).toBe("Ok");
      const restored = result._tag === "Ok" ? result.value : undefined;
      expect(restored).toEqual(members);
      expect(snapshotTime(restored)).toBeDefined();
      const cancelled = yield* attempt(api.roster(), { timeout: "1 second" }).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      const failed = yield* Fiber.join(cancelled);
      expect(failed).toMatchObject({ _tag: "Err", error: { _tag: "Timeout" } });
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("a peer sign-in during view cleanup cannot preserve deleted payments", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      const state = { online: true, version: 1, deleted: false };
      const api = yield* withViews(tab, state);
      yield* api.payments;
      const peer = yield* Fake.openTab(origin, server, clock);
      const persistence: LocalPersistenceService = {
        ...tab.engine.persistence,
        open: (owner) =>
          tab.engine.persistence.open(owner).pipe(
            Effect.map((db) => ({
              ...db,
              commitCache: (plan) =>
                plan.view === undefined
                  ? db.commitCache(plan)
                  : Fake.activatePeer(tab.engine, peer).pipe(
                      Effect.andThen(Effect.fail(StorageQuota.make({}))),
                    ),
            })),
          ),
      };
      const full = yield* withViews({ ...tab, engine: { ...tab.engine, persistence } }, state);
      state.deleted = true;
      yield* Effect.flip(full.payments);
      state.online = false;
      const offline = yield* Effect.result(api.payments);
      expect(offline._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  ));
