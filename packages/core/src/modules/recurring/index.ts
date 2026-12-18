/**
 * Recurring module, Templates part (core-ports 4.8, 5.6, 7.2, 7.3): Invoice Templates, their
 * Recurring Schedules, the steps RecurringIssuance / RecurringSweep call, and the
 * `RecurringWakeups` starter port (./wakeups). Reminders and
 * deliveries live in the Documents module.
 */

export type { DeliveryStatus } from "./deliveries";
export { DeliveryStatusLookup } from "./deliveries";
export type { IssueOutcome, OccurrenceResult, SendOutcome, SkipReason } from "./issuance";
export { occurrenceKey, RecurringIssuanceLive } from "./issuance";
export type { OccurrenceLink } from "./links";
export { RecurringDocumentLink } from "./links";
export type { RunOutcome, RunSend, RunsQuery } from "./repo";
export {
  CadenceUnit,
  dieOnUnique,
  ONE_ATTACHED_PER_TEMPLATE,
  RecurringRepo,
  RUN_PER_OCCURRENCE,
  RunRow,
  ScheduleRow,
  ScheduleRunsTable,
  SchedulesTable,
  TemplateRow,
  TemplatesTable,
} from "./repo";
export type { TemplatesImpl } from "./service";
export { documentInputOf, makeTemplates, TemplatesLive } from "./service";
export type { DueAction, IssueEligibility, SweepDecision } from "./sweep";
export {
  CATCH_UP_DAYS,
  decideDue,
  firstOccurrenceFrom,
  isMissed,
  issueEligibility,
  occurrenceAfter,
  ruleOf,
  startingOccurrence,
} from "./sweep";
export type { TemplateViewValue } from "./view";
export {
  runView,
  ScheduleViewSchema,
  scheduleView,
  TemplateViewSchema,
  templateView,
} from "./view";
export type { RecurringWake, WakeStatus } from "./wakeups";
export {
  RecurringWakeups,
  WAKE_MARGIN_MS,
  wakeDueAt,
  wakeKey,
  wakeOf,
  wakeStatus,
} from "./wakeups";
