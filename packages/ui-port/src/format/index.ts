/**
 * @kvitbit/ui-port/format: Intl-only formatting (money, numbers, percent, dates) and Czech/EU
 * identifier helpers. Validators return `Result<value, FormatIssue>`; every `FormatIssue.code`
 * has `issue.<code>` copy in the i18n catalog.
 */
export {
  type AddressField,
  type AddressFields,
  applyAddressInputChange,
  applyAddressPaste,
  parseAddress,
} from "./address";
export {
  czechAccountToIban,
  formatBankAccount,
  formatCzechAccount,
  formatIban,
  ibanToCzechAccount,
  parseCzechAccount,
  validateBic,
  validateIban,
} from "./bank";
export {
  BUSINESS_TIME_ZONE,
  type CalendarDate,
  formatDate,
  formatDateRange,
  formatDateTime,
  formatInstantDate,
  formatMonth,
  formatMonthShort,
  formatTime,
  parseIsoDate,
} from "./date";
export { documentRowTitle, documentSingleLineTitle } from "./document-title";
export {
  isValidIco,
  normalizeIco,
  normalizeVatId,
  validateCzechDic,
  validateEuVatId,
  validateIco,
} from "./ids";
export { legalFormHint, legalFormLabel } from "./legal-form";
export { formatCompactMoney, formatMoney, moneyDisplay } from "./money";
export { formatNumber, formatPercent, formatQuantity, formatVatRate } from "./number";
