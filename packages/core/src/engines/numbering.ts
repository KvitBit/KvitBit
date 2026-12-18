/** Thin re-export from `@kvitbit/domain/engines` (shared Numbering engine). */
export type { NumberPattern, PatternError, PatternToken } from "@kvitbit/domain/engines";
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
} from "@kvitbit/domain/engines";
