import type { ImportEvent } from "@kvitbit/adapters/importers";
import {
  ConflictReason,
  IssueCode,
  type MemberCaller,
  Unavailable,
  UnavailableDependency,
} from "@kvitbit/domain/contract";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import { compact } from "../http/conventions";
import { emitDiagnostic, emitMissingTerminalEvidence } from "../logging/diagnostics";
import { encodeJson } from "../persistence/codec";
import { col } from "../persistence/table";
import type { Failure } from "./evidence";

const isIssue = Schema.is(IssueCode);
const isDependency = Schema.is(UnavailableDependency);
const isConflict = Schema.is(ConflictReason);

// Only the runner's explicit fatal observation proves a stop. A last successful
// write cannot establish that the worker reached normal finalization.
const recordedStop = (step: ImportEvent): Failure => {
  const reason = step.reason ?? "unknown";
  const code = Str.split(".")(reason)[1];
  if (Str.startsWith("conflict.")(reason) && isConflict(code))
    return { failureClass: "Conflict", reason: code };
  if (Str.startsWith("unavailable.")(reason) && isDependency(code))
    return {
      failureClass: "Unavailable",
      reason: code,
      ...compact({ retryAfterSeconds: step.retryAfterSeconds }),
    };
  if (isIssue(reason)) return { failureClass: "Invalid", reason };
  if (reason === "forbidden") return { failureClass: "Forbidden", reason };
  if (reason === "not_found") return { failureClass: "NotFound", reason };
  return { failureClass: "Unexpected", reason: "unknown" };
};
export const reconcileStop = Effect.fn("Import.reconcileStop")(function* (
  sql: SqlClient.SqlClient,
  id: string,
  step: ImportEvent,
) {
  const failure = recordedStop(step);
  const [row] = yield* sql<{
    request_id: string;
    updated_at: string;
  }>`update import_attempts set state='stopped',
 generation=generation+1,updated_at=now(),failure=${encodeJson(failure)}::jsonb
 where id=${id} and state='unresolved' and generation=2
 returning request_id,${sql.unsafe(col.instant("updated_at"))}`.pipe(
    Effect.mapError(() => Unavailable.make({ dependency: "database" })),
  );
  if (row === undefined) return;
  yield* emitDiagnostic({
    eventKind: "attempt_reconciled",
    eventId: `${id}:attempt_reconciled`,
    attemptId: id,
    requestId: row.request_id,
    operation: "imports.execute",
    parserVersion: "1",
    observationSource: "reconciliation",
    reason: failure.reason,
    phase: "stopped",
  }).pipe(Effect.ignoreCause);
  return { state: "stopped" as const, failure, updated_at: row.updated_at };
});

// Both housekeeping and on-demand lookup use this transition. Only the worker
// winning the conditional update reports the expired lease.
export const expireAttempts = Effect.fn("Import.expireAttempts")(function* (
  sql: SqlClient.SqlClient,
  workspace?: string,
) {
  const scope = workspace === undefined ? sql`` : sql`and workspace_id=${workspace}`;
  const expired = yield* sql<{
    id: string;
    request_id: string;
    provider: string;
    channel: MemberCaller["channel"];
  }>`update import_attempts
 set state='unresolved',generation=generation+1,updated_at=now()
 where state='running' and lease<=clock_timestamp() ${scope} returning id,request_id,provider,channel`;
  for (const row of expired)
    yield* emitDiagnostic({
      eventKind: "attempt_unresolved",
      eventId: `${row.id}:attempt_unresolved`,
      attemptId: row.id,
      requestId: row.request_id,
      provider: row.provider,
      channel: row.channel,
      operation: "imports.execute",
      parserVersion: "1",
      observationSource: "reconciliation",
      phase: "unresolved",
      commitCertainty: "unknown",
      recommendedAction: "reconcile",
    }).pipe(Effect.ignoreCause);
});

export const maintainImports = Effect.fn("Import.maintain")(function* (sql: SqlClient.SqlClient) {
  yield* expireAttempts(sql);
  yield* sql`delete from import_attempts where updated_at<now()-interval '30 days' and state<>'running'`;
});

// Run on the API fleet so the Cloud Run alert sees expired workers even when
// nobody checks status. The conditional update elects a single reporter.
// Idle instances resume with stale connections or a suspended Neon compute, so
// only a sweep that keeps failing for ~15 s is reported, with its cause logged.
export const monitorImportLeases = (sql: SqlClient.SqlClient) =>
  expireAttempts(sql).pipe(
    Effect.retry({ times: 3, schedule: Schedule.exponential("2 seconds") }),
    Effect.catch((error) =>
      Effect.logWarning("Import lease sweep failed", error).pipe(
        Effect.andThen(
          emitMissingTerminalEvidence({
            operation: "imports.execute",
            observationSource: "reconciliation",
            failureClass: "unavailable",
            reason: "database",
          }),
        ),
      ),
    ),
    Effect.delay(Duration.minutes(1)),
    Effect.forever,
    Effect.forkScoped,
  );
