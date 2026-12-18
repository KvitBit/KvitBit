import { expect, test } from "bun:test";
import { UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import { McpSessionsRepo, McpSessionsRepoSql } from "../../src/persistence/repos/mcpSessions";

const Database = McpSessionsRepoSql.pipe(Layer.provideMerge(PgliteTestDatabase));

const wsA = WorkspaceId.make("01951000-0000-7000-8000-000000000001");
const wsB = WorkspaceId.make("01951000-0000-7000-8000-000000000002");
const userA = UserId.make("01951000-0000-7000-8000-0000000000a1");
const userB = UserId.make("01951000-0000-7000-8000-0000000000a2");

test("McpSessionsRepoSql: session binding, generation fence, caps, user-isolated replay and purge", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* McpSessionsRepo;
    yield* sql`INSERT INTO auth."user" (id, name, email) VALUES (${userA}, 'A', 'a@mcp.test'), (${userB}, 'B', 'b@mcp.test')`;
    yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${wsA}, 'mcp-a', 'A'), (${wsB}, 'mcp-b', 'B')`;

    const ownerA = { workspaceId: wsA, userId: userA, grantId: "grant-a" };
    const created = yield* repo.create({
      id: "mcps_test_session_a",
      ...ownerA,
      protocolVersion: "2025-11-25",
      now: "2026-12-18T10:00:00.000Z",
      expiresAt: "2026-12-19T10:00:00.000Z",
    });
    expect(created.streamGeneration).toBe(0);

    // Ownership binding: wrong grant, user, or workspace returns None.
    const ownActive = yield* repo.findActive(created.id, ownerA, "2026-12-18T10:05:00.000Z");
    expect(Option.isSome(ownActive)).toBe(true);
    const wrongGrant = yield* repo.findActive(
      created.id,
      { workspaceId: wsA, userId: userA, grantId: "grant-other" },
      "2026-12-18T10:05:00.000Z",
    );
    expect(Option.isNone(wrongGrant)).toBe(true);
    const wrongUser = yield* repo.findActive(
      created.id,
      { workspaceId: wsA, userId: userB, grantId: "grant-a" },
      "2026-12-18T10:05:00.000Z",
    );
    expect(Option.isNone(wrongUser)).toBe(true);
    const wrongWs = yield* repo.findActive(
      created.id,
      { workspaceId: wsB, userId: userA, grantId: "grant-a" },
      "2026-12-18T10:05:00.000Z",
    );
    expect(Option.isNone(wrongWs)).toBe(true);
    const expired = yield* repo.findActive(created.id, ownerA, "2026-12-19T10:00:01.000Z");
    expect(Option.isNone(expired)).toBe(true);

    // Stream generation superseding.
    const gen1 = yield* repo.openStream(
      created.id,
      ownerA,
      "2026-12-18T10:05:00.000Z",
      "2026-12-19T10:05:00.000Z",
    );
    expect(Option.getOrUndefined(gen1)).toBe(1);
    const cur1 = yield* repo.isStreamCurrent(created.id, ownerA, 1, "2026-12-18T10:06:00.000Z");
    expect(cur1).toBe(true);
    const gen2 = yield* repo.openStream(
      created.id,
      ownerA,
      "2026-12-18T10:07:00.000Z",
      "2026-12-19T10:07:00.000Z",
    );
    expect(Option.getOrUndefined(gen2)).toBe(2);
    const cur1After = yield* repo.isStreamCurrent(
      created.id,
      ownerA,
      1,
      "2026-12-18T10:08:00.000Z",
    );
    expect(cur1After).toBe(false);
    const cur2After = yield* repo.isStreamCurrent(
      created.id,
      ownerA,
      2,
      "2026-12-18T10:08:00.000Z",
    );
    expect(cur2After).toBe(true);

    // Subscribe idempotency and cap enforcement.
    const s1 = yield* repo.subscribe({
      id: "01951000-0000-7000-8000-000000000101",
      workspaceId: wsA,
      sessionId: created.id,
      uri: "kvitbit://notifications",
      maxSubscriptions: 2,
      now: "2026-12-18T10:08:00.000Z",
    });
    expect(s1).toBe("subscribed");
    const s2 = yield* repo.subscribe({
      id: "01951000-0000-7000-8000-000000000102",
      workspaceId: wsA,
      sessionId: created.id,
      uri: "kvitbit://notifications",
      maxSubscriptions: 2,
      now: "2026-12-18T10:08:01.000Z",
    });
    expect(s2).toBe("subscribed");
    const s3 = yield* repo.subscribe({
      id: "01951000-0000-7000-8000-000000000103",
      workspaceId: wsA,
      sessionId: created.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 2,
      now: "2026-12-18T10:08:02.000Z",
    });
    expect(s3).toBe("subscribed");
    const s4 = yield* repo.subscribe({
      id: "01951000-0000-7000-8000-000000000104",
      workspaceId: wsA,
      sessionId: created.id,
      uri: "kvitbit://templates",
      maxSubscriptions: 2,
      now: "2026-12-18T10:08:03.000Z",
    });
    expect(s4).toBe("cap_exceeded");

    // User-isolated event replay via triggers.
    yield* sql`UPDATE workspaces SET name = 'A2' WHERE id = ${wsA}`;
    const alertId = "01951000-0000-7000-8000-000000000201";
    yield* sql`INSERT INTO alert_events (id, workspace_id, topic, severity, params_json, dedupe_key)
      VALUES (${alertId}, ${wsA}, 'document.paid', 'info', '{"version":1}'::jsonb, 'dp-mcp-1')`;
    yield* sql`INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity, params_json)
      VALUES (gen_random_uuid(), ${wsA}, ${alertId}, ${userA}, 'document.paid', 'info', '{"version":1}'::jsonb)`;
    yield* sql`INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity, params_json)
      VALUES (gen_random_uuid(), ${wsA}, ${alertId}, ${userB}, 'document.paid', 'info', '{"version":1}'::jsonb)`;

    const replayedA = yield* repo.listEventsAfter({
      workspaceId: wsA,
      userId: userA,
      uris: ["kvitbit://workspace", "kvitbit://notifications"],
      afterSeq: 0,
      limit: 20,
    });
    expect(Arr.map(replayedA, (e) => [e.uri, e.userId])).toEqual([
      ["kvitbit://workspace", null],
      ["kvitbit://notifications", userA],
    ]);

    // Closing session clears subscriptions and rejects subsequent lookups/streams.
    const closed1 = yield* repo.close(created.id, ownerA, "2026-12-18T11:00:00.000Z");
    expect(closed1).toBe(true);
    const closed2 = yield* repo.close(created.id, ownerA, "2026-12-18T11:00:01.000Z");
    expect(closed2).toBe(false);
    const subsAfterClose = yield* repo.listSubscriptions(wsA, created.id);
    expect(subsAfterClose).toEqual([]);
    const curAfterClose = yield* repo.isStreamCurrent(
      created.id,
      ownerA,
      2,
      "2026-12-18T11:00:02.000Z",
    );
    expect(curAfterClose).toBe(false);

    // Purge expired removes closed session and old events, advancing the monotonic purge watermark.
    const latestBeforePurge = yield* repo.latestEventSeq(wsA);
    expect(latestBeforePurge).toBeGreaterThanOrEqual(3);
    const purgedBefore = yield* repo.purgedEventSeq(wsA);
    expect(purgedBefore).toBe(0);
    const purged = yield* repo.purgeExpired("2026-12-20T00:00:00.000Z", "2099-01-01T00:00:00.000Z");
    expect(purged.sessions).toBe(1);
    expect(purged.events).toBeGreaterThanOrEqual(3);
    const purgedAfter = yield* repo.purgedEventSeq(wsA);
    expect(purgedAfter).toBe(latestBeforePurge);
    const latestAfterPurge = yield* repo.latestEventSeq(wsA);
    expect(latestAfterPurge).toBe(latestBeforePurge);
  }).pipe(Effect.provide(Database), Effect.runPromise));

test("McpSessionsRepoSql: multi-Workspace partial and full purge updates sync_watermarks independently", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* McpSessionsRepo;
    const wsC = WorkspaceId.make("01951000-0000-7000-8000-000000000003");
    yield* sql`INSERT INTO workspaces (id, slug, name)
      VALUES (${wsA}, 'mcp-multi-a', 'A'), (${wsB}, 'mcp-multi-b', 'B'), (${wsC}, 'mcp-multi-c', 'C')`;
    // Seed an existing sync_watermarks row only for wsA; wsB has none yet.
    yield* sql`INSERT INTO sync_watermarks (workspace_id, seq) VALUES (${wsA}, 0)`;

    // wsA: one old event (expired) and one fresh event (kept).
    yield* sql`INSERT INTO mcp_resource_events (workspace_id, uri, created_at)
      VALUES (${wsA}, 'kvitbit://workspace', '2026-12-10T00:00:00.000Z'::timestamptz),
             (${wsA}, 'kvitbit://workspace', '2026-12-18T12:00:00.000Z'::timestamptz)`;
    // wsB: one old event (expired) and no sync_watermarks row yet.
    yield* sql`INSERT INTO mcp_resource_events (workspace_id, uri, created_at)
      VALUES (${wsB}, 'kvitbit://workspace', '2026-12-10T00:00:00.000Z'::timestamptz)`;
    // wsC: only a fresh event (untouched).
    yield* sql`INSERT INTO mcp_resource_events (workspace_id, uri, created_at)
      VALUES (${wsC}, 'kvitbit://workspace', '2026-12-18T12:00:00.000Z'::timestamptz)`;

    const purged = yield* repo.purgeExpired("2026-12-18T00:00:00.000Z", "2026-12-15T00:00:00.000Z");
    expect(purged.events).toBe(2);

    // wsA: purged watermark advances to seq 1, fresh seq 2 remains retained.
    const purgedA = yield* repo.purgedEventSeq(wsA);
    const latestA = yield* repo.latestEventSeq(wsA);
    expect(purgedA).toBe(1);
    expect(latestA).toBe(2);
    const keptA = yield* repo.listEventsAfter({
      workspaceId: wsA,
      userId: userA,
      uris: ["kvitbit://workspace"],
      afterSeq: 0,
      limit: 10,
    });
    expect(Arr.map(keptA, (e) => e.seq)).toEqual([2]);

    // wsB: new sync_watermarks row inserted with mcp_purged_seq = 3; latestEventSeq stays 3.
    const purgedB = yield* repo.purgedEventSeq(wsB);
    const latestB = yield* repo.latestEventSeq(wsB);
    expect(purgedB).toBe(3);
    expect(latestB).toBe(3);

    // wsC: untouched (purgedEventSeq = 0, seq 4 still present).
    const purgedC = yield* repo.purgedEventSeq(wsC);
    const latestC = yield* repo.latestEventSeq(wsC);
    expect(purgedC).toBe(0);
    expect(latestC).toBe(4);
  }).pipe(Effect.provide(Database), Effect.runPromise));
