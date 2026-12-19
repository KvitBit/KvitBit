import { expect, test } from "bun:test";
import { type MemberCaller, UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { buildMcpSseStream } from "../../src/mcp/sse";
import {
  McpSessionsRepo,
  makeMcpSessionsRepoMemory,
} from "../../src/persistence/repos/mcpSessions";

const ws = WorkspaceId.make("01952000-0000-7000-8000-000000000001");
const userA = UserId.make("01952000-0000-7000-8000-0000000000a1");
const userB = UserId.make("01952000-0000-7000-8000-0000000000a2");

const makeCaller = (userId: UserId): MemberCaller => ({
  _tag: "Member",
  userId,
  workspaceId: ws,
  role: "owner",
  scopes: "all",
  locale: "en",
  channel: "mcp",
  client: { kind: "mcp", id: "grant-1", name: "Test Client" },
});

const decodeChunks = (chunks: ReadonlyArray<Uint8Array>): string =>
  Arr.join(
    Arr.map(chunks, (c) => new TextDecoder().decode(c)),
    "",
  );

test("buildMcpSseStream: version-gates priming, replays Last-Event-ID, isolates users, and rolls over cleanly", () =>
  Effect.gen(function* () {
    const { service, control } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_1",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000101",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://notifications",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000102",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });

    // Emit 1 event for userB (must never leak to userA) and 1 workspace event.
    control.emitEvent({
      workspaceId: ws,
      userId: userB,
      uri: "kvitbit://notifications",
      createdAt: "1970-01-01T00:00:01.000Z",
    });
    const seqWs = control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://workspace",
      createdAt: "1970-01-01T00:00:02.000Z",
    });

    const genOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen = Option.getOrThrow(genOpt);
    const changes = yield* Queue.dropping<"change">(1);
    const stream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: 0,
      subscription: { changes, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 250, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));

    const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
    yield* TestClock.adjust("50 millis");
    // Emit live notification for userA and wake stream.
    const seqNotif = control.emitEvent({
      workspaceId: ws,
      userId: userA,
      uri: "kvitbit://notifications",
      createdAt: "1970-01-01T00:00:03.000Z",
    });
    yield* Queue.offer(changes, "change");
    yield* TestClock.adjust("300 millis");
    const collected = yield* Fiber.join(fiber);
    const out = decodeChunks(collected);

    expect(out).toContain(`id: ${seqWs}`);
    expect(out).toContain("kvitbit://workspace");
    expect(out).toContain(`id: ${seqNotif}`);
    expect(out).toContain("kvitbit://notifications");
    expect(out).toContain(": keepalive\n\n");
    expect(out).toContain("retry: 2000\n\n");
    // Ensure userB's seq=1 notification was NOT sent.
    expect(out).not.toContain("id: 1\n");

    // Older protocol 2025-06-18 omits empty-data priming event when opening fresh.
    const genOldOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const genOld = Option.getOrThrow(genOldOpt);
    const changesOld = yield* Queue.dropping<"change">(1);
    const oldStream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: genOld,
      protocolVersion: "2025-06-18",
      initialCaller: makeCaller(userA),
      lastEventSeq: null,
      subscription: { changes: changesOld, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));
    const oldFiber = yield* Stream.runCollect(oldStream).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const oldCollected = yield* Fiber.join(oldFiber);
    const oldOut = decodeChunks(oldCollected);
    expect(oldOut).not.toContain("data: \n\n");
    expect(oldOut).toContain("retry: 2000\n\n");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("buildMcpSseStream: stops immediately when superseded by a newer stream generation", () =>
  Effect.gen(function* () {
    const { service, control } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_2",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000103",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });
    const gen1Opt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen1 = Option.getOrThrow(gen1Opt);
    const changes = yield* Queue.dropping<"change">(1);
    const stream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen1,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: null,
      subscription: { changes, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 5000, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));

    const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
    yield* TestClock.adjust("10 millis");
    // Open a newer stream (gen2), then emit an event and wake gen1.
    yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://workspace",
      createdAt: "1970-01-01T00:00:01.000Z",
    });
    yield* Queue.offer(changes, "change");
    const collected = yield* Fiber.join(fiber);
    const out = decodeChunks(collected);
    // Priming event was sent on open, but the post-supersede workspace event must NOT be delivered.
    expect(out).toContain("data: \n\n");
    expect(out).not.toContain("kvitbit://workspace");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("buildMcpSseStream: aged-out Last-Event-ID emits synthetic refresh even when all workspace events were purged", () =>
  Effect.gen(function* () {
    const { service, control } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_purged",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000104",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000105",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://documents",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });

    // Emit events 1 and 2, then purge everything past retention so mcp_resource_events is empty.
    const seq1 = control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://workspace",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const seq2 = control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://documents",
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    yield* service.purgeExpired("2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000Z");

    const genOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen = Option.getOrThrow(genOpt);
    const changes = yield* Queue.dropping<"change">(1);
    const stream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: seq1,
      subscription: { changes, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      // Authorize kvitbit://workspace only; kvitbit://documents must be filtered out.
      authorizeUri: (_caller, uri) => uri === "kvitbit://workspace",
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));

    const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const collected = yield* Fiber.join(fiber);
    const out = decodeChunks(collected);
    expect(out).toContain(`id: ${seq2}\n`);
    expect(out).toContain("kvitbit://workspace");
    expect(out).not.toContain("kvitbit://documents");
    expect(out).toContain("retry: 2000\n\n");

    // Reconnecting again with the caught-up cursor (seq2) after empty purge emits NO spurious refresh.
    const genCaughtUpOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const genCaughtUp = Option.getOrThrow(genCaughtUpOpt);
    const changes2 = yield* Queue.dropping<"change">(1);
    const stream2 = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: genCaughtUp,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: seq2,
      subscription: { changes: changes2, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));
    const fiber2 = yield* Stream.runCollect(stream2).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const collected2 = yield* Fiber.join(fiber2);
    const out2 = decodeChunks(collected2);
    expect(out2).toContain(`id: ${seq2}\nretry: 2000\ndata: \n\n`);
    expect(out2).not.toContain("notifications/resources/updated");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("buildMcpSseStream: Last-Event-ID: 0 after priming and full purge emits synthetic refresh and advances cursor", () =>
  Effect.gen(function* () {
    const { service, control } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_zero_cursor",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000106",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });

    // First connect on an empty workspace receives priming id: 0.
    const gen1Opt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen1 = Option.getOrThrow(gen1Opt);
    const changes1 = yield* Queue.dropping<"change">(1);
    const initialStream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen1,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: null,
      subscription: { changes: changes1, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));
    const f1 = yield* Stream.runCollect(initialStream).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const initialCollected = yield* Fiber.join(f1);
    expect(decodeChunks(initialCollected)).toContain("id: 0\nretry: 2000\ndata: \n\n");

    // While disconnected, an event commits and ages past 24 h retention.
    const seq1 = control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://workspace",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    yield* service.purgeExpired("2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000Z");

    // Resume with Last-Event-ID: 0 must emit a synthetic refresh advancing cursor to seq1.
    const gen2Opt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen2 = Option.getOrThrow(gen2Opt);
    const changes2 = yield* Queue.dropping<"change">(1);
    const resumedStream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen2,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: 0,
      subscription: { changes: changes2, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, service));
    const f2 = yield* Stream.runCollect(resumedStream).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const resumedCollected = yield* Fiber.join(f2);
    const resumedOut = decodeChunks(resumedCollected);
    expect(resumedOut).toContain(`id: ${seq1}\n`);
    expect(resumedOut).toContain("notifications/resources/updated");
    expect(resumedOut).toContain("kvitbit://workspace");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("buildMcpSseStream: applies rollover jitter within [rolloverMillis, rolloverMillis + rolloverJitterMillis]", () =>
  Effect.gen(function* () {
    const { service } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_jitter",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const genOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen = Option.getOrThrow(genOpt);
    const changes = yield* Queue.dropping<"change">(1);
    const stream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: null,
      subscription: { changes, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: {
        keepaliveMillis: 1000,
        recheckEveryTicks: 3,
        rolloverMillis: 100,
        rolloverJitterMillis: 50,
        retryMs: 2000,
      },
    }).pipe(Effect.provideService(McpSessionsRepo, service));

    const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
    // Before rolloverMillis (100ms), stream must still be open.
    yield* TestClock.adjust("99 millis");
    expect(fiber.pollUnsafe()).toBeUndefined();
    // After rolloverMillis + rolloverJitterMillis (150ms), stream must have rolled over cleanly.
    yield* TestClock.adjust("51 millis");
    const collected = yield* Fiber.join(fiber);
    expect(decodeChunks(collected)).toContain("retry: 2000\n\n");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("buildMcpSseStream: purge running between initial watermark check and drain still triggers synthetic refresh", () =>
  Effect.gen(function* () {
    const { service, control } = makeMcpSessionsRepoMemory();
    const owner = { workspaceId: ws, userId: userA, grantId: "grant-1" };
    const session = yield* service.create({
      id: "mcps_sse_test_mid_purge",
      ...owner,
      protocolVersion: "2025-11-25",
      now: "1970-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    yield* service.subscribe({
      id: "01952000-0000-7000-8000-000000000108",
      workspaceId: ws,
      sessionId: session.id,
      uri: "kvitbit://workspace",
      maxSubscriptions: 100,
      now: "1970-01-01T00:00:00.000Z",
    });

    // Event 1 is unpurged when reconnect starts, then purged right before listEventsAfter runs.
    const seq1 = control.emitEvent({
      workspaceId: ws,
      userId: null,
      uri: "kvitbit://workspace",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    let purgedOnce = false;
    const racingRepo = McpSessionsRepo.of({
      ...service,
      listEventsAfter: (input) =>
        Effect.gen(function* () {
          if (!purgedOnce) {
            purgedOnce = true;
            yield* service.purgeExpired("2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000Z");
          }
          return yield* service.listEventsAfter(input);
        }),
    });

    const genOpt = yield* service.openStream(
      session.id,
      owner,
      "1970-01-01T00:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    );
    const gen = Option.getOrThrow(genOpt);
    const changes = yield* Queue.dropping<"change">(1);
    const stream = yield* buildMcpSseStream({
      sessionId: session.id,
      owner,
      generation: gen,
      protocolVersion: "2025-11-25",
      initialCaller: makeCaller(userA),
      lastEventSeq: 0,
      subscription: { changes, connected: Effect.succeed(true) },
      recheckCaller: Effect.succeedSome(makeCaller(userA)),
      authorizeUri: () => true,
      timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 150, retryMs: 2000 },
    }).pipe(Effect.provideService(McpSessionsRepo, racingRepo));

    const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
    yield* TestClock.adjust("200 millis");
    const collected = yield* Fiber.join(fiber);
    const out = decodeChunks(collected);
    expect(purgedOnce).toBe(true);
    expect(out).toContain(`id: ${seq1}\n`);
    expect(out).toContain("notifications/resources/updated");
    expect(out).toContain("kvitbit://workspace");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));
