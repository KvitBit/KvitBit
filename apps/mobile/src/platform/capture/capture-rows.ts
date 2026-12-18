import { ExpenseId, WorkspaceId } from "@kvitbit/domain/contract";
import { StorageAborted } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  type CaptureJob,
  type CaptureScope,
  decodeCaptureJournal,
  decodeCaptureRow,
  decodeRejectedReceipts,
  encodeCaptureJournal,
  encodeCaptureRow,
} from "../../features/expenses/capture-journal";
import { statement } from "../../local/sqlite-store";
import type { SavedFileRef } from "../transfer/http";
import { lost, newest, prefix, unavailableRef } from "./capture-keys";

type Database = SqlClient.SqlClient;
type Owner = Pick<CaptureScope, "principalId" | "workspaceId">;
export const invalidCapture = () =>
  StorageAborted.make({ reason: "Receipt storage changed or is unreadable" });
const decodeSlot = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Tuple([Schema.NonEmptyString, WorkspaceId]),
      Schema.Tuple([Schema.Literal("rejected"), Schema.NonEmptyString, WorkspaceId, ExpenseId]),
    ]),
  ),
);
const decodeStamp = Schema.decodeEffect(Schema.fromJsonString(Schema.Int));
export const parseSlot = Effect.fn("Capture.parseSlot")(function* (slot: string) {
  const parts = yield* decodeSlot(slot).pipe(Effect.mapError(invalidCapture));
  if ((yield* encodeCaptureJournal(parts).pipe(Effect.mapError(invalidCapture))) !== slot)
    return yield* invalidCapture();
  return parts.length === 2
    ? { principalId: parts[0], workspaceId: parts[1], rejected: false }
    : { principalId: parts[1], workspaceId: parts[2], rejected: true };
});

type Validate = (owner: string, key: string, ref: SavedFileRef) => Promise<boolean>;
const validateJob = Effect.fn("Capture.validate")(function* (
  scope: Owner,
  job: CaptureJob,
  valid: Validate,
) {
  if (
    job.scope.principalId !== scope.principalId ||
    job.scope.workspaceId !== scope.workspaceId ||
    job.key === "" ||
    job.files.length === 0 ||
    (job.targetExpenseId !== null && job.targetExpenseId !== job.expenseId)
  )
    return yield* invalidCapture();
  if (
    job.submission === undefined &&
    (job.done === true ||
      job.recordAttemptAt !== undefined ||
      job.expenseId !== job.targetExpenseId)
  )
    return yield* invalidCapture();
  for (const entry of job.files) {
    if (entry.result !== undefined && (job.submission === undefined || job.expenseId === null))
      return yield* invalidCapture();
    if (entry.file.ref._tag === "UnavailableReceipt") {
      if (entry.file.ref.key !== entry.key) return yield* invalidCapture();
      continue;
    }
    const owned = yield* Effect.tryPromise({
      try: () => valid(scope.principalId, entry.key, entry.file.ref),
      catch: invalidCapture,
    });
    if (!owned) return yield* invalidCapture();
  }
});

const encode = (job: CaptureJob) => encodeCaptureRow(job).pipe(Effect.mapError(invalidCapture));
const decode = (body: string) => decodeCaptureJournal(body).pipe(Effect.mapError(invalidCapture));

const readJob = Effect.fn("Capture.readJob")(function* (
  scope: Owner,
  valid: Validate,
  row: { id: string; body: string },
) {
  const job = yield* decodeCaptureRow(row.body).pipe(Effect.mapError(invalidCapture));
  if (job.key !== row.id || (yield* encode(job)) !== row.body) return yield* invalidCapture();
  yield* validateJob(scope, job, valid);
  return job;
});

const list = Effect.fn("Capture.list")(function* (
  sql: Database,
  scope: Owner,
  valid: Validate,
  key: string | undefined,
) {
  const jobs: CaptureJob[] = [];
  const filter = key === undefined ? sql`1=1` : sql`id=${key}`;
  let after = 0;
  while (true) {
    const rows = yield* statement(sql<{
      seq: number;
      id: string;
      body: string;
    }>`SELECT seq,id,body FROM capture_job
      WHERE owner=${scope.principalId} AND workspace=${scope.workspaceId} AND ${filter} AND seq>${after} ORDER BY seq LIMIT 32`);
    for (const row of rows) {
      const job = yield* readJob(scope, valid, row);
      jobs.push(job);
      after = row.seq;
    }
    if (rows.length < 32) return jobs;
  }
});

const update = Effect.fn("Capture.update")(function* (
  sql: Database,
  scope: Owner,
  job: CaptureJob,
  previous: CaptureJob | undefined,
  valid: Validate,
) {
  const body = yield* encode(job);
  yield* validateJob(scope, job, valid);
  const rows =
    previous === undefined
      ? yield* statement(
          sql`INSERT INTO capture_job(owner,workspace,id,body) VALUES(${scope.principalId},${scope.workspaceId},${job.key},${body}) RETURNING seq`,
        )
      : yield* statement(
          sql`UPDATE capture_job SET body=${body} WHERE owner=${scope.principalId} AND workspace=${scope.workspaceId} AND id=${job.key} AND body=${yield* encode(previous)} RETURNING seq`,
        );
  const seq = rows[0]?.["seq"];
  if (!Schema.is(Schema.Int)(seq)) return yield* invalidCapture();
  yield* statement(sql`DELETE FROM capture_file WHERE job=${seq}`);
  for (const file of job.files) {
    if (file.file.ref._tag !== "FileUri") continue;
    yield* statement(
      sql`INSERT INTO capture_file(job,id,ref) VALUES(${seq},${file.key},${file.file.ref.uri})`,
    );
  }
});

export const valueAt = Effect.fn("Capture.valueAt")(function* (sql: Database, slot: string) {
  const [row] = yield* statement(
    sql<{ body: string }>`SELECT body FROM capture_value WHERE slot=${slot}`,
  );
  return row?.body ?? null;
});
export const setValue = Effect.fn("Capture.setValue")(function* (
  sql: Database,
  slot: string,
  owner: string | null,
  body: string | null,
) {
  if (body === null) yield* statement(sql`DELETE FROM capture_value WHERE slot=${slot}`);
  else
    yield* statement(
      sql`INSERT INTO capture_value(slot,owner,body) VALUES(${slot},${owner},${body}) ON CONFLICT(slot) DO UPDATE SET body=excluded.body`,
    );
});

const transferValue = Effect.fn("Capture.transferValue")(function* (
  sql: Database,
  slot: string,
  owner: string | null,
  body: string,
  verify: boolean,
) {
  if (!verify) return yield* setValue(sql, slot, owner, body);
  if ((yield* valueAt(sql, slot)) !== body) return yield* invalidCapture();
});

// Older Android builds wrote under anon/ or directly under the receipt root.
// Keep identity and completed results, but never access a path we cannot attribute.
const importJob = Effect.fn("Capture.importJob")(function* (job: CaptureJob, valid: Validate) {
  const files = yield* Effect.forEach(
    job.files,
    Effect.fnUntraced(function* (entry) {
      const owned = yield* Effect.tryPromise({
        try: () => valid(job.scope.principalId, entry.key, entry.file.ref),
        catch: invalidCapture,
      });
      return owned ? entry : { ...entry, file: { ...entry.file, ref: unavailableRef(entry.key) } };
    }),
    { concurrency: 1 },
  );
  return { ...job, files };
});

const transfer = Effect.fn("Capture.transfer")(function* (
  sql: Database,
  valid: Validate,
  key: string,
  body: string,
  verify: boolean,
) {
  if (key === lost || key === newest) {
    yield* decodeStamp(body).pipe(Effect.mapError(invalidCapture));
    return yield* transferValue(sql, key, null, body, verify);
  }
  if (!Str.startsWith(prefix)(key)) return yield* invalidCapture();
  const slot = Str.slice(prefix.length)(key);
  const scope = yield* parseSlot(slot);
  if (scope.rejected) {
    yield* decodeRejectedReceipts(body).pipe(Effect.mapError(invalidCapture));
    return yield* transferValue(sql, slot, scope.principalId, body, verify);
  }
  const original = yield* decode(body);
  const jobs = yield* Effect.forEach(original, (job) => importJob(job, valid), { concurrency: 1 });
  if (!verify) {
    for (const job of jobs) yield* update(sql, scope, job, undefined, valid);
  } else {
    const stored = yield* list(sql, scope, valid, undefined);
    if (!Equal.equals(jobs, stored)) return yield* invalidCapture();
  }
});

const change = Effect.fn("Capture.change")(function* (
  sql: Database,
  valid: Validate,
  scope: Owner,
  previous: readonly CaptureJob[],
  next: readonly CaptureJob[],
) {
  const old = new Map(Arr.map(previous, (job) => [job.key, job] as const));
  const keep = new Set(Arr.map(next, (job) => job.key));
  if (keep.size !== next.length) return yield* invalidCapture();
  for (const job of previous) {
    if (keep.has(job.key)) continue;
    const rows = yield* statement(
      sql`DELETE FROM capture_job WHERE owner=${scope.principalId} AND workspace=${scope.workspaceId} AND id=${job.key} AND body=${yield* encode(job)} RETURNING seq`,
    );
    if (rows.length !== 1) return yield* invalidCapture();
  }
  for (const job of next) {
    const before = old.get(job.key);
    if (before === job) continue;
    yield* update(sql, scope, job, before, valid);
    if (job.submission === undefined && job.files.length > (before?.files.length ?? 0)) {
      const now = yield* Clock.currentTimeMillis;
      yield* setValue(sql, newest, null, String(now));
    }
  }
});

export function captureRows({ sql, valid }: { sql: Database; valid: Validate }) {
  return {
    list: (scope: Owner, key?: string) => list(sql, scope, valid, key),
    change: (scope: Owner, before: readonly CaptureJob[], after: readonly CaptureJob[]) =>
      change(sql, valid, scope, before, after),
    insert: (key: string, value: string) => transfer(sql, valid, key, value, false),
    verify: (key: string, value: string) => transfer(sql, valid, key, value, true),
  };
}
