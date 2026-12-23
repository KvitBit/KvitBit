/**
 * Shared pure domain engines (`@kvitbit/domain/engines`, core-ports section 5): VatMath, Fx,
 * Numbering, StatutoryText, Schedules (+ reminder date math), Prague calendar helpers, document
 * lifecycle transitions, override resolution, expense VAT figures, BigDecimal rounding helpers,
 * and Czech IČO checksum validation. No services, no I/O, no Node APIs; browser safe.
 */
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
export { computeExpenseFigures, ExpenseFigures, ExpenseMath } from "./expenses";
export type { FxRate } from "./fx";
export { Fx, toCzk } from "./fx";
export { isValidIco } from "./ico";
export type {
  DocumentDifference,
  PaymentMatch,
} from "./importMatching";
export {
  documentDifferences,
  isSimilarDocument,
  overpayment,
  splitPayments,
} from "./importMatching";
export type { NumberPattern, PatternToken } from "./numbering";
export {
  checkNextCounter,
  fitsLength,
  format,
  MAX_COUNTER,
  MAX_NUMBER_LENGTH,
  Numbering,
  parsePattern,
  periodKey,
} from "./numbering";
export type {
  DocumentOverrides,
  EffectiveBilling,
  EffectiveReminders,
  PartialWorkspaceBillingDefaults,
  RemindersChoice,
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
export {
  DELIVERY_KIND_TITLE,
  LINE_LABELS,
  REMINDER_PREFIX,
  StatutoryText,
} from "./statutory";
export type {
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
export type { VatBreakdown, VatInput, VatInputLine, VatLineAmounts } from "./vat";
export { TREATMENTS, VAT_RATE_TABLE, VatMath, VatRateUnavailable } from "./vat";
