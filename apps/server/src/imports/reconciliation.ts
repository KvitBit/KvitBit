import type { ImportEvent } from "@kvitbit/adapters/importers";
import {
  ConflictReason,
  IssueCode,
  type MemberCaller,
  Unavailable,
  UnavailableDependency,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { compact } from "../http/conventions";
import { emitDiagnostic } from "../logging/diagnostics";
import { encodeJson } from "../persistence/codec";
import { col } from "../persistence/table";
import type { Failure } from "./evidence";

/** One durable wake at an attempt's lease deadline. */
export interface ImportLeaseWake {
  readonly workspaceId: WorkspaceId;
  readonly attemptId: string;
  readonly dueAt: string;
}

/**
 * Starts the durable wake that fences an attempt once its lease lapses. The no-op default keeps
 * engine-free callers working; admission, lookup and daily housekeeping still fence the attempt.
 */
export const ImportLeaseWakeups = Context.Reference<{
  readonly schedule: (wake: ImportLeaseWake) => Effect.Effect<void>;
}>("server/ImportLeaseWakeups", { defaultValue: () => ({ schedule: () => Effect.void }) });

/** Logs the underlying SQL failure, then reports only the unavailable dependency to the caller. */
export const databaseUnavailable =
  (message: string) =>
  <A, E, R>(query: Effect.Effect<A, E | SqlError.SqlError, R>) =>
    Effect.catchTag(query, "SqlError", (error) =>
      Effect.logError(message, error).pipe(
        Effect.andThen(Effect.fail(Unavailable.make({ dependency: "database" }))),
      ),
    );

/** A diagnostic never fails its caller; a sink failure is logged instead of dropped. */
export const reportDiagnostic = <A, E, R>(emit: Effect.Effect<A, E, R>) =>
  emit.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logError("Import diagnostic emission failed", cause),
    ),
  );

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
    databaseUnavailable("Import stop reconciliation failed"),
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
  }).pipe(reportDiagnostic);
  return { state: "stopped" as const, failure, updated_at: row.updated_at };
});

interface ExpiredAttempt {
  id: string;
  request_id: string;
  provider: string;
  channel: MemberCaller["channel"];
}
const reportUnresolved = (row: ExpiredAttempt) =>
  emitDiagnostic({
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
  }).pipe(reportDiagnostic);

// Housekeeping, on-demand lookup and the lease wake use this transition. Only the
// worker winning the conditional update reports the expired lease.
export const expireAttempts = Effect.fn("Import.expireAttempts")(function* (
  sql: SqlClient.SqlClient,
  workspace?: string,
) {
  const scope = workspace === undefined ? sql`` : sql`and workspace_id=${workspace}`;
  const expired = yield* sql<ExpiredAttempt>`update import_attempts
 set state='unresolved',generation=generation+1,updated_at=now()
 where state='running' and lease<=clock_timestamp() ${scope} returning id,request_id,provider,channel`;
  yield* Effect.forEach(expired, reportUnresolved, { concurrency: 1, discard: true });
});

export const maintainImports = Effect.fn("Import.maintain")(function* (sql: SqlClient.SqlClient) {
  yield* expireAttempts(sql);
  yield* sql`delete from import_attempts where updated_at<now()-interval '30 days' and state<>'running'`;
});

type ImportLeaseCheck =
  | { readonly _tag: "Settled" }
  | { readonly _tag: "Expired" }
  | { readonly _tag: "Active"; readonly dueAt: string; readonly remainingMs: number };

/**
 * Checks one attempt at its lease wake. A renewed lease reports its new deadline; a lapsed one
 * is fenced by the same conditional update as `expireAttempts`, so one reporter wins a race.
 */
export const checkImportLease = Effect.fn("Import.checkLease")(function* (
  sql: SqlClient.SqlClient,
  workspaceId: WorkspaceId,
  attemptId: string,
) {
  const [row] = yield* sql<{
    state: string;
    lease: string | null;
    active: boolean;
    remaining_ms: number | null;
  }>`select state,${sql.unsafe(col.instant("lease"))},coalesce(lease>clock_timestamp(),false) as active,
 greatest(1,ceil(extract(epoch from (lease-clock_timestamp()))*1000))::int as remaining_ms
 from import_attempts where id=${attemptId} and workspace_id=${workspaceId}`;
  if (row === undefined || row.state !== "running")
    return { _tag: "Settled" } as const satisfies ImportLeaseCheck;
  if (row.active && row.lease !== null)
    return {
      _tag: "Active",
      dueAt: row.lease,
      remainingMs: row.remaining_ms ?? 1_000,
    } as const satisfies ImportLeaseCheck;
  const expired = yield* sql<ExpiredAttempt>`update import_attempts
 set state='unresolved',generation=generation+1,updated_at=now()
 where id=${attemptId} and workspace_id=${workspaceId} and state='running' and lease<=clock_timestamp()
 returning id,request_id,provider,channel`;
  yield* Effect.forEach(expired, reportUnresolved, { concurrency: 1, discard: true });
  const check: ImportLeaseCheck = expired.length === 0 ? { _tag: "Settled" } : { _tag: "Expired" };
  return check;
});
