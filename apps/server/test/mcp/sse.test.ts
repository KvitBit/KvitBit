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
