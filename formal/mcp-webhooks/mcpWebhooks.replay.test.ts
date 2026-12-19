/**
 * Replays McpSubscriptions.tla and WebhookLifecycle.tla traces on the real ADR-0016 code:
 *
 * 1. McpSubscriptions.tla (McpRoutesLive + McpSessionsRepoSql on PGlite, plus buildMcpSseStream
 *    on TestClock): SessionOwnershipBound, NoCrossUserNotification, NoUnauthorizedDelivery,
 *    SingleActiveStreamDelivery, ClosedSessionSilent, and RolloverClose + Last-Event-ID continuity.
 *
 * 2. WebhookLifecycle.tla (WebhooksLive, PersonalWebhooksLive, signedHeaders/verifyWebhookSignature,
 *    Documents + Payments + Alerts on CoreLive, notification steps on TestClock, and PGlite
 *    auth."user" -> personal_webhooks ON DELETE CASCADE): NoExpiredSignature,
 *    DocumentPaidSingleFire, PersonalDeferredNotSentEarly, PersonalNoIneligibleSend, and
 *    DeletedUserHasNoHook.
 *
 * Skill: .agents/skills/verify-mcp-webhooks/SKILL.md.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { buildMcpSseStream } from "../../apps/server/src/mcp/sse";
import {
  McpSessionsRepo,
  makeMcpSessionsRepoMemory,
} from "../../apps/server/src/persistence/repos/mcpSessions";
import { PersonalWebhooksRepoSql } from "../../apps/server/src/persistence/repos/personalWebhooks";
import { seedUser } from "../../apps/server/test/http/credentials/seed";
import { makeHarness, TEST_NOW } from "../../apps/server/test/http/harness";
import { makeMcpHarness } from "../../apps/server/test/mcp/harness";
import { signedHeaders, verifyWebhookSignature } from "../../packages/adapters/src/webhook/index";
import { MCP_PROTOCOL_VERSION, MCP_SESSION_HEADER } from "../../packages/api-contract/src/index";
import {
  AlertEventsTable,
  type Inbox,
  InboxLive,
  PersonalWebhooks,
  PersonalWebhooksLive,
  PersonalWebhooksRepo,
  StartedAlertJobs,
  WebhookSecretGenerator,
  Webhooks,
  WebhooksLive,
  WebhooksRepoMemory,
  WorkspaceAlertPreferencesLive,
} from "../../packages/core/src/modules/notifications";
import { NotificationsRepo } from "../../packages/core/src/modules/notifications/repo";
import { NotificationSettingsRepo } from "../../packages/core/src/modules/notifications/settings-repo";
import * as alertSteps from "../../packages/core/src/modules/notifications/steps";
import * as webhookSteps from "../../packages/core/src/modules/notifications/webhook-steps";
import { CoreStore } from "../../packages/core/src/store/CoreStore";
import { MemoryTables } from "../../packages/core/src/testing";
import { account, asCaller, runCore } from "../../packages/core/test/helpers";
import {
  type PushServices,
  withPush,
} from "../../packages/core/test/modules/notifications/push-fakes";
import {
  ADMIN,
  accountOf,
  as as coreAs,
  type Env,
  OWNER,
  scenario,
  seed,
  W,
} from "../../packages/core/test/modules/workspaces/harness";
import {
  type AccessEvent,
  AlertEventId,
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  IsoDate,
  type MemberCaller,
  MoneyMath,
  PaymentId,
  Payments,
  PersonalWebhookId,
  UserId,
  WorkspaceId,
  Workspaces,
} from "../../packages/domain/src/contract";
import {
  type OutboundWebhook,
  WebhookSecretCipher,
  WebhookSender,
} from "../../packages/domain/src/ports";

const SLOW_RUNNER_MS = 60_000;
setDefaultTimeout(SLOW_RUNNER_MS);

const WS_ID = WorkspaceId.make("01953000-0000-7000-8000-000000000001");
const USER_A = UserId.make("01953000-0000-7000-8000-0000000000a1");
const USER_B = UserId.make("01953000-0000-7000-8000-0000000000a2");
const HOUR_MS = 60 * 60 * 1000;
const CZK = CurrencyCode.make("CZK");
const TODAY = IsoDate.make("2026-11-23");
const dec = BigDecimal.fromStringUnsafe;
const czk = (value: string) => MoneyMath.make(dec(value), CZK);

const makeMcpCaller = (userId: UserId, scopes: MemberCaller["scopes"] = "all"): MemberCaller => ({
  _tag: "Member",
  userId,
  workspaceId: WS_ID,
  role: "owner",
  scopes,
  locale: "en",
  channel: "mcp",
  client: { kind: "mcp", id: "grant-replay-1", name: "Replay Client" },
});

const decodeChunks = (chunks: ReadonlyArray<Uint8Array>): string =>
  Arr.join(
    Arr.map(chunks, (chunk) => new TextDecoder().decode(chunk)),
    "",
  );

class CaptureWebhook extends Context.Service<
  CaptureWebhook,
  {
    readonly sent: Ref.Ref<ReadonlyArray<OutboundWebhook>>;
    readonly counter: Ref.Ref<number>;
  }
>()("kvitbit/formal/mcp-webhooks/mcpWebhooks.replay.test/CaptureWebhook") {}

const webhookReplayLayer = () => {
  const state = Layer.effect(
    CaptureWebhook,
    Effect.all(
      {
        sent: Ref.make<ReadonlyArray<OutboundWebhook>>([]),
        counter: Ref.make(0),
      },
      { concurrency: 1 },
    ),
  );
  const sender = CaptureWebhook.pipe(
    Effect.map((capture) =>
      WebhookSender.of({
        enabled: true,
        send: Effect.fn("ReplayWebhookSender.send")(function* (message: OutboundWebhook) {
          yield* Ref.update(capture.sent, Arr.append(message));
          return { status: 204, durationMs: 5 };
        }),
      }),
    ),
    Layer.effect(WebhookSender),
  );
  const cipher = Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: (plain) => Effect.succeed(`enc:${plain}`),
      decrypt: (ct) => Effect.succeed(Str.startsWith("enc:")(ct) ? Str.slice(4)(ct) : ct),
    }),
  );
  const generator = CaptureWebhook.pipe(
    Effect.map((capture) =>
      WebhookSecretGenerator.of({
        generate: Ref.updateAndGet(capture.counter, (n) => n + 1).pipe(
          Effect.map((n) => `whsec_replay_secret_${Str.padStart(4, "0")(String(n))}`),
        ),
      }),
    ),
    Layer.effect(WebhookSecretGenerator),
  );
  const ports = Layer.mergeAll(sender, cipher, generator, WebhooksRepoMemory).pipe(
    Layer.provideMerge(state),
  );
  const services = Layer.mergeAll(
    WebhooksLive,
    PersonalWebhooksLive,
    InboxLive,
    WorkspaceAlertPreferencesLive,
  );
  return services.pipe(Layer.provideMerge(ports));
};

type ReplayEnv =
  | Env
  | PushServices
  | CaptureWebhook
  | Webhooks
  | PersonalWebhooks
  | Inbox
  | WebhookSender
  | WebhookSecretCipher
  | WebhookSecretGenerator;

const runWebhookScenario = <A, E>(effect: Effect.Effect<A, E, ReplayEnv>) =>
  scenario(effect.pipe(Effect.provide(webhookReplayLayer()), withPush()));

const takeStarted = Effect.flatMap(StartedAlertJobs, (ref) => Ref.getAndSet(ref, []));

const drainAlertJobs = Effect.gen(function* () {
  for (let jobs = yield* takeStarted; jobs.length > 0; jobs = yield* takeStarted) {
    for (const job of jobs) {
      if (job._tag === "Fanout") yield* alertSteps.fanout(job.workspaceId, job.id);
      else yield* alertSteps.deliver(job.workspaceId, job.id);
    }
  }
});

const apiKeyEvent = (id: string): AccessEvent => ({
  action: "apiKey.create",
  subject: { entity: "ApiKey", id, name: "Replay key" },
});

const decodePaymentId = Schema.decodeUnknownEffect(Schema.Struct({ id: PaymentId }));
const decodeCountRow = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ cnt: Schema.Union([Schema.Int, Schema.String]) })),
);

const nowSeconds = Effect.map(DateTime.now, (d) => Math.floor(DateTime.toEpochMillis(d) / 1000));

const unwrapExit = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) throw new Error(`expected success: ${Cause.pretty(exit.cause)}`);
  return exit.value;
};

const checkDualSignature = Effect.fn("checkDualSignature")(function* (input: {
  readonly message: OutboundWebhook;
  readonly nowSeconds: number;
  readonly currentSecret: string;
  readonly previousSecret: string;
}) {
  const headers = yield* signedHeaders({
    message: input.message,
    timestamp: String(input.nowSeconds),
  });
  const nowMs = input.nowSeconds * 1000;
  const curValid = yield* verifyWebhookSignature({
    secret: input.currentSecret,
    rawBody: input.message.body,
    headers,
    nowMs,
  });
  const prevValid = yield* verifyWebhookSignature({
    secret: input.previousSecret,
    rawBody: input.message.body,
    headers,
    nowMs,
  });
  return { curValid, prevValid };
});

let disposeMcp: (() => Promise<void>) | undefined;
let disposeHttp: (() => Promise<void>) | undefined;

afterEach(async () => {
  await disposeMcp?.();
  disposeMcp = undefined;
  await disposeHttp?.();
  disposeHttp = undefined;
});

describe("McpSubscriptions.tla replay", () => {
  test("SessionOwnershipBound & ClosedSessionSilent: cross-grant rejected 404, DELETE silences session", async () => {
    const h = makeMcpHarness();
    disposeMcp = h.dispose;

    const owner = h.addUser("Replay Owner");
    const ws = await h.createWorkspace(owner);
    const g1 = h.addReadWriteGrant(owner, ws.workspaceId);
    const g2 = h.addReadOnlyGrant(owner, ws.workspaceId);

    // Initialize(g1)
    const init = await h.rpc(g1.token, "initialize", { protocolVersion: MCP_PROTOCOL_VERSION });
    expect(init.res.status).toBe(200);
    const sessionId = init.res.headers.get(MCP_SESSION_HEADER);
    expect(sessionId).toBeTruthy();
    if (sessionId === null) throw new Error("missing session id");

    // Subscribe(g2, u), OpenStream(g2), DeleteSession(g2) -> all 404 (SessionOwnershipBound)
    const g2Sub = await h.postMcp(
      g2.token,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "resources/subscribe",
        params: { uri: "kvitbit://contacts" },
      },
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect(g2Sub.status).toBe(404);

    const g2Get = await h.fetch("/mcp", {
      method: "GET",
      headers: {
        authorization: `Bearer ${g2.token}`,
        accept: "text/event-stream",
        [MCP_SESSION_HEADER]: sessionId,
      },
    });
    expect(g2Get.status).toBe(404);

    const g2Del = await h.fetch("/mcp", {
      method: "DELETE",
      headers: { authorization: `Bearer ${g2.token}`, [MCP_SESSION_HEADER]: sessionId },
    });
    expect(g2Del.status).toBe(404);

    // Subscribe(g1, u) succeeds, then DeleteSession(g1) -> 204 clears subs and blocks reuse (ClosedSessionSilent)
    const g1Sub = await h.rpc(g1.token, "resources/subscribe", { uri: "kvitbit://contacts" }, 3, {
      [MCP_SESSION_HEADER]: sessionId,
    });
    expect(g1Sub.json["result"]).toEqual({});

    const g1Del = await h.fetch("/mcp", {
      method: "DELETE",
      headers: { authorization: `Bearer ${g1.token}`, [MCP_SESSION_HEADER]: sessionId },
    });
    expect(g1Del.status).toBe(204);

    const postClose = await h.postMcp(
      g1.token,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/subscribe",
        params: { uri: "kvitbit://contacts" },
      },
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect(postClose.status).toBe(404);

    const getClose = await h.fetch("/mcp", {
      method: "GET",
      headers: {
        authorization: `Bearer ${g1.token}`,
        accept: "text/event-stream",
        [MCP_SESSION_HEADER]: sessionId,
      },
    });
    expect(getClose.status).toBe(404);
  });

  test("NoCrossUserNotification, SingleActiveStreamDelivery, and RolloverClose + Last-Event-ID", () =>
    Effect.gen(function* () {
      const { service, control } = makeMcpSessionsRepoMemory();
      const owner = { workspaceId: WS_ID, userId: USER_A, grantId: "grant-replay-1" };
      const session = yield* service.create({
        id: "mcps_replay_iso",
        ...owner,
        protocolVersion: "2025-11-25",
        now: "1970-01-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      yield* service.subscribe({
        id: "01953000-0000-7000-8000-000000000101",
        workspaceId: WS_ID,
        sessionId: session.id,
        uri: "kvitbit://notifications",
        maxSubscriptions: 100,
        now: "1970-01-01T00:00:00.000Z",
      });

      // EmitEvent(notif, userB) then EmitEvent(notif, userA)
      const seqOther = control.emitEvent({
        workspaceId: WS_ID,
        userId: USER_B,
        uri: "kvitbit://notifications",
        createdAt: "1970-01-01T00:00:01.000Z",
      });
      const seqOwn = control.emitEvent({
        workspaceId: WS_ID,
        userId: USER_A,
        uri: "kvitbit://notifications",
        createdAt: "1970-01-01T00:00:02.000Z",
      });

      // OpenStream(g1) gen 1 with rollover -> delivers only userA's event, never userB's
      const gen1Opt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:00.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen1 = Option.getOrThrow(gen1Opt);
      const q1 = yield* Queue.dropping<"change">(1);
      const s1 = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen1,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: 0,
        subscription: { changes: q1, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 2, rolloverMillis: 150, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const f1 = yield* Stream.runCollect(s1).pipe(Effect.forkChild);
      yield* TestClock.adjust("200 millis");
      const chunks1 = yield* Fiber.join(f1);
      const out1 = decodeChunks(chunks1);

      expect(out1).not.toContain(`id: ${seqOther}\n`);
      expect(out1).toContain(`id: ${seqOwn}\n`);
      expect(out1).toContain("retry: 1500\n\n");

      // OpenStream(g1) gen 2 with Last-Event-ID = seqOwn, then SupersedeStream -> gen 2 exits silent
      const gen2Opt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:05.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen2 = Option.getOrThrow(gen2Opt);
      const q2 = yield* Queue.dropping<"change">(1);
      const s2 = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen2,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: seqOwn,
        subscription: { changes: q2, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 2, rolloverMillis: 500, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const f2 = yield* Stream.runCollect(s2).pipe(Effect.forkChild);
      yield* TestClock.adjust("20 millis");

      // SupersedeStream bumps generation before emitting seqAfter
      const gen3Opt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:06.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen3 = Option.getOrThrow(gen3Opt);
      expect(gen3).toBe(gen2 + 1);
      const seqAfter = control.emitEvent({
        workspaceId: WS_ID,
        userId: USER_A,
        uri: "kvitbit://notifications",
        createdAt: "1970-01-01T00:00:07.000Z",
      });
      yield* Queue.offer(q2, "change");
      yield* TestClock.adjust("50 millis");
      const chunks2 = yield* Fiber.join(f2);
      const out2 = decodeChunks(chunks2);

      // Gen 2 may emit only the empty-data priming frame; zero resource notifications for seqOwn or seqAfter
      expect(out2).not.toContain("notifications/resources/updated");
      expect(out2).not.toContain(`id: ${seqAfter}\n`);

      // Gen 3 reconnects with Last-Event-ID = seqOwn and delivers seqAfter
      const q3 = yield* Queue.dropping<"change">(1);
      const s3 = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen3,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: seqOwn,
        subscription: { changes: q3, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 2, rolloverMillis: 150, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const f3 = yield* Stream.runCollect(s3).pipe(Effect.forkChild);
      yield* TestClock.adjust("200 millis");
      const chunks3 = yield* Fiber.join(f3);
      const out3 = decodeChunks(chunks3);

      expect(out3).not.toContain(`id: ${seqOwn}\n`);
      expect(out3).toContain(`id: ${seqAfter}\n`);
      expect(out3).toContain("notifications/resources/updated");
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

  test("NoUnauthorizedDelivery: DowngradeScope and RevokeGrant stop delivery", () =>
    Effect.gen(function* () {
      const { service, control } = makeMcpSessionsRepoMemory();
      const owner = { workspaceId: WS_ID, userId: USER_A, grantId: "grant-replay-1" };
      const session = yield* service.create({
        id: "mcps_replay_auth",
        ...owner,
        protocolVersion: "2025-11-25",
        now: "1970-01-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      yield* service.subscribe({
        id: "01953000-0000-7000-8000-000000000201",
        workspaceId: WS_ID,
        sessionId: session.id,
        uri: "kvitbit://documents",
        maxSubscriptions: 100,
        now: "1970-01-01T00:00:00.000Z",
      });

      const currentCaller = yield* Ref.make<Option.Option<MemberCaller>>(
        Option.some(makeMcpCaller(USER_A, ["documents:read"])),
      );
      const genOpt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:00.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen = Option.getOrThrow(genOpt);
      const q = yield* Queue.dropping<"change">(1);
      const stream = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A, ["documents:read"]),
        lastEventSeq: 0,
        subscription: { changes: q, connected: Effect.succeed(true) },
        recheckCaller: Ref.get(currentCaller),
        authorizeUri: (caller, uri) =>
          uri === "kvitbit://documents" &&
          (caller.scopes === "all" || Arr.contains(caller.scopes, "documents:read")),
        timing: { keepaliveMillis: 50, recheckEveryTicks: 1, rolloverMillis: 500, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);

      // DowngradeScope removes documents:read before tick recheck + event
      yield* Ref.set(currentCaller, Option.some(makeMcpCaller(USER_A, ["contacts:read"])));
      yield* TestClock.adjust("60 millis");
      const seqDowngraded = control.emitEvent({
        workspaceId: WS_ID,
        userId: null,
        uri: "kvitbit://documents",
        createdAt: "1970-01-01T00:00:01.000Z",
      });
      yield* Queue.offer(q, "change");
      yield* TestClock.adjust("20 millis");

      // RevokeGrant ends the stream on the next recheck tick
      yield* Ref.set(currentCaller, Option.none());
      yield* TestClock.adjust("60 millis");
      const chunks = yield* Fiber.join(fiber);
      const out = decodeChunks(chunks);

      expect(out).not.toContain(`id: ${seqDowngraded}\n`);
      expect(out).not.toContain("kvitbit://documents");
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

  test("NoEventLossAcrossRollover: full purge covers Last-Event-ID: 0 and stale cursors without spurious caught-up refreshes", () =>
    Effect.gen(function* () {
      const { service, control } = makeMcpSessionsRepoMemory();
      const owner = { workspaceId: WS_ID, userId: USER_A, grantId: "grant-replay-purge" };
      const session = yield* service.create({
        id: "mcps_replay_purge",
        ...owner,
        protocolVersion: "2025-11-25",
        now: "1970-01-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      yield* service.subscribe({
        id: "01953000-0000-7000-8000-000000000202",
        workspaceId: WS_ID,
        sessionId: session.id,
        uri: "kvitbit://workspace",
        maxSubscriptions: 100,
        now: "1970-01-01T00:00:00.000Z",
      });
      const seq1 = control.emitEvent({
        workspaceId: WS_ID,
        userId: null,
        uri: "kvitbit://workspace",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const seq2 = control.emitEvent({
        workspaceId: WS_ID,
        userId: null,
        uri: "kvitbit://workspace",
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      yield* service.purgeExpired("2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000Z");

      // Reconnect with Last-Event-ID: 0 (after initial priming on an empty workspace) -> synthetic refresh at seq2.
      const gen0Opt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:00.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen0 = Option.getOrThrow(gen0Opt);
      const q0 = yield* Queue.dropping<"change">(1);
      const stream0 = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen0,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: 0,
        subscription: { changes: q0, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 120, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const f0 = yield* Stream.runCollect(stream0).pipe(Effect.forkChild);
      yield* TestClock.adjust("150 millis");
      const joined0 = yield* Fiber.join(f0);
      const out0 = decodeChunks(joined0);
      expect(out0).toContain(`id: ${seq2}\n`);
      expect(out0).toContain("kvitbit://workspace");

      // Reconnect with stale cursor seq1 (< purged seq2) -> synthetic refresh advancing to seq2.
      const genOpt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:00.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const gen = Option.getOrThrow(genOpt);
      const q = yield* Queue.dropping<"change">(1);
      const stream = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: gen,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: seq1,
        subscription: { changes: q, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 120, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const fiber = yield* Stream.runCollect(stream).pipe(Effect.forkChild);
      yield* TestClock.adjust("150 millis");
      const joined = yield* Fiber.join(fiber);
      const out = decodeChunks(joined);
      expect(out).toContain(`id: ${seq2}\n`);
      expect(out).toContain("kvitbit://workspace");

      // Reconnect with caught-up cursor seq2 (== purged seq2) -> zero spurious synthetic refresh.
      const genCaughtOpt = yield* service.openStream(
        session.id,
        owner,
        "1970-01-01T00:00:00.000Z",
        "2099-01-01T00:00:00.000Z",
      );
      const genCaught = Option.getOrThrow(genCaughtOpt);
      const qCaught = yield* Queue.dropping<"change">(1);
      const streamCaught = yield* buildMcpSseStream({
        sessionId: session.id,
        owner,
        generation: genCaught,
        protocolVersion: "2025-11-25",
        initialCaller: makeMcpCaller(USER_A),
        lastEventSeq: seq2,
        subscription: { changes: qCaught, connected: Effect.succeed(true) },
        recheckCaller: Effect.succeedSome(makeMcpCaller(USER_A)),
        authorizeUri: () => true,
        timing: { keepaliveMillis: 100, recheckEveryTicks: 3, rolloverMillis: 120, retryMs: 1500 },
      }).pipe(Effect.provideService(McpSessionsRepo, service));
      const fCaught = yield* Stream.runCollect(streamCaught).pipe(Effect.forkChild);
      yield* TestClock.adjust("150 millis");
      const joinedCaught = yield* Fiber.join(fCaught);
      const outCaught = decodeChunks(joinedCaught);
      expect(outCaught).toContain(`id: ${seq2}\nretry: 1500\ndata: \n\n`);
      expect(outCaught).not.toContain("notifications/resources/updated");
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));
});

describe("WebhookLifecycle.tla replay", () => {
  test("DualSignatureGraceInvariant & RedeliverCreatesAuditTrail: dual-sig iff active grace, immutable redeliver trail", async () => {
    await runWebhookScenario(
      Effect.gen(function* () {
        const s = yield* seed();
        yield* drainAlertJobs;
        const webhooks = yield* Webhooks;
        const capture = yield* CaptureWebhook;
        const created = yield* coreAs(s.owner)(
          webhooks.create(s.owner, {
            name: "Replay Hook",
            url: "https://hooks.example.test/replay",
            topics: ["workspace.api_key_created"],
          }),
        );
        const secret1 = created.secret;

        // RotateSecret(withGrace=true, 3600s)
        const rotated = yield* coreAs(s.owner)(
          webhooks.rotateSecret(s.owner, created.webhook.id, { gracePeriodSeconds: 3600 }),
        );
        const secret2 = rotated.secret;
        expect(rotated.previousSecretExpiresAt).not.toBeNull();

        // SignAttempt inside grace window -> dual signature verifies with both secret2 and secret1
        yield* coreAs(s.owner)(webhooks.test(s.owner, created.webhook.id));
        const deliveries1 = yield* coreAs(s.owner)(
          webhooks.listDeliveries(s.owner, created.webhook.id),
        );
        const origDelivery = deliveries1.items[0];
        if (origDelivery === undefined) return yield* Effect.die("expected recorded delivery");

        // Redeliver appends a linked delivery row without mutating original delivery row
        const redelivered = yield* coreAs(s.owner)(
          webhooks.redeliver(s.owner, created.webhook.id, origDelivery.id),
        );
        expect(redelivered.delivery.id).not.toBe(origDelivery.id);
        expect(redelivered.delivery.redeliveredFromId).toBe(origDelivery.id);
        const deliveries2 = yield* coreAs(s.owner)(
          webhooks.listDeliveries(s.owner, created.webhook.id),
        );
        expect(deliveries2.items.length).toBe(2);
        const origAfter = Arr.findFirst(deliveries2.items, (d) => d.id === origDelivery.id);
        expect(Option.getOrUndefined(origAfter)).toEqual(origDelivery);

        const msg1 = (yield* Ref.get(capture.sent)).at(-1);
        if (msg1 === undefined) return yield* Effect.die("expected first test webhook");
        const now1 = yield* nowSeconds;
        const sig1 = yield* checkDualSignature({
          message: msg1,
          nowSeconds: now1,
          currentSecret: secret2,
          previousSecret: secret1,
        });
        expect(sig1).toEqual({ curValid: true, prevValid: true });

        // Tick past graceUntil -> SignAttempt emits single signature (secret1 rejected)
        yield* TestClock.adjust(`${3601 * 1000} millis`);
        yield* coreAs(s.owner)(webhooks.test(s.owner, created.webhook.id));
        const msg2 = (yield* Ref.get(capture.sent)).at(-1);
        if (msg2 === undefined) return yield* Effect.die("expected post-grace test webhook");
        const now2 = yield* nowSeconds;
        const sig2 = yield* checkDualSignature({
          message: msg2,
          nowSeconds: now2,
          currentSecret: secret2,
          previousSecret: secret1,
        });
        expect(sig2).toEqual({ curValid: true, prevValid: false });

        // RotateSecret(withGrace=true) then ExpirePreviousSecret -> immediate single signature
        const rotated3 = yield* coreAs(s.owner)(
          webhooks.rotateSecret(s.owner, created.webhook.id, { gracePeriodSeconds: 3600 }),
        );
        yield* coreAs(s.owner)(webhooks.expirePreviousSecret(s.owner, created.webhook.id));
        yield* coreAs(s.owner)(webhooks.test(s.owner, created.webhook.id));
        const msg3 = (yield* Ref.get(capture.sent)).at(-1);
        if (msg3 === undefined) return yield* Effect.die("expected post-expire test webhook");
        const now3 = yield* nowSeconds;
        const sig3 = yield* checkDualSignature({
          message: msg3,
          nowSeconds: now3,
          currentSecret: rotated3.secret,
          previousSecret: secret2,
        });
        expect(sig3).toEqual({ curValid: true, prevValid: false });

        // RotateSecret(withGrace=false, gracePeriodSeconds=0) -> immediate single signature
        const rotated4 = yield* coreAs(s.owner)(
          webhooks.rotateSecret(s.owner, created.webhook.id, { gracePeriodSeconds: 0 }),
        );
        expect(rotated4.previousSecretExpiresAt).toBeNull();
        yield* coreAs(s.owner)(webhooks.test(s.owner, created.webhook.id));
        const msg4 = (yield* Ref.get(capture.sent)).at(-1);
        if (msg4 === undefined) return yield* Effect.die("expected grace=0 test webhook");
        const now4 = yield* nowSeconds;
        const sig4 = yield* checkDualSignature({
          message: msg4,
          nowSeconds: now4,
          currentSecret: rotated4.secret,
          previousSecret: rotated3.secret,
        });
        expect(sig4).toEqual({ curValid: true, prevValid: false });
      }),
    );
  });

  test("DocumentPaidSingleFire: fires once on !isPaid->isPaid, never on paid<->overpaid", async () => {
    const counts = unwrapExit(
      await runCore(
        account(),
        Effect.gen(function* () {
          const ws = yield* Workspaces;
          const owner = yield* ws.create(account(), { name: "Paid Replay s.r.o." });
          const contacts = yield* Contacts;
          const docs = yield* Documents;
          const payments = yield* Payments;
          const tables = yield* MemoryTables;

          const contact = yield* asCaller(
            owner,
            contacts.save(owner, { name: "Buyer a.s.", billingEmails: ["buyer@example.cz"] }),
          );
          const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
          const issued = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [{ description: "Work", quantity: dec("1"), unitPrice: dec("1000") }],
              },
            }),
          );

          const paidCount = Effect.map(
            tables
              .collection(AlertEventsTable)
              .listGlobal({ where: { workspaceId: owner.workspaceId } }),
            (events) =>
              Arr.filter(events, (e) => e.topic === "document.paid" && e.resourceId === issued.id)
                .length,
          );

          // partial (400 / 1000) -> 0
          yield* asCaller(
            owner,
            payments.record(owner, { target: { document: issued.id }, amount: czk("400") }),
          );
          const afterPartial = yield* paidCount;

          // partial -> paid (+600 = 1000) -> 1
          const p2 = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: issued.id }, amount: czk("600") }),
          );
          const p2Id = (yield* decodePaymentId(p2.payment)).id;
          const afterPaid = yield* paidCount;

          // paid -> overpaid (+100 = 1100) -> STILL 1
          const p3 = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: issued.id }, amount: czk("100") }),
          );
          const p3Id = (yield* decodePaymentId(p3.payment)).id;
          const afterOverpaid = yield* paidCount;

          // overpaid -> paid (remove +100) -> STILL 1
          yield* asCaller(owner, payments.remove(owner, p3Id, "overpay refund"));
          const afterBackToPaid = yield* paidCount;

          // paid -> partial (remove 600) -> paid (+600) -> 2
          yield* asCaller(owner, payments.remove(owner, p2Id, "reversed"));
          yield* asCaller(
            owner,
            payments.record(owner, { target: { document: issued.id }, amount: czk("600") }),
          );
          const afterRepaid = yield* paidCount;

          return { afterPartial, afterPaid, afterOverpaid, afterBackToPaid, afterRepaid };
        }),
      ),
    );

    expect(counts).toEqual({
      afterPartial: 0,
      afterPaid: 1,
      afterOverpaid: 1,
      afterBackToPaid: 1,
      afterRepaid: 2,
    });
  });

  test("DeletedUserHasNoHook: deleting auth.user hard-purges personal_webhooks via FK cascade", async () => {
    const h = makeHarness();
    disposeHttp = h.dispose;
    await h.run(TestClock.setTime(TEST_NOW));

    const doomed = h.addUser("Doomed User");
    await h.run(seedUser(doomed));

    const remaining = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const repo = yield* PersonalWebhooksRepo;
        const now = "2026-11-23T09:00:00.000Z";
        yield* repo.insert({
          id: PersonalWebhookId.make("01953000-0000-7000-8000-000000000901"),
          userId: doomed.id,
          name: "Personal Hook",
          url: "https://hooks.example.test/personal",
          secretCiphertext: "enc:secret",
          previousSecretCiphertext: null,
          previousSecretExpiresAt: null,
          workspaceFilterIds: null,
          topics: ["document.paid"],
          enabled: true,
          lastDeliveredAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        });
        const before =
          yield* sql`SELECT count(*) AS cnt FROM personal_webhooks WHERE user_id = ${doomed.id}`;
        const beforeRows = yield* decodeCountRow(before);
        expect(Number(beforeRows[0]?.cnt ?? 0)).toBe(1);
        yield* sql`DELETE FROM auth."user" WHERE id = ${doomed.id}`;
        const after =
          yield* sql`SELECT count(*) AS cnt FROM personal_webhooks WHERE user_id = ${doomed.id}`;
        const afterRows = yield* decodeCountRow(after);
        return Number(afterRows[0]?.cnt ?? 0);
      }).pipe(Effect.provide(PersonalWebhooksRepoSql)),
    );
    expect(remaining).toBe(0);
  });

  test("PersonalDeferredNotSentEarly: quiet-hours deferral blocks premature claim until ReleaseDeferred", async () => {
    await runWebhookScenario(
      Effect.gen(function* () {
        const s = yield* seed();
        yield* drainAlertJobs;
        const capture = yield* CaptureWebhook;
        const pw = yield* PersonalWebhooks;
        const settings = yield* NotificationSettingsRepo;
        const repo = yield* NotificationsRepo;
        const store = yield* CoreStore;
        const ws = yield* W;

        // Owner enables personal webhook + quiet hours 09:00..12:00 Prague (TEST_NOW = 10:00 Prague)
        const created = yield* pw.create(accountOf(OWNER), {
          name: "Quiet Hook",
          url: "https://hooks.example.test/quiet",
          topics: ["workspace.api_key_created"],
        });
        yield* settings.saveTiming(OWNER, {
          quietHours: { enabled: true, start: "09:00", end: "12:00" },
        });
        yield* Ref.set(capture.sent, []);

        // HostEmit + FanoutPersonal(inQuiet=true)
        yield* coreAs(s.admin)(ws.recordAccessEvent(s.admin, apiKeyEvent("quiet-k1")));
        const jobs = yield* takeStarted;
        const fanoutJob = Arr.findFirst(jobs, (j) => j._tag === "Fanout");
        if (Option.isNone(fanoutJob)) return yield* Effect.die("expected fanout job");
        yield* alertSteps.fanout(fanoutJob.value.workspaceId, fanoutJob.value.id);

        const deliveries = yield* store.transaction(
          repo.deliveriesOfEvent(fanoutJob.value.workspaceId, fanoutJob.value.id),
        );
        const webhookRow = Option.getOrThrow(
          Arr.findFirst(
            deliveries,
            (d) => d.target._tag === "PersonalWebhook" && d.target.webhookId === created.webhook.id,
          ),
        );
        expect(webhookRow.status).toBe("deferred");

        // Premature deliver/claim MUST NOT send (PersonalDeferredNotSentEarly)
        const earlyStatus = yield* alertSteps.deliver(webhookRow.workspaceId, webhookRow.id);
        expect(earlyStatus).toBe("deferred");
        expect((yield* Ref.get(capture.sent)).length).toBe(0);

        // Advance clock past quiet end, run ReleaseDeferred, then deliver -> sent once
        yield* TestClock.adjust(`${2 * HOUR_MS} millis`);
        yield* takeStarted;
        yield* alertSteps.releaseDeferred();
        yield* drainAlertJobs;
        expect((yield* Ref.get(capture.sent)).length).toBe(1);
      }),
    );
  });

  test("PersonalNoIneligibleSend: RemoveMember, DisableHook, and RestrictWorkspaceFilter all skip", async () => {
    await runWebhookScenario(
      Effect.gen(function* () {
        const s = yield* seed();
        const otherWs = yield* coreAs(accountOf(OWNER))(
          (yield* W).create(accountOf(OWNER), { name: "Other Workspace" }),
        );
        yield* drainAlertJobs;
        const capture = yield* CaptureWebhook;
        const pw = yield* PersonalWebhooks;
        const repo = yield* NotificationsRepo;
        const store = yield* CoreStore;
        const ws = yield* W;

        // Owner creates two personal webhooks (one will be disabled, one restricted to otherWs)
        const hDisable = yield* pw.create(accountOf(OWNER), {
          name: "Disable Hook",
          url: "https://hooks.example.test/disable",
          topics: ["workspace.api_key_created"],
        });
        const hFilter = yield* pw.create(accountOf(OWNER), {
          name: "Filter Hook",
          url: "https://hooks.example.test/filter",
          topics: ["workspace.api_key_created"],
        });
        // Admin creates a personal webhook, then is removed from the workspace
        const hMember = yield* pw.create(accountOf(ADMIN), {
          name: "Admin Hook",
          url: "https://hooks.example.test/admin",
          topics: ["workspace.api_key_created"],
        });
        yield* Ref.set(capture.sent, []);

        // Fanout enqueues all three personal webhook deliveries
        yield* coreAs(s.owner)(ws.recordAccessEvent(s.owner, apiKeyEvent("churn-k1")));
        const jobs = yield* takeStarted;
        const fanoutJob = Option.getOrThrow(Arr.findFirst(jobs, (j) => j._tag === "Fanout"));
        yield* alertSteps.fanout(fanoutJob.workspaceId, fanoutJob.id);
        yield* takeStarted;

        // Churn before delivery: DisableHook, RestrictWorkspaceFilter, RemoveMember
        yield* pw.update(accountOf(OWNER), hDisable.webhook.id, { enabled: false });
        yield* pw.update(accountOf(OWNER), hFilter.webhook.id, {
          workspaceFilterIds: [otherWs.workspaceId],
        });
        yield* coreAs(s.owner)(ws.setRole(s.owner, ADMIN, null));

        // Deliver every personal webhook row -> all 3 MUST skip, 0 sent (PersonalNoIneligibleSend)
        const deliveries = yield* store.transaction(
          repo.deliveriesOfEvent(fanoutJob.workspaceId, fanoutJob.id),
        );
        const webhookRows = Arr.filter(deliveries, (d) => d.target._tag === "PersonalWebhook");
        expect(webhookRows.length).toBe(3);

        for (const row of webhookRows) {
          yield* alertSteps.deliver(row.workspaceId, row.id);
        }
        const after = yield* store.transaction(
          repo.deliveriesOfEvent(fanoutJob.workspaceId, fanoutJob.id),
        );
        const afterHooks = Arr.filter(after, (d) => d.target._tag === "PersonalWebhook");
        expect(Arr.map(afterHooks, (d) => d.status)).toEqual(["skipped", "skipped", "skipped"]);
        expect((yield* Ref.get(capture.sent)).length).toBe(0);
        expect(hMember.webhook.id).toBeTruthy();

        // Sanity check: helper webhookSteps.hasActiveGraceSecret matches strict < boundary
        expect(
          webhookSteps.hasActiveGraceSecret({
            row: {
              url: "https://hooks.example.test/x",
              secretCiphertext: "enc:a",
              previousSecretCiphertext: "enc:b",
              previousSecretExpiresAt: "2026-04-02T00:00:00.000Z",
            },
            now: "2026-04-02T00:00:00.000Z",
          }),
        ).toBe(false);
        expect(AlertEventId.make(fanoutJob.id)).toBe(fanoutJob.id);
      }),
    );
  });
});
