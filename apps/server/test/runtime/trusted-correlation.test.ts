import { describe, expect, setDefaultTimeout, test } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Required by NodeHttpServer.layer test fixture.
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  APP_VERSION_HEADER,
  InvalidBotProof,
  OriginRejected,
  PayloadTooLarge,
  PreconditionFailed,
  PreconditionRequired,
  RateLimited,
  Unauthorized,
} from "@kvitbit/api-contract";
import { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Tracer from "effect/Tracer";
import { CorsLive } from "../../src/http/edge/cors";
import { MobileVersionLive } from "../../src/http/edge/mobileVersion";
import { ORIGIN_SECRET_HEADER } from "../../src/http/edge/originSecret";
import { RequestIdsLive, withRequestLogging } from "../../src/http/edge/requestId";
import { HttpConfigTest } from "../../src/http/index";
import {
  classifyBoundaryFailure,
  classifyDeclaredFailure,
  DECLARED_FAILURE_TAGS,
  type DeclaredFailure,
  DiagnosticSink,
  DiagnosticSinkError,
  emitDiagnostic,
  makeDeduplicatingSink,
  metricLabelsForDiagnostic,
  type SerializedDiagnosticRecord,
  serializeDiagnosticRecord,
} from "../../src/logging/diagnostics";
import { makeServerLogger } from "../../src/logging/logger";
import { redactLogText, sanitizeLogValue } from "../../src/logging/redact";
import { RequestLogContext } from "../../src/logging/trace";
import { as, makeHarness } from "../http/harness";
import { makeMcpHarness } from "../mcp/harness";

setDefaultTimeout(30_000);

const ISDOC_UUID = "0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ISDOC_COMPACT = "0195a1b2c3d47e5f8a9b0c1d2e3f4a5b";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TRACE_ID_32 = /^[0-9a-f]{32}$/;

const untrustedHeaders = {
  "x-request-id": ISDOC_UUID,
  "x-correlation-id": ISDOC_UUID,
  "x-cloud-trace-context": `${ISDOC_COMPACT}/74;o=1`,
  traceparent: `00-${ISDOC_COMPACT}-000000000000004a-01`,
  tracestate: `kv=${ISDOC_UUID}`,
  baggage: `import=${ISDOC_UUID},handle=${ISDOC_UUID}`,
  b3: `${ISDOC_COMPACT}-000000000000004a-1`,
  "x-b3-traceid": ISDOC_COMPACT,
  "x-b3-spanid": "000000000000004a",
  "x-b3-sampled": "1",
};

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const decodeLogEntry = Fn.flow(
  Schema.decodeResult(Schema.fromJsonString(Schema.JsonObject)),
  Result.getOrThrow,
);

const captureTelemetry = (projectId = "example-project") => {
  const logLines: Array<string> = [];
  const diagnostics: Array<SerializedDiagnosticRecord> = [];
  const spans: Array<Tracer.NativeSpan> = [];

  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });

  const sink = makeDeduplicatingSink({
    inner: {
      emit: (record) =>
        Effect.sync(() => {
          diagnostics.push(record);
        }),
    },
  });

  const layer = Layer.mergeAll(
    Logger.layer([
      makeServerLogger({ format: "json", projectId, write: (line) => logLines.push(line) }),
    ]),
    Layer.succeed(DiagnosticSink, sink),
    Layer.succeed(Tracer.Tracer, tracer),
  );

  const serializeSpans = () =>
    encodeJson(
      Arr.map(spans, (span) => ({
        name: span.name,
        traceId: span.traceId,
        spanId: span.spanId,
        parent: Option.map(span.parent, (parent) => ({
          traceId: parent.traceId,
          spanId: parent.spanId,
        })),
        attributes: EffectRecord.fromEntries(span.attributes.entries()),
        events: span.events,
      })),
    );

  const findLeakedSentinels = (forbidden: ReadonlyArray<string>) => {
    const sinks: ReadonlyArray<readonly [string, string]> = [
      ["logs", Arr.join(logLines, "")],
      ["diagnostics", encodeJson(diagnostics)],
      ["spans", serializeSpans()],
    ];
    const leaks: Array<{ readonly sink: string; readonly sentinel: string }> = [];
    for (const [sinkName, blob] of sinks) {
      for (const sentinel of forbidden) {
        if (Str.includes(sentinel)(blob)) leaks.push({ sink: sinkName, sentinel });
      }
    }
    return leaks;
  };

  return {
    logLines,
    logEntries: () => Arr.map(logLines, (line) => decodeLogEntry(line)),
    diagnostics,
    spans,
    layer,
    findLeakedSentinels,
  };
};

describe("R5 trusted correlation across ingress, HTTP, MCP, logs, spans, and diagnostics", () => {
  test("rejects synthetic ISDOC UUID in all untrusted headers and lookup handles across HTTP pre-admission and admitted failures", async () => {
    const telemetry = captureTelemetry();
    const app = makeHarness({ logger: telemetry.layer, fixings: [] });
    try {
      const owner = app.addUser("Owner");
      const { workspaceId } = await app.createWorkspace(owner);

      // 1. Pre-admission rejection (401 Unauthorized) with poisoned headers and lookup handle query.
      const unauthFirst = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/fx-rates/EUR?on=2026-11-20&handle=${ISDOC_UUID}`,
        { headers: untrustedHeaders },
      );
      expect(unauthFirst.status).toBe(401);
      const unauthFirstId = unauthFirst.headers.get("x-request-id");
      expect(unauthFirstId).toMatch(UUID_V4);
      expect(unauthFirstId).not.toBe(ISDOC_UUID);

      // 2. Repeating the exact same untrusted headers produces a distinct trusted requestId & trace.
      const unauthSecond = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/fx-rates/EUR?on=2026-11-20&handle=${ISDOC_UUID}`,
        { headers: untrustedHeaders },
      );
      expect(unauthSecond.status).toBe(401);
      const unauthSecondId = unauthSecond.headers.get("x-request-id");
      expect(unauthSecondId).toMatch(UUID_V4);
      expect(unauthSecondId).not.toBe(ISDOC_UUID);
      expect(unauthSecondId).not.toBe(unauthFirstId);

      // 3. Pre-admission rejection before route dispatch (426 UpgradeRequired) preserves operation.
      const upgradeRes = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/fx-rates/EUR?on=2026-11-20`,
        {
          headers: { ...untrustedHeaders, [APP_VERSION_HEADER]: "0/0" },
        },
      );
      expect(upgradeRes.status).toBe(426);
      const upgradeId = upgradeRes.headers.get("x-request-id");
      expect(upgradeId).toMatch(UUID_V4);
      expect(upgradeId).not.toBe(ISDOC_UUID);

      // 4. Admitted failure (503 Unavailable) records the real route and operation, never <unmatched>.
      const unavailableRes = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/fx-rates/EUR?on=2026-11-20`,
        {
          headers: { ...as.mobile(owner), ...untrustedHeaders },
        },
      );
      expect(unavailableRes.status).toBe(503);
      const unavailableId = unavailableRes.headers.get("x-request-id");
      expect(unavailableId).toMatch(UUID_V4);
      expect(unavailableId).not.toBe(ISDOC_UUID);

      expect(telemetry.findLeakedSentinels([ISDOC_UUID, ISDOC_COMPACT])).toEqual([]);

      // Verify pre-admission diagnostics are emitted with distinct requestIds and traceIds.
      const firstDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === unauthFirstId && d.eventKind === "request_outcome",
      ).pipe(Option.getOrUndefined);
      const secondDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === unauthSecondId && d.eventKind === "request_outcome",
      ).pipe(Option.getOrUndefined);
      expect(firstDiag).toMatchObject({
        schemaVersion: 1,
        eventKind: "request_outcome",
        failureClass: "unauthorized",
        reason: "missing",
        status: 401,
        commitCertainty: "none",
        observationSource: "http_edge",
      });
      expect(secondDiag?.traceId).toMatch(TRACE_ID_32);
      expect(firstDiag?.traceId).toMatch(TRACE_ID_32);
      expect(firstDiag?.traceId).not.toBe(secondDiag?.traceId);

      // Verify 426 before routing still preserves operation identity even when route is <unmatched>.
      const upgradeDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === upgradeId && d.eventKind === "request_outcome",
      ).pipe(Option.getOrUndefined);
      expect(upgradeDiag).toMatchObject({
        failureClass: "upgrade_required",
        status: 426,
        route: "<unmatched>",
        operation: "reports.fxRate",
        commitCertainty: "none",
      });

      // Verify admitted 503 log carries the real matched route and operation.
      const depLog = Arr.findFirst(
        telemetry.logEntries(),
        (entry) => entry["requestId"] === unavailableId && entry["severity"] === "ERROR",
      ).pipe(Option.getOrUndefined);
      expect(depLog).toMatchObject({
        requestId: unavailableId,
        message: "Dependency unavailable",
        annotations: {
          event: "dependency_unavailable",
          dependency: "exchange_rates",
          operation: "reports.fxRate",
          "http.route": "/api/v1/workspaces/:workspaceId/fx-rates/:currency",
        },
      });

      // Verify spans started fresh root traces and carry safe route/requestId without raw URLs.
      const serverSpans = Arr.filter(telemetry.spans, (s) => s.name === "http.request");
      expect(serverSpans.length).toBeGreaterThanOrEqual(4);
      const serverTraceIds = new Set(Arr.map(serverSpans, (s) => s.traceId));
      expect(serverTraceIds.size).toBe(serverSpans.length);
      for (const span of serverSpans) {
        expect(Option.isNone(span.parent)).toBe(true);
        expect(span.attributes.get("url.full")).toBeUndefined();
        expect(span.attributes.get("url.query")).toBeUndefined();
        expect(span.attributes.get("url.path")).toBeUndefined();
      }
    } finally {
      await app.dispose();
    }
  });

  test("isolates MCP transport, RPC ID wire echo, pre-admission rejections, and admitted tool failures", async () => {
    const telemetry = captureTelemetry();
    const mcp = makeMcpHarness({ logger: telemetry.layer, fixings: [] });
    try {
      const user = mcp.addUser("Mcp Owner");
      const ws = await mcp.createWorkspace(user);
      const grant = mcp.addReadWriteGrant(user, ws.workspaceId, "en");

      // 1. Pre-admission rejection (401) with synthetic ISDOC UUID across headers and RPC ID.
      const unauth = await mcp.postMcp(
        null,
        { jsonrpc: "2.0", id: ISDOC_UUID, method: "ping" },
        untrustedHeaders,
      );
      expect(unauth.status).toBe(401);
      const unauthId = unauth.headers.get("x-request-id");
      expect(unauthId).toMatch(UUID_V4);
      expect(unauthId).not.toBe(ISDOC_UUID);

      // 2. Pre-admission rejection (405 Method Not Allowed) returns trusted X-Request-Id.
      const badMethod = await mcp.fetch("/mcp", {
        method: "PUT",
        headers: untrustedHeaders,
      });
      expect(badMethod.status).toBe(405);
      const badMethodId = badMethod.headers.get("x-request-id");
      expect(badMethodId).toMatch(UUID_V4);
      expect(badMethodId).not.toBe(ISDOC_UUID);

      // 3. Admitted MCP tool failure with RPC ID = ISDOC_UUID: echoed ONLY on the wire response.
      const firstCall = await mcp.rpc(
        grant.token,
        "tools/call",
        { name: "get_fx_rate", arguments: { currency: "EUR", on: "2026-11-20" } },
        ISDOC_UUID,
        untrustedHeaders,
      );
      expect(firstCall.res.status).toBe(200);
      expect(firstCall.json["id"]).toBe(ISDOC_UUID);
      const firstId = firstCall.res.headers.get("x-request-id");
      expect(firstId).toMatch(UUID_V4);
      expect(firstId).not.toBe(ISDOC_UUID);

      // 4. Reusing identical untrusted headers yields distinct trusted requestId & traceId.
      const secondCall = await mcp.rpc(
        grant.token,
        "tools/call",
        { name: "get_fx_rate", arguments: { currency: "EUR", on: "2026-11-20" } },
        ISDOC_UUID,
        untrustedHeaders,
      );
      expect(secondCall.res.status).toBe(200);
      expect(secondCall.json["id"]).toBe(ISDOC_UUID);
      const secondId = secondCall.res.headers.get("x-request-id");
      expect(secondId).toMatch(UUID_V4);
      expect(secondId).not.toBe(ISDOC_UUID);
      expect(secondId).not.toBe(firstId);

      // 5. MCP confirmation denied before admission emits safe request_outcome without leaking token.
      const deniedConfirm = await mcp.rpc(
        grant.token,
        "tools/call",
        {
          name: "issue_document",
          arguments: {
            from: { draft: "01900000-0000-7000-8000-000000000099", revision: 1 },
            confirm: true,
            confirmationToken: `mcpc_${ISDOC_UUID}`,
          },
        },
        ISDOC_UUID,
        untrustedHeaders,
      );
      expect(deniedConfirm.res.status).toBe(200);
      const deniedId = deniedConfirm.res.headers.get("x-request-id");
      expect(deniedId).toMatch(UUID_V4);

      expect(telemetry.findLeakedSentinels([ISDOC_UUID, ISDOC_COMPACT])).toEqual([]);

      const unauthDiag = Arr.findFirst(telemetry.diagnostics, (d) => d.requestId === unauthId).pipe(
        Option.getOrUndefined,
      );
      expect(unauthDiag).toMatchObject({
        channel: "mcp",
        route: "/mcp",
        failureClass: "unauthorized",
        reason: "missing",
        status: 401,
        observationSource: "mcp_transport",
      });

      const methodDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === badMethodId,
      ).pipe(Option.getOrUndefined);
      expect(methodDiag).toMatchObject({
        channel: "mcp",
        route: "/mcp",
        failureClass: "method_not_allowed",
        status: 405,
        observationSource: "mcp_transport",
      });

      const confirmDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === deniedId,
      ).pipe(Option.getOrUndefined);
      expect(confirmDiag).toMatchObject({
        channel: "mcp",
        route: "/mcp",
        failureClass: "confirmation_denied",
        reason: "mcp.confirmation_invalid",
        commitCertainty: "none",
        observationSource: "mcp_transport",
      });

      // Verify both admitted tool calls logged distinct trusted requestIds and traceIds.
      const errorLogs = Arr.filter(
        telemetry.logEntries(),
        (entry) => entry["severity"] === "ERROR",
      );
      expect(errorLogs).toHaveLength(2);
      expect(errorLogs[0]?.["requestId"]).toBe(firstId);
      expect(errorLogs[1]?.["requestId"]).toBe(secondId);
      expect(errorLogs[0]?.["logging.googleapis.com/trace"]).not.toBe(
        errorLogs[1]?.["logging.googleapis.com/trace"],
      );
    } finally {
      await mcp.dispose();
    }
  });

  test("links trace and requestId only when intermediary origin secret is cryptographically verified", async () => {
    const telemetry = captureTelemetry();
    const secret = "edge-origin-secret-verified";
    const verifiedRequestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const verifiedTraceId = "abcdef0123456789abcdef0123456789";

    const app = makeHarness({
      logger: telemetry.layer,
      config: {
        edge: {
          provider: "cloudflare",
          originSecret: Redacted.make(secret),
        },
      },
    });
    try {
      // Unverified request without X-Origin-Secret gets 403, fresh trusted requestId, and safe diagnostic.
      const spoofed = await app.fetch("/api/v1/workspaces", {
        headers: { ...untrustedHeaders, [ORIGIN_SECRET_HEADER]: "wrong-secret" },
      });
      expect(spoofed.status).toBe(403);
      const spoofedId = spoofed.headers.get("x-request-id");
      expect(spoofedId).toMatch(UUID_V4);
      expect(spoofedId).not.toBe(ISDOC_UUID);

      const spoofedDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === spoofedId,
      ).pipe(Option.getOrUndefined);
      expect(spoofedDiag).toMatchObject({
        failureClass: "origin_secret_rejected",
        reason: "origin_secret_rejected",
        status: 403,
        operation: "myWorkspaces.listMine",
        route: "<unmatched>",
        commitCertainty: "none",
        observationSource: "ingress",
      });
      expect(telemetry.findLeakedSentinels([ISDOC_UUID, ISDOC_COMPACT])).toEqual([]);

      // Verified intermediary request with valid X-Origin-Secret links verified requestId & Cloud Trace.
      const verified = await app.fetch("/api/v1/workspaces", {
        headers: {
          [ORIGIN_SECRET_HEADER]: secret,
          "x-request-id": verifiedRequestId,
          "x-cloud-trace-context": `${verifiedTraceId}/74;o=1`,
        },
      });
      expect(verified.status).toBe(401);
      expect(verified.headers.get("x-request-id")).toBe(verifiedRequestId);

      const verifiedDiag = Arr.findFirst(
        telemetry.diagnostics,
        (d) => d.requestId === verifiedRequestId,
      ).pipe(Option.getOrUndefined);
      expect(verifiedDiag).toMatchObject({
        requestId: verifiedRequestId,
        traceId: verifiedTraceId,
        failureClass: "unauthorized",
        status: 401,
      });

      const verifiedSpan = Arr.findFirst(
        telemetry.spans,
        (s) =>
          s.name === "http.request" && s.attributes.get("http.request.id") === verifiedRequestId,
      ).pipe(Option.getOrUndefined);
      expect(verifiedSpan?.traceId).toBe(verifiedTraceId);
    } finally {
      await app.dispose();
    }
  });

  test("preserves matched http.route and RequestLogContext.requestId through the full middleware stack", async () => {
    const telemetry = captureTelemetry();
    const observedRequestIds: Array<string | undefined> = [];
    const routes = Layer.mergeAll(
      RequestIdsLive,
      CorsLive,
      MobileVersionLive,
      HttpRouter.use((router) =>
        router.add(
          "GET",
          "/api/v1/items/:itemId",
          Effect.gen(function* () {
            const logContext = yield* RequestLogContext;
            observedRequestIds.push(logContext?.requestId);
            return HttpServerResponse.empty({ status: 200 });
          }),
        ),
      ),
    ).pipe(Layer.provide(HttpConfigTest({ corsOrigins: ["https://kvitbit.test"] })));

    const server = HttpRouter.serve(routes, {
      disableLogger: true,
      disableListenLog: true,
      middleware: (handle) => handle.pipe(HttpMiddleware.logger, withRequestLogging),
    }).pipe(
      Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
      Layer.provide(telemetry.layer),
    );

    const responseRequestId = await Effect.runPromise(
      Effect.gen(function* () {
        const services = yield* server.pipe(Layer.merge(FetchHttpClient.layer), Layer.build);
        return yield* HttpServer.addressFormattedWith(
          Effect.fnUntraced(function* (address) {
            const res = yield* HttpClient.get(`${address}/api/v1/items/${ISDOC_UUID}`, {
              headers: untrustedHeaders,
            }).pipe(Effect.provideService(Tracer.Tracer, Tracer.nativeTracer));
            expect(res.status).toBe(200);
            return res.headers["x-request-id"];
          }),
        ).pipe(Effect.provideContext(services));
      }).pipe(Effect.scoped),
    );

    expect(responseRequestId).toMatch(UUID_V4);
    expect(responseRequestId).not.toBe(ISDOC_UUID);
    expect(observedRequestIds).toEqual([responseRequestId]);

    const responseLog = Arr.findFirst(
      telemetry.logEntries(),
      (entry) => entry["message"] === "Sent HTTP response",
    ).pipe(Option.getOrUndefined);
    expect(responseLog).toMatchObject({
      requestId: responseRequestId,
      annotations: { "http.route": "/api/v1/items/:itemId" },
    });
    expect(telemetry.findLeakedSentinels([ISDOC_UUID, ISDOC_COMPACT])).toEqual([]);
  });

  test("exhaustively classifies every declared CoreError and EdgeError and falls back safely at the boundary", () => {
    const samples: ReadonlyArray<DeclaredFailure> = [
      NotFound.make({ entity: "Document", id: "private-entity-id" }),
      Forbidden.make({ action: "document.issue" }),
      Invalid.make({
        issues: [
          {
            path: ["lines", 0],
            code: "request.malformed",
            params: { secretValue: "private-param-sentinel" },
          },
        ],
      }),
      Conflict.make({ reason: "duplicate", detail: "bank_movement.duplicate_target" }),
      Unavailable.make({ dependency: "exchange_rates", retryAfterSeconds: 30 }),
      Unauthorized.make({ reason: "expired" }),
      InvalidBotProof.make(),
      OriginRejected.make(),
      PreconditionFailed.make({ currentRevision: 7 }),
      PayloadTooLarge.make({ limitBytes: 1024 }),
      PreconditionRequired.make(),
      RateLimited.make({ retryAfterSeconds: 15 }),
    ];

    expect(Arr.map(samples, (sample) => sample._tag)).toEqual([...DECLARED_FAILURE_TAGS]);

    for (const sample of samples) {
      const direct = classifyDeclaredFailure(sample);
      const boundary = classifyBoundaryFailure(sample);
      expect(boundary).toEqual(direct);
      expect(direct.failureClass).not.toBe("unknown");
      expect(encodeJson(direct)).not.toContain("private-");
    }

    const unavailable = classifyDeclaredFailure(Unavailable.make({ dependency: "exchange_rates" }));
    expect(unavailable).toMatchObject({
      failureClass: "unavailable",
      dependency: "exchange_rates",
      commitCertainty: "unknown",
    });

    // Safe unknown fallback at the boundary never leaks raw error text or SQL.
    for (const unknownInput of [
      new Error("SELECT * FROM invoices WHERE number = 'private-sql-sentinel'"),
      { _tag: "UnexpectedFailure", detail: "private-detail-sentinel" },
      "private-string-sentinel",
      null,
      undefined,
    ]) {
      const classified = classifyBoundaryFailure(unknownInput);
      expect(classified).toEqual({
        failureClass: "unknown",
        reason: "unknown",
        commitCertainty: "unknown",
        recommendedAction: "contact_support",
      });
      expect(encodeJson(classified)).not.toContain("private-");
    }
  });

  test("enforces privacy boundary allowlist, metric label safety, deduplication, and sink failure isolation", async () => {
    const sentinels = [
      "private-xml-content",
      "private-invoice-file.isdoc",
      "private-customer-name",
      "private-ico-12345678",
      "private-doc-20260001",
      "private-amount-99999",
      "private-request-key",
      "private-payload-hash",
      "private-raw-url",
      "private-exception-text",
      "private-sql-query",
      "private-warning-text",
      ISDOC_UUID,
    ];

    // Extra non-allowlisted fields are dropped at serialization.
    const dirtyInput = {
      eventId: "attempt_terminal:req-1",
      eventKind: "attempt_terminal" as const,
      serviceRevision: "rev-42",
      channel: "web" as const,
      provider: "fakturoid",
      operation: "imports.execute",
      route: "/api/v1/workspaces/:workspaceId/imports/execute",
      requestId: "11111111-2222-4333-8444-555555555555",
      traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      attemptId: "att_server_issued_01",
      observationSource: "coordinator" as const,
      failureClass: "conflict" as const,
      reason: "duplicate",
      commitCertainty: "confirmed" as const,
      recommendedAction: "reconcile" as const,
      skipReasons: {
        "contact.invalid_ico": 2,
        "private warning text with spaces": 5,
      },
      // Injected private fields that MUST be stripped by allowlist serialization:
      xml: sentinels[0],
      filename: sentinels[1],
      customerName: sentinels[2],
      registrationNumber: sentinels[3],
      documentNumber: sentinels[4],
      amount: sentinels[5],
      requestKey: sentinels[6],
      payloadHash: sentinels[7],
      rawUrl: sentinels[8],
      exceptionText: sentinels[9],
      sql: sentinels[10],
      warningText: sentinels[11],
      rpcId: sentinels[12],
    };

    const serialized = serializeDiagnosticRecord(dirtyInput);
    const serializedJson = encodeJson(serialized);
    for (const sentinel of sentinels) {
      expect(serializedJson).not.toContain(sentinel);
    }
    expect(serialized.skipReasons).toEqual({ "contact.invalid_ico": 2 });

    // Metric labels keep references strictly out of labels.
    const labels = metricLabelsForDiagnostic(serialized);
    expect(labels).toEqual({
      eventKind: "attempt_terminal",
      channel: "web",
      operation: "imports.execute",
      observationSource: "coordinator",
      failureClass: "conflict",
      reason: "duplicate",
      dependency: "none",
      statusClass: "none",
    });
    expect(encodeJson(labels)).not.toContain(serialized.requestId);
    expect(encodeJson(labels)).not.toContain(serialized.traceId ?? "");
    expect(encodeJson(labels)).not.toContain(serialized.attemptId ?? "");
    expect(encodeJson(labels)).not.toContain(serialized.eventId);

    // Generic log redaction also scrubs untrusted correlation headers, handles, and export fields.
    const sanitizedGeneric = encodeJson(
      sanitizeLogValue({
        "x-request-id": ISDOC_UUID,
        "x-cloud-trace-context": `${ISDOC_COMPACT}/1;o=1`,
        traceparent: `00-${ISDOC_COMPACT}-000000000000004a-01`,
        baggage: `k=${ISDOC_UUID}`,
        rpcId: ISDOC_UUID,
        lookupHandle: ISDOC_UUID,
        idempotencyKey: "private-request-key",
        payloadHash: "private-payload-hash",
        xml: "<Invoice>private-xml</Invoice>",
        warningText: "private-warning-text",
      }),
    );
    expect(sanitizedGeneric).not.toContain(ISDOC_UUID);
    expect(sanitizedGeneric).not.toContain(ISDOC_COMPACT);
    expect(sanitizedGeneric).not.toContain("private-");
    expect(redactLogText(`https://kvitbit.test/api/v1/imports?handle=${ISDOC_UUID}`)).toBe(
      "[REDACTED]",
    );

    // Deduplication by eventId emits once.
    const captured: Array<SerializedDiagnosticRecord> = [];
    const dedupeSink = makeDeduplicatingSink({
      inner: {
        emit: (record) =>
          Effect.sync(() => {
            captured.push(record);
          }),
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* emitDiagnostic({
          eventId: "dup-event-1",
          eventKind: "attempt_started",
          operation: "imports.execute",
          observationSource: "coordinator",
        });
        yield* emitDiagnostic({
          eventId: "dup-event-1",
          eventKind: "attempt_started",
          operation: "imports.execute",
          observationSource: "coordinator",
        });
      }).pipe(Effect.provideService(DiagnosticSink, dedupeSink)),
    );
    expect(captured).toHaveLength(1);

    // Failing / throwing diagnostic sink NEVER fails the caller or HTTP request.
    const failingSink = {
      emit: () => Effect.fail(DiagnosticSinkError.make({ reason: "sink_offline" })),
    };
    const throwingSink = {
      emit: () => {
        throw new Error("sync sink explosion");
      },
    };
    for (const badSink of [failingSink, throwingSink]) {
      const app = makeHarness({
        logger: Layer.succeed(DiagnosticSink, badSink),
      });
      try {
        const res = await app.fetch("/api/v1/workspaces");
        expect(res.status).toBe(401);
        expect(res.headers.get("x-request-id")).toMatch(UUID_V4);
      } finally {
        await app.dispose();
      }
    }
  });

  test("never logs raw defect text on HTTP/MCP defects, avoids pre-admission events on admitted failures, and preserves explicit requestId on default-sink reconciliation events", async () => {
    // 1. HTTP catchDefect never logs raw defect text or ISDOC UUID.
    const defectTelemetry = captureTelemetry();
    const defectSentinel = `private-defect-sentinel-${ISDOC_UUID}`;
    const defectRoutes = Layer.merge(
      RequestIdsLive,
      HttpRouter.add("GET", "/api/v1/boom", Effect.die(new Error(defectSentinel))),
    ).pipe(Layer.provideMerge(defectTelemetry.layer));
    const defectApp = HttpRouter.toWebHandler(defectRoutes, { disableLogger: true });
    try {
      const res = await defectApp.handler(
        new Request("https://kvitbit.test/api/v1/boom", { headers: untrustedHeaders }),
      );
      expect(res.status).toBe(500);
      const resText = await res.text();
      expect(resText).not.toContain(defectSentinel);
      expect(resText).not.toContain(ISDOC_UUID);
      expect(
        defectTelemetry.findLeakedSentinels([defectSentinel, ISDOC_UUID, ISDOC_COMPACT]),
      ).toEqual([]);
      expect(defectTelemetry.logEntries()).toContainEqual(
        expect.objectContaining({
          severity: "ERROR",
          message: "Unhandled HTTP error",
          annotations: { event: "unhandled_http_defect", failureClass: "internal_error" },
        }),
      );
    } finally {
      await defectApp.dispose();
    }

    // 2. Admitted API 404 NotFound and 503 Unavailable do NOT emit pre-admission request_outcome.
    const admittedTelemetry = captureTelemetry();
    const app = makeHarness({ logger: admittedTelemetry.layer, fixings: [] });
    try {
      const owner = app.addUser("Admitted Owner");
      const { workspaceId } = await app.createWorkspace(owner);
      const missingDoc = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/documents/01900000-0000-7000-8000-000000000999`,
        { headers: as.mobile(owner) },
      );
      expect(missingDoc.status).toBe(404);
      const missingId = missingDoc.headers.get("x-request-id");

      const fxDown = await app.fetch(
        `/api/v1/workspaces/${workspaceId}/fx-rates/EUR?on=2026-11-20`,
        { headers: as.mobile(owner) },
      );
      expect(fxDown.status).toBe(503);
      const fxId = fxDown.headers.get("x-request-id");

      const preAdmissionEvents = Arr.filter(
        admittedTelemetry.diagnostics,
        (d) =>
          d.eventKind === "request_outcome" && (d.requestId === missingId || d.requestId === fxId),
      );
      expect(preAdmissionEvents).toEqual([]);
    } finally {
      await app.dispose();
    }

    // 3. Default log sink preserves explicit trusted requestId on reconciliation events.
    const reconLines: Array<string> = [];
    const defaultSinkLogger = Logger.layer([
      makeServerLogger({
        format: "json",
        projectId: "example-project",
        write: (line) => reconLines.push(line),
      }),
    ]);
    const originalAttemptRequestId = "22222222-3333-4444-8555-666666666666";
    const activeHttpRequestId = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";

    await Effect.runPromise(
      Effect.gen(function* () {
        // Background reconciliation (no active RequestLogContext): promoted to top-level requestId.
        yield* emitDiagnostic({
          eventId: "reconcile-bg-1",
          eventKind: "attempt_reconciled",
          operation: "imports.reconcile",
          requestId: originalAttemptRequestId,
          attemptId: "att_reconciled_01",
          observationSource: "reconciliation",
          commitCertainty: "confirmed",
          recommendedAction: "none",
        });
        // In-request reconciliation (different active RequestLogContext): preserves attemptRequestId.
        yield* emitDiagnostic({
          eventId: "reconcile-req-2",
          eventKind: "attempt_reconciled",
          operation: "imports.reconcile",
          requestId: originalAttemptRequestId,
          attemptId: "att_reconciled_02",
          observationSource: "reconciliation",
          commitCertainty: "confirmed",
          recommendedAction: "none",
        }).pipe(
          Effect.provideService(RequestLogContext, {
            requestId: activeHttpRequestId,
            trace: undefined,
          }),
        );
      }).pipe(Effect.provide(defaultSinkLogger)),
    );

    const reconLogs = Arr.map(reconLines, (line) => decodeLogEntry(line));
    expect(reconLogs).toHaveLength(2);
    expect(reconLogs[0]).toMatchObject({
      requestId: originalAttemptRequestId,
      annotations: {
        event: "diagnostic.attempt_reconciled",
        attemptId: "att_reconciled_01",
      },
    });
    expect(reconLogs[1]).toMatchObject({
      requestId: activeHttpRequestId,
      annotations: {
        event: "diagnostic.attempt_reconciled",
        attemptId: "att_reconciled_02",
        attemptRequestId: originalAttemptRequestId,
      },
    });
  });
});
