/**
 * @kvitbit/ui-port/i18n: per-locale catalogs, the closed `MessageKey` union and the translator.
 * Presenters emit `Text` (see ../text.ts); adapters resolve it with `translate`.
 */
export {
  catalogs,
  cs,
  en,
  enSections,
  isMessageKey,
  MESSAGE_KEYS,
  type MessageKey,
} from "./catalog";
export { issueKey, issueText, UI_ISSUE_CODES } from "./issues";
export { type EnumKey, type EnumLabels, type EnumName, enumKey, enumText } from "./labels";
export {
  DEFAULT_LOCALE,
  INTL_TAG,
  isLocale,
  LOCALES,
  type Locale,
  localeFromAcceptLanguage,
  negotiateLocale,
  parseAcceptLanguage,
} from "./locale";
export {
  fallbackPluralCategory,
  interpolate,
  message,
  pluralCategory,
  type Translator,
  t,
  translate,
  translator,
} from "./translate";
export { PLURAL_SLOTS } from "./types";
