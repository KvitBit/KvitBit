import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { EditConflicts, type LocalStoreService } from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, USER, WS } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS } as const;
const id = "01932f5e-7b6a-7c3d-8e9f-000000000009";
const kind = "contacts.update";
const read = (store: LocalStoreService) => EditConflicts.read(store, WS, kind, id);
const input = { workspaceId: WS, contactId: id, expectedRevision: 1, payload: { name: "Mine" } };

const stale = Effect.fn("test.stale")(function* (offline: boolean) {
  const world = yield* setup();
  const { tab, server, origin } = world;
  Fake.serverPut(server, id, "Original");
  yield* tab.session.sync(WS);
  yield* tab.store.get({ workspaceId: WS, collection: "contacts", id });
  if (offline) yield* Ref.set(origin.online, false);
  Fake.serverPut(server, id, "Latest");
  yield* tab.store.get({ workspaceId: WS, collection: "contacts", id, policy: "serverOnly" });
  const result = yield* tab.store.write(kind, input);
  if (result._tag !== (offline ? "Queued" : "Stale"))
    return yield* Effect.die("unexpected write outcome");
  if (offline) {
    yield* Ref.set(origin.online, true);
    yield* LocalEngineTesting.drainAll(tab.engine);
  }
  const review = yield* read(tab.store);
  if (review === null) return yield* Effect.die("Missing review");
  return { ...world, review };
});

test("immediate 412 pins the original and submits a replacement only against the reviewed revision", () =>
  run(
    Effect.gen(function* () {
      const { tab, review, server } = yield* stale(false);
      expect(review.groups[0]?.original).toContain("Original");
      expect(review.groups[0]?.mine).toContain("Mine");
      expect(review.groups[0]?.latest).toContain("Latest");
      yield* EditConflicts.submit(tab.store, review, { name: "Reviewed" });
      yield* LocalEngineTesting.drainAll(tab.engine);
      expect(server.sent.at(-1)?.requestKey).not.toBe(review.requestKey);
      expect(server.sent.at(-1)?.expectedRevision).toBe(2);
      expect(server.sent.at(-1)?.payload).toEqual({ name: "Reviewed" });
      const settled = yield* read(tab.store);
      expect(settled).toBeNull();
    }),
  ));

test("reopened offline edit survives a second outage, concurrent review and stale notifications", () =>
  run(
    Effect.gen(function* () {
      const { origin, clock, tab, server, review } = yield* stale(true);
      const peer = yield* Fake.openTab(origin, server, clock);
      yield* peer.session.activate(USER);
      const reopened = yield* read(peer.store);
      expect(reopened).toEqual(review);
      server.up = false;
      const offline = yield* Effect.isFailure(
        EditConflicts.submit(peer.store, review, review.suggested),
      );
      expect(offline).toBe(true);
      server.up = true;
      Fake.serverPut(server, id, "Third");
      const raced = yield* Effect.isFailure(
        EditConflicts.submit(tab.store, review, review.suggested),
      );
      expect(raced).toBe(true);
      const fresh = yield* read(peer.store);
      if (fresh === null) return yield* Effect.die("Missing fresh review");
      expect(fresh.groups[0]?.original).toContain("Original");
      yield* peer.store.discard(scope, review.intentId);
      const discarded = yield* read(tab.store);
      expect(discarded).toBeNull();
      const expired = yield* Effect.isFailure(EditConflicts.submit(tab.store, fresh, fresh.mine));
      expect(expired).toBe(true);
      expect(server.sent).toHaveLength(1);
    }),
  ));

test("a repeat 412 invalidates the first decision even when the row id survives", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, review } = yield* stale(false);
      server.next.push({ _tag: "Http", status: 412, code: null, lostWorkspace: false });
      yield* EditConflicts.submit(tab.store, review, { name: "Reviewed" });
      yield* LocalEngineTesting.drainAll(tab.engine);
      const second = yield* read(tab.store);
      expect(second?.intentId).toBe(review.intentId);
      expect(second?.requestKey).not.toBe(review.requestKey);
      expect(second?.groups[0]?.mine).toContain("Reviewed");
      const superseded = yield* Effect.isFailure(
        EditConflicts.submit(tab.store, review, review.mine),
      );
      expect(superseded).toBe(true);
      yield* tab.store.discard(scope, review.intentId, review.requestKey);
      const unchanged = yield* read(tab.store);
      expect(unchanged).toEqual(second);
    }),
  ));

test("deletion and sign-out prevent recovery against a stale editor", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, review } = yield* stale(false);
      Fake.serverDelete(server, id);
      const deleted = yield* Effect.isFailure(read(tab.store));
      expect(deleted).toBe(true);
      const refused = yield* Effect.isFailure(EditConflicts.submit(tab.store, review, review.mine));
      expect(refused).toBe(true);
      const retained = yield* tab.store.outbox(scope);
      expect(retained).toHaveLength(1);
      yield* tab.session.signOut("discardUnsynced");
      const signedOut = yield* read(tab.store);
      expect(signedOut).toBeNull();
      expect(server.sent).toHaveLength(1);
    }),
  ));

test("role loss prevents reading or replacing an edit even when the record is readable", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, review } = yield* stale(false);
      server.role = "accountant";
      const denied = yield* Effect.isFailure(read(tab.store));
      const failed = yield* Effect.isFailure(EditConflicts.submit(tab.store, review, review.mine));
      expect(denied).toBe(true);
      expect(failed).toBe(true);
      expect(server.sent).toHaveLength(1);
      server.role = "member";
      const restored = yield* read(tab.store);
      expect(restored).toEqual(review);
    }),
  ));

test("accepting the current record settles without replaying a lost acknowledgement", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, review } = yield* stale(false);
      yield* EditConflicts.submit(tab.store, review, review.latest);
      yield* LocalEngineTesting.drainAll(tab.engine);
      const rows = yield* tab.store.outbox(scope);
      expect(rows).toEqual([]);
      expect(server.sent).toHaveLength(1);
    }),
  ));

test("the storage transaction rejects a superseded decision and a stale follower", () =>
  run(
    Effect.gen(function* () {
      const { tab, review, server } = yield* stale(false);
      const command = {
        scope: { ...scope, userId: USER },
        kind,
        id,
        previousKey: "superseded",
        payload: { name: "Reviewed" },
        base: review.latest,
      } as const;
      const rejected = yield* Effect.isFailure(
        tab.store.resolve(scope, review.intentId, 2, command),
      );
      expect(rejected).toBe(true);
      yield* tab.store.write(kind, input);
      const rows = yield* tab.store.outbox(scope);
      const follower = rows[1];
      if (follower === undefined) return yield* Effect.die("Missing follower");
      const refused = yield* Effect.isFailure(
        tab.store.resolve(scope, follower.id, 2, {
          ...command,
          previousKey: follower.requestKey,
        }),
      );
      expect(refused).toBe(true);
      const unchanged = yield* read(tab.store);
      expect(unchanged).toEqual(review);
      expect(server.sent).toHaveLength(1);
    }),
  ));
