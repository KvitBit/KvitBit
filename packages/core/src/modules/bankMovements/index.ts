/**
 * Bank Mail Feed & Bank Movements core module (ADR-0015).
 */

export { evaluateInboundAuth, extractEmailDomain, isKnownBankAuthDomain } from "./auth";
export {
  buildCandidates,
  computeMovementFingerprint,
  decideAutoMatch,
  findPossibleDuplicatePayment,
  normalizeVs,
  withinDuplicateWindow,
} from "./matching";
export { parseBankEmail } from "./parsers";
export type {
  EmailParseOutcome,
  InboundEmailInput,
  ParsedBankMovement,
  ParsedForwardingConfirmation,
} from "./parsers/types";
export {
  BANK_MAIL_FEED_ACCOUNT_UNIQUE,
  BANK_MAIL_FEED_TOKEN_HASH_UNIQUE,
  BANK_MOVEMENTS_FINGERPRINT_UNIQUE,
  BankMailFeedRow,
  BankMailFeedsTable,
  BankMailInboundLogRow,
  BankMailInboundLogsTable,
  BankMovementRow,
  BankMovementsTable,
} from "./record";
export type { BankMailInboundLogPage, BankMovementListFilter } from "./repo";
export { BankMovementsRepo, BankMovementsRepoMemory } from "./repo";
export { BankMailFeedRevokerLive, BankMailTokensFake, BankMovementPaymentsLive } from "./seams";
export type { BankMovementsDeps } from "./service";
export { BankMovementsLive } from "./service";
