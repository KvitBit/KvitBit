/**
 * Shared pure domain engines (`@kvitbit/domain/engines`, core-ports section 5): VatMath, Fx,
 * Numbering, StatutoryText, Schedules (+ reminder date math), Prague calendar helpers, document
 * lifecycle transitions, override resolution, expense VAT figures, BigDecimal rounding helpers,
 * and Czech IČO checksum validation. No services, no I/O, no Node APIs; browser safe.
 */
export type { CalendarDay } from "./calendar";
export {
  addDays,
  addDaysWithinRange,
  addMonths,
  addMonthsWithinRange,
  compareDates,
  daysBetween,
  daysInMonth,
  formatIsoDate,
  fromEpochDay,
  isCalendarDate,
  isInIsoRange,
  MAX_ISO_DATE,
  parseIsoDate,
  pragueDate,
  pragueStartOfDay,
  toEpochDay,
} from "./calendar";
export { divideRound, HUNDRED, roundAt, sumAll, ZERO } from "./decimal";
export type {
  ExpenseFiguresInput,
  ExpenseFiguresResult,
  ExpenseSelfAssessedTreatment,
  ExpenseVatLine,
} from "./expenses";
export { computeExpenseFigures, ExpenseFigures, ExpenseFx, ExpenseMath } from "./expenses";
export type { CnbFixing, FxRate } from "./fx";
export { Fx, toCzk } from "./fx";
export { isValidIco } from "./ico";
export type { NumberPattern, PatternError, PatternToken } from "./numbering";
export {
  checkNextCounter,
  fitsLength,
  format,
  MAX_COUNTER,
  MAX_NUMBER_LENGTH,
  Numbering,
  parsePattern,
  periodKey,
  preview,
} from "./numbering";
export type {
  DocumentOverrides,
  EffectiveBilling,
  EffectiveReminders,
  PartialWorkspaceBillingDefaults,
  RemindersChoice,
  Resolved,
  ResolvedDocumentDefaults,
  SeriesByKind,
  SettingLayers,
  SettingLevel,
  SettingSource,
  WorkspaceBillingDefaults,
  WorkspaceReminderPolicy,
} from "./overrides";
export {
  mergeSeriesByKind,
  PRODUCT_DEFAULTS,
  resolveBilling,
  resolveContactReminders,
  resolveDocumentDefaults,
  resolveReminders,
  resolveSetting,
} from "./overrides";
export type { ReminderStep } from "./schedules";
export { Reminders, ScheduleRule, Schedules } from "./schedules";
export type { StatutoryCodeValue, StatutoryNote } from "./statutory";
export {
  DELIVERY_KIND_TITLE,
  LINE_LABELS,
  REMINDER_PREFIX,
  STATUTORY_CODES,
  StatutoryText,
} from "./statutory";
export type {
  DocumentActionSubject,
  DocumentDependentsSubject,
  DocumentLifecycleSubject,
  DocumentLinkRef,
  DocumentLinksSubject,
  DocumentPaymentsSubject,
  LifecycleAction,
  LifecycleState,
  TransitionOutcome,
} from "./transitions";
export {
  canPerformDocumentAction,
  guard,
  hasDependents,
  hasFinalInvoice,
  LIFECYCLE_ACTIONS,
  LIFECYCLE_STATES,
  outcomeOf,
  paymentsBlockCancel,
  stateOf,
  TRANSITIONS,
} from "./transitions";
export type { VatBreakdown, VatBucket, VatInput, VatInputLine, VatLineAmounts } from "./vat";
export { TREATMENTS, VAT_RATE_TABLE, VatMath, VatRateUnavailable } from "./vat";
