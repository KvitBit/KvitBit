import { describe, expect, test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";

import {
  CachePlanner,
  emptyCache,
  hasReviewConflict,
  INTENT_SPECS,
  type Intent,
  type NewIntent,
  OutboxReducer,
  REPLAY_WINDOW_MS,
  touchedAggregates,
} from "../../src/local";
import { USER, WS } from "./support";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const T0 = 1_700_000_000_000;

const draft = (id: string, kind: Intent["kind"], aggregate: string | null) => ({
  id,
  kind,
  scope,
  aggregate,
  target: kind === "contacts.create" ? null : ({ _tag: "Server", id: "c-1" } as const),
  requestKey: `key-${id}`,
  expectedRevision: kind === "contacts.create" ? null : 1,
  payload: {},
});

const enqueue = (outbox: ReadonlyArray<Intent>, d: NewIntent) =>
  OutboxReducer.enqueue(outbox, d, T0).outbox;

describe("OutboxReducer", () => {
  test("only an aggregate's head drains; the follower waits behind it", () => {
    const outbox = enqueue(
      enqueue([], draft("a", "contacts.update", "contact:c-1")),
      draft("b", "contacts.update", "contact:c-1"),
    );
    const next = OutboxReducer.next(outbox, T0);
    expect(Option.map(next, (intent) => intent.id)).toEqual(Option.some("a"));
    const inFlight = OutboxReducer.begin(outbox, "a", T0);
    expect(OutboxReducer.next(inFlight, T0)).toEqual(Option.none());
  });

  test("a create sent 22h ago and not in flight becomes Unconfirmed, never resent", () => {
    const sent = OutboxReducer.begin(enqueue([], draft("a", "contacts.create", null)), "a", T0);
    const recovered = OutboxReducer.recover(sent);
    const late = OutboxReducer.expire(recovered, T0 + REPLAY_WINDOW_MS);
    expect(late[0]?.state._tag).toBe("Unconfirmed");
    expect(OutboxReducer.next(late, T0 + REPLAY_WINDOW_MS)).toEqual(Option.none());
    const early = OutboxReducer.expire(recovered, T0 + REPLAY_WINDOW_MS - 1);
    expect(early[0]?.state._tag).toBe("Queued");
  });

  test("a create refused or signed out on its only send never expires to Unconfirmed", () => {
    const sent = OutboxReducer.begin(enqueue([], draft("a", "contacts.create", null)), "a", T0);
    const signedOut = OutboxReducer.settle(
      sent,
      "a",
      { _tag: "Http", status: 401, code: null, lostWorkspace: false },
      T0,
    ).outbox;
    const later = OutboxReducer.expire(
      OutboxReducer.resumeAfterSignIn(signedOut),
      T0 + REPLAY_WINDOW_MS,
    );
    expect(later[0]?.state._tag).toBe("Queued");
    const lost = OutboxReducer.settle(sent, "a", { _tag: "Network" }, T0).outbox;
    const resent = OutboxReducer.begin(lost, "a", T0 + 1);
    const refused = OutboxReducer.settle(
      resent,
      "a",
      { _tag: "Http", status: 401, code: null, lostWorkspace: false },
      T0 + 1,
    ).outbox;
    // the first send may have created it: the window still runs from that send
    expect(OutboxReducer.expire(refused, T0 + REPLAY_WINDOW_MS)[0]?.state._tag).toBe("Unconfirmed");
  });

  test("a 412 marks the head Stale and asks for the current record", () => {
    const outbox = OutboxReducer.begin(
      enqueue([], draft("a", "contacts.update", "contact:c-1")),
      "a",
      T0,
    );
    const settled = OutboxReducer.settle(
      outbox,
      "a",
      { _tag: "Http", status: 412, code: null, lostWorkspace: false },
      T0,
    );
    expect(settled.outbox[0]?.state._tag).toBe("Stale");
    expect(Arr.map(settled.effects, (effect) => effect._tag)).toContain("FetchCurrent");
  });

  test("a 404 for the Workspace blocks the whole scope and wipes its cache", () => {
    const outbox = OutboxReducer.begin(
      enqueue(
        enqueue([], draft("a", "contacts.update", "contact:c-1")),
        draft("b", "contacts.create", null),
      ),
      "a",
      T0,
    );
    const settled = OutboxReducer.settle(
      outbox,
      "a",
      { _tag: "Http", status: 404, code: "not_found", lostWorkspace: true },
      T0,
    );
    expect(Arr.map(settled.outbox, (intent) => intent.state._tag)).toEqual(["Blocked", "Blocked"]);
    expect(Arr.map(settled.effects, (effect) => effect._tag)).toContain("WipeCache");
  });

  test("an edit of a discarded create stays Stale: resolving it cannot requeue it", () => {
    const create = OutboxReducer.enqueue([], draft("a", "contacts.create", null), T0).outbox;
    const pending = { _tag: "Pending", intentId: "a" } as const;
    const edit = {
      ...draft("b", "contacts.update", null),
      target: pending,
      expectedRevision: null,
    };
    const both = OutboxReducer.enqueue(
      create,
      { ...edit, aggregate: create[0]?.aggregate ?? null },
      T0,
    );
    const discarded = OutboxReducer.discard(both.outbox, "a");
    expect(discarded._tag).toBe("Discarded");
    const rows = discarded._tag === "Discarded" ? discarded.outbox : [];
    expect(rows[0]?.state._tag).toBe("Stale");
    const resolution = { revision: null, requestKey: "key-new" };
    expect(OutboxReducer.resolve(rows, "b", resolution)).toEqual(Option.none());
  });

  test("an in-flight intent cannot be discarded", () => {
    const outbox = OutboxReducer.begin(enqueue([], draft("a", "contacts.create", null)), "a", T0);
    expect(OutboxReducer.discard(outbox, "a")._tag).toBe("InFlight");
  });

  test("unrevisioned idempotent PATCH intents drain FIFO per aggregate and keep follower expectedRevision null", () => {
    const agg = "bankMailFeed:acc-1";
    const first = {
      ...draft("a", "bankMovements.updateFeed", agg),
      expectedRevision: null,
      target: { _tag: "Server" as const, id: "acc-1" },
    };
    const second = {
      ...draft("b", "bankMovements.updateFeed", agg),
      expectedRevision: null,
      target: { _tag: "Server" as const, id: "acc-1" },
    };
    const queued = enqueue(enqueue([], first), second);
    expect(Option.map(OutboxReducer.next(queued, T0), (i) => i.id)).toEqual(Option.some("a"));
    const inFlight = OutboxReducer.begin(queued, "a", T0);
    // While head is in flight, follower on the same aggregate is not sendable.
    expect(OutboxReducer.next(inFlight, T0)).toEqual(Option.none());
    const settled = OutboxReducer.settle(
      inFlight,
      "a",
      { _tag: "Ok", id: "acc-1", revision: 2, body: { enabled: false } },
      T0,
    );
    expect(settled.outbox.length).toBe(1);
    expect(settled.outbox[0]?.id).toBe("b");
    expect(settled.outbox[0]?.expectedRevision).toBeNull();
    expect(Option.map(OutboxReducer.next(settled.outbox, T0), (i) => i.id)).toEqual(
      Option.some("b"),
    );
  });
});

describe("CachePlanner.guardPlan", () => {
  const record = {
    collection: "contacts",
    id: "c-1",
    revision: 3,
    body: {},
    stale: false,
    storedAt: T0,
  } as const;
  const plan = CachePlanner.readAt(
    { ...CachePlanner.planRemove("contacts", "x"), putRecords: [record] },
    "5",
  );

  test("a read that raced a feed page lands stale and drops its lists", () => {
    const moved = Option.some({ cursor: "6", tag: "t", syncedAt: T0 });
    const guarded = CachePlanner.guardPlan(moved, plan);
    expect(guarded.putRecords[0]?.stale).toBe(true);
    expect(guarded.putLists).toEqual([]);
  });

  test("a read at the current checkpoint lands fresh", () => {
    const same = Option.some({ cursor: "5", tag: "t", syncedAt: T0 });
    expect(CachePlanner.guardPlan(same, plan).putRecords[0]?.stale).toBe(false);
    const applied = CachePlanner.applyCachePlan({ ...emptyCache, checkpoint: same }, plan);
    expect(applied.records.get("contacts/c-1")?.stale).toBe(false);
  });

  test("a cached revision is never lowered", () => {
    const newer = CachePlanner.applyCachePlan(emptyCache, {
      ...CachePlanner.planRemove("contacts", "x"),
      putRecords: [{ ...record, revision: 5 }],
    });
    const after = CachePlanner.applyCachePlan(newer, {
      ...CachePlanner.planRemove("contacts", "x"),
      putRecords: [record],
    });
    expect(after.records.get("contacts/c-1")?.revision).toBe(5);
  });
});

describe("checkpoint compare-and-set", () => {
  const page = {
    _tag: "Page",
    changes: [{ seq: 3, collection: "contacts", id: "c-1", op: "delete", revision: 2 }],
    nextCursor: "3",
    hasMore: false,
    tag: "f3",
  } as const;

  test("a partial page never sends the full watermark as a validator on resume", () => {
    const plan = CachePlanner.planChanges({ ...page, hasMore: true }, "2", T0);
    expect(Option.map(plan.checkpoint, (c) => c.tag)).toEqual(Option.some(null));
  });

  test("document lists expire at Prague midnight via explicit validForDate", () => {
    const beforeMidnight = Date.parse("2026-07-01T21:59:59Z");
    const afterMidnight = Date.parse("2026-07-01T22:00:00Z");
    const planned = CachePlanner.planList(
      "documents",
      "[]",
      { _tag: "Fresh", ids: [], revisions: [], tag: '"opaque-tag"', body: [] },
      beforeMidnight,
    );
    const list = planned.putLists[0];
    expect(list?.validForDate).toBe(IsoDate.make("2026-07-01"));
    expect(list !== undefined && CachePlanner.isListFresh(list, beforeMidnight)).toBe(true);
    expect(list !== undefined && CachePlanner.isListFresh(list, afterMidnight)).toBe(false);
    const legacy = {
      collection: "documents",
      key: "[]",
      tag: '"16.20260701"',
      stale: false,
      ids: [],
      body: [],
      storedAt: beforeMidnight,
    } as const;
    expect(CachePlanner.isListFresh(legacy, beforeMidnight)).toBe(false);
    const contacts = CachePlanner.planList(
      "contacts",
      "[]",
      { _tag: "Fresh", ids: [], revisions: [], tag: "tag", body: [] },
      beforeMidnight,
    );
    expect(contacts.putLists[0]?.validForDate).toBeNull();
  });

  test("spec conflictStrategy classifies review, stale, and idempotent intents structurally", () => {
    expect(hasReviewConflict("contacts.update")).toBe(true);
    expect(hasReviewConflict("documents.editDraft")).toBe(true);
    expect(hasReviewConflict("templates.removeSchedule")).toBe(false);
    expect(INTENT_SPECS["templates.removeSchedule"].conflictStrategy).toBe("stale");
    expect(INTENT_SPECS["notifications.markRead"].conflictStrategy).toBe("idempotent");
    expect(INTENT_SPECS["contacts.create"].isCreate).toBe(true);
    expect(INTENT_SPECS["contacts.update"].isCreate).toBe(false);
  });

  test("a feed page read after cursor 2 advances a stored cursor 2", () => {
    const state = {
      ...emptyCache,
      checkpoint: Option.some({ cursor: "2", tag: "f2", syncedAt: T0 }),
    };
    const applied = CachePlanner.applyCachePlan(state, CachePlanner.planChanges(page, "2", T0));
    expect(Option.map(applied.checkpoint, (c) => c.cursor)).toEqual(Option.some("3"));
  });

  test("a page fetched before a wipe applies its rows but stores no checkpoint", () => {
    const applied = CachePlanner.applyCachePlan(
      emptyCache,
      CachePlanner.planChanges(page, "2", T0),
    );
    expect(applied.checkpoint).toEqual(Option.none());
  });

  test("a head cursor commits only onto an empty checkpoint", () => {
    const head = CachePlanner.planCheckpoint("9", null, T0);
    const fresh = CachePlanner.applyCachePlan(emptyCache, head);
    expect(Option.isSome(fresh.checkpoint)).toBe(true);
    const taken = {
      ...emptyCache,
      checkpoint: Option.some({ cursor: "4", tag: null, syncedAt: T0 }),
    };
    const kept = CachePlanner.applyCachePlan(taken, head);
    expect(Option.map(kept.checkpoint, (c) => c.cursor)).toEqual(Option.some("4"));
  });
});

describe("touchedAggregates (fail closed)", () => {
  test("any write touches its Workspace plus every id in the request", () => {
    const touched = touchedAggregates({
      group: "somethingNew",
      endpoint: "doIt",
      method: "POST",
      request: { params: { workspaceId: WS }, payload: { lines: [{ documentId: "d-1" }] } },
    });
    expect(touched.workspaceId).toBe(WS);
    expect(touched.aggregates).toEqual(["workspace", "document:d-1"]);
  });

  test("reads and previews touch nothing; account writes touch the account", () => {
    const base = { group: "documents", request: {} };
    expect(touchedAggregates({ ...base, endpoint: "get", method: "GET" }).aggregates).toEqual([]);
    expect(touchedAggregates({ ...base, endpoint: "preview", method: "POST" }).aggregates).toEqual(
      [],
    );
    expect(
      touchedAggregates({ group: "me", endpoint: "update", method: "PATCH", request: {} }),
    ).toEqual({ workspaceId: null, aggregates: ["account"] });
  });

  test("theme lookup and import inspection read without committing an import", () => {
    const call = { method: "POST", request: {} };
    expect(touchedAggregates({ ...call, group: "themes", endpoint: "resolve" }).aggregates).toEqual(
      [],
    );
    expect(
      touchedAggregates({ ...call, group: "imports", endpoint: "inspect" }).aggregates,
    ).toEqual([]);
    expect(
      touchedAggregates({ ...call, group: "imports", endpoint: "execute" }).aggregates,
    ).toEqual(["workspace"]);
  });
  test("the tax export POSTs read only; other report POSTs stay guarded", () => {
    const request = { params: { workspaceId: WS, form: "DPHDP3" }, payload: { year: 2026 } };
    for (const endpoint of ["taxExportPreview", "taxExport"]) {
      expect(
        touchedAggregates({ group: "reports", endpoint, method: "POST", request }).aggregates,
      ).toEqual([]);
    }
    expect(
      touchedAggregates({ group: "reports", endpoint: "startExport", method: "POST", request })
        .aggregates,
    ).toEqual(["workspace"]);
    expect(
      touchedAggregates({ group: "documents", endpoint: "taxExport", method: "POST", request })
        .aggregates,
    ).toEqual(["workspace"]);
  });

  test("decoded domain values in the payload do not hide its ids", () => {
    const touched = touchedAggregates({
      group: "documents",
      endpoint: "issueFromInput",
      method: "POST",
      request: {
        params: { workspaceId: WS },
        payload: {
          input: { contact: "c-7", lines: [{ amount: BigDecimal.fromNumberUnsafe(1.5) }] },
        },
      },
    });
    expect(touched.aggregates).toEqual(["workspace", "contact:c-7"]);
  });

  test("ids inside nested arrays are still found", () => {
    const touched = touchedAggregates({
      group: "documents",
      endpoint: "bulk",
      method: "POST",
      request: { params: { workspaceId: WS }, payload: { rows: [[{ contactId: "c-9" }]] } },
    });
    expect(touched.aggregates).toEqual(["workspace", "contact:c-9"]);
  });

  test("a multipart body still guards the ids in its params", () => {
    const touched = touchedAggregates({
      group: "expenses",
      endpoint: "attach",
      method: "POST",
      request: { params: { workspaceId: WS, contactId: "c-1" }, payload: new Uint8Array([1]) },
    });
    expect(touched.aggregates).toEqual(["workspace", "contact:c-1"]);
  });

  test("bankMovements.allocate guards every target Document and Expense in payload.allocations", () => {
    const touched = touchedAggregates({
      group: "bankMovements",
      endpoint: "allocate",
      method: "POST",
      request: {
        params: { workspaceId: WS, movementId: "m-1" },
        payload: {
          allocations: [
            {
              target: { document: "d-1" },
              amount: { amount: BigDecimal.fromNumberUnsafe(100), currency: "CZK" },
            },
            {
              target: { expense: "e-2" },
              amount: { amount: BigDecimal.fromNumberUnsafe(50), currency: "CZK" },
            },
          ],
        },
      },
    });
    expect(touched).toEqual({
      workspaceId: WS,
      aggregates: ["workspace", "document:d-1", "expense:e-2"],
    });
  });

  test("bankMovements feed reads touch nothing; feed and movement writes guard workspace", () => {
    const req = { params: { workspaceId: WS } };
    for (const endpoint of ["listFeeds", "getFeed", "listInboundLogs"]) {
      expect(
        touchedAggregates({ group: "bankMovements", endpoint, method: "GET", request: req })
          .aggregates,
      ).toEqual([]);
    }
    for (const [endpoint, method] of [
      ["updateFeed", "PATCH"],
      ["rotateFeed", "POST"],
      ["ignore", "POST"],
      ["ignoreRemainder", "POST"],
      ["reopen", "POST"],
    ] as const) {
      expect(
        touchedAggregates({ group: "bankMovements", endpoint, method, request: req }).aggregates,
      ).toEqual(["workspace"]);
    }
  });
});
