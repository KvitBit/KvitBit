/**
 * `RecurringRepo`: the `templates`, `schedules` and `schedule_runs` tables of
 * packages/db/src/schema/recurring.ts with the repository conventions of src/store/tables.ts.
 *
 * - A Template's revision covers its Recurring Schedule: `Templates.schedule` and `resume`
 *   bump it. The issuance steps (advance, pause) change only the schedule row, whose own
 *   revision is the compare-and-set token of "advance" (core-ports 7.2).
 * - At most one attached schedule per Template; detaching sets `detachedAt` so run history and
 *   issued documents keep their schedule (unique index `schedules_one_attached_per_template`).
 * - One run row per (schedule, occurrence) (`schedule_runs_schedule_occurrence_unique`); a run
 *   with outcome `issued` is the exactly-once record of that occurrence.
 */

import type {
  BankAccountId,
  Conflict,
  IsoDate,
  NotFound,
  ScheduleId,
  TemplateId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Action,
  ConflictReason,
  DeliveryId,
  DocumentId,
  EntityKind,
  IsoDate as IsoDateSchema,
  IssueCode,
  ScheduleId as ScheduleIdSchema,
  TemplateId as TemplateIdSchema,
  TemplateInput,
  WorkspaceId as WorkspaceIdSchema,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { StoreUnavailable } from "../../store/CoreStore";
import { UniqueViolation } from "../../store/CoreStore";
import { defineCollection, MemoryTables, type Query } from "../../store/tables";

// Rows --------------------------------------------------------------------------------------

export const TemplateRow = Schema.Struct({
  id: TemplateIdSchema,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Finite,
  name: Schema.String,
  /** The saved `TemplateInput`, name included. */
  input: TemplateInput,
  archivedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type TemplateRow = typeof TemplateRow.Type;

export const CadenceUnit = Schema.Literals(["weeks", "months", "years"]);
export type CadenceUnit = typeof CadenceUnit.Type;

/** Discriminated reason a Recurring Schedule is paused (replaces split pausedReason/pausedError). */
export const SchedulePauseReason = Schema.Union([
  Schema.TaggedStruct("Issue", { code: IssueCode }),
  Schema.TaggedStruct("NotFound", { entity: EntityKind }),
  Schema.TaggedStruct("Forbidden", { action: Action }),
  Schema.TaggedStruct("Conflict", { reason: ConflictReason }),
  Schema.TaggedStruct("AddressBookDamaged", {}),
  Schema.TaggedStruct("AddressBookCardMissing", {}),
]);
export type SchedulePauseReason = typeof SchedulePauseReason.Type;

export const legacyPauseColumns = (
  pause: SchedulePauseReason | null,
): { readonly pausedReason: IssueCode | null; readonly pausedError: string | null } => {
  if (pause === null) return { pausedReason: null, pausedError: null };
  switch (pause._tag) {
    case "Issue":
      return { pausedReason: pause.code, pausedError: null };
    case "NotFound":
      return { pausedReason: null, pausedError: `NotFound:${pause.entity}` };
    case "Forbidden":
      return { pausedReason: null, pausedError: `Forbidden:${pause.action}` };
    case "Conflict":
      return { pausedReason: null, pausedError: `Conflict:${pause.reason}` };
    case "AddressBookDamaged":
      return { pausedReason: null, pausedError: "address_book_damaged" };
    case "AddressBookCardMissing":
      return { pausedReason: null, pausedError: "address_book_card_missing" };
  }
};

const isEntityKind = Schema.is(EntityKind);
const isAction = Schema.is(Action);
const isConflictReason = Schema.is(ConflictReason);

export const decodeLegacyPauseColumns = ({
  pausedReason,
  pausedError,
}: {
  readonly pausedReason: IssueCode | null;
  readonly pausedError: string | null;
}): SchedulePauseReason | null => {
  if (pausedReason !== null) return { _tag: "Issue", code: pausedReason };
  if (pausedError === null) return null;
  if (pausedError === "address_book_damaged") return { _tag: "AddressBookDamaged" };
  if (pausedError === "address_book_card_missing") return { _tag: "AddressBookCardMissing" };
  if (Str.startsWith("NotFound:")(pausedError)) {
    const entity = Str.slice(9)(pausedError);
    return isEntityKind(entity) ? { _tag: "NotFound", entity } : null;
  }
  if (Str.startsWith("Forbidden:")(pausedError)) {
    const action = Str.slice(10)(pausedError);
    return isAction(action) ? { _tag: "Forbidden", action } : null;
  }
  if (Str.startsWith("Conflict:")(pausedError)) {
    const reason = Str.slice(9)(pausedError);
    return isConflictReason(reason) ? { _tag: "Conflict", reason } : null;
  }
  return null;
};

export const ScheduleRow = Schema.Struct({
  id: ScheduleIdSchema,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Finite,
  templateId: TemplateIdSchema,
  cadenceUnit: CadenceUnit,
  cadenceInterval: Schema.Finite,
  startOn: IsoDateSchema,
  endOn: Schema.NullOr(IsoDateSchema),
  issueAs: Schema.Literals(["invoice", "proforma"]),
  autoSend: Schema.Boolean,
  /** The occurrence the next RecurringIssuance issues; null once `endOn` has passed. */
  nextOccurrence: Schema.NullOr(IsoDateSchema),
  /** Set while paused (a failed occurrence, address-book outage, or catch-up cap); cleared by `resume`. */
  pausedAt: Schema.NullOr(Schema.String),
  /** Structured pause reason; null when active or paused without a specific cause. */
  pause: Schema.NullOr(SchedulePauseReason),
  /** Set by `resume`: occurrences on or before this date are issued however late they are (core-ports 4.8). */
  catchUpThrough: Schema.NullOr(IsoDateSchema),
  detachedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type ScheduleRow = typeof ScheduleRow.Type;

export const RunOutcome = Schema.Literals(["issued", "failed", "skipped_missed"]);
export type RunOutcome = typeof RunOutcome.Type;

/**
 * The send half of an issued run. `pending`: autoSend was on when the occurrence issued and the
 * delivery is not queued yet (a crash between issue and send leaves this). `failed`: send was
 * refused and the schedule paused. Derived in SQL from `delivery_id` and `failure`.
 */
export const RunSend = Schema.Literals(["none", "pending", "queued", "failed"]);
export type RunSend = typeof RunSend.Type;

export const RunRow = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Finite,
  scheduleId: ScheduleIdSchema,
  occurrence: IsoDateSchema,
  outcome: RunOutcome,
  /** When the run last finished a step. */
  at: Schema.String,
  documentId: Schema.NullOr(DocumentId),
  /** Joined from `documents` in SQL. */
  documentNumber: Schema.NullOr(Schema.String),
  deliveryId: Schema.NullOr(DeliveryId),
  send: RunSend,
  failure: Schema.NullOr(IssueCode),
});
export type RunRow = typeof RunRow.Type;

// Tables ------------------------------------------------------------------------------------

export const ONE_ATTACHED_PER_TEMPLATE = "schedules_one_attached_per_template";
export const RUN_PER_OCCURRENCE = "schedule_runs_schedule_occurrence_unique";

export const TemplatesTable = defineCollection<TemplateRow>({
  name: "templates",
  entity: "Template",
  schema: TemplateRow,
  view: true,
});

export const SchedulesTable = defineCollection<ScheduleRow>({
  name: "schedules",
  entity: "Schedule",
  schema: ScheduleRow,
  view: true,
  unique: [
    {
      name: ONE_ATTACHED_PER_TEMPLATE,
      scope: "workspace",
      key: (row) => (row.detachedAt === null ? [row.templateId] : null),
    },
  ],
});

export const ScheduleRunsTable = defineCollection<RunRow>({
  name: "schedule_runs",
  entity: "Schedule",
  schema: RunRow,
  view: true,
  unique: [
    {
      name: RUN_PER_OCCURRENCE,
      scope: "workspace",
      key: (row) => [row.scheduleId, row.occurrence],
    },
  ],
});

// Port --------------------------------------------------------------------------------------

/** A page of runs, newest occurrence first; `after` is the (occurrence, id) of the last row. */
export interface RunsQuery {
  readonly scheduleIds: ReadonlyArray<ScheduleId>;
  readonly after?: readonly [IsoDate, string];
  readonly limit: number;
}

export class RecurringRepo extends Context.Service<
  RecurringRepo,
  {
    readonly getTemplate: (
      workspaceId: WorkspaceId,
      id: TemplateId,
    ) => Effect.Effect<TemplateRow, NotFound | StoreUnavailable>;
    /** Row-lock with the caller's revision (C2). */
    readonly lockTemplate: (
      workspaceId: WorkspaceId,
      id: TemplateId,
      expectedRevision: number,
    ) => Effect.Effect<TemplateRow, NotFound | Conflict | StoreUnavailable>;
    /** Row-lock without a revision, for methods idempotent by state (C6). */
    readonly lockTemplateState: (
      workspaceId: WorkspaceId,
      id: TemplateId,
    ) => Effect.Effect<TemplateRow, NotFound | StoreUnavailable>;
    /** Templates not archived, by name then id. */
    readonly listTemplates: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<TemplateRow>, StoreUnavailable>;
    readonly insertTemplate: (
      row: TemplateRow,
    ) => Effect.Effect<TemplateRow, UniqueViolation | StoreUnavailable>;
    readonly updateTemplate: (
      next: TemplateRow,
      expectedRevision: number,
    ) => Effect.Effect<TemplateRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;

    /** The schedule attached to the Template (not detached), if any. */
    readonly attachedSchedule: (
      workspaceId: WorkspaceId,
      templateId: TemplateId,
    ) => Effect.Effect<Option.Option<ScheduleRow>, StoreUnavailable>;
    /** Every schedule the Template ever had, detached ones included. */
    readonly schedulesOfTemplate: (
      workspaceId: WorkspaceId,
      templateId: TemplateId,
    ) => Effect.Effect<ReadonlyArray<ScheduleRow>, StoreUnavailable>;
    readonly lockSchedule: (
      workspaceId: WorkspaceId,
      id: ScheduleId,
    ) => Effect.Effect<ScheduleRow, NotFound | StoreUnavailable>;
    readonly insertSchedule: (
      row: ScheduleRow,
    ) => Effect.Effect<ScheduleRow, UniqueViolation | StoreUnavailable>;
    readonly updateSchedule: (
      next: ScheduleRow,
      expectedRevision: number,
    ) => Effect.Effect<ScheduleRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /**
     * Cross-tenant (RecurringSweep): attached, unpaused schedules whose next occurrence is on or
     * before `today`.
     */
    readonly dueSchedules: (
      today: IsoDate,
    ) => Effect.Effect<ReadonlyArray<ScheduleRow>, StoreUnavailable>;

    readonly findRun: (
      workspaceId: WorkspaceId,
      scheduleId: ScheduleId,
      occurrence: IsoDate,
    ) => Effect.Effect<Option.Option<RunRow>, StoreUnavailable>;
    /** The latest occurrence of the schedule that issued a document, if any. */
    readonly lastIssuedRun: (
      workspaceId: WorkspaceId,
      scheduleId: ScheduleId,
    ) => Effect.Effect<Option.Option<RunRow>, StoreUnavailable>;
    /**
     * Cross-tenant (outbox reconcile, J1a): issued runs whose send is still `pending` and whose
     * last step finished before `before` (ISO instant), oldest first.
     */
    readonly pendingSendRuns: (
      before: string,
    ) => Effect.Effect<ReadonlyArray<RunRow>, StoreUnavailable>;
    readonly insertRun: (row: RunRow) => Effect.Effect<RunRow, UniqueViolation | StoreUnavailable>;
    readonly updateRun: (
      next: RunRow,
      expectedRevision: number,
    ) => Effect.Effect<RunRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    readonly listRuns: (
      workspaceId: WorkspaceId,
      query: RunsQuery,
    ) => Effect.Effect<ReadonlyArray<RunRow>, StoreUnavailable>;

    // Bank account references (compose/bankAccounts.ts) --------------------------------------
    /** Templates not archived whose saved input names the bank account, by name then id. */
    readonly templatesUsingBankAccount: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<ReadonlyArray<TemplateRow>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/recurring/repo/RecurringRepo") {}

/** In-memory `RecurringRepo` on `MemoryTables` (tests). */
export const RecurringRepoMemory: Layer.Layer<RecurringRepo, never, MemoryTables> =
  MemoryTables.pipe(
    Effect.map((tables) => {
      const templates = tables.collection(TemplatesTable);
      const schedules = tables.collection(SchedulesTable);
      const runs = tables.collection(ScheduleRunsTable);
      return RecurringRepo.of({
        getTemplate: Effect.fn("RecurringRepo.getTemplate")((ws, id) => templates.get(ws, id)),
        lockTemplate: Effect.fn("RecurringRepo.lockTemplate")((ws, id, expectedRevision) =>
          templates.getForUpdate(ws, id, expectedRevision),
        ),
        lockTemplateState: Effect.fn("RecurringRepo.lockTemplateState")((ws, id) =>
          templates.lock(ws, id),
        ),
        listTemplates: Effect.fn("RecurringRepo.listTemplates")((ws) =>
          templates.list(ws, { where: { archivedAt: null }, orderBy: ["name"] }),
        ),
        insertTemplate: templates.insert,
        updateTemplate: templates.update,
        attachedSchedule: Effect.fn("RecurringRepo.attachedSchedule")((ws, templateId) =>
          schedules.findUnique(ONE_ATTACHED_PER_TEMPLATE, [templateId], ws),
        ),
        schedulesOfTemplate: Effect.fn("RecurringRepo.schedulesOfTemplate")((ws, templateId) =>
          schedules.list(ws, { where: { templateId }, orderBy: ["createdAt"] }),
        ),
        lockSchedule: Effect.fn("RecurringRepo.lockSchedule")((ws, id) => schedules.lock(ws, id)),
        insertSchedule: schedules.insert,
        updateSchedule: schedules.update,
        dueSchedules: Effect.fn("RecurringRepo.dueSchedules")((today) =>
          schedules.listGlobal({
            where: { detachedAt: null, pausedAt: null },
            range: { nextOccurrence: { lte: today } },
            orderBy: ["nextOccurrence"],
          }),
        ),
        findRun: Effect.fn("RecurringRepo.findRun")((ws, scheduleId, occurrence) =>
          runs.findUnique(RUN_PER_OCCURRENCE, [scheduleId, occurrence], ws),
        ),
        lastIssuedRun: Effect.fn("RecurringRepo.lastIssuedRun")((ws, scheduleId) =>
          Effect.map(
            runs.list(ws, {
              where: { scheduleId, outcome: "issued" },
              orderBy: ["occurrence"],
              direction: "desc",
              limit: 1,
            }),
            (rows) => Option.fromNullishOr(rows[0]),
          ),
        ),
        pendingSendRuns: Effect.fn("RecurringRepo.pendingSendRuns")((before) =>
          runs.listGlobal({
            where: { outcome: "issued", send: "pending" },
            range: { at: { lt: before } },
            orderBy: ["at"],
          }),
        ),
        insertRun: runs.insert,
        updateRun: runs.update,
        listRuns: Effect.fn("RecurringRepo.listRuns")((ws, query) => {
          const spec: Query<RunRow> = {
            whereIn: { scheduleId: query.scheduleIds },
            orderBy: ["occurrence"],
            direction: "desc",
            limit: query.limit,
          };
          return runs.list(ws, query.after === undefined ? spec : { ...spec, after: query.after });
        }),
        // Bank account references --------------------------------------------------------------
        templatesUsingBankAccount: Effect.fn("RecurringRepo.templatesUsingBankAccount")(
          (ws, bankAccountId) =>
            Effect.map(
              templates.list(ws, { where: { archivedAt: null }, orderBy: ["name"] }),
              (rows) => EffectArray.filter(rows, (row) => row.input.bankAccount === bankAccountId),
            ),
        ),
      });
    }),
    Layer.effect(RecurringRepo),
  );

const isUniqueViolation = Schema.is(UniqueViolation);

/**
 * Every unique index of this module is guarded by a row lock taken first (the Template for
 * `schedules`, the schedule for `schedule_runs`), so a violation is a bug: a defect.
 */
export const dieOnUnique = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is E & UniqueViolation => isUniqueViolation(error),
    Effect.die,
  );
