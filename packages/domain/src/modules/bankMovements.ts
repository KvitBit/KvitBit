/**
 * Bank Mail Feed & Bank Movements (ADR-0015). Interfaces and browser-safe contract schemas only.
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import type { Conflict, CoreError, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import {
  BankAccountId,
  BankMailFeedId,
  BankMailInboundLogId,
  BankMailToken,
  BankMovementId,
  DocumentId,
  ExpenseId,
  PaymentId,
} from "../ids";
import type { RequestOptions } from "../ports";
import { DocumentKind, IsoDate, Money, type Page, PageRequest } from "../vocabulary";

export const BankProvider = Schema.Literals([
  "fio",
  "airbank",
  "csas",
  "csob",
  "kb",
  "rb",
  "moneta",
]);
export type BankProvider = typeof BankProvider.Type;

export const BankMovementDirection = Schema.Literals(["in", "out"]);
export type BankMovementDirection = typeof BankMovementDirection.Type;

export const BankMovementStatus = Schema.Literals([
  "unmatched",
  "partially_matched",
  "matched",
  "ignored",
]);
export type BankMovementStatus = typeof BankMovementStatus.Type;

export const BankMovementReviewReason = Schema.Literals([
  "unmatched",
  "ambiguous_match",
  "currency_mismatch",
  "target_not_payable",
  "possible_duplicate",
  "manual_reopen",
  "ambiguous_vs_in_description",
]);
export type BankMovementReviewReason = typeof BankMovementReviewReason.Type;

export const BankMailInboundOutcome = Schema.Literals([
  "matched",
  "unmatched",
  "duplicate",
  "ignored_non_payment",
  "forwarding_confirmation",
  "unparseable",
  "auth_rejected",
  "feed_disabled",
]);
export type BankMailInboundOutcome = typeof BankMailInboundOutcome.Type;

export const BankMailSpfStatus = Schema.Literals([
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
]);
export type BankMailSpfStatus = typeof BankMailSpfStatus.Type;

export const BankMailDkimStatus = Schema.Literals(["pass", "fail", "temperror", "permerror"]);
export type BankMailDkimStatus = typeof BankMailDkimStatus.Type;

/** A provisioned Bank Mail Feed with an active receiving domain. */
export const ConfiguredBankMailFeedView = Schema.Struct({
  id: BankMailFeedId,
  bankAccountId: BankAccountId,
  configured: Schema.Literal(true),
  enabled: Schema.Boolean,
  address: Schema.String,
  tokenEpoch: Schema.Int,
  allowForwarded: Schema.Boolean,
  allowedSenders: Schema.Array(Schema.String),
  lastReceivedAt: Schema.NullOr(Schema.String),
  lastOutcome: Schema.NullOr(BankMailInboundOutcome),
  revision: Schema.Int,
});

/** A provisioned Bank Mail Feed while the deployment's receiving domain is not configured. */
export const UnconfiguredDomainBankMailFeedView = Schema.Struct({
  id: BankMailFeedId,
  bankAccountId: BankAccountId,
  configured: Schema.Literal(false),
  enabled: Schema.Boolean,
  address: Schema.Null,
  tokenEpoch: Schema.Int,
  allowForwarded: Schema.Boolean,
  allowedSenders: Schema.Array(Schema.String),
  lastReceivedAt: Schema.NullOr(Schema.String),
  lastOutcome: Schema.NullOr(BankMailInboundOutcome),
  revision: Schema.Int,
});

/** A Bank Account without a provisioned Bank Mail Feed row yet. */
export const UnprovisionedBankMailFeedView = Schema.Struct({
  id: Schema.Null,
  bankAccountId: BankAccountId,
  configured: Schema.Boolean,
  enabled: Schema.Literal(false),
  address: Schema.Null,
  tokenEpoch: Schema.Literal(0),
  allowForwarded: Schema.Literal(false),
  allowedSenders: Schema.Array(Schema.String),
  lastReceivedAt: Schema.Null,
  lastOutcome: Schema.Null,
  revision: Schema.Literal(0),
});

/** Per-Bank-Account Bank Mail Feed configuration (`workspace.settings`). */
export const BankMailFeedView = Schema.Union([
  ConfiguredBankMailFeedView,
  UnconfiguredDomainBankMailFeedView,
  UnprovisionedBankMailFeedView,
]);
export type BankMailFeedView = typeof BankMailFeedView.Type;

export const UpdateBankMailFeedInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  allowForwarded: Schema.optional(Schema.Boolean),
  allowedSenders: Schema.Array(Schema.String).pipe(Schema.optional),
});
export type UpdateBankMailFeedInput = typeof UpdateBankMailFeedInput.Type;

/** Extracted Gmail auto-forwarding verification info (approve link only; cancel links excluded). */
export const ForwardingConfirmationInfo = Schema.Struct({
  provider: Schema.Literals(["gmail"]),
  requesterEmail: Schema.NullOr(Schema.String),
  confirmationCode: Schema.NullOr(Schema.String),
  approveUrl: Schema.NullOr(Schema.String),
});
export type ForwardingConfirmationInfo = typeof ForwardingConfirmationInfo.Type;

/** One entry in the 14-day per-account Bank Mail inbound diagnostic log. */
export const BankMailInboundLogView = Schema.Struct({
  id: BankMailInboundLogId,
  bankAccountId: BankAccountId,
  receivedAt: Schema.String,
  fromAddress: Schema.String,
  subject: Schema.String,
  outcome: BankMailInboundOutcome,
  bankProvider: Schema.NullOr(BankProvider),
  authPassed: Schema.Boolean,
  authDetail: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  preview: Schema.NullOr(Schema.String),
  forwardingConfirmation: Schema.NullOr(ForwardingConfirmationInfo),
  movementId: Schema.NullOr(BankMovementId),
});
export type BankMailInboundLogView = typeof BankMailInboundLogView.Type;

export const BankMovementAllocationTarget = Schema.Union([
  Schema.Struct({ document: DocumentId }),
  Schema.Struct({ expense: ExpenseId }),
]);
export type BankMovementAllocationTarget = typeof BankMovementAllocationTarget.Type;

export const BankMovementAllocationInput = Schema.Struct({
  target: BankMovementAllocationTarget,
  amount: Money,
  note: Schema.optional(Schema.String),
});
export type BankMovementAllocationInput = typeof BankMovementAllocationInput.Type;

export const AllocateBankMovementInput = Schema.Struct({
  allocations: Schema.NonEmptyArray(BankMovementAllocationInput),
  expectedRevision: Schema.Int,
});
export type AllocateBankMovementInput = typeof AllocateBankMovementInput.Type;

export const IgnoreBankMovementInput = Schema.Struct({
  reason: Schema.optional(Schema.String),
  expectedRevision: Schema.Int,
});
export type IgnoreBankMovementInput = typeof IgnoreBankMovementInput.Type;

export const ReopenBankMovementInput = Schema.Struct({
  expectedRevision: Schema.Int,
});
export type ReopenBankMovementInput = typeof ReopenBankMovementInput.Type;

const allocationBase = {
  paymentId: PaymentId,
  targetLabel: Schema.NullOr(Schema.String),
  counterpartyName: Schema.NullOr(Schema.String),
  amount: Money,
  paidOn: IsoDate,
};

export const DocumentBankMovementAllocationView = Schema.Struct({
  ...allocationBase,
  targetKind: Schema.Literal("document"),
  targetId: DocumentId,
  documentKind: Schema.NullOr(DocumentKind),
  taxDocumentId: Schema.NullOr(DocumentId),
});

export const ExpenseBankMovementAllocationView = Schema.Struct({
  ...allocationBase,
  targetKind: Schema.Literal("expense"),
  targetId: ExpenseId,
  documentKind: Schema.Null,
  taxDocumentId: Schema.Null,
});

export const BankMovementAllocationView = Schema.Union([
  DocumentBankMovementAllocationView,
  ExpenseBankMovementAllocationView,
]);
export type BankMovementAllocationView = typeof BankMovementAllocationView.Type;

const candidateBase = {
  label: Schema.NullOr(Schema.String),
  counterpartyName: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
  total: Money,
  outstanding: Money,
  dueOn: Schema.NullOr(IsoDate),
};

export const DocumentBankMovementCandidateView = Schema.Struct({
  ...candidateBase,
  targetKind: Schema.Literal("document"),
  targetId: DocumentId,
  documentKind: DocumentKind,
  reason: Schema.Literals(["exact_vs", "amount_match", "possible_duplicate_target"]),
});

export const ExpenseBankMovementCandidateView = Schema.Struct({
  ...candidateBase,
  targetKind: Schema.Literal("expense"),
  targetId: ExpenseId,
  documentKind: Schema.Null,
  reason: Schema.Literals([
    "exact_vs",
    "supplier_number",
    "amount_match",
    "possible_duplicate_target",
  ]),
});

export const BankMovementCandidateView = Schema.Union([
  DocumentBankMovementCandidateView,
  ExpenseBankMovementCandidateView,
]);
export type BankMovementCandidateView = typeof BankMovementCandidateView.Type;

const possibleDuplicateBase = {
  paymentId: PaymentId,
  targetLabel: Schema.NullOr(Schema.String),
  amount: Money,
  paidOn: IsoDate,
  method: Schema.String,
};

export const DocumentPossibleDuplicatePaymentView = Schema.Struct({
  ...possibleDuplicateBase,
  targetKind: Schema.Literal("document"),
  targetId: DocumentId,
});

export const ExpensePossibleDuplicatePaymentView = Schema.Struct({
  ...possibleDuplicateBase,
  targetKind: Schema.Literal("expense"),
  targetId: ExpenseId,
});

export const PossibleDuplicatePaymentView = Schema.Union([
  DocumentPossibleDuplicatePaymentView,
  ExpensePossibleDuplicatePaymentView,
]);
export type PossibleDuplicatePaymentView = typeof PossibleDuplicatePaymentView.Type;

export const BankMovementSummary = Schema.Struct({
  id: BankMovementId,
  bankAccountId: BankAccountId,
  bankProvider: BankProvider,
  direction: BankMovementDirection,
  amount: Money,
  allocatedAmount: Money,
  ignoredAmount: Money,
  remainingAmount: Money,
  bookedOn: IsoDate,
  variableSymbol: Schema.NullOr(Schema.String),
  counterpartyAccount: Schema.NullOr(Schema.String),
  counterpartyName: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  status: BankMovementStatus,
  reviewReason: Schema.NullOr(BankMovementReviewReason),
  linkedCount: Schema.Int,
  primaryTargetLabel: Schema.NullOr(Schema.String),
  revision: Schema.Int,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BankMovementSummary = typeof BankMovementSummary.Type;

export const BankMovementView = Schema.Struct({
  ...BankMovementSummary.fields,
  constantSymbol: Schema.NullOr(Schema.String),
  specificSymbol: Schema.NullOr(Schema.String),
  providerRef: Schema.NullOr(Schema.String),
  ignoreReason: Schema.NullOr(Schema.String),
  allocations: Schema.Array(BankMovementAllocationView),
  candidates: Schema.Array(BankMovementCandidateView),
  possibleDuplicate: Schema.NullOr(PossibleDuplicatePaymentView),
});
export type BankMovementView = typeof BankMovementView.Type;

export const BankMovementQuery = Schema.Struct({
  status: Schema.optional(BankMovementStatus),
  direction: Schema.optional(BankMovementDirection),
  bankAccountId: Schema.optional(BankAccountId),
  search: Schema.optional(Schema.String),
  ...PageRequest.fields,
});
export type BankMovementQuery = typeof BankMovementQuery.Type;

/** Signed internal webhook payload from `mail-forwarder` -> `/api/internal/bank-mail/ingest`. */
export const BankMailWebhookEnvelope = Schema.Struct({
  version: Schema.Literal(1),
  token: BankMailToken,
  receivedAt: Schema.String,
  remoteIp: Schema.String,
  heloDomain: Schema.NullOr(Schema.String),
  mailFrom: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  fromAddress: Schema.String,
  subject: Schema.String,
  date: Schema.NullOr(Schema.String),
  textBody: Schema.NullOr(Schema.String),
  htmlBody: Schema.NullOr(Schema.String),
  auth: Schema.Struct({
    spf: Schema.Struct({
      status: BankMailSpfStatus,
      domain: Schema.String,
    }),
    dkim: Schema.Array(
      Schema.Struct({
        domain: Schema.String,
        selector: Schema.String,
        status: BankMailDkimStatus,
        reason: Schema.optional(Schema.String),
      }),
    ),
    headerFromDomain: Schema.NullOr(Schema.String),
  }),
});
export type BankMailWebhookEnvelope = typeof BankMailWebhookEnvelope.Type;

export const BankMailIngestResult = Schema.Struct({
  outcome: Schema.Literals([
    "unknown_token",
    "feed_disabled",
    "auth_rejected",
    "forwarding_confirmation",
    "ignored_non_payment",
    "unparseable",
    "duplicate",
    "processed",
  ]),
  movementIds: Schema.Array(BankMovementId),
  inboundLogId: Schema.NullOr(BankMailInboundLogId),
});
export type BankMailIngestResult = typeof BankMailIngestResult.Type;

export class BankMovements extends Context.Service<
  BankMovements,
  {
    readonly listFeeds: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<BankMailFeedView>, Forbidden | Unavailable>;
    readonly getFeed: (
      caller: Caller,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<BankMailFeedView, NotFound | Forbidden | Unavailable>;
    readonly updateFeed: (
      caller: Caller,
      bankAccountId: BankAccountId,
      input: UpdateBankMailFeedInput,
    ) => Effect.Effect<BankMailFeedView, NotFound | Invalid | Conflict | Forbidden | Unavailable>;
    readonly rotateFeed: (
      caller: Caller,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<BankMailFeedView, NotFound | Invalid | Conflict | Forbidden | Unavailable>;
    readonly listInboundLogs: (
      caller: Caller,
      bankAccountId: BankAccountId,
      page?: PageRequest,
    ) => Effect.Effect<Page<BankMailInboundLogView>, NotFound | Invalid | Forbidden | Unavailable>;
    readonly list: (
      caller: Caller,
      q?: BankMovementQuery,
    ) => Effect.Effect<Page<BankMovementSummary>, Invalid | Forbidden | Unavailable>;
    readonly get: (
      caller: Caller,
      id: BankMovementId,
    ) => Effect.Effect<BankMovementView, NotFound | Forbidden | Unavailable>;
    readonly allocate: (
      caller: Caller,
      id: BankMovementId,
      input: AllocateBankMovementInput,
      opts?: RequestOptions,
    ) => Effect.Effect<BankMovementView, CoreError>;
    readonly ignore: (
      caller: Caller,
      id: BankMovementId,
      input: IgnoreBankMovementInput,
    ) => Effect.Effect<BankMovementView, NotFound | Invalid | Conflict | Forbidden | Unavailable>;
    readonly ignoreRemainder: (
      caller: Caller,
      id: BankMovementId,
      input: IgnoreBankMovementInput,
    ) => Effect.Effect<BankMovementView, NotFound | Invalid | Conflict | Forbidden | Unavailable>;
    readonly reopen: (
      caller: Caller,
      id: BankMovementId,
      input: ReopenBankMovementInput,
    ) => Effect.Effect<BankMovementView, NotFound | Invalid | Conflict | Forbidden | Unavailable>;
    /** Internal edge entry point for the HMAC-verified bank-mail webhook. */
    readonly ingestEmail: (
      envelope: BankMailWebhookEnvelope,
    ) => Effect.Effect<BankMailIngestResult, Unavailable>;
  }
>()("@kvitbit/domain/modules/bankMovements") {}
