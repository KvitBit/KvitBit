import { expect, test } from "bun:test";
import { Forbidden, Invalid } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { CachePlanner, emptyCache, StorageQuota } from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { run, setup, USER, WS } from "./support";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

test("quota stops backfill without dropping queued work or advancing its progress", async () => {
  const result = await run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      server.up = false;
      yield* tab.store.write("contacts.create", { workspaceId: WS, payload: { name: "Pending" } });
      server.up = true;
      const storage = yield* tab.engine.persistence.open(scope);
      const persistence = {
        ...tab.engine.persistence,
        open: () =>
          Effect.succeed({
            ...storage,
            commitCache: (plan: Parameters<typeof storage.commitCache>[0]) =>
              plan.backfill === undefined
                ? storage.commitCache(plan)
                : Effect.fail(StorageQuota.make({})),
          }),
      };
      yield* LocalEngineTesting.makeSession({ ...tab.engine, persistence }).sync(WS);
      return {
        status: (yield* SubscriptionRef.get(tab.engine.status)).backfill,
        rows: (yield* storage.readOutbox).length,
        progress: yield* storage.readList("contacts", "backfill:v1"),
      };
    }),
  );
  expect(result).toEqual({ status: "quota", rows: 1, progress: Option.none() });
});

test("loss of read permission during bootstrap clears the cache and reports denied", async () => {
  const result = await run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      const remote = {
        ...tab.engine.remote,
        list: () => Effect.fail(Forbidden.make({ action: "expense.read" })),
      };
      yield* LocalEngineTesting.makeSession({ ...tab.engine, remote }).sync(WS);
      const storage = yield* tab.engine.persistence.open(scope);
      return {
        status: (yield* SubscriptionRef.get(tab.engine.status)).backfill,
        checkpoint: yield* storage.readCheckpoint,
      };
    }),
  );
  expect(result).toEqual({ status: "denied", checkpoint: Option.none() });
});

test("a late backfill cannot recreate a tombstone or roll back a newer revision", () => {
  const anchored = CachePlanner.applyCachePlan(
    emptyCache,
    CachePlanner.planCheckpoint("head", null, 0),
  );
  const later = CachePlanner.applyCachePlan(
    anchored,
    CachePlanner.planChanges(
      {
        _tag: "Page",
        changes: [{ seq: 1, collection: "expenses", op: "delete", id: "x", revision: 2 }],
        nextCursor: "later",
        hasMore: false,
        tag: "tag",
      },
      "head",
      1,
    ),
  );
  const late = CachePlanner.readAt(
    { ...CachePlanner.planRecord("expenses", "x", 1, {}, 0), backfill: "batch" },
    "head",
  );
  expect(CachePlanner.applyCachePlan(later, late).records.size).toBe(0);
  const updated = CachePlanner.applyCachePlan(
    anchored,
    CachePlanner.planRecord("expenses", "x", 3, {}, 1),
  );
  expect(CachePlanner.applyCachePlan(updated, late).records.get("expenses/x")?.revision).toBe(3);
});

test("a local invalidation cancels an in-flight batch even at the same feed head", () => {
  const marker = {
    collection: "expenses",
    key: "backfill:v1",
    ids: [],
    storedAt: 0,
    stale: false,
    tag: null,
    body: { cursor: null, pending: [{ id: "x", revision: 1 }] },
  } as const;
  const anchored = CachePlanner.applyCachePlan(emptyCache, {
    ...CachePlanner.planCheckpoint("head", null, 0),
    putLists: [marker],
  });
  const invalidated = CachePlanner.applyCachePlan(
    anchored,
    CachePlanner.planRemove("expenses", "x"),
  );
  const delayed = CachePlanner.readAt(
    {
      ...CachePlanner.planRecord("expenses", "x", 1, {}, 0),
      backfill: "batch",
      progressAfter: { collection: "expenses", key: marker.key, previous: marker },
      putLists: [{ ...marker, body: { cursor: null, pending: [] } }],
    },
    "head",
  );
  expect(CachePlanner.applyCachePlan(invalidated, delayed)).toEqual(invalidated);
});

test("an expired continuation restarts just that collection on maintenance", async () => {
  const result = await run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      yield* tab.session.sync(WS);
      const storage = yield* tab.engine.persistence.open(scope);
      const marker = yield* storage
        .readList("contacts", "backfill:v1")
        .pipe(Effect.map(Option.getOrThrow));
      const checkpoint = yield* storage.readCheckpoint;
      yield* storage.commitCache({
        ...CachePlanner.planCheckpoint(Option.getOrThrow(checkpoint).cursor, null, marker.storedAt),
        putLists: [{ ...marker, body: { cursor: "expired", pending: [] } }],
      });
      const seen: Array<string | null> = [];
      const remote: typeof tab.engine.remote = {
        ...tab.engine.remote,
        list: (ws, collection, query, tag) => {
          const cursor = "cursor" in query ? (query.cursor ?? null) : null;
          if (collection === "contacts") seen.push(cursor);
          if (cursor === "expired")
            return Effect.fail(
              Invalid.make({ issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }] }),
            );
          return tab.engine.remote.list(ws, collection, query, tag);
        },
      };
      const engine = { ...tab.engine, remote };
      yield* LocalEngineTesting.tick(engine);
      const interrupted = (yield* SubscriptionRef.get(engine.status)).backfill;
      yield* LocalEngineTesting.tick(engine);
      return { seen, interrupted, resumed: (yield* SubscriptionRef.get(engine.status)).backfill };
    }),
  );
  expect(result).toEqual({
    seen: ["expired", null],
    interrupted: "interrupted",
    resumed: "complete",
  });
});

test("stale empty searches cannot hide an upsert before or after repair", async () => {
  const result = await run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* tab.session.sync(WS);
      const request = {
        collection: "contacts",
        workspaceId: WS,
        localAll: true,
        query: { text: "Acme", role: undefined, cursor: undefined, limit: 25 },
      } as const;
      yield* tab.store.list({ ...request, policy: "networkFirst" });
      server.contacts.set("c", {
        revision: 1,
        body: {
          id: "c",
          name: "Acme",
          archived: false,
          roles: ["customer"],
          ico: null,
          dic: null,
          billingEmails: [],
          revision: 1,
          defaults: {},
        },
      });
      server.feed.push({ seq: 1, collection: "contacts", op: "upsert", id: "c", revision: 1 });
      yield* tab.session.sync(WS);
      server.up = false;
      const before = yield* Effect.result(tab.store.list(request));
      server.up = true;
      yield* LocalEngineTesting.tick(tab.engine);
      server.up = false;
      const after = yield* tab.store.list({ ...request, localAll: false });
      return { before: before._tag, after: after.value.items[0]?.["name"] };
    }),
  );
  expect(result).toEqual({ before: "Failure", after: "Acme" });
});
