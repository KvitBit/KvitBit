/**
 * Stored rows and table definitions for Bank Mail Feeds, 14-day Inbound Logs, and Bank Movements
 * (ADR-0015). `BankMovementsTable` syncs to the `"bankMovements"` local-first collection; feeds
 * and logs bump `view` for live invalidation.
 */

import {
  BankAccountId,
  BankMailFeedId,
  BankMailInboundLogId,
  BankMailInboundOutcome,
  BankMovementDirection,
  BankMovementId,
  BankMovementReviewReason,
  BankMovementStatus,
  BankProvider,
  CurrencyCode,
  ForwardingConfirmationInfo,
  IsoDate,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { defineCollection } from "../../store/tables";

export const BANK_MAIL_FEED_ACCOUNT_UNIQUE = "bank_mail_feeds_account_unique";
export const BANK_MAIL_FEED_TOKEN_HASH_UNIQUE = "bank_mail_feeds_token_hash_unique";
export const BANK_MOVEMENTS_FINGERPRINT_UNIQUE = "bank_movements_fingerprint_unique";

export const BankMailFeedRow = Schema.Struct({
  id: BankMailFeedId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  bankAccountId: BankAccountId,
  enabled: Schema.Boolean,
  tokenHash: Schema.String,
  tokenEpoch: Schema.Int,
  allowForwarded: Schema.Boolean,
  allowedSenders: Schema.Array(Schema.String),
  lastReceivedAt: Schema.NullOr(Schema.String),
  lastOutcome: Schema.NullOr(BankMailInboundOutcome),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BankMailFeedRow = typeof BankMailFeedRow.Type;

export const BankMailFeedsTable = defineCollection<BankMailFeedRow>({
  name: "bank_mail_feeds",
  entity: "BankMailFeed",
  schema: BankMailFeedRow,
  view: true,
  unique: [
    {
      name: BANK_MAIL_FEED_ACCOUNT_UNIQUE,
      scope: "workspace",
      key: (f) => [f.bankAccountId],
    },
    {
      name: BANK_MAIL_FEED_TOKEN_HASH_UNIQUE,
      scope: "global",
      key: (f) => [f.tokenHash],
    },
  ],
});

export const BankMailInboundLogRow = Schema.Struct({
  id: BankMailInboundLogId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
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
  createdAt: Schema.String,
});
export type BankMailInboundLogRow = typeof BankMailInboundLogRow.Type;

export const BankMailInboundLogsTable = defineCollection<BankMailInboundLogRow>({
  name: "bank_mail_inbound_logs",
  entity: "BankMailFeed",
  schema: BankMailInboundLogRow,
  view: true,
});

export const BankMovementRow = Schema.Struct({
  id: BankMovementId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  bankAccountId: BankAccountId,
  bankProvider: BankProvider,
  direction: BankMovementDirection,
  amount: Schema.BigDecimal,
  currency: CurrencyCode,
  allocatedAmount: Schema.BigDecimal,
  ignoredAmount: Schema.BigDecimal,
  bookedOn: IsoDate,
  variableSymbol: Schema.NullOr(Schema.String),
  constantSymbol: Schema.NullOr(Schema.String),
  specificSymbol: Schema.NullOr(Schema.String),
  counterpartyAccount: Schema.NullOr(Schema.String),
  counterpartyName: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  providerRef: Schema.NullOr(Schema.String),
  fingerprint: Schema.String,
  status: BankMovementStatus,
  reviewReason: Schema.NullOr(BankMovementReviewReason),
  ignoreReason: Schema.NullOr(Schema.String),
  inboundLogId: Schema.NullOr(BankMailInboundLogId),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BankMovementRow = typeof BankMovementRow.Type;

export const BankMovementsTable = defineCollection<BankMovementRow>({
  name: "bank_movements",
  entity: "BankMovement",
  schema: BankMovementRow,
  sync: [{ collection: "bankMovements" }],
  unique: [
    {
      name: BANK_MOVEMENTS_FINGERPRINT_UNIQUE,
      scope: "workspace",
      key: (m) => [m.bankAccountId, m.fingerprint],
    },
  ],
});
