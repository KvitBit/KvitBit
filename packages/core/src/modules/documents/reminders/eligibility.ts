/**
 * The one automatic-reminder check (rule D16) shared by selection, enqueue and the
 * DocumentDelivery claim, so the three cannot disagree:
 * - armed: the last purpose "document" send armed reminders (`remindersOn`), or the due date
 *   changed since that send (`reminderArm.armedDueOn !== record.dueOn`) and its choice was not
 *   "off" (a due-date change re-arms and resolves again, D16);
 * - the CURRENT Contact and Workspace policies still arm the document (`remindable`);
 * - the step belongs to the current due date and offsets, is due, and no live reminder of the
 *   same due date and arm already covers a step on or after its date (watermark: changed
 *   offsets never backfill an earlier reminder);
 * - the step belongs to the current arm (`record.reminderArm.epoch`). Turning reminders off
 *   and on again increments the epoch, so a reminder queued under the old one is skipped at
 *   claim and the new arm queues its own.
 */

import type { Caller, DeliveryId, IsoDate, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import { addDaysWithinRange } from "../../../engines/calendar";
import type { EffectiveReminders } from "../../../shared/overrides";
import type { DeliveryRecord } from "../deliveries/record";
import { isReleased } from "../deliveries/record";
import { DeliveriesRepo } from "../deliveries/repo";
import type { DocumentRecord } from "../record";
import { effectiveReminders, remindable, stillOwed } from "./policy";

export type ReminderBlock =
  | "document_settled"
  | "reminders_off"
  | "reminder_step_stale"
  | "reminder_rearmed"
  | "reminder_superseded";

export interface ReminderState {
  readonly effective: EffectiveReminders;
  /** Null when the document is remindable now. */
  readonly block: "document_settled" | "reminders_off" | null;
  /** Epoch of the send that started the current arm (0: none). */
  readonly arm: number;
  /** Live automatic reminders for the current due date and arm (not released). */
  readonly live: ReadonlyArray<DeliveryRecord>;
}

/**
 * The document is armed: its last purpose "document" send armed reminders, or the due date
 * changed since that send with a choice other than "off" (the re-arm of D16). Reads directly
 * from `record.reminderArm` without scanning delivery history.
 */
export const isArmed = (
  record: Pick<DocumentRecord, "remindersOn" | "remindersChoice" | "dueOn" | "reminderArm">,
): boolean => {
  if (record.remindersOn) return true;
  return (
    record.reminderArm.armedDueOn !== null &&
    record.remindersChoice !== "off" &&
    record.reminderArm.armedDueOn !== record.dueOn
  );
};

/** Whether `record` is armed and remindable now, with its live reminders for `dueOn`. */
export const reminderState = Effect.fn("reminderState")(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  record: DocumentRecord,
  today: IsoDate,
) {
  const effective = yield* effectiveReminders(caller, workspaceId, record, today);
  const arm = record.reminderArm.epoch;
  if (!stillOwed(record)) {
    return { effective, arm, block: "document_settled", live: [] } as const;
  }
  const on = remindable({ ...record, remindersOn: isArmed(record) }, effective);
  if (!on) {
    return { effective, arm, block: "reminders_off", live: [] } as const;
  }
  const deliveries = yield* (yield* DeliveriesRepo).byDocument(workspaceId, record.id);
  const live = EffectArray.filter(
    deliveries,
    (d) =>
      d.reminder !== null &&
      d.reminder.dueOn === record.dueOn &&
      d.reminder.armedBy === arm &&
      !isReleased(d),
  );
  return {
    effective,
    arm,
    block: null,
    live,
  } as const satisfies ReminderState;
});

/** Why `step` is not (or no longer) the reminder to send on `today`; null when it is. */
export const stepBlock: {
  (
    record: Pick<DocumentRecord, "dueOn">,
    step: { readonly dueOn: IsoDate; readonly offsetDays: number; readonly armedBy: number },
    today: IsoDate,
    self?: DeliveryId | null,
  ): (state: ReminderState) => ReminderBlock | null;
  (
    state: ReminderState,
    record: Pick<DocumentRecord, "dueOn">,
    step: { readonly dueOn: IsoDate; readonly offsetDays: number; readonly armedBy: number },
    today: IsoDate,
    self?: DeliveryId | null,
  ): ReminderBlock | null;
} = Fn.dual(
  (args) => Predicate.hasProperty(args[0], "effective"),
  (
    state: ReminderState,
    record: Pick<DocumentRecord, "dueOn">,
    step: { readonly dueOn: IsoDate; readonly offsetDays: number; readonly armedBy: number },
    today: IsoDate,
    self: DeliveryId | null = null,
  ): ReminderBlock | null => {
    if (state.block !== null) return state.block;
    if (step.armedBy !== state.arm) return "reminder_rearmed";
    const date = addDaysWithinRange(step.dueOn, step.offsetDays);
    if (
      date === null ||
      step.dueOn !== record.dueOn ||
      !state.effective.offsetsDays.includes(step.offsetDays) ||
      date > today
    ) {
      return "reminder_step_stale";
    }
    const covered = EffectArray.some(state.live, (d) => {
      if (d.id === self || d.reminder === null) return false;
      const otherDate = addDaysWithinRange(d.reminder.dueOn, d.reminder.offsetDays);
      return otherDate !== null && otherDate >= date;
    });
    return covered ? "reminder_superseded" : null;
  },
);
