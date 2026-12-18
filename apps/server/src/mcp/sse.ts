/**
 * MCP Streamable HTTP `GET /mcp` SSE stream engine (ADR-0016).
 *
 * - Subscribes to `SyncBroadcaster` before reading `mcp_resource_events` so no change is missed.
 * - Version-gates `2025-11-25` empty-data priming events so older clients never `JSON.parse("")`.
 * - Enforces single-stream delivery via `mcp_sessions.stream_generation`, 20 s keepalives,
 *   60 s live auth/membership/scope/session recheck, and clean ~240 s Cloud Run rollover.
 * - Filters every replayed and live event through live `authorizeUri(caller, uri)`.
 */
import type { MemberCaller } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  type McpResourceEventRecord,
  type McpSessionOwner,
  McpSessionsRepo,
} from "../persistence/repos/mcpSessions";
import type { Subscription } from "../runtime/syncBroadcaster";
import { MCP_SSE_RETRY_MS, sessionTimestamps, supportsSsePriming } from "./sessions";

export interface McpSseTiming {
  readonly keepaliveMillis: number;
  readonly recheckEveryTicks: number;
  readonly rolloverMillis: number;
  readonly rolloverJitterMillis?: number | undefined;
  readonly retryMs: number;
}

export const DEFAULT_MCP_SSE_TIMING: McpSseTiming = {
  keepaliveMillis: 20_000,
  recheckEveryTicks: 3,
  rolloverMillis: 240_000,
  rolloverJitterMillis: 10_000,
  retryMs: MCP_SSE_RETRY_MS,
};

export interface BuildMcpSseInput {
  readonly sessionId: string;
  readonly owner: McpSessionOwner;
  readonly generation: number;
  readonly protocolVersion: string;
  readonly initialCaller: MemberCaller;
  readonly lastEventSeq: number | null;
  readonly subscription: Subscription;
  readonly recheckCaller: Effect.Effect<Option.Option<MemberCaller>>;
  readonly authorizeUri: (caller: MemberCaller, uri: string) => boolean;
  readonly timing?: McpSseTiming | undefined;
}

/**
 * Builds the `GET /mcp` byte stream. The caller MUST have subscribed to `SyncBroadcaster`
 * before invoking this so no notifications are missed between replay and live wakeups.
 */
export const buildMcpSseStream = Effect.fn("mcp.sse.buildStream")(function* (
  input: BuildMcpSseInput,
) {
  const repo = yield* McpSessionsRepo;
  const timing = input.timing ?? DEFAULT_MCP_SSE_TIMING;
  const replay = yield* initialReplay({
    repo,
    sessionId: input.sessionId,
    owner: input.owner,
    caller: input.initialCaller,
    protocolVersion: input.protocolVersion,
    lastEventSeq: input.lastEventSeq,
    retryMs: timing.retryMs,
    authorizeUri: input.authorizeUri,
  });
  const stateRef = yield* Ref.make<StreamState>({
    caller: input.initialCaller,
    cursor: replay.cursor,
    closed: false,
  });
  const jitterMax = timing.rolloverJitterMillis ?? 0;
  const rolloverDelayMillis =
    timing.rolloverMillis + (jitterMax > 0 ? yield* Random.nextIntBetween(0, jitterMax) : 0);
  const ctx: ControlContext = { repo, input, timing, stateRef };
  const live = buildControlStream(input.subscription, timing, rolloverDelayMillis).pipe(
    Stream.mapEffect((ev) => handleControlEvent(ctx, ev)),
    Stream.takeUntil((step) => step.stop),
    Stream.flatMap((step) => Stream.fromIterable(step.chunks)),
  );
  return Stream.fromIterable(replay.chunks).pipe(Stream.concat(live));
});

const encoder = new TextEncoder();
const encodeChunk = (text: string): Uint8Array => encoder.encode(text);
const encodeResourceUpdatedJson = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      method: Schema.Literal("notifications/resources/updated"),
      params: Schema.Struct({ uri: Schema.String }),
    }),
  ),
);

const formatResourceUpdatedSse = (seq: number, uri: string): Effect.Effect<Uint8Array> =>
  encodeResourceUpdatedJson({
    jsonrpc: "2.0",
    method: "notifications/resources/updated",
    params: { uri },
  }).pipe(
    Effect.orDie,
    Effect.map((payload) => encodeChunk(`event: message\nid: ${seq}\ndata: ${payload}\n\n`)),
  );

const formatPrimingSse = (seq: number, retryMs: number): Uint8Array =>
  encodeChunk(`id: ${seq}\nretry: ${retryMs}\ndata: \n\n`);

const formatKeepaliveSse = (): Uint8Array => encodeChunk(": keepalive\n\n");

const formatRetrySse = (retryMs: number): Uint8Array => encodeChunk(`retry: ${retryMs}\n\n`);

type ControlEvent =
  | { readonly _tag: "Wake" }
  | { readonly _tag: "Tick"; readonly index: number }
  | { readonly _tag: "Rollover" };

interface StreamState {
  readonly caller: MemberCaller;
  readonly cursor: number;
  readonly closed: boolean;
}

interface ControlStep {
  readonly chunks: ReadonlyArray<Uint8Array>;
  readonly stop: boolean;
}

interface ControlContext {
  readonly repo: McpSessionsRepo["Service"];
  readonly input: BuildMcpSseInput;
  readonly timing: McpSseTiming;
  readonly stateRef: Ref.Ref<StreamState>;
}

const EMPTY_URIS: ReadonlyArray<string> = [];
const EMPTY_CHUNKS: ReadonlyArray<Uint8Array> = [];
const EMPTY_EVENTS: ReadonlyArray<McpResourceEventRecord> = [];
const EVENT_BATCH_LIMIT = 200;
const MAX_DRAIN_BATCHES = 25;

const buildControlStream = (
  subscription: Subscription,
  timing: McpSseTiming,
  rolloverDelayMillis: number,
): Stream.Stream<ControlEvent> => {
  const wakes: Stream.Stream<ControlEvent> = Stream.fromQueue(subscription.changes).pipe(
    Stream.map(() => ({ _tag: "Wake" }) as const),
  );
  const ticks: Stream.Stream<ControlEvent> = Stream.tick(`${timing.keepaliveMillis} millis`).pipe(
    Stream.zipWithIndex,
    Stream.map(([, index]) => ({ _tag: "Tick", index }) as const),
  );
  const rollover: Stream.Stream<ControlEvent> = Stream.fromEffect(
    Effect.sleep(`${rolloverDelayMillis} millis`).pipe(Effect.as({ _tag: "Rollover" } as const)),
  );
  return wakes.pipe(Stream.merge(ticks), Stream.merge(rollover));
};

const closeStream = (
  stateRef: Ref.Ref<StreamState>,
  current: StreamState,
  chunks: ReadonlyArray<Uint8Array>,
): Effect.Effect<ControlStep> =>
  Ref.set(stateRef, { ...current, closed: true }).pipe(Effect.as({ chunks, stop: true }));

const verifyStreamCurrent = Effect.fnUntraced(function* (ctx: ControlContext) {
  const { now } = yield* sessionTimestamps;
  return yield* ctx.repo
    .isStreamCurrent(ctx.input.sessionId, ctx.input.owner, ctx.input.generation, now)
    .pipe(Effect.orElseSucceed(() => false));
});

const handleTick = Effect.fnUntraced(function* (
  ctx: ControlContext,
  current: StreamState,
  index: number,
): Effect.fn.Return<ControlStep> {
  if (!(yield* ctx.input.subscription.connected)) {
    return yield* closeStream(ctx.stateRef, current, [formatRetrySse(ctx.timing.retryMs)]);
  }
  const needsRecheck = index > 0 && index % ctx.timing.recheckEveryTicks === 0;
  if (!needsRecheck) return { chunks: [formatKeepaliveSse()], stop: false };
  const refreshed = yield* ctx.input.recheckCaller;
  if (Option.isNone(refreshed)) return yield* closeStream(ctx.stateRef, current, EMPTY_CHUNKS);
  yield* Ref.set(ctx.stateRef, { ...current, caller: refreshed.value });
  return { chunks: [formatKeepaliveSse()], stop: false };
});

const handleWake = Effect.fnUntraced(function* (
  ctx: ControlContext,
  current: StreamState,
): Effect.fn.Return<ControlStep> {
  const batch = yield* drainBatches({
    repo: ctx.repo,
    sessionId: ctx.input.sessionId,
    owner: ctx.input.owner,
    caller: current.caller,
    afterSeq: current.cursor,
    authorizeUri: ctx.input.authorizeUri,
  });
  if (batch.nextSeq > current.cursor) {
    yield* Ref.set(ctx.stateRef, { ...current, cursor: batch.nextSeq });
  }
  return { chunks: batch.chunks, stop: false };
});

const handleControlEvent = Effect.fnUntraced(function* (
  ctx: ControlContext,
  ev: ControlEvent,
): Effect.fn.Return<ControlStep> {
  const current = yield* Ref.get(ctx.stateRef);
  if (current.closed) return { chunks: EMPTY_CHUNKS, stop: true };
  if (ev._tag === "Rollover") {
    return yield* closeStream(ctx.stateRef, current, [formatRetrySse(ctx.timing.retryMs)]);
  }
  if (!(yield* verifyStreamCurrent(ctx))) {
    return yield* closeStream(ctx.stateRef, current, EMPTY_CHUNKS);
  }
  if (ev._tag === "Tick") return yield* handleTick(ctx, current, ev.index);
  return yield* handleWake(ctx, current);
});

const authorizeAndFormat = Effect.fnUntraced(function* (
  events: ReadonlyArray<McpResourceEventRecord>,
  caller: MemberCaller,
  authorizeUri: (caller: MemberCaller, uri: string) => boolean,
) {
  const chunks: Array<Uint8Array> = [];
  let maxSeq: number | null = null;
  for (const ev of events) {
    maxSeq = ev.seq;
    if (authorizeUri(caller, ev.uri)) {
      const chunk = yield* formatResourceUpdatedSse(ev.seq, ev.uri);
      chunks.push(chunk);
    }
  }
  return { chunks, maxSeq };
});

const readBatch = Effect.fn("mcp.sse.readBatch")(function* (input: {
  readonly repo: McpSessionsRepo["Service"];
  readonly uris: ReadonlyArray<string>;
  readonly owner: McpSessionOwner;
  readonly caller: MemberCaller;
  readonly afterSeq: number;
  readonly authorizeUri: (caller: MemberCaller, uri: string) => boolean;
}) {
  const events = yield* input.repo
    .listEventsAfter({
      workspaceId: input.owner.workspaceId,
      userId: input.owner.userId,
      uris: input.uris,
      afterSeq: input.afterSeq,
      limit: EVENT_BATCH_LIMIT,
    })
    .pipe(Effect.orElseSucceed(() => EMPTY_EVENTS));
  const { chunks, maxSeq } = yield* authorizeAndFormat(events, input.caller, input.authorizeUri);
  return {
    chunks,
    nextSeq: maxSeq ?? input.afterSeq,
    truncated: events.length === EVENT_BATCH_LIMIT,
  };
});

const drainBatches = Effect.fn("mcp.sse.drainBatches")(function* (input: {
  readonly repo: McpSessionsRepo["Service"];
  readonly sessionId: string;
  readonly owner: McpSessionOwner;
  readonly caller: MemberCaller;
  readonly afterSeq: number;
  readonly authorizeUri: (caller: MemberCaller, uri: string) => boolean;
}) {
  const uris = yield* input.repo
    .listSubscriptions(input.owner.workspaceId, input.sessionId)
    .pipe(Effect.orElseSucceed(() => EMPTY_URIS));
  if (uris.length === 0) return { chunks: EMPTY_CHUNKS, nextSeq: input.afterSeq, truncated: false };
  const chunks: Array<Uint8Array> = [];
  let cursor = input.afterSeq;
  let truncated = false;
  for (let i = 0; i < MAX_DRAIN_BATCHES; i += 1) {
    const batch = yield* readBatch({
      repo: input.repo,
      uris,
      owner: input.owner,
      caller: input.caller,
      afterSeq: cursor,
      authorizeUri: input.authorizeUri,
    });
    chunks.push(...batch.chunks);
    cursor = batch.nextSeq;
    truncated = batch.truncated;
    if (!truncated) break;
  }
  return { chunks, nextSeq: cursor, truncated };
});

const syntheticRefresh = Effect.fn("mcp.sse.syntheticRefresh")(function* (input: {
  readonly repo: McpSessionsRepo["Service"];
  readonly sessionId: string;
  readonly owner: McpSessionOwner;
  readonly caller: MemberCaller;
  readonly protocolVersion: string;
  readonly syntheticSeq: number;
  readonly retryMs: number;
  readonly authorizeUri: (caller: MemberCaller, uri: string) => boolean;
}) {
  const uris = yield* input.repo
    .listSubscriptions(input.owner.workspaceId, input.sessionId)
    .pipe(Effect.orElseSucceed(() => EMPTY_URIS));
  const authorized = Arr.filter(uris, (uri) => input.authorizeUri(input.caller, uri));
  const chunks = yield* Effect.forEach(
    authorized,
    (uri) => formatResourceUpdatedSse(input.syntheticSeq, uri),
    { concurrency: 1 },
  );
  if (chunks.length === 0 && supportsSsePriming(input.protocolVersion)) {
    return {
      chunks: [formatPrimingSse(input.syntheticSeq, input.retryMs)],
      cursor: input.syntheticSeq,
    };
  }
  return { chunks, cursor: input.syntheticSeq };
});

const initialReplay = Effect.fn("mcp.sse.initialReplay")(function* (input: {
  readonly repo: McpSessionsRepo["Service"];
  readonly sessionId: string;
  readonly owner: McpSessionOwner;
  readonly caller: MemberCaller;
  readonly protocolVersion: string;
  readonly lastEventSeq: number | null;
  readonly retryMs: number;
  readonly authorizeUri: (caller: MemberCaller, uri: string) => boolean;
}) {
  const latestSeq = yield* input.repo
    .latestEventSeq(input.owner.workspaceId)
    .pipe(Effect.orElseSucceed(() => 0));

  if (input.lastEventSeq === null) {
    const chunks = supportsSsePriming(input.protocolVersion)
      ? [formatPrimingSse(latestSeq, input.retryMs)]
      : [];
    return { chunks, cursor: latestSeq };
  }

  // Re-check sync_watermarks.mcp_purged_seq both before and after draining retained events so
  // Last-Event-ID: 0 after purge, caught-up reconnects, and concurrent purges all behave cleanly.
  const purgedBefore = yield* input.repo
    .purgedEventSeq(input.owner.workspaceId)
    .pipe(Effect.orElseSucceed(() => 0));
  if (input.lastEventSeq < purgedBefore) {
    const syntheticSeq = Math.max(latestSeq, purgedBefore, input.lastEventSeq);
    return yield* syntheticRefresh({ ...input, syntheticSeq });
  }

  const batch = yield* drainBatches({
    repo: input.repo,
    sessionId: input.sessionId,
    owner: input.owner,
    caller: input.caller,
    afterSeq: input.lastEventSeq,
    authorizeUri: input.authorizeUri,
  });
  const purgedAfter = yield* input.repo
    .purgedEventSeq(input.owner.workspaceId)
    .pipe(Effect.orElseSucceed(() => 0));
  if (input.lastEventSeq < purgedAfter) {
    const syntheticSeq = Math.max(latestSeq, purgedAfter, batch.nextSeq, input.lastEventSeq);
    return yield* syntheticRefresh({ ...input, syntheticSeq });
  }

  const chunks = [...batch.chunks];
  const cursor = batch.truncated
    ? batch.nextSeq
    : Math.max(batch.nextSeq, latestSeq, input.lastEventSeq);
  if (chunks.length === 0 && supportsSsePriming(input.protocolVersion)) {
    chunks.push(formatPrimingSse(cursor, input.retryMs));
  }
  return { chunks, cursor };
});
