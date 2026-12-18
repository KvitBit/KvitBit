/**
 * The module steps a `RecurringIssuance` workflow and the `RecurringSweep` cron call
 * (core-ports 7.2, 7.3). Workflows and crons are defined later; these are their bodies.
 *
 * Exactly once per (schedule, occurrence), across crashes, retries and concurrent runs:
 * - "issue" runs in ONE transaction: lock the schedule row, return the existing `issued` run if
 *   there is one, else call `Documents.issue` (a savepoint of this transaction), upsert the run
 *   as `issued` and advance `next_occurrence`. A crash anywhere rolls all of it back; a
 *   concurrent run waits on the lock and then sees the run.
 * - "send" is a separate step and transaction: an issued run with autoSend records
 *   `send: "pending"`; the step calls `Documents.send` and records the delivery in the same
 *   transaction. A crash between issue and send leaves the run pending, so rerunning the
 *   occurrence sends only.
 * - Expected failures (Invalid, NotFound, Forbidden from Documents) pause the schedule and record
 *   the run as data (rule J6); other failures (Unavailable, Conflict) fail the step for retry.
 *
 * Every step runs as the sealed System caller of its job, `RecurringIssuance{scheduleId,
 * occurrence}`, and refuses any other caller (R4, R5): Members never call these.
 */

import type {
  Caller,
  DeliveryId,
  IsoDate,
  IssueCode,
  ScheduleId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { type Action, type CoreError, Documents, Forbidden } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { pragueDate } from "../../engines/calendar";
import { systemCaller } from "../../internal/system";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { DocumentContacts } from "../documents/ports";
import { Alerts } from "../notifications/emit";
import { lacksBillingEmail } from "./contactEmail";
import { RecurringDocumentLink } from "./links";
import type { RunRow, ScheduleRow } from "./repo";
import { dieOnUnique, RecurringRepo } from "./repo";
import { documentInputOf } from "./service";
import type { SweepDecision } from "./sweep";
import { decideDue, isMissed, issueEligibility, occurrenceAfter, ruleOf } from "./sweep";
import type { RecurringWake, WakeStatus } from "./wakeups";
import { checkWake, RecurringWakeups, requestWake } from "./wakeups";

/** Request key of the occurrence's issue (core-ports 7.2); also the workflow key's suffix. */
export const occurrenceKey: {
  (occurrence: IsoDate): (scheduleId: ScheduleId) => string;
  (scheduleId: ScheduleId, occurrence: IsoDate): string;
} = Fn.dual(
  2,
  (scheduleId: ScheduleId, occurrence: IsoDate) => `recurring:${scheduleId}:${occurrence}`,
);

export type SkipReason = "detached" | "paused" | "not_next" | "not_due" | "archived" | "not_missed";

export type IssueOutcome =
  /** The occurrence's document; `replayed` when an earlier run had already issued it. */
  | { readonly _tag: "Issued"; readonly run: RunRow; readonly replayed: boolean }
  /** Documents refused the occurrence; the schedule is paused (RecurringIssuanceFailed). */
  | { readonly _tag: "Paused"; readonly reason: IssueCode | null; readonly run: RunRow }
  /** Nothing to do: the occurrence is not the schedule's next due one. */
  | { readonly _tag: "Skipped"; readonly reason: SkipReason };

export type SendOutcome =
  | { readonly _tag: "Queued"; readonly deliveryId: DeliveryId; readonly replayed: boolean }
  | { readonly _tag: "NotRequested" }
  | { readonly _tag: "Paused"; readonly reason: IssueCode | null; readonly run: RunRow }
  /** No issued run for the occurrence (yet). */
  | { readonly _tag: "NotIssued" };

export interface OccurrenceResult {
  readonly issue: IssueOutcome;
  readonly send: SendOutcome | null;
}

type StepError = CoreError;

export class RecurringIssuance extends Context.Service<
  RecurringIssuance,
  {
    /** Activity "issue" + "advance": exactly one document for the occurrence. */
    readonly issue: (
      caller: Caller,
      scheduleId: ScheduleId,
      occurrence: IsoDate,
    ) => Effect.Effect<IssueOutcome, StepError>;
    /** Activity "enqueue-delivery": queues the issued document's email once, if autoSend. */
    readonly send: (
      caller: Caller,
      scheduleId: ScheduleId,
      occurrence: IsoDate,
    ) => Effect.Effect<SendOutcome, StepError>;
    /** The whole workflow body: issue, then send when the run is pending. Safe to rerun. */
    readonly run: (
      caller: Caller,
      scheduleId: ScheduleId,
      occurrence: IsoDate,
    ) => Effect.Effect<OccurrenceResult, StepError>;
    /** The sweep's catch-up cap: pauses the schedule with `schedule.missed_occurrences`. */
    readonly pauseMissed: (
      caller: Caller,
      scheduleId: ScheduleId,
      occurrence: IsoDate,
    ) => Effect.Effect<IssueOutcome, StepError>;
    /** Cross-tenant: what this sweep tick does, at the current instant (Prague date). */
    readonly due: Effect.Effect<ReadonlyArray<SweepDecision>, StepError>;
    /**
     * Cross-tenant (OutboxReconcile, J1a): occurrences issued with autoSend whose send is still
     * pending after `olderThanMillis` (a crash between issue and send). Rerun `run` for each, as
     * its job's System caller: it sends only.
     */
    readonly pendingSends: (olderThanMillis: number) => Effect.Effect<
      ReadonlyArray<{
        readonly workspaceId: WorkspaceId;
        readonly scheduleId: ScheduleId;
        readonly occurrence: IsoDate;
      }>,
      StepError
    >;
    /**
     * One RecurringSweep tick: `start` runs for each occurrence to issue (it starts the
     * workflow), as the System caller of that occurrence's job; missed occurrences pause their
     * schedule here. One decision's failure is logged and does not stop the others.
     */
    readonly sweep: <E>(
      start: (caller: Caller, decision: SweepDecision) => Effect.Effect<void, E>,
    ) => Effect.Effect<ReadonlyArray<SweepDecision>, StepError>;
    /** A woken RecurringIssuance: issue now, sleep again, or end (`wakeStatus`). */
    readonly check: (wake: RecurringWake) => Effect.Effect<WakeStatus, StepError>;
  }
>()("@kvitbit/core/modules/recurring/issuance/RecurringIssuance") {}

/** The pause reason a Documents failure records; null when no IssueCode names it. */
const failureCode = (error: CoreError): IssueCode | null =>
  error._tag === "Invalid" ? error.issues[0].code : null;

/** The pausing error when no IssueCode names it, e.g. `NotFound:Contact`. */
const failureError = (error: CoreError): string | null => {
  switch (error._tag) {
    case "NotFound":
      return `NotFound:${error.entity}`;
    case "Forbidden":
      return `Forbidden:${error.action}`;
    case "Conflict":
      return `Conflict:${error.reason}`;
    default:
      return null;
  }
};

/**
 * Documents failures that pause the schedule (J6: failure is data). `Unavailable` and a
 * `Conflict{revision_changed}` race are transient: they fail the step so the workflow retries.
 * Every other Conflict (locked, illegal transition, duplicate) would fail forever, so it pauses.
 */
const pauses = (error: CoreError): boolean =>
  error._tag === "Invalid" ||
  error._tag === "NotFound" ||
  error._tag === "Forbidden" ||
  (error._tag === "Conflict" && error.reason !== "revision_changed");

interface RecurringDocumentDeps {
  readonly store: CoreStore["Service"];
  readonly repo: RecurringRepo["Service"];
  readonly documents: Documents["Service"];
}

interface IssueDeps extends RecurringDocumentDeps {
  readonly contacts: DocumentContacts["Service"];
  readonly links: RecurringDocumentLink["Service"];
  readonly wakeups: RecurringWakeups["Service"];
}

export const makeRecurringIssuance = Effect.gen(function* () {
  const store = yield* CoreStore;
  const ids = yield* IdGenerator;
  const repo = yield* RecurringRepo;
  const documents = yield* Documents;
  const links = yield* RecurringDocumentLink;
  const contacts = yield* DocumentContacts;
  const alerts = yield* Alerts;
  const wakeups = yield* RecurringWakeups;
  const deps = { store, repo, documents, links, contacts, wakeups };
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(CoreStore, store),
      Effect.provideService(IdGenerator, ids),
      Effect.provideService(Alerts, alerts),
    );

  const issue: RecurringIssuance["Service"]["issue"] = Effect.fn("issue")(
    function* (caller, scheduleId, occurrence) {
      const workspaceId = yield* authorizeJob(caller, "document.issue", scheduleId, occurrence);
      return yield* store.transaction(
        issueLocked(deps, caller, workspaceId, scheduleId, occurrence),
      );
    },
    provide,
    dieOnUnique,
    orUnavailable,
  );

  const send: RecurringIssuance["Service"]["send"] = Effect.fn("send")(
    function* (caller, scheduleId, occurrence) {
      const workspaceId = yield* authorizeJob(caller, "document.send", scheduleId, occurrence);
      return yield* store.transaction(
        sendLocked(deps, caller, workspaceId, scheduleId, occurrence),
      );
    },
    provide,
    dieOnUnique,
    orUnavailable,
  );

  const run: RecurringIssuance["Service"]["run"] = Effect.fn("run")(
    function* (caller, scheduleId, occurrence) {
      const issued = yield* issue(caller, scheduleId, occurrence);
      if (issued._tag !== "Issued" || issued.run.send === "none") {
        return { issue: issued, send: null };
      }
      return { issue: issued, send: yield* send(caller, scheduleId, occurrence) };
    },
  );

  const pauseMissed: RecurringIssuance["Service"]["pauseMissed"] = Effect.fn("pauseMissed")(
    function* (caller, scheduleId, occurrence) {
      const workspaceId = yield* authorizeJob(caller, "document.issue", scheduleId, occurrence);
      return yield* store.transaction(
        Effect.gen(function* () {
          const schedule = yield* repo.lockSchedule(workspaceId, scheduleId);
          const day = yield* today;
          const eligibility = issueEligibility(schedule, occurrence, day);
          if (eligibility._tag === "Ineligible") {
            return { _tag: "Skipped", reason: eligibility.reason } as const;
          }
          if (!isMissed(occurrence, day, schedule.catchUpThrough)) {
            return { _tag: "Skipped", reason: "not_missed" } as const;
          }
          return yield* pauseForMissed(repo, caller, schedule, occurrence);
        }),
      );
    },
    provide,
    dieOnUnique,
    orUnavailable,
  );

  const pendingSends: RecurringIssuance["Service"]["pendingSends"] = Effect.fn("pendingSends")(
    function* (olderThanMillis) {
      const now = yield* DateTime.now;
      const before = now.pipe(
        DateTime.subtract({ milliseconds: olderThanMillis }),
        DateTime.formatIso,
      );
      const rows = yield* store.transaction(repo.pendingSendRuns(before));
      return EffectArray.map(rows, (row) => ({
        workspaceId: row.workspaceId,
        scheduleId: row.scheduleId,
        occurrence: row.occurrence,
      }));
    },
    orUnavailable,
  );

  const due: RecurringIssuance["Service"]["due"] = Effect.gen(function* () {
    const day = yield* today;
    const rows = yield* store.transaction(repo.dueSchedules(day));
    return decideDue(rows, day);
  }).pipe(orUnavailable);

  const sweep = makeSweep(due, pauseMissed);

  const check: RecurringIssuance["Service"]["check"] = (wake) =>
    checkWake(wake).pipe(
      Effect.provideService(CoreStore, store),
      Effect.provideService(RecurringRepo, repo),
      orUnavailable,
    );

  return RecurringIssuance.of({ issue, send, run, pauseMissed, due, pendingSends, sweep, check });
});

const makeSweep = (
  due: RecurringIssuance["Service"]["due"],
  pauseMissed: RecurringIssuance["Service"]["pauseMissed"],
): RecurringIssuance["Service"]["sweep"] =>
  Effect.fn("sweep")(function* <E>(
    start: (caller: Caller, decision: SweepDecision) => Effect.Effect<void, E>,
  ) {
    const decisions = yield* due;
    yield* Effect.forEach(
      decisions,
      (decision) => {
        const caller = systemCaller(decision.workspaceId, {
          _tag: "RecurringIssuance",
          scheduleId: decision.scheduleId,
          occurrence: decision.occurrence,
        });
        const step: Effect.Effect<void, E | StepError> =
          decision.action === "pause_missed"
            ? Effect.asVoid(pauseMissed(caller, decision.scheduleId, decision.occurrence))
            : start(caller, decision);
        return step.pipe(
          // Interruption (shutdown, cron cancel) stops the tick; other failures are logged.
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("RecurringSweep: decision failed", decision, cause),
          ),
        );
      },
      { discard: true, concurrency: 1 },
    );
    return decisions;
  });

const issueLocked = Effect.fnUntraced(function* (
  { store, repo, documents, links, contacts, wakeups }: IssueDeps,
  caller: Caller,
  workspaceId: WorkspaceId,
  scheduleId: ScheduleId,
  occurrence: IsoDate,
) {
  const schedule = yield* repo.lockSchedule(workspaceId, scheduleId);
  const existing = yield* repo.findRun(workspaceId, scheduleId, occurrence);
  if (Option.isSome(existing) && existing.value.outcome === "issued") {
    return { _tag: "Issued", run: existing.value, replayed: true } as const;
  }
  const day = yield* today;
  const eligibility = issueEligibility(schedule, occurrence, day);
  if (eligibility._tag === "Ineligible") {
    return { _tag: "Skipped", reason: eligibility.reason } as const;
  }
  // A workflow that started on time but runs past the cap pauses instead of issuing.
  if (isMissed(occurrence, day, schedule.catchUpThrough)) {
    return yield* pauseForMissed(repo, caller, schedule, occurrence);
  }
  const template = yield* repo.getTemplate(workspaceId, schedule.templateId);
  if (template.archivedAt !== null) return { _tag: "Skipped", reason: "archived" } as const;
  // The Contact may have lost its billing email since the schedule was saved (flow 4.3).
  if (
    schedule.autoSend &&
    (yield* lacksBillingEmail(contacts, workspaceId, template.input.contact))
  ) {
    return yield* pauseWithoutIssue(repo, caller, schedule, occurrence, {
      outcome: "failed",
      reason: "schedule.contact_email_required",
    });
  }
  const input = {
    ...documentInputOf(template.input),
    kind: schedule.issueAs,
    issuedOn: occurrence,
    taxableSupplyOn: occurrence,
  };
  // A savepoint: a refused issue reverts only Documents' writes. The link stamps the
  // document with its occurrence (unique backstop, documents(schedule_id, occurrence)).
  const issued = yield* Effect.result(
    store
      .transaction(
        Effect.tap(documents.issue(caller, { input }), (issuedDocument) =>
          links.link(workspaceId, issuedDocument.id, { scheduleId, occurrence }),
        ),
      )
      .pipe(dieOnUnique),
  );
  if (Result.isFailure(issued)) {
    const error = issued.failure;
    if (error._tag === "StoreUnavailable" || !pauses(error)) return yield* error;
    const reason = failureCode(error);
    yield* pauseSchedule(repo, caller, schedule, reason, occurrence, failureError(error));
    const run = yield* upsertRun(repo, workspaceId, scheduleId, occurrence, {
      outcome: "failed",
      documentId: null,
      documentNumber: null,
      deliveryId: null,
      send: "none",
      failure: reason,
    });
    return { _tag: "Paused", reason, run } as const;
  }
  const document = issued.success;
  const run = yield* upsertRun(repo, workspaceId, scheduleId, occurrence, {
    outcome: "issued",
    documentId: document.id,
    documentNumber: document.number,
    deliveryId: null,
    // Snapshot of autoSend: a later schedule change does not affect this occurrence.
    send: schedule.autoSend ? "pending" : "none",
    failure: null,
  });
  // "advance": compare-and-set on the schedule row locked above; wake the next occurrence.
  const advanced = yield* repo.updateSchedule(
    { ...schedule, nextOccurrence: occurrenceAfter(ruleOf(schedule), occurrence) },
    schedule.revision,
  );
  yield* requestWake(advanced, store, wakeups);
  return { _tag: "Issued", run, replayed: false } as const;
});

const sendLocked = Effect.fnUntraced(function* (
  { store, repo, documents }: RecurringDocumentDeps,
  caller: Caller,
  workspaceId: WorkspaceId,
  scheduleId: ScheduleId,
  occurrence: IsoDate,
) {
  const schedule = yield* repo.lockSchedule(workspaceId, scheduleId);
  const found = yield* repo.findRun(workspaceId, scheduleId, occurrence);
  if (Option.isNone(found) || found.value.outcome !== "issued") {
    return { _tag: "NotIssued" } as const;
  }
  const run = found.value;
  if (run.send === "queued" && run.deliveryId !== null) {
    return { _tag: "Queued", deliveryId: run.deliveryId, replayed: true } as const;
  }
  if (run.send === "failed") return { _tag: "Paused", reason: run.failure, run } as const;
  if (run.send !== "pending" || run.documentId === null) {
    return { _tag: "NotRequested" } as const;
  }
  const sent = yield* Effect.result(store.transaction(documents.send(caller, run.documentId)));
  if (Result.isFailure(sent)) {
    const error = sent.failure;
    if (error._tag === "StoreUnavailable" || !pauses(error)) return yield* error;
    const reason = failureCode(error);
    // The document stays issued; resume does not retry the send (send it manually).
    if (schedule.detachedAt === null && schedule.pausedAt === null) {
      yield* pauseSchedule(repo, caller, schedule, reason, occurrence, failureError(error));
    }
    const failed = yield* upsertRun(repo, workspaceId, scheduleId, occurrence, {
      ...run,
      send: "failed",
      failure: reason,
    });
    return { _tag: "Paused", reason, run: failed } as const;
  }
  const deliveryId = sent.success.deliveryId;
  yield* upsertRun(repo, workspaceId, scheduleId, occurrence, {
    ...run,
    deliveryId,
    send: "queued",
  });
  return { _tag: "Queued", deliveryId, replayed: false } as const;
});

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const today = Effect.map(Clock.currentTimeMillis, pragueDate);

/** R4: only the System caller of this very occurrence's job. */
const authorizeJob = (
  caller: Caller,
  action: Action,
  scheduleId: ScheduleId,
  occurrence: IsoDate,
) =>
  Effect.flatMap(authorizeInWorkspace(caller, action), ({ caller: allowed, workspaceId }) =>
    allowed._tag === "System" &&
    allowed.job._tag === "RecurringIssuance" &&
    allowed.job.scheduleId === scheduleId &&
    allowed.job.occurrence === occurrence
      ? Effect.succeed(workspaceId)
      : Effect.fail(Forbidden.make({ action })),
  );

const upsertRun = Effect.fn("upsertRun")(function* (
  repo: RecurringRepo["Service"],
  workspaceId: WorkspaceId,
  scheduleId: ScheduleId,
  occurrence: IsoDate,
  patch: Pick<
    RunRow,
    "outcome" | "documentId" | "documentNumber" | "deliveryId" | "send" | "failure"
  >,
) {
  const at = yield* nowIso;
  const existing = yield* repo.findRun(workspaceId, scheduleId, occurrence);
  if (Option.isSome(existing)) {
    return yield* repo.updateRun({ ...existing.value, ...patch, at }, existing.value.revision);
  }
  return yield* repo.insertRun({
    id: yield* newId(),
    workspaceId,
    revision: 1,
    scheduleId,
    occurrence,
    at,
    ...patch,
  });
});

const pauseSchedule = Effect.fn("pauseSchedule")(function* (
  repo: RecurringRepo["Service"],
  caller: Caller,
  schedule: ScheduleRow,
  reason: IssueCode | null,
  occurrence: IsoDate,
  error: string | null = null,
) {
  const next = yield* repo.updateSchedule(
    { ...schedule, pausedAt: yield* nowIso, pausedReason: reason, pausedError: error },
    schedule.revision,
  );
  yield* appendAudit(caller, {
    workspaceId: schedule.workspaceId,
    subject: { entity: "Schedule", id: schedule.id },
    action: "schedule.pause",
    revision: next.revision,
    changes: [{ path: "pausedReason", before: schedule.pausedReason, after: reason }],
    reason: `occurrence ${occurrence}`,
  });
  // ADR-0009 `recurring.failed`, in the pausing transaction.
  yield* (yield* Alerts).emit({
    workspaceId: schedule.workspaceId,
    params: { topic: "recurring.failed", version: 1, scheduleId: schedule.id, occurrence, reason },
    actorUserId: null,
    resource: { type: "Schedule", id: schedule.id },
    dedupeKey: `recurring.failed:${schedule.id}:${occurrence}`,
  });
  return next;
});

/** The catch-up cap (core-ports 4.8): pause and record the occurrence as skipped_missed. */
const pauseForMissed = (
  repo: RecurringRepo["Service"],
  caller: Caller,
  schedule: ScheduleRow,
  occurrence: IsoDate,
) =>
  pauseWithoutIssue(repo, caller, schedule, occurrence, {
    outcome: "skipped_missed",
    reason: "schedule.missed_occurrences",
  });

/**
 * Pause before issuing: record the occurrence as data (J6) and alert owners and admins
 * (`recurring.failed`, E08). The schedule keeps its `next_occurrence`, so a resume issues it.
 */
const pauseWithoutIssue = Effect.fn("pauseWithoutIssue")(function* (
  repo: RecurringRepo["Service"],
  caller: Caller,
  schedule: ScheduleRow,
  occurrence: IsoDate,
  {
    outcome,
    reason,
  }: { readonly outcome: "failed" | "skipped_missed"; readonly reason: IssueCode },
) {
  yield* pauseSchedule(repo, caller, schedule, reason, occurrence);
  const run = yield* upsertRun(repo, schedule.workspaceId, schedule.id, occurrence, {
    outcome,
    documentId: null,
    documentNumber: null,
    deliveryId: null,
    send: "none",
    failure: reason,
  });
  return { _tag: "Paused", reason, run } as const;
});

/**
 * `RecurringIssuance` on `RecurringRepo`. Needs CoreStore | IdGenerator | RecurringRepo |
 * RecurringDocumentLink | Documents | DocumentContacts.
 */
export const RecurringIssuanceLive: Layer.Layer<
  RecurringIssuance,
  never,
  | CoreStore
  | IdGenerator
  | RecurringRepo
  | RecurringWakeups
  | RecurringDocumentLink
  | Documents
  | DocumentContacts
  | Alerts
> = Layer.effect(RecurringIssuance, makeRecurringIssuance);
