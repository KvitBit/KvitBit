import { expect, test } from "bun:test";
import { fromAccessToken } from "@distilled.cloud/gcp/Credentials";
import {
  WORKER_DIAGNOSTIC_LOG_ID_ENV,
  WORKER_DIAGNOSTIC_RESOURCE_TYPE,
  workerDiagnosticLogId,
  workerDiagnosticLogName,
} from "@kvitbit/config-contract";
import {
  Conflict,
  type MemberCaller,
  Unavailable,
  UserId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { ImportWrite, witnessCommit } from "../../src/imports/commit";
import { coordinate } from "../../src/imports/coordinator";
import { admit, journal, lookup, prepare } from "../../src/imports/journal";
import { ImportLeaseWakeups } from "../../src/imports/reconciliation";
import {
  makeCloudLoggingDiagnosticLayers,
  WorkerCloudLoggingDiagnosticsLive,
} from "../../src/logging/cloudLogging";
import { DiagnosticSignalSink, emitDiagnostic } from "../../src/logging/diagnostics";
import { col } from "../../src/persistence/table";
import { ImportLeaseExpiryWorkflow, importLeaseExpiryLayer } from "../../src/runtime/workflows";
import { ImportLeaseWakeupsLive } from "../../src/wiring/workflows";
import { runStore, seedWorkspace } from "./support";

const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = yield* seedWorkspace;
  const caller: MemberCaller = {
    _tag: "Member",
    role: "owner",
    scopes: "all",
    workspaceId,
    userId: UserId.make(SecureRandom.uuidV7Unsafe()),
    locale: "cs",
    channel: "web",
    client: null,
  };
  const source = {
    provider: "other" as const,
    files: [{ name: "private", content: "sensitive sentinel" }],
  };
  const { handle } = yield* prepare(sql, caller, source, ["document.issue"]);
  return { sql, caller, input: { ...source, handle } };
});
const PAYMENT_ID = "0190a000-0000-7000-8000-0000000000f1";
const DOCUMENT_ID = "0190a000-0000-7000-8000-0000000000d1";
const audited = (action: string) => ({
  action,
  subject: { entity: "Document" as const, id: DOCUMENT_ID },
  changes: [{ path: "payment", before: null, after: { id: PAYMENT_ID } }],
});
const started = {
  kind: "document",
  ordinal: 1,
  disposition: "in_progress",
  operation: "document.issue",
  effect: "started",
  key: "private-key",
} as const;
test(
  "a crash after the transaction preserves proof and fences late writes",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        const commit = sql
          .withTransaction(witnessCommit(sql, caller.workspaceId))
          .pipe(Effect.provideService(ImportWrite, log.write));
        yield* commit;
        const running = yield* lookup(sql, caller, input.handle);
        expect(running).toMatchObject({
          committed: 1,
          unknown: 0,
          state: "running",
        });
        const concurrent = yield* Effect.flip(admit(sql, caller, input, []));
        expect(concurrent).toMatchObject({
          _tag: "Conflict",
        });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const expired = yield* lookup(sql, caller, input.handle);
        expect(expired).toMatchObject({
          state: "unresolved",
          action: "reconcile",
          committed: 1,
          unknown: 0,
        });
        const fenced = yield* Effect.flip(commit);
        expect(fenced).toMatchObject({ _tag: "StoreUnavailable" });
        const stale = yield* Effect.flip(log.finish());
        expect(stale).toMatchObject({ _tag: "Conflict" });
        const fresh = yield* prepare(sql, caller, input, []);
        const blocked = yield* Effect.flip(admit(sql, caller, { ...input, ...fresh }, []));
        expect(blocked).toMatchObject({
          _tag: "Conflict",
        });
      }),
    ),
  30000,
);
test(
  "fatal edit after issuance leaves the invoice stopped and preserves conflict evidence",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], (observe) =>
            Effect.gen(function* () {
              yield* observe(started);
              yield* observe({ ...started, effect: "committed" });
              yield* observe({ ...started, operation: "document.edit", key: "edit-key" });
              yield* observe({ ...started, operation: "document.edit", effect: "rejected" });
              return yield* Conflict.make({ reason: "duplicate" });
            }),
          ),
        );
        expect(error._tag).toBe("Conflict");
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          selected: 1,
          state: "stopped",
          stopped: 1,
          skipped: 0,
          committed: 1,
          unknown: 0,
          lastConfirmed: "document.issue",
          operation: "document.edit",
          reason: "duplicate",
        });
        expect(JSON.stringify(status)).not.toContain("private");
        yield* sql`create role responder_a`;
        yield* sql`create role responder_b`;
        yield* sql`grant execute on function public.import_diagnostics(uuid) to responder_a, responder_b`;
        yield* sql`set role responder_a`;
        const privileges =
          yield* sql`select has_table_privilege('import_events','select') as history,
          has_table_privilege('import_attempts','select') as attempts, has_table_privilege('import_effects','select') as claims`;
        expect(privileges).toEqual([{ history: false, attempts: false, claims: false }]);
        const [operator] =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        yield* sql`reset role`;
        yield* sql`set role responder_b`;
        const [second] =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        yield* sql`reset role`;
        expect(second).toEqual(operator);
        expect(operator).toMatchObject({
          evidence: {
            state: "stopped",
            reason: "duplicate",
            attemptId: status.attemptId,
            steps: [
              { operation: "document.issue", effect: "started" },
              { operation: "document.issue", effect: "committed" },
              { operation: "document.edit", effect: "started" },
              { operation: "document.edit", effect: "rejected" },
            ],
          },
        });
        expect(JSON.stringify(operator)).not.toContain("private");
        expect(JSON.stringify(operator)).not.toContain("edit-key");
        const revoked = yield* Effect.flip(lookup(sql, { ...caller, scopes: [] }, input.handle));
        expect(revoked).toMatchObject({ _tag: "Forbidden" });
        yield* sql`update import_attempts set updated_at=now()-interval '31 days'`;
        const unavailable =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        expect(unavailable).toEqual([{ evidence: null }]);
      }),
    ),
  30000,
);
test(
  "a missing acknowledgement stays unknown and preserves the actual dependency",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, [], (observe) =>
            Effect.andThen(
              observe(started),
              Effect.fail(Unavailable.make({ dependency: "exchange_rates", retryAfterSeconds: 7 })),
            ),
          ),
        );
        expect(error).toMatchObject({ dependency: "exchange_rates", retryAfterSeconds: 7 });
        const uncertain = yield* lookup(sql, caller, input.handle);
        expect(uncertain).toMatchObject({
          state: "stopped",
          reason: "exchange_rates",
          retryAfterSeconds: 7,
          action: "reconcile",
          unknown: 1,
        });
      }),
    ),
  30000,
);

test(
  "reconciliation preserves a fatal observation even when the worker never finalized",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        yield* log.observe({
          ...started,
          disposition: "stopped",
          effect: "rejected",
          reason: "conflict.duplicate",
        });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          state: "stopped",
          reason: "duplicate",
          failureClass: "Conflict",
          stopped: 1,
          committed: 0,
        });
        const stale = yield* Effect.flip(log.finish());
        expect(stale._tag).toBe("Conflict");
      }),
    ),
  30000,
);

test(
  "failed finalization preserves fulfilled items and a fatal stop",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        yield* sql`alter table import_attempts add constraint simulate_failure check (state <> 'completed')`;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], (observe) =>
            Effect.gen(function* () {
              yield* observe(started);
              yield* observe({ ...started, disposition: "fulfilled", effect: "committed" });
            }),
          ),
        );
        expect(error).toMatchObject({ _tag: "Unavailable", dependency: "database" });
        const stopped = yield* lookup(sql, caller, input.handle);
        expect(stopped).toMatchObject({
          state: "stopped",
          fulfilled: 1,
          committed: 1,
          stopped: 0,
          reason: "database",
          action: "support",
        });
      }),
    ),
  30000,
);

test(
  "an unexpected defect preserves uncertainty without storing the exception",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const result = yield* Effect.exit(
          coordinate(sql, caller, input, [], (observe) =>
            Effect.andThen(observe(started), Effect.die("private sentinel exception")),
          ),
        );
        expect(result._tag).toBe("Failure");
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          state: "stopped",
          failureClass: "Unexpected",
          reason: "unknown",
          unknown: 1,
          action: "reconcile",
        });
        const evidence = yield* sql`select public.import_diagnostics(${status.reference})`;
        expect(JSON.stringify([status, evidence])).not.toContain("private");
      }),
    ),
  30000,
);

test(
  "selected items survive process loss before the first operation starts",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe({ kind: "document", ordinal: 1, disposition: "pending" });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({ state: "unresolved", selected: 1, pending: 1 });
      }),
    ),
  30000,
);

test(
  "expiry reconciliation preserves the reported dependency retry delay",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        // This is the persisted shape produced by reportFatalFailure when Core
        // returns Unavailable with dependency=exchange_rates and retryAfterSeconds=7.
        yield* log.observe({
          ...started,
          disposition: "stopped",
          effect: "unknown",
          reason: "unavailable.exchange_rates",
          retryAfterSeconds: 7,
        });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          state: "stopped",
          reason: "exchange_rates",
          retryAfterSeconds: 7,
        });
      }),
    ),
  30000,
);

test(
  "failed finalization reports finalization as the failure phase after all rows succeed",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        yield* sql`alter table import_attempts add constraint review_finalization_failure check (state <> 'completed')`;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], (observe) =>
            Effect.gen(function* () {
              yield* observe(started);
              yield* observe({ ...started, effect: "committed", disposition: "fulfilled" });
            }),
          ),
        );
        const status = yield* lookup(sql, caller, input.handle);
        expect(error).toMatchObject({ _tag: "Unavailable", dependency: "database" });
        expect(status.lastConfirmed).toBe("document.issue");
        expect(status).toMatchObject({
          state: "stopped",
          phase: "finalization",
          operation: "import.finalize",
        });
        expect(status.itemKind).toBeUndefined();
        expect(status.itemOrdinal).toBeUndefined();
        const [operator] =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        expect(operator).toMatchObject({
          evidence: { state: "stopped", phase: "finalization", reason: "database" },
        });
      }),
    ),
  30000,
);

test(
  "a deliberate correction records its verified predecessor",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const failure = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], () =>
            Effect.fail(Conflict.make({ reason: "duplicate" })),
          ),
        );
        expect(failure).toMatchObject({ reason: "duplicate" });
        const previous = yield* lookup(sql, caller, input.handle);
        expect(previous.state).toBe("stopped");
        if (previous.attemptId === undefined) throw new Error("Missing attempt");
        const corrected = {
          ...input,
          predecessor: previous.attemptId,
          files: [{ name: "same.xml", content: "corrected input" }],
        };
        const denied = yield* Effect.flip(
          prepare(sql, { ...caller, userId: UserId.make(SecureRandom.uuidV7Unsafe()) }, corrected, [
            "document.issue",
          ]),
        );
        expect(denied._tag).toBe("Conflict");
        const { handle } = yield* prepare(sql, caller, corrected, ["document.issue"]);
        const admitted = yield* admit(sql, caller, { ...corrected, handle }, ["document.issue"]);
        expect(admitted.predecessor).toBe(previous.attemptId);
      }),
    ),
  30000,
);

test(
  "admission persists the full plan even if the worker never starts",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(
          sql,
          caller,
          {
            ...input,
            selection: [
              { kind: "document", ordinal: 0, disposition: "pending" },
              { kind: "payment", ordinal: 0, disposition: "pending" },
            ],
          },
          ["document.issue"],
        );
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const recovered = yield* lookup(sql, caller, input.handle);
        expect(recovered).toMatchObject({
          state: "unresolved",
          selected: 2,
          pending: 2,
        });
      }),
    ),
  30000,
);

test(
  "transaction proof counts generated documents even before acknowledgement",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        const payment = { ...started, kind: "payment", operation: "payment.record" } as const;
        yield* log.observe(payment);
        yield* sql
          .withTransaction(
            Effect.all(
              [
                witnessCommit(sql, caller.workspaceId, audited("payment.record")),
                witnessCommit(sql, caller.workspaceId, audited("document.issue")),
                witnessCommit(sql, caller.workspaceId, audited("document.taxDocument")),
              ],
              { concurrency: 1 },
            ),
          )
          .pipe(Effect.provideService(ImportWrite, log.write));
        const recovered = yield* lookup(sql, caller, input.handle);
        expect(recovered).toMatchObject({
          committed: 1,
          created: 2,
        });
        // The payment is the record, not the document it is audited on.
        const claims = yield* sql`select record_id from import_effects`;
        expect(claims).toEqual([{ record_id: PAYMENT_ID }]);
        yield* log.observe({
          ...payment,
          disposition: "fulfilled",
          effect: "committed",
          created: 2,
        });
        const complete = yield* log.finish();
        expect(complete).toMatchObject({ committed: 1, created: 2 });
      }),
    ),
  30000,
);

test(
  "a stopped attempt retains its private row report outside diagnostic evidence",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        const warning = {
          entity: "document",
          externalId: "private-id",
          message: "private-message",
          code: "document.invalid",
        } as const;
        yield* log.observe(started);
        yield* log.observe({ ...started, disposition: "skipped", effect: "rejected", warning });
        const stopped = yield* log.finish({ failureClass: "Unavailable", reason: "database" });
        expect(stopped.warnings).toEqual([warning]);
        const denied = yield* Effect.flip(lookup(sql, { ...caller, scopes: [] }, input.handle));
        expect(denied._tag).toBe("Forbidden");
        const diagnostic = yield* sql`select public.import_diagnostics(${id}) as evidence`;
        const events = yield* sql`select event from import_events where attempt=${id}`;
        expect(JSON.stringify([diagnostic, events])).not.toContain("private");
      }),
    ),
  30000,
);

test(
  "failed terminal persistence signals missing evidence without replacing the original failure",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        yield* sql`alter table import_attempts add constraint reject_stop check (state <> 'stopped')`;
        const signals: string[] = [];
        const error = yield* coordinate(sql, caller, input, [], () =>
          Effect.fail(Conflict.make({ reason: "duplicate" })),
        ).pipe(
          Effect.provideService(DiagnosticSignalSink, {
            emit: ({ signal }) =>
              Effect.sync(() => {
                signals.push(signal);
              }),
          }),
          Effect.flip,
        );
        expect(error).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
        expect(signals).toContain("missing_terminal_evidence");
        const status = yield* lookup(sql, caller, input.handle);
        expect(status.state).toBe("running");
      }),
    ),
  30000,
);

/** The lease wake on an in-memory engine; `signals` collects every diagnostic signal. */
const leaseWakes = (signals: string[]) =>
  importLeaseExpiryLayer.pipe(
    Layer.provideMerge(ImportLeaseWakeupsLive),
    Layer.provideMerge(WorkflowEngine.layerMemory),
    Layer.provideMerge(
      Layer.succeed(DiagnosticSignalSink, {
        emit: ({ signal }) =>
          Effect.sync(() => {
            signals.push(signal);
          }),
      }),
    ),
    Layer.provideMerge(TestClock.layer()),
  );

/** The attempt's stored lease, as the wake key formats it. */
const leaseOf = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      lease: string;
    }>`select ${sql.unsafe(col.instant("lease"))} from import_attempts where id=${id}`;
    if (row === undefined) return yield* Effect.die(new Error("Missing attempt"));
    return row.lease;
  });

/** Polls one lease wake until it is suspended in its sleep or complete. */
const awaitWake = (
  wake: { workspaceId: WorkspaceId; attemptId: string; dueAt: string },
  tag: "Suspended" | "Complete",
) =>
  Effect.gen(function* () {
    const executionId = yield* ImportLeaseExpiryWorkflow.executionId(wake);
    for (let wait = 0; wait < 300; wait++) {
      const result = yield* ImportLeaseExpiryWorkflow.poll(executionId);
      if (Option.isSome(result) && result.value._tag === tag) return result.value;
      yield* Effect.promise(() => Bun.sleep(10));
    }
    return yield* Effect.die(new Error(`lease wake did not reach ${tag}`));
  });

const wakeOutcome = (wake: { workspaceId: WorkspaceId; attemptId: string; dueAt: string }) =>
  Effect.flatMap(awaitWake(wake, "Complete"), (result) =>
    result._tag === "Complete" && Exit.isSuccess(result.exit)
      ? Effect.succeed(result.exit.value)
      : Effect.die(new Error("lease wake did not succeed")),
  );

/** Admits an attempt and arms its lease wake the way `coordinate` does. */
const admitWithWake = Effect.gen(function* () {
  const { sql, caller, input } = yield* fixture;
  const { id, lease } = yield* admit(sql, caller, input, []);
  // Align the engine clock with the database clock at admission (lease = now + 5 minutes).
  yield* TestClock.setTime(Date.parse(lease) - 5 * 60_000);
  const wake = { workspaceId: caller.workspaceId, attemptId: id, dueAt: lease };
  yield* (yield* ImportLeaseWakeups).schedule(wake);
  yield* awaitWake(wake, "Suspended");
  return { sql, caller, input, wake };
});

test("the lease wake flags a crashed worker once without a status request", () => {
  const signals: string[] = [];
  return runStore(
    Effect.gen(function* () {
      const { sql, wake } = yield* admitWithWake;
      // The worker died without renewing: its lease lapses before the wake fires.
      yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${wake.attemptId}`;
      yield* TestClock.adjust("6 minutes");
      const expired = yield* wakeOutcome(wake);
      expect(expired).toBe("expired");
      expect(signals).toEqual(["attempt_unresolved"]);
      const rows = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(rows).toEqual([{ state: "unresolved" }]);
    }).pipe(Effect.provide(leaseWakes(signals))),
  );
}, 30000);

test("a renewed lease re-arms the wake, which fences the worker once it stops renewing", () => {
  const signals: string[] = [];
  return runStore(
    Effect.gen(function* () {
      const { sql, wake } = yield* admitWithWake;
      // Progress renews the lease past the first wake.
      yield* sql`update import_attempts set lease=now()+interval '10 minutes' where id=${wake.attemptId}`;
      const renewed = { ...wake, dueAt: yield* leaseOf(wake.attemptId) };
      yield* TestClock.adjust("6 minutes");
      const first = yield* wakeOutcome(wake);
      expect(first).toBe("rescheduled");
      yield* awaitWake(renewed, "Suspended");
      const running = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(running).toEqual([{ state: "running" }]);
      expect(signals).toEqual([]);
      // The worker then crashes; the follow-up wake fences it at the renewed deadline.
      yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${wake.attemptId}`;
      yield* TestClock.adjust("6 minutes");
      const followUp = yield* wakeOutcome(renewed);
      expect(followUp).toBe("expired");
      expect(signals).toEqual(["attempt_unresolved"]);
      const rows = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(rows).toEqual([{ state: "unresolved" }]);
    }).pipe(Effect.provide(leaseWakes(signals))),
  );
}, 30000);

test("an early wake with an unchanged lease sleeps again in place and fences the worker once the lease lapses", () => {
  const signals: string[] = [];
  return runStore(
    Effect.gen(function* () {
      const { sql, wake } = yield* admitWithWake;
      // Database clock still trails the wake: lease deadline is unchanged and still in the future.
      yield* TestClock.adjust("6 minutes");
      yield* awaitWake(wake, "Suspended");
      const stillRunning = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(stillRunning).toEqual([{ state: "running" }]);
      expect(signals).toEqual([]);
      // Once the database clock passes the lease and the skew sleep finishes, the same execution fences it.
      yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${wake.attemptId}`;
      yield* TestClock.adjust("6 minutes");
      const outcome = yield* wakeOutcome(wake);
      expect(outcome).toBe("expired");
      expect(signals).toEqual(["attempt_unresolved"]);
      const rows = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(rows).toEqual([{ state: "unresolved" }]);
    }).pipe(Effect.provide(leaseWakes(signals))),
  );
}, 30000);

test("worker Cloud Logging ships attempt_unresolved diagnostics matching the worker alert metric filter", () => {
  const logId = workerDiagnosticLogId("kvitbit-prod");
  const CloudLoggingPayloadSchema = Schema.Struct({
    logName: Schema.String,
    resource: Schema.Struct({
      type: Schema.Literal(WORKER_DIAGNOSTIC_RESOURCE_TYPE),
      labels: Schema.Struct({ project_id: Schema.String }),
    }),
    entries: Schema.Array(
      Schema.Struct({
        severity: Schema.Literals(["INFO", "WARNING", "ERROR"]),
        jsonPayload: Schema.Struct({
          message: Schema.String,
          annotations: Schema.Record(Schema.String, Schema.Unknown),
        }),
      }),
    ),
  });
  type CapturedBody = typeof CloudLoggingPayloadSchema.Type;
  const captured: Array<{
    readonly url: string;
    readonly auth: string | undefined;
    readonly body: CapturedBody;
  }> = [];
  const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(CloudLoggingPayloadSchema));

  const cloudLoggingLayer = makeCloudLoggingDiagnosticLayers({
    projectId: "kvitbit-prod",
    logId,
  }).pipe(
    Layer.provide(
      fromAccessToken({ accessToken: Redacted.make("gcp-test-token"), project: "kvitbit-prod" }),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.gen(function* () {
            const raw =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            const body = yield* decodeBody(raw).pipe(Effect.orDie);
            captured.push({ url: request.url, auth: request.headers["authorization"], body });
            return HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }));
          }),
        ),
      ),
    ),
  );

  const workerWakes = importLeaseExpiryLayer.pipe(
    Layer.provideMerge(ImportLeaseWakeupsLive),
    Layer.provideMerge(WorkflowEngine.layerMemory),
    Layer.provideMerge(cloudLoggingLayer),
    Layer.provideMerge(TestClock.layer()),
  );

  return runStore(
    Effect.gen(function* () {
      const { sql, wake } = yield* admitWithWake;
      yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${wake.attemptId}`;
      yield* TestClock.adjust("6 minutes");
      const expired = yield* wakeOutcome(wake);
      expect(expired).toBe("expired");
      expect(captured).toHaveLength(2);
      for (const req of captured) {
        expect(req.url).toBe("https://logging.googleapis.com/v2/entries:write?alt=json");
        expect(req.auth).toBe("Bearer gcp-test-token");
        expect(req.body.logName).toBe(
          workerDiagnosticLogName({ projectId: "kvitbit-prod", logId }),
        );
        expect(req.body.resource).toEqual({
          type: WORKER_DIAGNOSTIC_RESOURCE_TYPE,
          labels: { project_id: "kvitbit-prod" },
        });
      }
      const attemptEvent = Option.getOrUndefined(
        Arr.findFirst(
          captured,
          (req) =>
            req.body.entries[0]?.jsonPayload.annotations["event"] ===
            "diagnostic.attempt_unresolved",
        ),
      );
      expect(attemptEvent?.body.entries[0]).toMatchObject({
        severity: "WARNING",
        jsonPayload: {
          annotations: {
            event: "diagnostic.attempt_unresolved",
            operation: "imports.execute",
            eventKind: "attempt_unresolved",
            phase: "unresolved",
          },
        },
      });
      const signalEvent = Option.getOrUndefined(
        Arr.findFirst(
          captured,
          (req) => req.body.entries[0]?.jsonPayload.annotations["event"] === "diagnostic_signal",
        ),
      );
      expect(signalEvent?.body.entries[0]).toMatchObject({
        severity: "ERROR",
        jsonPayload: {
          annotations: {
            event: "diagnostic_signal",
            signal: "attempt_unresolved",
            eventKind: "attempt_unresolved",
            operation: "imports.execute",
            phase: "unresolved",
          },
        },
      });
      const signalJson = JSON.stringify(signalEvent?.body.entries[0]);
      for (const forbidden of ["requestId", "attemptId", "traceId", "eventId", "predecessor"]) {
        expect(signalJson).not.toContain(forbidden);
      }
    }).pipe(Effect.provide(workerWakes)),
  );
}, 30000);

test("failed worker Cloud Logging record write emits sink_delivery_failed and releases dedupe id", () => {
  const logId = workerDiagnosticLogId("kvitbit-prod");
  const seenEvents: string[] = [];
  let recordAttempts = 0;
  let failRecord = true;

  const cloudLoggingLayer = makeCloudLoggingDiagnosticLayers({
    projectId: "kvitbit-prod",
    logId,
  }).pipe(
    Layer.provide(
      fromAccessToken({ accessToken: Redacted.make("gcp-test-token"), project: "kvitbit-prod" }),
    ),
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            const raw =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            const isSignal = Str.includes('"diagnostic_signal"')(raw);
            if (!isSignal) {
              recordAttempts += 1;
              if (failRecord) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response('{"error":{"code":403,"status":"PERMISSION_DENIED"}}', {
                    status: 403,
                  }),
                );
              }
            }
            seenEvents.push(raw);
            return HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }));
          }),
        ),
      ),
    ),
  );

  return Effect.runPromise(
    Effect.gen(function* () {
      const input = {
        eventKind: "attempt_unresolved" as const,
        eventId: "attempt-retry-1:attempt_unresolved",
        attemptId: "attempt-retry-1",
        requestId: "req-retry-1",
        provider: "other" as const,
        channel: "web" as const,
        operation: "imports.execute",
        parserVersion: "1",
        observationSource: "reconciliation" as const,
        phase: "unresolved" as const,
      };
      // First attempt fails record delivery with 403 -> must trigger sink_delivery_failed signal.
      yield* emitDiagnostic(input);
      expect(recordAttempts).toBe(1);
      expect(Arr.some(seenEvents, Str.includes('"sink_delivery_failed"'))).toBe(true);
      // Event ID was released on sink failure, so retrying the same eventId delivers the record.
      failRecord = false;
      yield* emitDiagnostic(input);
      expect(recordAttempts).toBe(2);
      expect(Arr.some(seenEvents, Str.includes('"diagnostic.attempt_unresolved"'))).toBe(true);
    }).pipe(Effect.provide(cloudLoggingLayer)),
  );
}, 30000);

test("WorkerCloudLoggingDiagnosticsLive activates from env and posts via metadata server token", () => {
  const logId = workerDiagnosticLogId("kvitbit-prod");
  const urls: string[] = [];
  const fetchUrl = (input: string | URL | Request): string => {
    if (Str.isString(input)) return input;
    return input instanceof URL ? input.href : input.url;
  };
  const fakeFetch: typeof fetch = Object.assign(
    (input: string | URL | Request) => {
      const url = fetchUrl(input);
      urls.push(url);
      if (Str.includes("metadata.google.internal")(url)) {
        return Promise.resolve(
          new Response('{"access_token":"meta-token","expires_in":3600,"token_type":"Bearer"}', {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
      );
    },
    { preconnect: globalThis.fetch.preconnect },
  );

  const envLayer = WorkerCloudLoggingDiagnosticsLive.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            GOOGLE_CLOUD_PROJECT: "kvitbit-prod",
            [WORKER_DIAGNOSTIC_LOG_ID_ENV]: logId,
          },
        }),
      ),
    ),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fakeFetch)),
  );

  return Effect.runPromise(
    emitDiagnostic({
      eventKind: "attempt_unresolved",
      eventId: "env-wiring-1:attempt_unresolved",
      attemptId: "env-wiring-1",
      requestId: "req-env-1",
      provider: "other",
      channel: "web",
      operation: "imports.execute",
      parserVersion: "1",
      observationSource: "reconciliation",
      phase: "unresolved",
    }).pipe(
      Effect.provide(envLayer),
      Effect.andThen(
        Effect.sync(() => {
          expect(Arr.some(urls, Str.includes("metadata.google.internal"))).toBe(true);
          expect(
            Arr.filter(
              urls,
              (url) => url === "https://logging.googleapis.com/v2/entries:write?alt=json",
            ),
          ).toHaveLength(2);
        }),
      ),
    ),
  );
}, 30000);

test("a completed import settles its lease wake without a signal", () => {
  const signals: string[] = [];
  return runStore(
    Effect.gen(function* () {
      const { sql, caller, input } = yield* fixture;
      const { outcome } = yield* coordinate(sql, caller, input, [], () => Effect.void);
      expect(outcome.state).toBe("completed");
      if (outcome.attemptId === undefined) throw new Error("Missing attempt");
      const lease = yield* leaseOf(outcome.attemptId);
      const wake = { workspaceId: caller.workspaceId, attemptId: outcome.attemptId, dueAt: lease };
      yield* TestClock.setTime(Date.parse(lease) - 5 * 60_000);
      yield* awaitWake(wake, "Suspended");
      const before = [...signals];
      yield* TestClock.adjust("6 minutes");
      const settled = yield* wakeOutcome(wake);
      expect(settled).toBe("settled");
      expect(signals).toEqual(before);
      const rows = yield* sql`select state from import_attempts where id=${wake.attemptId}`;
      expect(rows).toEqual([{ state: "completed" }]);
    }).pipe(Effect.provide(leaseWakes(signals))),
  );
}, 30000);

test(
  "a stopped unknown write blocks corrections and exact resubmissions until reconciled",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        const status = yield* log.finish({ failureClass: "Unavailable", reason: "database" });
        expect(status).toMatchObject({ state: "stopped", unknown: 1, action: "reconcile" });
        const corrected = {
          ...input,
          predecessor: id,
          files: [{ name: "new", content: "corrected" }],
        };
        const denied = yield* Effect.flip(prepare(sql, caller, corrected, ["document.issue"]));
        expect(denied._tag).toBe("Conflict");
        const fresh = yield* prepare(sql, caller, input, ["document.issue"]);
        const repeated = yield* Effect.flip(
          admit(sql, caller, { ...input, ...fresh }, ["document.issue"]),
        );
        expect(repeated._tag).toBe("Conflict");
        const pending = yield* lookup(sql, caller, fresh.handle);
        expect(pending.state).toBe("prepared");
      }),
    ),
  30000,
);

test(
  "changing selection from the uncertain attempt still requires reconciliation",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const original = {
          ...input,
          include: { contacts: true, documents: true, payments: false, expenses: false },
        };
        const mismatch = yield* Effect.flip(admit(sql, caller, original, ["document.issue"]));
        expect(mismatch._tag).toBe("Conflict");
        expect((yield* lookup(sql, caller, input.handle)).state).toBe("prepared");
        const preparedOriginal = yield* prepare(sql, caller, original, ["document.issue"]);
        const { id } = yield* admit(sql, caller, { ...original, ...preparedOriginal }, [
          "document.issue",
        ]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        const previous = yield* log.finish({ failureClass: "Unavailable", reason: "database" });
        expect(previous).toMatchObject({ state: "stopped", action: "reconcile", unknown: 1 });
        const changed = { ...original, include: { ...original.include, expenses: true } };
        const persisted = yield* prepare(sql, caller, changed, ["document.issue"]);
        const result = yield* Effect.result(
          admit(sql, caller, { ...changed, ...persisted }, ["document.issue"]),
        );
        expect(result._tag).toBe("Failure");
      }),
    ),
  30000,
);

test(
  "expired and current handles of the same workspace resolve independently",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.finish({ failureClass: "Unavailable", reason: "database" });
        yield* sql`update import_attempts set updated_at=now()-interval '31 days' where id=${id}`;
        const valid = yield* prepare(
          sql,
          caller,
          { ...input, files: [{ name: "other", content: "synthetic valid" }] },
          ["document.issue"],
        );
        const unavailable = yield* Effect.flip(lookup(sql, caller, input.handle));
        const stillValid = yield* lookup(sql, caller, valid.handle);
        expect(unavailable).toMatchObject({ _tag: "Forbidden", action: "document.edit" });
        expect(stillValid.state).toBe("prepared");
        expect(stillValid.attemptId).toBeUndefined();
        const [prepared] =
          yield* sql`select public.import_diagnostics(${stillValid.reference}) as evidence, public.import_diagnostics(${valid.handle}) as by_handle`;
        expect(prepared).toEqual({
          evidence: {
            state: "prepared",
            schemaVersion: 1,
            preparationId: stillValid.reference,
            updatedAt: expect.any(String),
          },
          by_handle: null,
        });
      }),
    ),
  30000,
);
