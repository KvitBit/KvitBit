import {
  CurrencyCode,
  type ExpenseId,
  type ExpenseInput,
  Invalid,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  idempotencyHeaders,
  isAutoRetryable,
  isRetryable,
  retryAfterSeconds,
  UiError,
  uuidV7,
} from "@kvitbit/ui-port/api";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import {
  type CaptureSessionState,
  recordCaptureActivity,
} from "../../platform/capture/capture-session";
import type { CaptureStorage } from "../../platform/capture/capture-storage-port";
import type {
  SavedFile,
  SavedFileRef,
  TransferResult,
  UploadRequest,
} from "../../platform/transfer";
import { fromMobilePromise, requestKeyReplayWindowOpen } from "../../runtime/request-intent";
import { runFeatureEffect, runFeatureSync } from "../shared/ui-effect";
import {
  type CaptureFailure,
  type CaptureFields,
  type CaptureFile,
  type CaptureJob,
  type CaptureScope,
  decodeCaptureJournal,
  decodeRejectedReceipts,
  encodeCaptureJournal,
  type RejectedReceipt,
} from "./capture-journal";
import { validateAttachmentFile } from "./model";
import { InvalidReceipt, readReceipt } from "./receipt-file";

export type { CaptureFields, CaptureJob, CaptureScope, RejectedReceipt } from "./capture-journal";

export const mayCapture: {
  (principalId: string | null, workspace: WorkspaceSummary): boolean;
  (workspace: WorkspaceSummary): (principalId: string | null) => boolean;
} = Fn.dual(
  2,
  (principalId: string | null, workspace: WorkspaceSummary) =>
    principalId !== null && canWriteWorkspace(workspace),
);

export interface CaptureAccess {
  readonly scope: CaptureScope;
  readonly canWrite: () => boolean;
  readonly verifyWrite?: () => Promise<boolean>;
}

export interface CaptureQueueSummary {
  readonly pendingCount: number;
  readonly blockedCount: number;
  readonly hasBlocked: boolean;
}

export interface CaptureNetwork {
  readonly isOnline?: () => Promise<boolean>;
  readonly record: (
    scope: CaptureScope,
    key: string,
    input: ExpenseInput,
  ) => Promise<TransferResult<ExpenseId>>;
  readonly upload: (request: UploadRequest) => Promise<TransferResult<unknown>>;
}

interface QueueOptions {
  readonly storage: CaptureStorage;
  readonly saveBytes: (
    key: string,
    name: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<SavedFileRef>;
  readonly removeBytes: (ref: SavedFileRef) => Promise<void>;
  readonly read?: typeof readReceipt;
  readonly key?: () => Promise<string>;
  readonly now?: () => number;
  readonly session?: () => CaptureSessionState;
}

type CaptureSource = SavedFile & { readonly source?: string };
type CaptureIssue = InvalidReceipt["issue"] | "unreadable";
type JobChanges = (scope: CaptureScope) => void;

const decimalInput = /^\d+(?:\.\d+)?$/;
const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000] as const;
const scopeKey = (scope: CaptureScope) =>
  runFeatureSync(encodeCaptureJournal([scope.principalId, scope.workspaceId]));
const rejectedScopeKey = (scope: CaptureScope, expenseId: ExpenseId) =>
  runFeatureSync(
    encodeCaptureJournal(["rejected", scope.principalId, scope.workspaceId, expenseId]),
  );

type QueueError = Effect.Error<ReturnType<typeof fromMobilePromise>> | Schema.SchemaError;

const runQueueEffect = <A>(effect: Effect.Effect<A, QueueError>) =>
  effect.pipe(
    Effect.catchTag("MobileBridgeError", (error) => Effect.die(error.cause)),
    runFeatureEffect,
  );

function capturePayload(fields: CaptureFields): ExpenseInput {
  const total = Str.replace(",", ".")(Str.replace(/\s+/g, "")(Str.trim(fields.total)));
  const supplier = Str.trim(fields.supplierName);
  const note = Str.trim(fields.note);
  const payload: Types.Mutable<ExpenseInput> = {
    status: "incomplete",
    currency: CurrencyCode.make(Str.toUpperCase(Str.trim(fields.currency)) || "CZK"),
  };
  if (supplier !== "") payload.supplier = { manual: { name: supplier } };
  if (decimalInput.test(total)) {
    payload.total = BigDecimal.normalize(BigDecimal.fromStringUnsafe(total));
  }
  if (note !== "") payload.note = note;
  return payload;
}

interface WorkspaceLock {
  readonly semaphore: Semaphore.Semaphore;
  users: number;
}
type JournalEntries = readonly CaptureJob[] | readonly RejectedReceipt[];
type Queue = Required<Omit<QueueOptions, "session">> & {
  readonly session: (() => CaptureSessionState) | undefined;
  readonly locks: Map<string, WorkspaceLock>;
  readonly listeners: Set<JobChanges>;
  readonly journalVersions: WeakMap<JournalEntries, string>;
};

const load = Effect.fn("CaptureQueue.load")(function* (
  queue: Queue,
  scope: CaptureScope,
  key?: string,
) {
  const slot = scopeKey(scope);
  const { rows } = queue.storage;
  if (rows !== undefined) {
    // Never act on a row from another account or Workspace, even if the adapter returns one.
    const listed = yield* fromMobilePromise(() => rows.list(scope, key));
    return Arr.filter(listed, (job) => scopeKey(job.scope) === slot);
  }
  const stored = yield* fromMobilePromise(() => queue.storage.load(slot));
  if (stored === null) return [];
  const jobs = yield* decodeCaptureJournal(stored);
  const matching = Arr.filter(jobs, (job) => scopeKey(job.scope) === slot);
  if (matching.length === jobs.length) queue.journalVersions.set(matching, stored);
  return matching;
});

const save = Effect.fn("CaptureQueue.save")(function* (
  queue: Queue,
  scope: CaptureScope,
  entries: JournalEntries,
  previous: JournalEntries,
  expenseId?: ExpenseId,
) {
  const value = yield* encodeCaptureJournal(entries);
  const version = queue.journalVersions.get(previous) ?? (yield* encodeCaptureJournal(previous));
  yield* fromMobilePromise(() => {
    const slot = expenseId === undefined ? scopeKey(scope) : rejectedScopeKey(scope, expenseId);
    return queue.storage.save(slot, value, version);
  });
  queue.journalVersions.set(entries, value);
  for (const listener of queue.listeners) listener(scope);
});

const saveJobs = Effect.fn("CaptureQueue.saveJobs")(function* (
  queue: Queue,
  scope: CaptureScope,
  next: readonly CaptureJob[],
  previous: readonly CaptureJob[],
) {
  const { rows } = queue.storage;
  if (rows === undefined) return yield* save(queue, scope, next, previous);
  yield* fromMobilePromise(() => rows.change(scope, previous, next));
  for (const listener of queue.listeners) listener(scope);
});

// Row storage collects unreferenced files itself, so a failed delete after the reference is gone
// only leaves garbage. Legacy storage has no collector and reports the failure.
const releaseFiles = (queue: Queue, refs: readonly SavedFileRef[]) => {
  const { removeBytes } = queue;
  const released = Effect.forEach(refs, (ref) => fromMobilePromise(() => removeBytes(ref)), {
    concurrency: "unbounded",
    discard: true,
  });
  return queue.storage.rows === undefined ? released : Effect.ignore(released);
};

const loadRejected = Effect.fn("CaptureQueue.loadRejected")(function* (
  queue: Queue,
  scope: CaptureScope,
  expenseId: ExpenseId,
) {
  const stored = yield* fromMobilePromise(() =>
    queue.storage.load(rejectedScopeKey(scope, expenseId)),
  );
  if (stored === null) return [];
  const items = yield* decodeRejectedReceipts(stored);
  queue.journalVersions.set(items, stored);
  return items;
});

const persistRejected = Effect.fn("CaptureQueue.persistRejected")(function* (
  queue: Queue,
  scope: CaptureScope,
  job: CaptureJob,
) {
  if (job.expenseId === null) return;
  const rejected: RejectedReceipt[] = [];
  for (const receipt of job.files) {
    if (receipt.result?.kind === "rejected") {
      rejected.push({
        key: receipt.key,
        name: receipt.file.name,
        contentType: receipt.file.contentType,
        size: receipt.file.size,
        error: receipt.result.error,
      });
    }
  }
  if (rejected.length === 0) return;
  const existing = yield* loadRejected(queue, scope, job.expenseId);
  const existingKeys = new Set(Arr.map(existing, (entry) => entry.key));
  const merged = [...existing, ...Arr.filter(rejected, (entry) => !existingKeys.has(entry.key))];
  if (merged.length !== existing.length) {
    yield* save(queue, scope, merged, existing, job.expenseId);
  }
});

const sessionAllowsWrite = (queue: Queue, principalId: string): boolean => {
  if (queue.session === undefined) return true;
  const state = queue.session();
  return state._tag === "Active" && state.mode === "stored" && state.userId === principalId;
};

const canWriteNow = Effect.fn("CaptureQueue.canWriteNow")(function* (
  queue: Queue,
  access: CaptureAccess,
) {
  if (!(sessionAllowsWrite(queue, access.scope.principalId) && access.canWrite())) return false;
  if (access.verifyWrite !== undefined) return yield* fromMobilePromise(access.verifyWrite);
  return true;
});

const dropFinished = Effect.fn("CaptureQueue.dropFinished")(function* (
  queue: Queue,
  scope: CaptureScope,
  jobs: readonly CaptureJob[],
  job: CaptureJob,
) {
  // Persist rejected filenames and issues before removing the job so reopening the expense shows them.
  yield* persistRejected(queue, scope, job);
  const refs = Arr.map(job.files, (receipt) => receipt.file.ref);
  const remaining = Arr.filter(jobs, (other) => other.key !== job.key);
  if (queue.storage.rows !== undefined) {
    // Drop the reference first; a crash before the delete leaves a file the adapter collects.
    yield* saveJobs(queue, scope, remaining, jobs);
    yield* releaseFiles(queue, refs);
    return remaining;
  }
  // Keep the completed job until its local files have been released, so a restart can finish cleanup.
  yield* releaseFiles(queue, refs);
  yield* saveJobs(queue, scope, remaining, jobs);
  return remaining;
});

interface ReplayOptions {
  readonly onProgress?: (key: string, progress: number) => void;
  readonly reconnect?: boolean;
}

interface ReplayCursor {
  readonly queue: Queue;
  readonly access: CaptureAccess;
  readonly network: CaptureNetwork;
  readonly options: ReplayOptions;
  readonly submitted: Pick<NonNullable<CaptureJob["submission"]>, "fields" | "payload">;
  jobs: readonly CaptureJob[];
  job: CaptureJob;
}

const updateReplay = Effect.fn("CaptureQueue.update")(function* (
  replay: ReplayCursor,
  changes: Partial<CaptureJob>,
) {
  const updated = { ...replay.job, ...changes };
  const next = Arr.map(replay.jobs, (entry) => (entry.key === updated.key ? updated : entry));
  yield* saveJobs(replay.queue, replay.access.scope, next, replay.jobs);
  replay.jobs = next;
  replay.job = updated;
});

const failReplay = Effect.fn("CaptureQueue.fail")(function* (replay: ReplayCursor, error: UiError) {
  const { now } = replay.queue;
  const prior = replay.options.reconnect === true ? undefined : replay.job.submission?.failure;
  const attempt = prior?.kind === "retry" ? prior.attempt + 1 : 0;
  const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0];
  const failure: CaptureFailure = isAutoRetryable(error)
    ? {
        kind: "retry",
        error,
        attempt,
        nextAt: now() + Math.max(delay, (retryAfterSeconds(error) ?? 0) * 1000),
      }
    : { kind: error._tag === "Unauthorized" ? "needsSignIn" : "blocked", error };
  yield* updateReplay(replay, { submission: { ...replay.submitted, failure } });
});

const failIfWritable = Effect.fn("CaptureQueue.failIfWritable")(function* (
  replay: ReplayCursor,
  error: UiError,
) {
  if (yield* canWriteNow(replay.queue, replay.access)) yield* failReplay(replay, error);
});

// A late native reply must be reconciled by the next authorized worker with
// the same request key. Legacy journals pin successful replies to their owner.
const maySettle = (replay: ReplayCursor) =>
  replay.queue.storage.rows === undefined
    ? Effect.succeed(true)
    : canWriteNow(replay.queue, replay.access);

const recordExpense = Effect.fn("CaptureQueue.record")(function* (replay: ReplayCursor) {
  const { queue, access, network, submitted } = replay;
  const { now } = queue;
  const firstAttempt = replay.job.recordAttemptAt;
  if (firstAttempt !== undefined && !requestKeyReplayWindowOpen(firstAttempt, now())) {
    yield* updateReplay(replay, { submission: { ...submitted, failure: { kind: "expired" } } });
    return null;
  }
  if (network.isOnline !== undefined && !(yield* fromMobilePromise(network.isOnline))) {
    yield* failReplay(replay, UiError.offline);
    return null;
  }
  if (!(yield* canWriteNow(queue, access))) return null;
  if (firstAttempt === undefined) yield* updateReplay(replay, { recordAttemptAt: now() });
  if (!(yield* canWriteNow(queue, access))) return null;
  const result = yield* fromMobilePromise(() =>
    network.record(replay.job.scope, replay.job.key, submitted.payload),
  );
  if (result._tag === "Err") {
    yield* failIfWritable(replay, result.error);
    return null;
  }
  if (!(yield* maySettle(replay))) return null;
  yield* updateReplay(replay, { expenseId: result.value, submission: submitted });
  return result.value;
});

function isReceiptRejection(error: UiError) {
  return (
    error._tag === "PayloadTooLarge" ||
    (error._tag === "Invalid" &&
      Arr.every<{ readonly code: string }>(error.issues, (issue) =>
        Str.startsWith("attachment.")(issue.code),
      ))
  );
}

const matchesStoredReceipt = Effect.fn("CaptureQueue.matchesStoredReceipt")(function* (
  read: typeof readReceipt,
  receipt: CaptureFile,
) {
  if (receipt.file.ref._tag === "UnavailableReceipt") return false;
  const result = yield* Effect.result(fromMobilePromise(() => read(receipt.file)));
  if (Result.isFailure(result))
    return Schema.is(InvalidReceipt)(result.failure.cause) ? false : null;
  const actual = result.success.file;
  return actual.sha256 === receipt.file.sha256 && actual.size === receipt.file.size;
});

const uploadReceipt = Effect.fn("CaptureQueue.upload")(function* (
  replay: ReplayCursor,
  expenseId: ExpenseId,
  receipt: CaptureFile,
) {
  const { onProgress } = replay.options;
  onProgress?.(receipt.key, 0);
  const request: UploadRequest = {
    path: `/workspaces/${replay.job.scope.workspaceId}/expenses/${expenseId}/attachments`,
    headers: idempotencyHeaders(receipt.key),
    file: receipt.file,
    onProgress: (progress) => onProgress?.(receipt.key, progress),
  };
  return yield* fromMobilePromise(() => replay.network.upload(request));
});

const finishReceipt = Effect.fn("CaptureQueue.finishReceipt")(function* (
  replay: ReplayCursor,
  receipt: CaptureFile,
  fileResult: NonNullable<CaptureFile["result"]>,
) {
  yield* updateReplay(replay, {
    files: Arr.map(replay.job.files, (entry) =>
      entry.key === receipt.key ? { ...entry, result: fileResult } : entry,
    ),
    submission: replay.submitted,
  });
});

const attachReceipt = Effect.fn("CaptureQueue.attach")(function* (
  replay: ReplayCursor,
  expenseId: ExpenseId,
  receipt: CaptureFile,
) {
  if (!(yield* canWriteNow(replay.queue, replay.access))) return false;
  // Older clients could queue HEIF. Reject that file without blocking the remaining receipts.
  if (validateAttachmentFile(receipt.file) === "unsupported_type") {
    const error = Invalid.make({
      issues: [{ path: ["file", "contentType"], code: "attachment.type_rejected" }],
    });
    yield* finishReceipt(replay, receipt, { kind: "rejected", error });
    return true;
  }
  const matches = yield* matchesStoredReceipt(replay.queue.read, receipt);
  if (matches !== true) {
    // Only confirmed missing or altered native files are terminal. Preserve
    // the bytes after an I/O or hashing error and on legacy storage.
    if (matches === null || replay.queue.storage.rows === undefined) {
      yield* failReplay(replay, UiError.unexpected());
      return false;
    }
    yield* finishReceipt(replay, receipt, { kind: "rejected", error: UiError.unexpected() });
    return true;
  }
  if (!(yield* canWriteNow(replay.queue, replay.access))) return false;
  const result = yield* uploadReceipt(replay, expenseId, receipt);
  if (result._tag === "Err" && !isReceiptRejection(result.error)) {
    yield* failIfWritable(replay, result.error);
    return false;
  }
  if (!(yield* maySettle(replay))) return false;
  const fileResult: NonNullable<CaptureFile["result"]> =
    result._tag === "Ok" ? { kind: "uploaded" } : { kind: "rejected", error: result.error };
  yield* finishReceipt(replay, receipt, fileResult);
  return true;
});

const replayJob = Effect.fn("CaptureQueue.replay")(function* (
  queue: Queue,
  access: CaptureAccess,
  network: CaptureNetwork,
  jobs: readonly CaptureJob[],
  job: CaptureJob,
  options: ReplayOptions,
) {
  const submission = job.submission;
  if (submission === undefined || !(yield* canWriteNow(queue, access))) return { jobs, job };
  const { fields, payload } = submission;
  const replay: ReplayCursor = {
    queue,
    access,
    network,
    options,
    submitted: { fields, payload },
    jobs,
    job,
  };

  const expenseId = job.expenseId ?? (yield* recordExpense(replay));
  if (expenseId === null) return replay;
  for (const receipt of replay.job.files) {
    if (receipt.result !== undefined) continue;
    if (!(yield* attachReceipt(replay, expenseId, receipt))) return replay;
  }

  if (!(yield* maySettle(replay))) return replay;
  yield* updateReplay(replay, { done: true });
  replay.jobs = yield* dropFinished(queue, access.scope, replay.jobs, replay.job);
  return replay;
});

const dismissRejected = Effect.fn("CaptureQueue.dismissRejected")(function* (
  queue: Queue,
  access: CaptureAccess,
  expenseId: ExpenseId,
  fileKey: string,
) {
  if (!(yield* canWriteNow(queue, access))) return;
  const existing = yield* loadRejected(queue, access.scope, expenseId);
  const remaining = Arr.filter(existing, (entry) => entry.key !== fileKey);
  if (remaining.length !== existing.length) {
    yield* save(queue, access.scope, remaining, existing, expenseId);
  }
});

const clearRejected = Effect.fn("CaptureQueue.clearRejected")(function* (
  queue: Queue,
  access: CaptureAccess,
  expenseId: ExpenseId,
) {
  if (!(yield* canWriteNow(queue, access))) return;
  const existing = yield* loadRejected(queue, access.scope, expenseId);
  if (existing.length > 0) yield* save(queue, access.scope, [], existing, expenseId);
});

const stageSource = Effect.fn("CaptureQueue.stageSource")(function* (
  queue: Queue,
  source: CaptureSource,
  files: CaptureFile[],
) {
  const { key, read, saveBytes } = queue;
  const captured = yield* fromMobilePromise(() => read(source));
  const index = Option.getOrUndefined(
    Arr.findFirstIndex(files, (entry) => entry.file.sha256 === captured.file.sha256),
  );
  if (index === undefined) {
    const fileKey = yield* fromMobilePromise(key);
    const ref = yield* fromMobilePromise(() => saveBytes(fileKey, source.name, captured.bytes));
    files.push({
      key: fileKey,
      file: { ...captured.file, ref },
      sources: source.source === undefined ? [] : [source.source],
    });
    return;
  }
  const existing = files[index];
  if (existing !== undefined && source.source !== undefined) {
    files[index] = { ...existing, sources: [...existing.sources, source.source] };
  }
});

function hasSource(jobs: readonly CaptureJob[], source: string) {
  return Arr.some(jobs, (job) => Arr.some(job.files, (entry) => entry.sources.includes(source)));
}

const stageSources = Effect.fn("CaptureQueue.stageSources")(function* (
  queue: Queue,
  access: CaptureAccess,
  jobs: readonly CaptureJob[],
  sources: readonly CaptureSource[],
  files: CaptureFile[],
) {
  const issues: CaptureIssue[] = [];
  const acknowledge: string[] = [];
  for (const source of sources) {
    if (!access.canWrite()) break;
    if (source.source !== undefined && hasSource(jobs, source.source)) {
      acknowledge.push(source.source);
      continue;
    }

    const staged = yield* Effect.result(stageSource(queue, source, files));
    if (Result.isFailure(staged)) {
      const error = staged.failure.cause;
      if (!Schema.is(InvalidReceipt)(error)) {
        issues.push("unreadable");
        continue;
      }
      issues.push(error.issue);
    }
    if (source.source !== undefined) acknowledge.push(source.source);
  }
  return { issues, acknowledge };
});

const stage = Effect.fn("CaptureQueue.stage")(function* (
  queue: Queue,
  access: CaptureAccess,
  target: ExpenseId | null,
  sources: readonly CaptureSource[],
): Effect.fn.Return<
  {
    job: CaptureJob | undefined;
    issues: CaptureIssue[];
    acknowledge: string[];
  },
  QueueError
> {
  const { scope } = access;
  const { key } = queue;
  if (!access.canWrite()) return { job: undefined, issues: [], acknowledge: [] };
  const jobs = yield* load(queue, scope);
  const draft = Option.getOrUndefined(
    Arr.findFirst(
      jobs,
      (candidate) => candidate.targetExpenseId === target && candidate.submission === undefined,
    ),
  );
  const files = [...(draft?.files ?? [])];
  const staged = yield* stageSources(queue, access, jobs, sources, files);
  if (files.length === 0) return { job: draft, ...staged };
  const job: CaptureJob = {
    key: draft?.key ?? (yield* fromMobilePromise(() => key())),
    scope: draft?.scope ?? scope,
    targetExpenseId: target,
    expenseId: target,
    files,
  };
  const next =
    draft === undefined
      ? [...jobs, job]
      : Arr.map(jobs, (entry) => (entry === draft ? job : entry));
  yield* saveJobs(queue, scope, next, jobs);
  // Row storage commits the retention stamp in the same transaction.
  if (queue.storage.rows === undefined)
    yield* fromMobilePromise(() => recordCaptureActivity()).pipe(Effect.ignore);
  return { job, ...staged };
});

const remove = Effect.fn("CaptureQueue.remove")(function* (
  queue: Queue,
  access: CaptureAccess,
  jobKey: string,
  fileKey: string,
) {
  if (!access.canWrite()) return;
  const jobs = yield* load(queue, access.scope, jobKey);
  const job = Option.getOrUndefined(Arr.findFirst(jobs, (entry) => entry.key === jobKey));
  if (job === undefined || job.submission !== undefined) return;
  const receipt = Option.getOrUndefined(Arr.findFirst(job.files, (entry) => entry.key === fileKey));
  if (receipt === undefined) return;
  const files = Arr.filter(job.files, (entry) => entry.key !== fileKey);
  const remaining = Arr.flatMap(jobs, (entry) => {
    if (entry !== job) return [entry];
    return files.length === 0 ? [] : [{ ...job, files }];
  });
  yield* saveJobs(queue, access.scope, remaining, jobs);
  yield* releaseFiles(queue, [receipt.file.ref]);
});

const discard = Effect.fn("CaptureQueue.discard")(function* (
  queue: Queue,
  access: CaptureAccess,
  jobKey: string,
) {
  if (!access.canWrite()) return;
  const jobs = yield* load(queue, access.scope, jobKey);
  const job = Option.getOrUndefined(Arr.findFirst(jobs, (entry) => entry.key === jobKey));
  const failure = job?.submission?.failure;
  if (job === undefined || (failure?.kind !== "blocked" && failure?.kind !== "expired")) return;
  const done = { ...job, done: true as const };
  const updated = Arr.map(jobs, (entry) => (entry === job ? done : entry));
  yield* saveJobs(queue, access.scope, updated, jobs);
  yield* dropFinished(queue, access.scope, updated, done);
});

const submit = Effect.fn("CaptureQueue.submit")(function* (
  queue: Queue,
  access: CaptureAccess,
  network: CaptureNetwork,
  jobKey: string,
  fields: CaptureFields,
  onProgress: NonNullable<ReplayOptions["onProgress"]>,
) {
  if (!access.canWrite()) return;
  let jobs: readonly CaptureJob[] = yield* load(queue, access.scope, jobKey);
  let job = Option.getOrUndefined(Arr.findFirst(jobs, (entry) => entry.key === jobKey));
  if (job === undefined || job.files.length === 0 || job.done === true || !canRetryCapture(job)) {
    return job;
  }
  if (job.submission === undefined) {
    const submitted = { ...job, submission: { fields, payload: capturePayload(fields) } };
    const next = Arr.map(jobs, (entry) => (entry.key === submitted.key ? submitted : entry));
    yield* saveJobs(queue, access.scope, next, jobs);
    jobs = next;
    job = submitted;
  }
  return (yield* replayJob(queue, access, network, jobs, job, { onProgress })).job;
});

interface DrainOptions {
  readonly reconnect?: boolean;
  readonly signedIn?: boolean;
}

function canDrain(job: CaptureJob, options: DrainOptions) {
  if (job.submission === undefined) return false;
  const failure = job.submission.failure;
  if (failure === undefined) return true;
  return (
    failure.kind !== "blocked" &&
    failure.kind !== "expired" &&
    (failure.kind !== "needsSignIn" || options.signedIn === true)
  );
}

function isRetryDue(job: CaptureJob, options: ReplayOptions, now: () => number) {
  const failure = job.submission?.failure;
  return failure?.kind !== "retry" || options.reconnect === true || failure.nextAt <= now();
}

// Re-read each job when it is claimed, so a job another worker settled is never replayed from the
// snapshot taken when the drain started.
const claim = Effect.fn("CaptureQueue.claim")(function* (
  queue: Queue,
  access: CaptureAccess,
  key: string,
) {
  if (!(yield* canWriteNow(queue, access))) return "revoked" as const;
  const jobs = yield* load(queue, access.scope, key);
  const job = Option.getOrUndefined(Arr.findFirst(jobs, (entry) => entry.key === key));
  return job === undefined ? undefined : { jobs, job };
});

const drainJob = Effect.fn("CaptureQueue.drainJob")(function* (
  queue: Queue,
  access: CaptureAccess,
  network: CaptureNetwork,
  key: string,
  options: DrainOptions,
) {
  const claimed = yield* claim(queue, access, key);
  if (claimed === "revoked" || claimed === undefined) return claimed;
  const { jobs, job } = claimed;
  if (job.done === true) {
    yield* dropFinished(queue, access.scope, jobs, job);
    return;
  }
  if (!(canDrain(job, options) && isRetryDue(job, options, queue.now))) return job;
  return (yield* replayJob(queue, access, network, jobs, job, options)).job;
});

const drain = Effect.fn("CaptureQueue.drain")(function* (
  queue: Queue,
  access: CaptureAccess,
  network: CaptureNetwork,
  options: DrainOptions = {},
) {
  const completed: CaptureJob[] = [];
  let nextAt: number | undefined;
  if (!access.canWrite()) return { completed, nextAt };
  const loaded = yield* load(queue, access.scope);
  for (const { key } of loaded) {
    const job = yield* drainJob(queue, access, network, key, options);
    if (job === "revoked") break;
    if (job === undefined) continue;
    if (job.done === true) completed.push(job);
    const retry = job.submission?.failure;
    if (retry?.kind === "retry") nextAt = Math.min(nextAt ?? retry.nextAt, retry.nextAt);
  }
  return { completed, nextAt };
});

function subscribe(queue: Queue, listener: JobChanges) {
  queue.listeners.add(listener);
  return () => {
    queue.listeners.delete(listener);
  };
}

function withWorkspaceLock<Args extends unknown[], A>(
  queue: Queue,
  operation: (queue: Queue, access: CaptureAccess, ...args: Args) => Effect.Effect<A, QueueError>,
) {
  return (access: CaptureAccess, ...args: Args) => {
    // Serialize each Workspace even if another principal's request is still in flight.
    const slot = access.scope.workspaceId;
    const { storage } = queue;
    const work = operation(queue, access, ...args);
    return runQueueEffect(
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const lock = queue.locks.get(slot) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
          lock.users += 1;
          queue.locks.set(slot, lock);
          return lock;
        }),
        (lock) =>
          lock.semaphore.withPermits(1)(
            fromMobilePromise(() => storage.lock(slot, () => runQueueEffect(work))),
          ),
        (lock) =>
          Effect.sync(() => {
            lock.users -= 1;
            if (lock.users === 0) queue.locks.delete(slot);
          }),
      ),
    );
  };
}

export function makeCaptureQueue({
  storage,
  saveBytes,
  removeBytes,
  read = readReceipt,
  key = () => runFeatureEffect(uuidV7),
  now = () => runFeatureSync(Clock.currentTimeMillis),
  session,
}: QueueOptions) {
  const queue: Queue = {
    storage,
    saveBytes,
    removeBytes,
    read,
    key,
    now,
    session,
    locks: new Map(),
    listeners: new Set(),
    journalVersions: new WeakMap(),
  };
  return {
    load: (scope: CaptureScope) => runQueueEffect(load(queue, scope)),
    loadRejected: (scope: CaptureScope, expenseId: ExpenseId) =>
      runQueueEffect(loadRejected(queue, scope, expenseId)),
    dismissRejected: withWorkspaceLock(queue, dismissRejected),
    clearRejected: withWorkspaceLock(queue, clearRejected),
    subscribe: (listener: JobChanges) => subscribe(queue, listener),
    stage: withWorkspaceLock(queue, stage),
    remove: withWorkspaceLock(queue, remove),
    discard: withWorkspaceLock(queue, discard),
    submit: withWorkspaceLock(queue, submit),
    drain: withWorkspaceLock(queue, drain),
  };
}

export function canRetryCapture(job: CaptureJob) {
  const failure = job.submission?.failure;
  if (failure?.kind === "expired") return false;
  const error = failure?.error;
  return (
    error === undefined ||
    (isRetryable(error) && error._tag !== "Conflict") ||
    error._tag === "Unauthorized"
  );
}

function isCaptureJobBlocked(job: CaptureJob, canWrite: boolean): boolean {
  if (job.done === true) return false;
  const failure = job.submission?.failure;
  if (failure?.kind === "blocked" || failure?.kind === "expired") return true;
  if (job.submission !== undefined && !canWrite) return true;
  return false;
}

export function summarizeCaptureJobs(
  entries: readonly { readonly jobs: readonly CaptureJob[]; readonly canWrite: boolean }[],
): CaptureQueueSummary {
  let pendingCount = 0;
  let blockedCount = 0;
  for (const entry of entries) {
    for (const job of entry.jobs) {
      if (job.done === true) continue;
      pendingCount += 1;
      if (isCaptureJobBlocked(job, entry.canWrite)) blockedCount += 1;
    }
  }
  return { pendingCount, blockedCount, hasBlocked: blockedCount > 0 };
}
