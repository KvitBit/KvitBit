import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  currency,
  decimal,
  id,
  instant,
  money,
  revision,
  updatedAt,
  workspaceIdColumn,
} from "./columns";
import {
  bankMailInboundOutcome,
  bankMovementDirection,
  bankMovementReviewReason,
  bankMovementStatus,
  bankProvider,
} from "./enums";
import { bankAccounts, workspaces } from "./workspaces";

const isoDate = (name: string) => date(name, { mode: "string" });

/**
 * Per-Bank-Account Bank Mail Feed configuration (ADR-0015). Excluded from `EXPORT_TABLES`
 * because `token_hash` and `token_epoch` authorize inbound bank-mail routing.
 */
export const bankMailFeeds = pgTable(
  "bank_mail_feeds",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    bankAccountId: uuid("bank_account_id").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    tokenHash: text("token_hash").notNull(),
    tokenEpoch: integer("token_epoch").notNull().default(1),
    allowForwarded: boolean("allow_forwarded").notNull().default(false),
    allowedSenders: text("allowed_senders").array().notNull().default(sql`'{}'::text[]`),
    lastReceivedAt: instant("last_received_at"),
    lastOutcome: bankMailInboundOutcome("last_outcome"),
    revision: revision(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("bank_mail_feeds_workspace_id_id_unique").on(t.workspaceId, t.id),
    uniqueIndex("bank_mail_feeds_account_unique").on(t.workspaceId, t.bankAccountId),
    uniqueIndex("bank_mail_feeds_token_hash_unique").on(t.tokenHash),
    foreignKey({
      name: "bank_mail_feeds_bank_account_fk",
      columns: [t.workspaceId, t.bankAccountId],
      foreignColumns: [bankAccounts.workspaceId, bankAccounts.id],
    }).onDelete("cascade"),
    check("bank_mail_feeds_token_epoch_positive", sql`${t.tokenEpoch} >= 1`),
  ],
);

/**
 * 14-day per-account diagnostic log of inbound bank-mail deliveries (ADR-0015). Excluded from
 * `EXPORT_TABLES` and purged by `runHousekeeping`. No raw `.eml` bytes are stored.
 */
export const bankMailInboundLogs = pgTable(
  "bank_mail_inbound_logs",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    bankAccountId: uuid("bank_account_id").notNull(),
    receivedAt: instant("received_at").notNull(),
    fromAddress: text("from_address").notNull(),
    subject: text("subject").notNull(),
    outcome: bankMailInboundOutcome("outcome").notNull(),
    bankProvider: bankProvider("bank_provider"),
    authPassed: boolean("auth_passed").notNull(),
    authDetail: text("auth_detail"),
    errorCode: text("error_code"),
    preview: text("preview"),
    forwardingConfirmation: jsonb("forwarding_confirmation"),
    movementId: uuid("movement_id"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("bank_mail_inbound_logs_workspace_id_id_unique").on(t.workspaceId, t.id),
    index("bank_mail_inbound_logs_account_received_idx").on(
      t.workspaceId,
      t.bankAccountId,
      t.receivedAt,
      t.id,
    ),
    index("bank_mail_inbound_logs_received_idx").on(t.receivedAt),
    foreignKey({
      name: "bank_mail_inbound_logs_bank_account_fk",
      columns: [t.workspaceId, t.bankAccountId],
      foreignColumns: [bankAccounts.workspaceId, bankAccounts.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Structured Bank Movement parsed from a bank notification email (ADR-0015). Included in
 * `EXPORT_TABLES` and `SYNC_COLLECTIONS` (`bankMovements`). Linked Payments reference this row
 * via `payments.bank_movement_id`.
 */
export const bankMovements = pgTable(
  "bank_movements",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    bankAccountId: uuid("bank_account_id").notNull(),
    bankProvider: bankProvider("bank_provider").notNull(),
    direction: bankMovementDirection("direction").notNull(),
    amount: money("amount").notNull(),
    currency: currency("currency").notNull(),
    allocatedAmount: decimal("allocated_amount").notNull().default("0"),
    ignoredAmount: decimal("ignored_amount").notNull().default("0"),
    bookedOn: isoDate("booked_on").notNull(),
    variableSymbol: text("variable_symbol"),
    constantSymbol: text("constant_symbol"),
    specificSymbol: text("specific_symbol"),
    counterpartyAccount: text("counterparty_account"),
    counterpartyName: text("counterparty_name"),
    message: text("message"),
    providerRef: text("provider_ref"),
    fingerprint: text("fingerprint").notNull(),
    status: bankMovementStatus("status").notNull().default("unmatched"),
    reviewReason: bankMovementReviewReason("review_reason"),
    ignoreReason: text("ignore_reason"),
    inboundLogId: uuid("inbound_log_id"),
    revision: revision(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("bank_movements_workspace_id_id_unique").on(t.workspaceId, t.id),
    uniqueIndex("bank_movements_fingerprint_unique").on(
      t.workspaceId,
      t.bankAccountId,
      t.fingerprint,
    ),
    index("bank_movements_workspace_status_booked_idx").on(
      t.workspaceId,
      t.status,
      t.bookedOn,
      t.id,
    ),
    index("bank_movements_workspace_account_booked_idx").on(
      t.workspaceId,
      t.bankAccountId,
      t.bookedOn,
      t.id,
    ),
    foreignKey({
      name: "bank_movements_bank_account_fk",
      columns: [t.workspaceId, t.bankAccountId],
      foreignColumns: [bankAccounts.workspaceId, bankAccounts.id],
    }),
    foreignKey({
      name: "bank_movements_inbound_log_fk",
      columns: [t.workspaceId, t.inboundLogId],
      foreignColumns: [bankMailInboundLogs.workspaceId, bankMailInboundLogs.id],
    }).onDelete("set null"),
    check("bank_movements_amount_positive", sql`${t.amount} > 0`),
    check("bank_movements_allocated_nonnegative", sql`${t.allocatedAmount} >= 0`),
    check("bank_movements_ignored_nonnegative", sql`${t.ignoredAmount} >= 0`),
    check(
      "bank_movements_allocated_within_amount",
      sql`${t.allocatedAmount} + ${t.ignoredAmount} <= ${t.amount}`,
    ),
    check("bank_movements_currency_format", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);
