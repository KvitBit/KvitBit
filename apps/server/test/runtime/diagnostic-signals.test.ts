import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Metric from "effect/Metric";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  classifyBoundaryFailure,
  DIAGNOSTIC_SIGNAL_EVENT,
  type DiagnosticSignal,
  DiagnosticSignalSink,
  DiagnosticSink,
  DiagnosticSinkError,
  diagnosticEventsMetric,
  diagnosticSignalsMetric,
  emitDiagnostic,
  emitDiagnosticSignal,
  emitMissingTerminalEvidence,
  makeDeduplicatingSink,
  metricLabelsForDiagnostic,
  type SerializedDiagnosticRecord,
  serializeDiagnosticRecord,
  serializeDiagnosticSignal,
} from "../../src/logging/diagnostics";
import { makeServerLogger } from "../../src/logging/logger";
import { as, json, makeHarness } from "../http/harness";

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const decodeLogEntry = Fn.flow(
  Schema.decodeResult(Schema.fromJsonString(Schema.JsonObject)),
  Result.getOrThrow,
);

const captureJsonLogs = () => {
  const lines: Array<string> = [];
  const layer = Logger.layer([
    makeServerLogger({
      format: "json",
      projectId: "example-project",
      write: (line) => lines.push(line),
    }),
  ]);
  return {
    lines,
    entries: () => Arr.map(lines, (line) => decodeLogEntry(line)),
    layer,
  };
};

describe("R5 independent diagnostic signals, sink outage isolation, and finalization fields", () => {
  test("accepts phase 'finalization' and operationStep 'import.finalize' across serializer and signals", async () => {
    const capturedSignals: Array<DiagnosticSignal> = [];
    const serialized = serializeDiagnosticRecord({
      eventId: "att_final_01:attempt_terminal",
      eventKind: "attempt_terminal",
      channel: "web",
      provider: "fakturoid",
      operation: "imports.execute",
      requestId: "11111111-2222-4333-8444-555555555555",
      attemptId: "att_final_01",
      phase: "finalization",
      operationStep: "import.finalize",
      failureClass: "unavailable",
      reason: "database",
      observationSource: "coordinator",
    });

    expect(serialized.phase).toBe("finalization");
    expect(serialized.operationStep).toBe("import.finalize");

    const emitted = await Effect.runPromise(
      emitMissingTerminalEvidence({
        operation: "imports.execute",
        provider: "fakturoid",
        channel: "web",
        phase: "finalization",
        observationSource: "coordinator",
        failureClass: "unavailable",
        reason: "import.finalize",
      }).pipe(
        Effect.provideService(DiagnosticSignalSink, {
          emit: (signal) =>
            Effect.sync(() => {
              capturedSignals.push(signal);
            }),
        }),
      ),
    );

    expect(emitted).toEqual({
      signal: "missing_terminal_evidence",
      eventKind: "attempt_unresolved",
      channel: "web",
      operation: "imports.execute",
      provider: "fakturoid",
      phase: "finalization",
      observationSource: "coordinator",
      failureClass: "unavailable",
      reason: "import.finalize",
    });
    expect(capturedSignals).toEqual([emitted]);
  });

  test("emits bounded independent signals for sink failures, throws, defects, and interrupts without leaking private data", async () => {
    const privateSecret = "private-sink-credential-0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const sinkCases = [
      [
        "sink_error",
        { emit: () => Effect.fail(DiagnosticSinkError.make({ reason: privateSecret })) },
      ],
      [
        "sink_threw",
        {
          emit: () => {
            throw new Error(privateSecret);
          },
        },
      ],
      ["sink_defect", { emit: () => Effect.die(new Error(privateSecret)) }],
      ["sink_interrupted", { emit: () => Effect.interrupt }],
    ] as const;

    for (const [expectedKind, badSink] of sinkCases) {
      const logs = captureJsonLogs();
      const record = await Effect.runPromise(
        emitDiagnostic({
          eventId: `evt-${expectedKind}`,
          eventKind: "attempt_terminal",
          channel: "web",
          provider: "fakturoid",
          operation: "imports.execute",
          attemptId: "att_sink_outage_01",
          phase: "finalization",
          operationStep: "import.finalize",
          observationSource: "coordinator",
        }).pipe(Effect.provide(logs.layer), Effect.provideService(DiagnosticSink, badSink)),
      );

      expect(record.eventKind).toBe("attempt_terminal");
      expect(record.phase).toBe("finalization");
      expect(record.operationStep).toBe("import.finalize");

      const signalLogs = Arr.filter(logs.entries(), (entry) => entry["severity"] === "ERROR");
      expect(signalLogs).toHaveLength(1);
      expect(signalLogs[0]).toMatchObject({
        severity: "ERROR",
        message: "Diagnostic signal: sink_delivery_failed",
        annotations: {
          event: DIAGNOSTIC_SIGNAL_EVENT,
          signal: "sink_delivery_failed",
          eventKind: "attempt_terminal",
          channel: "web",
          operation: "imports.execute",
          provider: "fakturoid",
          phase: "finalization",
          observationSource: "coordinator",
          failureClass: "none",
          reason: expectedKind,
          sinkFailure: expectedKind,
        },
      });
      const rawLogs = Arr.join(logs.lines, "");
      expect(rawLogs).not.toContain(privateSecret);
      expect(rawLogs).not.toContain("att_sink_outage_01");
      expect(rawLogs).not.toContain(`evt-${expectedKind}`);
    }
  });

  test("emits independent signals for unknown classifications and unresolved attempts even during sink outages", async () => {
    const logs = captureJsonLogs();
    const boundary = classifyBoundaryFailure(new Error("private-sql-constraint-detail"));
    expect(boundary.failureClass).toBe("unknown");

    const failingSink = {
      emit: () => Effect.fail(DiagnosticSinkError.make({ reason: "private-sink-down" })),
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* emitDiagnostic({
          eventId: "evt-unknown-1",
          eventKind: "operation_failure",
          channel: "mcp",
          provider: "idoklad",
          operation: "imports.execute",
          attemptId: "att_unknown_01",
          phase: "running",
          failureClass: boundary.failureClass,
          reason: boundary.reason,
          observationSource: "coordinator",
        });
        yield* emitDiagnostic({
          eventId: "evt-unresolved-1",
          eventKind: "attempt_unresolved",
          channel: "web",
          provider: "other",
          operation: "imports.execute",
          attemptId: "att_unresolved_01",
          phase: "unresolved",
          observationSource: "reconciliation",
        });
      }).pipe(Effect.provide(logs.layer), Effect.provideService(DiagnosticSink, failingSink)),
    );

    const signalEntries = Arr.filter(logs.entries(), (entry) => entry["severity"] === "ERROR");
    expect(signalEntries).toHaveLength(4);
    expect(signalEntries).toContainEqual(
      expect.objectContaining({
        annotations: expect.objectContaining({
          event: DIAGNOSTIC_SIGNAL_EVENT,
          signal: "sink_delivery_failed",
          eventKind: "operation_failure",
          sinkFailure: "sink_error",
        }),
      }),
    );
    expect(signalEntries).toContainEqual(
      expect.objectContaining({
        annotations: expect.objectContaining({
          event: DIAGNOSTIC_SIGNAL_EVENT,
          signal: "unknown_classification",
          eventKind: "operation_failure",
          provider: "idoklad",
          failureClass: "unknown",
          reason: "unknown",
        }),
      }),
    );
    expect(signalEntries).toContainEqual(
      expect.objectContaining({
        annotations: expect.objectContaining({
          event: DIAGNOSTIC_SIGNAL_EVENT,
          signal: "sink_delivery_failed",
          eventKind: "attempt_unresolved",
          sinkFailure: "sink_error",
        }),
      }),
    );
    expect(signalEntries).toContainEqual(
      expect.objectContaining({
        annotations: expect.objectContaining({
          event: DIAGNOSTIC_SIGNAL_EVENT,
          signal: "attempt_unresolved",
          eventKind: "attempt_unresolved",
          provider: "other",
          phase: "unresolved",
          reason: "lease_expired",
        }),
      }),
    );

    const raw = Arr.join(logs.lines, "");
    expect(raw).not.toContain("private-");
    expect(raw).not.toContain("att_unknown_01");
    expect(raw).not.toContain("att_unresolved_01");
  });

  test("scrubs references and private fields from signal serializer, metric labels, and Effect metrics even if both sinks fail", async () => {
    const uuidSentinel = "0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const hexSentinel = "abcdef0123456789abcdef0123456789";

    const dirtySignalInput = {
      signal: "missing_terminal_evidence" as const,
      eventKind: "attempt_unresolved" as const,
      channel: "web" as const,
      operation: uuidSentinel,
      provider: "private-customer-provider",
      phase: "private-phase",
      observationSource: "reconciliation" as const,
      reason: hexSentinel,
      attemptId: "att_private_01",
      requestId: uuidSentinel,
      customerName: "Private Customer s.r.o.",
    };
    const dirtySignal = serializeDiagnosticSignal(dirtySignalInput);

    expect(dirtySignal).toEqual({
      signal: "missing_terminal_evidence",
      eventKind: "attempt_unresolved",
      channel: "web",
      operation: "unknown",
      provider: "unknown",
      phase: "unknown",
      observationSource: "reconciliation",
      failureClass: "none",
      reason: "none",
    });
    expect(encodeJson(dirtySignal)).not.toContain(uuidSentinel);
    expect(encodeJson(dirtySignal)).not.toContain(hexSentinel);
    expect(encodeJson(dirtySignal)).not.toContain("Private");

    const dirtyLabels = metricLabelsForDiagnostic(
      serializeDiagnosticRecord({
        eventId: `evt:${uuidSentinel}`,
        eventKind: "operation_failure",
        operation: uuidSentinel,
        reason: hexSentinel,
        requestId: uuidSentinel,
        traceId: hexSentinel,
        attemptId: "att_private_02",
        observationSource: "coordinator",
      }),
    );
    expect(dirtyLabels.operation).toBe("unknown");
    expect(dirtyLabels.reason).toBe("none");

    // Even when BOTH DiagnosticSink and DiagnosticSignalSink throw/fail, metrics record and caller succeeds.
    const throwingSignalSink = {
      emit: () => {
        throw new Error("private-signal-sink-crash");
      },
    };
    const defectSink = {
      emit: () => Effect.die(new Error("private-main-sink-defect")),
    };

    const snapshot = await Effect.runPromise(
      Effect.gen(function* () {
        yield* emitDiagnostic({
          eventId: "evt-both-broken-1",
          eventKind: "attempt_terminal",
          channel: "api",
          provider: "fakturoid",
          operation: "imports.execute",
          requestId: uuidSentinel,
          traceId: hexSentinel,
          attemptId: "att_both_broken_01",
          phase: "finalization",
          operationStep: "import.finalize",
          failureClass: "unknown",
          reason: "unknown",
          observationSource: "coordinator",
        });
        yield* emitDiagnosticSignal({
          signal: "missing_terminal_evidence",
          eventKind: "attempt_unresolved",
          operation: "imports.execute",
          provider: "fakturoid",
          phase: "finalization",
          observationSource: "coordinator",
          reason: "import.finalize",
        });
        return yield* Metric.snapshot;
      }).pipe(
        Effect.provideService(DiagnosticSink, defectSink),
        Effect.provideService(DiagnosticSignalSink, throwingSignalSink),
      ),
    );

    const eventSnapshots = Arr.filter(snapshot, (m) => m.id === diagnosticEventsMetric.id);
    const signalSnapshots = Arr.filter(snapshot, (m) => m.id === diagnosticSignalsMetric.id);
    expect(eventSnapshots.length).toBeGreaterThan(0);
    expect(signalSnapshots.length).toBeGreaterThanOrEqual(3);

    const serializedMetrics = encodeJson([...eventSnapshots, ...signalSnapshots]);
    expect(serializedMetrics).not.toContain(uuidSentinel);
    expect(serializedMetrics).not.toContain(hexSentinel);
    expect(serializedMetrics).not.toContain("att_both_broken_01");
    expect(serializedMetrics).not.toContain("evt-both-broken-1");
    expect(serializedMetrics).not.toContain("private-");
  });

  test("makeDeduplicatingSink clears failed eventId so retries succeed while deduplicating delivered events", async () => {
    let attempts = 0;
    const delivered: Array<SerializedDiagnosticRecord> = [];
    const sink = makeDeduplicatingSink({
      inner: {
        emit: (record) => {
          attempts++;
          if (attempts === 1) throw new Error("transient sync throw");
          if (attempts === 2) return Effect.fail(DiagnosticSinkError.make({ reason: "transient" }));
          return Effect.sync(() => {
            delivered.push(record);
          });
        },
      },
    });

    const signals: Array<DiagnosticSignal> = [];
    const input = {
      eventId: "retryable-event-1",
      eventKind: "attempt_started" as const,
      operation: "imports.execute",
      provider: "other",
      observationSource: "coordinator" as const,
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* emitDiagnostic(input);
        yield* emitDiagnostic(input);
        yield* emitDiagnostic(input);
        yield* emitDiagnostic(input);
      }).pipe(
        Effect.provideService(DiagnosticSink, sink),
        Effect.provideService(DiagnosticSignalSink, {
          emit: (signal) =>
            Effect.sync(() => {
              signals.push(signal);
            }),
        }),
      ),
    );

    expect(delivered).toHaveLength(1);
    expect(attempts).toBe(3);
    expect(Arr.map(signals, (s) => s.sinkFailure)).toEqual(["sink_defect", "sink_error"]);
  });

  test("HTTP import succeeds and emits bounded independent signal during DiagnosticSink outage", async () => {
    const privateCustomer = "Novak Private s.r.o.";
    const payload = {
      provider: "other",
      files: [
        {
          name: "private-contacts.csv",
          content: `name;ico;email\n${privateCustomer};27082440;info@novak.cz`,
        },
      ],
    };

    const outageSinks = [
      [
        "sink_error",
        { emit: () => Effect.fail(DiagnosticSinkError.make({ reason: "private-outage" })) },
      ],
      [
        "sink_threw",
        {
          emit: () => {
            throw new Error("private-sync-outage");
          },
        },
      ],
      ["sink_defect", { emit: () => Effect.die(new Error("private-defect-outage")) }],
    ] as const;

    for (const [expectedKind, badSink] of outageSinks) {
      const logs = captureJsonLogs();
      const h = makeHarness({
        logger: Layer.merge(logs.layer, Layer.succeed(DiagnosticSink, badSink)),
      });
      try {
        const owner = h.addUser("Olga");
        const caller = await h.createWorkspace(owner);
        const response = await h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/execute`, {
          ...json(payload),
          method: "POST",
          headers: { ...as.mobile(owner), "content-type": "application/json" },
        });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject({
          outcome: { state: "completed", committed: 1, fulfilled: 1 },
        });

        const signalLogs = Arr.filter(
          logs.entries(),
          (entry) =>
            entry["severity"] === "ERROR" &&
            Str.includes("Diagnostic signal: sink_delivery_failed")(String(entry["message"] ?? "")),
        );
        expect(signalLogs.length).toBeGreaterThanOrEqual(2);
        for (const entry of signalLogs) {
          expect(entry).toMatchObject({
            severity: "ERROR",
            annotations: {
              event: DIAGNOSTIC_SIGNAL_EVENT,
              signal: "sink_delivery_failed",
              operation: "imports.execute",
              provider: "other",
              reason: expectedKind,
              sinkFailure: expectedKind,
            },
          });
        }
        const raw = Arr.join(logs.lines, "");
        expect(raw).not.toContain(privateCustomer);
        expect(raw).not.toContain("private-contacts.csv");
        expect(raw).not.toContain("private-outage");
        expect(raw).not.toContain("private-sync-outage");
        expect(raw).not.toContain("private-defect-outage");
      } finally {
        await h.dispose();
      }
    }
  }, 30_000);
});
