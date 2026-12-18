/**
 * Pure engines (`@kvitbit/core/engines`, core-ports section 5): VatMath, Fx, Numbering,
 * StatutoryText, Schedules (+ reminder date math) and Prague calendar helpers. No services, no
 * I/O; browser safe. PaymentQr is not implemented in this package yet.
 */

export {
  addDays,
  addMonths,
  pragueDate,
  pragueStartOfDay,
} from "./calendar";
export { Fx } from "./fx";
export type { NumberPattern } from "./numbering";
export { Numbering } from "./numbering";
export { Reminders, ScheduleRule, Schedules } from "./schedules";
export { StatutoryText } from "./statutory";
export type { VatBreakdown, VatInput, VatInputLine } from "./vat";
export { TREATMENTS, VatMath } from "./vat";
