/**
 * `@kvitbit/core/ports` (server only): the driven ports (core-ports 6), the request-scoped
 * `RequestOutcome`, and the core's own persistence port `CoreStore`, which a SQL adapter
 * implements.
 */

export type {
  CnbFixing,
  OutboundEmail,
  OutboundPush,
  OutboundWebhook,
  RegistryRecord,
} from "@kvitbit/domain/ports";
export {
  BankMailTokens,
  BlobKey,
  BlobMissing,
  BlobStorage,
  BlobTooLarge,
  BlobUnavailable,
  CompanyRegistry,
  EmailNotAccepted,
  EmailOutcomeUnknown,
  EmailRejected,
  EmailSender,
  ExchangeRates,
  PushNotAccepted,
  PushSender,
  PushTokenCipher,
  PushTokenInvalid,
  RatesUnavailable,
  RegistryUnavailable,
  RequestOutcome,
  WebhookNotAccepted,
  WebhookRejected,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
export type {
  Claim,
  CoreStoreService,
  CounterKey,
  RequestLogEntry,
  RequestScope,
  Reservation,
} from "./store/CoreStore";
export { CoreStore, StoreUnavailable, UniqueViolation } from "./store/CoreStore";
