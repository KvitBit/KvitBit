import type { ImportEvent } from "@kvitbit/adapters/importers";
import type { ImportStatus } from "@kvitbit/api-contract";
import {
  type Action,
  Conflict,
  type CoreError,
  type MemberCaller,
  type Unavailable,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Struct from "effect/Struct";
import type * as SqlClient from "effect/sql/SqlClient";
import { compact } from "../http/conventions";
import {
  classifyDeclaredFailure,
  type DiagnosticEventKind,
  emitDiagnostic,
  emitMissingTerminalEvidence,
  emitPreAdmissionOutcome,
  type FailureClassification,
} from "../logging/diagnostics";
import { ImportWrite } from "./commit";
import { failureOf } from "./evidence";
import { admit, type Input, journal } from "./journal";
import { ImportLeaseWakeups, reportDiagnostic } from "./reconciliation";

export const ImportActivity = Context.Reference<{ committed: boolean }>("server/ImportActivity", {
  defaultValue: () => ({ committed: false }),
});

interface Correlation {
  attemptId: string;
  requestId: string;
  predecessor: string | null;
  provider: string;
  channel: MemberCaller["channel"];
  started: number;
}
const certainty = (status?: typeof ImportStatus.Type) => {
  if (status === undefined) return "none";
  if (status.unknown > 0) return "uncertain";
  return status.committed > 0 ? "confirmed" : "none";
};
const actions = {
  wait: "none",
  review: "correct",
  reconcile: "reconcile",
  done: "none",
  support: "contact_support",
} as const;
const diagnostic = Effect.fn("Import.log")(function* (
  fields: Correlation,
  eventKind: DiagnosticEventKind,
  status?: typeof ImportStatus.Type,
  failure?: FailureClassification,
) {
  const now = yield* Clock.currentTimeMillis;
  const progress =
    status === undefined
      ? undefined
      : {
          selectedCount: status.selected,
          dispositions: Struct.pick(status, [
            "pending",
            "inProgress",
            "fulfilled",
            "skipped",
            "blocked",
            "stopped",
          ]),
          confirmedEffects: status.committed,
          unknownEffects: status.unknown,
          skipReasons: Rec.fromEntries(
            Arr.map(status.skipReasons, ({ reason, count }) => [reason, count] as const),
          ),
        };
  yield* emitDiagnostic({
    eventId: `${fields.attemptId}:${eventKind}`,
    eventKind,
    channel: fields.channel,
    operation: "imports.execute",
    parserVersion: "1",
    provider: fields.provider,
    requestId: fields.requestId,
    attemptId: fields.attemptId,
    observationSource: "coordinator",
    elapsedMs: now - fields.started,
    phase: status === undefined ? "running" : (status.phase ?? status.state),
    ...progress,
    ...compact({
      predecessorAttemptId: fields.predecessor ?? undefined,
      operationStep: status?.operation,
      itemKind: status?.itemKind,
      itemOrdinal: status?.itemOrdinal,
      failureClass: failure?.failureClass,
      reason: status?.reason,
      dependency: failure?.dependency,
    }),
    commitCertainty: certainty(status),
    recommendedAction: actions[status?.action ?? "wait"],
  }).pipe(reportDiagnostic);
});
const stopped = Effect.fn("Import.stopped")(function* (
  fields: Correlation,
  status: typeof ImportStatus.Type,
  cause: Cause.Cause<CoreError>,
) {
  const error = Cause.findErrorOption(cause);
  const failure: FailureClassification = Option.isSome(error)
    ? classifyDeclaredFailure(error.value)
    : {
        failureClass: Cause.hasInterrupts(cause) ? "interrupted" : "internal_error",
        reason: "unknown",
        commitCertainty: "unknown",
        recommendedAction: "contact_support",
      };
  yield* diagnostic(fields, "operation_failure", status, failure);
  yield* diagnostic(fields, "attempt_terminal", status, failure);
});
export const rejection = ({
  operation,
  provider,
}: {
  operation: "imports.execute" | "imports.prepare" | "imports.status" | "imports.inspect";
  provider?: string;
}) =>
  Effect.fn("Import.rejection")(function* (error: CoreError) {
    const failure = classifyDeclaredFailure(error);
    yield* emitPreAdmissionOutcome({
      ...failure,
      operation,
      provider,
      status: failure.status ?? 500,
      observationSource: "coordinator",
      commitCertainty: "none",
    }).pipe(reportDiagnostic);
  });
/** An admitted `import_attempts` row. */
export interface Attempt {
  readonly id: string;
  readonly requestId: string;
  readonly predecessor: string | null;
  readonly lease: string;
}
export interface Supervised {
  readonly sql: SqlClient.SqlClient;
  readonly caller: MemberCaller;
  readonly attempt: Attempt;
  readonly provider: string;
  readonly selected?: number | undefined;
}

/** Runs admitted work under its journal and fence, and always leaves terminal evidence. */
export const supervise = Effect.fn("Import.supervise")(function* <A, R>(
  { sql, caller, attempt, provider, selected }: Supervised,
  work: (log: ReturnType<typeof journal>) => Effect.Effect<A, CoreError, R>,
) {
  // The durable wake fences the attempt at its lease deadline even if this process dies.
  yield* (yield* ImportLeaseWakeups).schedule({
    workspaceId: caller.workspaceId,
    attemptId: attempt.id,
    dueAt: attempt.lease,
  });
  const fields = {
    started: yield* Clock.currentTimeMillis,
    attemptId: attempt.id,
    requestId: attempt.requestId,
    predecessor: attempt.predecessor,
    provider,
    channel: caller.channel,
  };
  const log = journal({ sql, caller, id: attempt.id, ...compact({ selected }) });
  let finalizing = false;
  yield* diagnostic(fields, "attempt_started");
  const result = yield* Effect.gen(function* () {
    const value = yield* work(log).pipe(
      Effect.provideService(ImportWrite, log.write),
      Effect.mapError((error) =>
        log.write.current?.fenced === true
          ? Conflict.make({ reason: "idempotency_mismatch" })
          : error,
      ),
    );
    finalizing = true;
    const outcome = yield* log.finish();
    return { value, outcome };
  }).pipe(
    Effect.onError((cause) =>
      log
        .finish(finalizing ? { ...failureOf(cause), phase: "finalization" } : failureOf(cause))
        .pipe(
          Effect.onError((finishCause) =>
            Effect.logError("Import finalization failed", finishCause).pipe(
              Effect.andThen(
                emitMissingTerminalEvidence({
                  operation: "imports.execute",
                  provider: fields.provider,
                  channel: fields.channel,
                  observationSource: "coordinator",
                  phase: finalizing ? "finalization" : "running",
                }),
              ),
              reportDiagnostic,
            ),
          ),
          Effect.flatMap((status) => stopped(fields, status, cause)),
          Effect.ignoreCause,
        ),
    ),
  );
  yield* diagnostic(fields, "attempt_terminal", result.outcome);
  return result;
});
export const coordinate = Effect.fn("Import.coordinate")(function* <A, R>(
  sql: SqlClient.SqlClient,
  caller: MemberCaller,
  input: Input,
  grants: readonly Action[],
  work: (
    observe: (event: ImportEvent) => Effect.Effect<void, Unavailable>,
  ) => Effect.Effect<A, CoreError, R>,
) {
  const attempt = yield* admit(sql, caller, input, grants).pipe(
    Effect.tapError(rejection({ operation: "imports.execute", provider: input.provider })),
  );
  const result = yield* supervise(
    { sql, caller, attempt, provider: input.provider, selected: input.selection?.length },
    (log) => work(log.observe),
  );
  (yield* ImportActivity).committed = result.outcome.committed > 0;
  return result;
});
