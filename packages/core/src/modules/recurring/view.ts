/**
 * Builders for `TemplateView` and `RecurringRunView`. Concrete schemas live in
 * `@kvitbit/domain/contract` and are re-exported here under their legacy core aliases.
 */

import type { RecurringRunView } from "@kvitbit/domain/contract";
import {
  ScheduleView as ScheduleViewSchema,
  TemplateView as TemplateViewSchema,
} from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { DeliveryStatus } from "./deliveries";
import type { RunRow, ScheduleRow, TemplateRow } from "./repo";
import { legacyPauseColumns } from "./repo";
import { ruleOf } from "./sweep";

export { ScheduleViewSchema, TemplateViewSchema };
export type TemplateViewValue = TemplateViewSchema;

export const scheduleView = (row: ScheduleRow): ScheduleViewSchema => {
  const rule = ruleOf(row);
  const { pausedReason, pausedError } = legacyPauseColumns(row.pause);
  return {
    id: row.id,
    every: rule.every,
    startOn: row.startOn,
    endOn: row.endOn,
    issueAs: row.issueAs,
    autoSend: row.autoSend,
    nextOccurrence: row.nextOccurrence,
    paused: row.pausedAt !== null,
    pausedReason,
    pausedError,
  };
};

export const templateView: {
  (schedule: ScheduleRow | null): (row: TemplateRow) => TemplateViewSchema;
  (row: TemplateRow, schedule: ScheduleRow | null): TemplateViewSchema;
} = Fn.dual(
  2,
  (row: TemplateRow, schedule: ScheduleRow | null): TemplateViewSchema => ({
    id: row.id,
    name: row.name,
    revision: row.revision,
    archived: row.archivedAt !== null,
    input: row.input,
    schedule: schedule === null ? null : scheduleView(schedule),
  }),
);

/** A run's delivery always exists (FK `schedule_runs_delivery_fk`); a missing one is a bug. */
class MissingRunDelivery extends Schema.TaggedError<
  MissingRunDelivery,
  { readonly brand: unique symbol }
>()("MissingRunDelivery", {
  id: Schema.String,
}) {
  override get message(): string {
    return `schedule run delivery ${this.id} has no status`;
  }
}

const statusOf = (deliveries: ReadonlyMap<string, DeliveryStatus>, id: string): DeliveryStatus =>
  Option.fromUndefinedOr(deliveries.get(id)).pipe(
    Option.getOrThrowWith(() => MissingRunDelivery.make({ id })),
  );

/** Throws (a defect inside Effect) when a run's delivery has no status. */
export const runView: {
  (deliveries: ReadonlyMap<string, DeliveryStatus>): (row: RunRow) => RecurringRunView;
  (row: RunRow, deliveries: ReadonlyMap<string, DeliveryStatus>): RecurringRunView;
} = Fn.dual(
  2,
  (row: RunRow, deliveries: ReadonlyMap<string, DeliveryStatus>): RecurringRunView => ({
    occurrence: row.occurrence,
    outcome: row.outcome,
    at: row.at,
    document:
      row.documentId === null ? null : { id: row.documentId, number: row.documentNumber ?? "" },
    delivery:
      row.deliveryId === null
        ? null
        : { id: row.deliveryId, status: statusOf(deliveries, row.deliveryId) },
    failure: row.failure,
  }),
);
