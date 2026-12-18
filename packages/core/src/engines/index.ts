/**
 * Pure engines (`@kvitbit/core/engines`, core-ports section 5): VatMath, Fx, Numbering,
 * StatutoryText, Schedules (+ reminder date math) and Prague calendar helpers. No services, no
 * I/O; browser safe. PaymentQr is not implemented in this package yet.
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
export type { FxRate } from "./fx";
export { Fx } from "./fx";
export type { NumberPattern, PatternError, PatternToken } from "./numbering";
export { MAX_NUMBER_LENGTH, Numbering } from "./numbering";
export type { ReminderStep } from "./schedules";
export { Reminders, ScheduleRule, Schedules } from "./schedules";
export type { StatutoryCodeValue, StatutoryNote } from "./statutory";
export { STATUTORY_CODES, StatutoryText } from "./statutory";
export type { VatBreakdown, VatBucket, VatInput, VatInputLine } from "./vat";
export { TREATMENTS, VAT_RATE_TABLE, VatMath } from "./vat";
