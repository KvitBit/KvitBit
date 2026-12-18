/** `BankMovementsRepo` over `bank_mail_feeds`, `bank_mail_inbound_logs`, and `bank_movements`. */

import { type BankMovementsModule, BankMovementsRepo } from "@kvitbit/core";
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
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import {
  asStringArray,
  decodeStored,
  decodeWorkspaceId,
  formatDecimal,
  parseDecimal,
  parseJson,
  toJsonb,
} from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow, decodeEach, makeTable, type TableSpec } from "../table";

type FeedRow = BankMovementsModule.BankMailFeedRow;
type LogRow = BankMovementsModule.BankMailInboundLogRow;
type MovementRow = BankMovementsModule.BankMovementRow;

const readFeedId = decodeStored(BankMailFeedId);
const readLogId = decodeStored(BankMailInboundLogId);
const readMovementId = decodeStored(BankMovementId);
const readBankAccountId = decodeStored(BankAccountId);
const readText = decodeStored(Schema.String);
const readNullableText = decodeStored(Schema.NullOr(Schema.String));
const readCurrency = decodeStored(CurrencyCode);
const readIsoDate = decodeStored(IsoDate);
const readProvider = decodeStored(BankProvider);
const readNullableProvider = decodeStored(Schema.NullOr(BankProvider));
const readDirection = decodeStored(BankMovementDirection);
const readStatus = decodeStored(BankMovementStatus);
const readNullableReviewReason = decodeStored(Schema.NullOr(BankMovementReviewReason));
const readOutcome = decodeStored(BankMailInboundOutcome);
const readNullableOutcome = decodeStored(Schema.NullOr(BankMailInboundOutcome));
const readNullableMovementId = decodeStored(Schema.NullOr(BankMovementId));
const readNullableLogId = decodeStored(Schema.NullOr(BankMailInboundLogId));
const readForwarding = parseJson(ForwardingConfirmationInfo);

const feedSpec: TableSpec<FeedRow> = {
  table: "bank_mail_feeds",
  collection: "bank_mail_feeds",
  entity: "BankMailFeed",
  select: Arr.join(
    [
      "id",
      "workspace_id",
      "revision",
      "bank_account_id",
      "enabled",
      "token_hash",
      "token_epoch",
      "allow_forwarded",
      "allowed_senders",
      col.instant("last_received_at"),
      "last_outcome",
      col.instant("created_at"),
      col.instant("updated_at"),
    ],
    ", ",
  ),
  decode: decodeEach(
    (row: DbRow): FeedRow => ({
      id: readFeedId(row["id"]),
      workspaceId: decodeWorkspaceId(row["workspace_id"]),
      revision: Number(row["revision"]),
      bankAccountId: readBankAccountId(row["bank_account_id"]),
      enabled: Boolean(row["enabled"]),
      tokenHash: readText(row["token_hash"]),
      tokenEpoch: Number(row["token_epoch"]),
      allowForwarded: Boolean(row["allow_forwarded"]),
      allowedSenders: asStringArray(row["allowed_senders"]),
      lastReceivedAt: readNullableText(row["last_received_at"] ?? null),
      lastOutcome: readNullableOutcome(row["last_outcome"] ?? null),
      createdAt: readText(row["created_at"]),
      updatedAt: readText(row["updated_at"]),
    }),
  ),
  encode: (row) => ({
    id: row.id,
    workspace_id: row.workspaceId,
    bank_account_id: row.bankAccountId,
    enabled: row.enabled,
    token_hash: row.tokenHash,
    token_epoch: row.tokenEpoch,
    allow_forwarded: row.allowForwarded,
    allowed_senders: [...row.allowedSenders],
    last_received_at: row.lastReceivedAt,
    last_outcome: row.lastOutcome,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }),
};

const logSelectCols = Arr.join(
  [
    "id",
    "workspace_id",
    "bank_account_id",
    col.instant("received_at"),
    "from_address",
    "subject",
    "outcome",
    "bank_provider",
    "auth_passed",
    "auth_detail",
    "error_code",
    "preview",
    "forwarding_confirmation",
    "movement_id",
    col.instant("created_at"),
  ],
  ", ",
);

const decodeLog = decodeEach(
  (row: DbRow): LogRow => ({
    id: readLogId(row["id"]),
    workspaceId: decodeWorkspaceId(row["workspace_id"]),
    revision: 1,
    bankAccountId: readBankAccountId(row["bank_account_id"]),
    receivedAt: readText(row["received_at"]),
    fromAddress: readText(row["from_address"]),
    subject: readText(row["subject"]),
    outcome: readOutcome(row["outcome"]),
    bankProvider: readNullableProvider(row["bank_provider"] ?? null),
    authPassed: Boolean(row["auth_passed"]),
    authDetail: readNullableText(row["auth_detail"] ?? null),
    errorCode: readNullableText(row["error_code"] ?? null),
    preview: readNullableText(row["preview"] ?? null),
    forwardingConfirmation: Predicate.isNotNullish(row["forwarding_confirmation"])
      ? readForwarding(row["forwarding_confirmation"])
      : null,
    movementId: readNullableMovementId(row["movement_id"] ?? null),
    createdAt: readText(row["created_at"]),
  }),
);

const movementSpec: TableSpec<MovementRow> = {
  table: "bank_movements",
  collection: "bank_movements",
  entity: "BankMovement",
  select: Arr.join(
    [
      "id",
      "workspace_id",
      "revision",
      "bank_account_id",
      "bank_provider",
      "direction",
      col.numeric("amount"),
      "currency",
      col.numeric("allocated_amount"),
      col.numeric("ignored_amount"),
      col.date("booked_on"),
      "variable_symbol",
      "constant_symbol",
      "specific_symbol",
      "counterparty_account",
      "counterparty_name",
      "message",
      "provider_ref",
      "fingerprint",
      "status",
      "review_reason",
      "ignore_reason",
      "inbound_log_id",
      col.instant("created_at"),
      col.instant("updated_at"),
    ],
    ", ",
  ),
  decode: decodeEach(
    (row: DbRow): MovementRow => ({
      id: readMovementId(row["id"]),
      workspaceId: decodeWorkspaceId(row["workspace_id"]),
      revision: Number(row["revision"]),
      bankAccountId: readBankAccountId(row["bank_account_id"]),
      bankProvider: readProvider(row["bank_provider"]),
      direction: readDirection(row["direction"]),
      amount: parseDecimal(row["amount"]),
      currency: readCurrency(row["currency"]),
      allocatedAmount: parseDecimal(row["allocated_amount"]),
      ignoredAmount: parseDecimal(row["ignored_amount"]),
      bookedOn: readIsoDate(row["booked_on"]),
      variableSymbol: readNullableText(row["variable_symbol"] ?? null),
      constantSymbol: readNullableText(row["constant_symbol"] ?? null),
      specificSymbol: readNullableText(row["specific_symbol"] ?? null),
      counterpartyAccount: readNullableText(row["counterparty_account"] ?? null),
      counterpartyName: readNullableText(row["counterparty_name"] ?? null),
      message: readNullableText(row["message"] ?? null),
      providerRef: readNullableText(row["provider_ref"] ?? null),
      fingerprint: readText(row["fingerprint"]),
      status: readStatus(row["status"]),
      reviewReason: readNullableReviewReason(row["review_reason"] ?? null),
      ignoreReason: readNullableText(row["ignore_reason"] ?? null),
      inboundLogId: readNullableLogId(row["inbound_log_id"] ?? null),
      createdAt: readText(row["created_at"]),
      updatedAt: readText(row["updated_at"]),
    }),
  ),
  encode: (row) => ({
    id: row.id,
    workspace_id: row.workspaceId,
    bank_account_id: row.bankAccountId,
    bank_provider: row.bankProvider,
    direction: row.direction,
    amount: formatDecimal(row.amount),
    currency: row.currency,
    allocated_amount: formatDecimal(row.allocatedAmount),
    ignored_amount: formatDecimal(row.ignoredAmount),
    booked_on: row.bookedOn,
    variable_symbol: row.variableSymbol,
    constant_symbol: row.constantSymbol,
    specific_symbol: row.specificSymbol,
    counterparty_account: row.counterpartyAccount,
    counterparty_name: row.counterpartyName,
    message: row.message,
    provider_ref: row.providerRef,
    fingerprint: row.fingerprint,
    status: row.status,
    review_reason: row.reviewReason,
    ignore_reason: row.ignoreReason,
    inbound_log_id: row.inboundLogId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }),
};

const movementWhere = (
  sql: SqlClient.SqlClient,
  filter: Parameters<BankMovementsRepo["Service"]["list"]>[1],
) => {
  const parts: Array<Statement.Fragment> = [];
  if (filter.status !== undefined) parts.push(sql`status = ${filter.status}`);
  if (filter.direction !== undefined) parts.push(sql`direction = ${filter.direction}`);
  if (filter.bankAccountId !== undefined)
    parts.push(sql`bank_account_id = ${filter.bankAccountId}`);
  if (filter.search !== undefined && filter.search !== "") {
    parts.push(
      sql`(strpos(lower(coalesce(variable_symbol, '')), lower(${filter.search})) > 0
        or strpos(lower(coalesce(counterparty_name, '')), lower(${filter.search})) > 0
        or strpos(lower(coalesce(counterparty_account, '')), lower(${filter.search})) > 0
        or strpos(lower(coalesce(message, '')), lower(${filter.search})) > 0
        or strpos(lower(coalesce(provider_ref, '')), lower(${filter.search})) > 0)`,
    );
  }
  if (filter.after !== undefined) {
    const [afterDate, afterId] = filter.after;
    parts.push(
      sql`(booked_on < ${afterDate}::date or (booked_on = ${afterDate}::date and id < ${afterId}::uuid))`,
    );
  }
  return parts.length > 0 ? sql.and(parts) : undefined;
};

export const BankMovementsRepoSql: Layer.Layer<BankMovementsRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    BankMovementsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const feeds = makeTable(sql, feedSpec);
      const movements = makeTable(sql, movementSpec);

      return BankMovementsRepo.of({
        findFeedByAccount: Effect.fn("BankMovementsRepo.findFeedByAccount")(
          (workspaceId, bankAccountId) =>
            feeds.first(workspaceId, sql`bank_account_id = ${bankAccountId}`),
        ),
        listFeeds: Effect.fn("BankMovementsRepo.listFeeds")((workspaceId) =>
          feeds.select(workspaceId, undefined, sql`order by created_at asc, id asc`),
        ),
        findFeedByTokenHash: Effect.fn("BankMovementsRepo.findFeedByTokenHash")((tokenHash) =>
          sql<DbRow>`
            select ${sql.unsafe(feedSpec.select)}
            from bank_mail_feeds
            where token_hash = ${tokenHash}
            limit 1
          `.pipe(
            Effect.flatMap((rows) => feedSpec.decode(rows)),
            Effect.provideService(SqlClient.SqlClient, sql),
            unavailable,
            Effect.map(Arr.head),
          ),
        ),
        lockFeed: Effect.fn("BankMovementsRepo.lockFeed")((workspaceId, id) =>
          feeds.lock(workspaceId, id),
        ),
        insertFeed: feeds.insert,
        updateFeed: feeds.update,

        insertInboundLog: Effect.fn("BankMovementsRepo.insertInboundLog")(function* (row) {
          const forwarding = toJsonb(row.forwardingConfirmation);
          const inserted = yield* unavailable(
            sql<DbRow>`
              insert into bank_mail_inbound_logs (
                id, workspace_id, bank_account_id, received_at, from_address, subject,
                outcome, bank_provider, auth_passed, auth_detail, error_code, preview,
                forwarding_confirmation, movement_id, created_at
              ) values (
                ${row.id}, ${row.workspaceId}, ${row.bankAccountId}, ${row.receivedAt}::timestamptz,
                ${row.fromAddress}, ${row.subject}, ${row.outcome}, ${row.bankProvider},
                ${row.authPassed}, ${row.authDetail}, ${row.errorCode}, ${row.preview},
                ${forwarding}, ${row.movementId}, ${row.createdAt}::timestamptz
              )
              returning ${sql.unsafe(logSelectCols)}
            `,
          );
          const decoded = yield* decodeLog(inserted).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            unavailable,
          );
          const first = Arr.head(decoded);
          return Option.isSome(first)
            ? first.value
            : yield* Effect.die(new Error("insertInboundLog returned no row"));
        }),
        listInboundLogs: Effect.fn("BankMovementsRepo.listInboundLogs")(
          (workspaceId, bankAccountId, page) => {
            const afterClause =
              page.after === undefined
                ? sql`true`
                : sql`(received_at < ${page.after[0]}::timestamptz or (received_at = ${page.after[0]}::timestamptz and id < ${page.after[1]}::uuid))`;
            return sql<DbRow>`
                select ${sql.unsafe(logSelectCols)}
                from bank_mail_inbound_logs
                where workspace_id = ${workspaceId}
                  and bank_account_id = ${bankAccountId}
                  and ${afterClause}
                order by received_at desc, id desc
                limit ${page.limit + 1}
              `.pipe(
              Effect.flatMap(decodeLog),
              Effect.provideService(SqlClient.SqlClient, sql),
              unavailable,
              Effect.map((decoded) => ({
                rows: decoded.slice(0, page.limit),
                more: decoded.length > page.limit,
              })),
            );
          },
        ),
        purgeInboundLogsBefore: Effect.fn("BankMovementsRepo.purgeInboundLogsBefore")((cutoffIso) =>
          unavailable(
            sql<{ readonly id: string }>`
                delete from bank_mail_inbound_logs
                where received_at < ${cutoffIso}::timestamptz
                returning id
              `,
          ).pipe(Effect.map((rows) => rows.length)),
        ),

        get: Effect.fn("BankMovementsRepo.get")((workspaceId, id) =>
          movements.get(workspaceId, id),
        ),
        lock: Effect.fn("BankMovementsRepo.lock")((workspaceId, id) =>
          movements.lock(workspaceId, id),
        ),
        getForUpdate: Effect.fn("BankMovementsRepo.getForUpdate")(
          (workspaceId, id, expectedRevision) =>
            movements.getForUpdate(workspaceId, id, expectedRevision),
        ),
        findByFingerprint: Effect.fn("BankMovementsRepo.findByFingerprint")(
          (workspaceId, bankAccountId, fingerprint) =>
            movements.first(
              workspaceId,
              sql`bank_account_id = ${bankAccountId} and fingerprint = ${fingerprint}`,
            ),
        ),
        insert: movements.insert,
        update: movements.update,
        list: Effect.fn("BankMovementsRepo.list")((workspaceId, filter) =>
          Effect.map(
            movements.select(
              workspaceId,
              movementWhere(sql, filter),
              sql`order by booked_on desc, id desc limit ${filter.limit + 1}`,
            ),
            (rows) => ({
              rows: rows.slice(0, filter.limit),
              more: rows.length > filter.limit,
            }),
          ),
        ),
      });
    }),
  );
