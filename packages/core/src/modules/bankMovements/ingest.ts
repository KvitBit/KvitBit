/**
 * Inbound Bank Mail Feed ingestion pipeline (ADR-0015 §§1–4):
 * token hash lookup -> auth policy -> pure Czech bank parser -> dedup fingerprint ->
 * Bank Movement insert -> auto-matching under sealed `SystemJob.BankMailFeed` -> Member Alerts.
 */

import {
  type BankAccountId,
  BankMailInboundLogId as BankMailInboundLogIdSchema,
  type BankMailInboundOutcome,
  type BankMailIngestResult,
  type BankMailWebhookEnvelope,
  type BankMovementId,
  BankMovementId as BankMovementIdSchema,
  type BankMovementReviewReason,
  type BankProvider,
  CurrencyCode,
  type DocumentId,
  type ExpenseId,
  type ForwardingConfirmationInfo,
  IsoDate,
  MoneyMath,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { BankMailTokens } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { systemCaller } from "../../internal/system";
import { orUnavailable } from "../../shared/errors";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { DocumentPayments } from "../documents/payments";
import { DocumentsRepo } from "../documents/repo";
import { ExpensesRepo } from "../expenses/repo";
import { Alerts } from "../notifications/emit";
import { ExpensePayables } from "../payments/ports";
import { PaymentsRepo } from "../payments/repo";
import { type PaymentsDeps, recordForBankMovement } from "../payments/service";
import { WorkspacesRepo } from "../workspaces/repo";
import { evaluateInboundAuth } from "./auth";
import {
  computeMovementFingerprint,
  decideAutoMatch,
  documentToMatchCandidate,
  expenseToMatchCandidate,
  findPossibleDuplicatePayment,
  normalizeVs,
} from "./matching";
import { parseBankEmail } from "./parsers";
import type { ParsedBankMovement } from "./parsers/types";
import type { BankMailFeedRow, BankMovementRow } from "./record";
import { BankMovementsRepo } from "./repo";

const ZERO = BigDecimal.fromBigInt(0n);
const MAX_PREVIEW_LEN = 300;
const decodeCurrency = Schema.decodeUnknownOption(CurrencyCode);
const decodeIsoDate = Schema.decodeUnknownOption(IsoDate);

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const makePreview = (textBody: string | null, htmlBody: string | null): string | null => {
  const source = textBody ?? (htmlBody !== null ? Str.replace(/<[^>]+>/g, " ")(htmlBody) : null);
  if (source === null) return null;
  const collapsed = Fn.pipe(source, Str.replace(/\s+/g, " "), Str.trim);
  return collapsed === "" ? null : Str.slice(0, MAX_PREVIEW_LEN)(collapsed);
};

const writeInboundLog = Effect.fn("writeInboundLog")(function* (input: {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly envelope: BankMailWebhookEnvelope;
  readonly outcome: BankMailInboundOutcome;
  readonly bankProvider: BankProvider | null;
  readonly authPassed: boolean;
  readonly authDetail: string | null;
  readonly errorCode: string | null;
  readonly preview: string | null;
  readonly forwardingConfirmation: ForwardingConfirmationInfo | null;
  readonly movementId: BankMovementId | null;
}) {
  const repo = yield* BankMovementsRepo;
  const id = yield* newId(BankMailInboundLogIdSchema.make);
  const now = yield* nowIso;
  return yield* repo.insertInboundLog({
    id,
    workspaceId: input.workspaceId,
    revision: 1,
    bankAccountId: input.bankAccountId,
    receivedAt: input.envelope.receivedAt,
    fromAddress: input.envelope.fromAddress,
    subject: input.envelope.subject,
    outcome: input.outcome,
    bankProvider: input.bankProvider,
    authPassed: input.authPassed,
    authDetail: input.authDetail,
    errorCode: input.errorCode,
    preview: input.preview,
    forwardingConfirmation: input.forwardingConfirmation,
    movementId: input.movementId,
    createdAt: now,
  });
});

const touchFeedOutcome = Effect.fn("touchFeedOutcome")(function* (
  feed: BankMailFeedRow,
  receivedAt: string,
  outcome: BankMailInboundOutcome,
) {
  const repo = yield* BankMovementsRepo;
  const locked = yield* repo
    .lockFeed(feed.workspaceId, feed.id)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  if (locked === null) return;
  const now = yield* nowIso;
  yield* repo
    .updateFeed(
      { ...locked, lastReceivedAt: receivedAt, lastOutcome: outcome, updatedAt: now },
      locked.revision,
    )
    .pipe(
      Effect.catchTags({
        NotFound: () => Effect.void,
        Conflict: () => Effect.void,
        UniqueViolation: Effect.die,
      }),
    );
});

const emitUnmatchedAlert = (input: {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly movementId: BankMovementId | null;
  readonly inboundLogId: string | null;
  readonly reason: string;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly variableSymbol: string | null;
}): Effect.Effect<void, never, Alerts> =>
  Effect.flatMap(Alerts, (alerts) =>
    alerts
      .emit({
        workspaceId: input.workspaceId,
        actorUserId: null,
        resource:
          input.movementId !== null
            ? { type: "BankMovement", id: input.movementId }
            : { type: "BankAccount", id: input.bankAccountId },
        dedupeKey: `bank-unmatched:${input.movementId ?? input.inboundLogId ?? input.bankAccountId}`,
        params: {
          topic: "bank_payment.unmatched",
          version: 1,
          bankAccountId: input.bankAccountId,
          movementId: input.movementId,
          inboundLogId: input.inboundLogId,
          reason: input.reason,
          amount: input.amount,
          currency: input.currency,
          variableSymbol: input.variableSymbol,
        },
      })
      .pipe(Effect.orElseSucceed(() => undefined)),
  );

const emitMatchedAlert = (input: {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly movementId: BankMovementId;
  readonly targetKind: "document" | "expense";
  readonly targetId: string;
  readonly targetLabel: string | null;
  readonly amount: string;
  readonly currency: string;
}): Effect.Effect<void, never, Alerts> =>
  Effect.flatMap(Alerts, (alerts) =>
    alerts
      .emit({
        workspaceId: input.workspaceId,
        actorUserId: null,
        resource: { type: "BankMovement", id: input.movementId },
        dedupeKey: `bank-matched:${input.movementId}`,
        params: {
          topic: "bank_payment.matched",
          version: 1,
          movementId: input.movementId,
          bankAccountId: input.bankAccountId,
          targetKind: input.targetKind,
          targetId: input.targetId,
          targetLabel: input.targetLabel,
          amount: input.amount,
          currency: input.currency,
        },
      })
      .pipe(Effect.orElseSucceed(() => undefined)),
  );

const decodeParsedMoney = (parsed: ParsedBankMovement) => {
  const currency = decodeCurrency(parsed.currency);
  const bookedOn = decodeIsoDate(parsed.bookedOn);
  const amount = BigDecimal.fromString(parsed.amount);
  if (Option.isNone(currency) || Option.isNone(bookedOn) || Option.isNone(amount)) return null;
  if (!BigDecimal.isPositive(amount.value)) return null;
  return {
    currency: currency.value,
    bookedOn: bookedOn.value,
    amount: BigDecimal.normalize(amount.value),
  };
};

const updateReviewReason = Effect.fn("updateReviewReason")(function* (
  row: BankMovementRow,
  reason: BankMovementReviewReason,
) {
  const repo = yield* BankMovementsRepo;
  const now = yield* nowIso;
  return yield* repo
    .update({ ...row, reviewReason: reason, updatedAt: now }, row.revision)
    .pipe(
      Effect.catchTags({ NotFound: Effect.die, Conflict: Effect.die, UniqueViolation: Effect.die }),
    );
});

const tryAutoRecordTarget = Effect.fn("tryAutoRecordTarget")(function* (
  row: BankMovementRow,
  target: { readonly document: DocumentId } | { readonly expense: ExpenseId },
  targetKind: "document" | "expense",
  targetId: string,
  targetLabel: string | null,
) {
  const store = yield* CoreStore;
  const repo = yield* BankMovementsRepo;
  const paymentsRepo = yield* PaymentsRepo;
  const live = yield* paymentsRepo.liveFor(row.workspaceId, target);
  const dup = findPossibleDuplicatePayment({
    livePayments: live,
    movementAmount: row.amount,
    bookedOn: row.bookedOn,
  });
  if (dup !== null) {
    yield* updateReviewReason(row, "possible_duplicate");
    yield* emitUnmatchedAlert({
      workspaceId: row.workspaceId,
      bankAccountId: row.bankAccountId,
      movementId: row.id,
      inboundLogId: row.inboundLogId,
      reason: "possible_duplicate",
      amount: BigDecimal.format(row.amount),
      currency: row.currency,
      variableSymbol: row.variableSymbol,
    });
    return "unmatched" as const;
  }
  const sysCaller = systemCaller(row.workspaceId, {
    _tag: "BankMailFeed",
    bankAccountId: row.bankAccountId,
  });
  const paymentInput =
    row.message === null
      ? {
          target,
          amount: MoneyMath.make(row.amount, row.currency),
          paidOn: row.bookedOn,
          method: "bank_transfer" as const,
        }
      : {
          target,
          amount: MoneyMath.make(row.amount, row.currency),
          paidOn: row.bookedOn,
          method: "bank_transfer" as const,
          note: row.message,
        };
  // Savepoint isolates any payment refusal so the Bank Movement itself stays persisted for review.
  const recorded = yield* store
    .transaction(recordForBankMovement(sysCaller, row.workspaceId, paymentInput, row.id))
    .pipe(
      Effect.as(true),
      Effect.catchTags({
        Conflict: () => Effect.succeed(false),
        Invalid: () => Effect.succeed(false),
        NotFound: () => Effect.succeed(false),
        Forbidden: () => Effect.succeed(false),
      }),
    );
  if (!recorded) {
    yield* updateReviewReason(row, "target_not_payable");
    yield* emitUnmatchedAlert({
      workspaceId: row.workspaceId,
      bankAccountId: row.bankAccountId,
      movementId: row.id,
      inboundLogId: row.inboundLogId,
      reason: "target_not_payable",
      amount: BigDecimal.format(row.amount),
      currency: row.currency,
      variableSymbol: row.variableSymbol,
    });
    return "unmatched" as const;
  }
  const now = yield* nowIso;
  yield* repo
    .update(
      {
        ...row,
        allocatedAmount: row.amount,
        status: "matched",
        reviewReason: null,
        updatedAt: now,
      },
      row.revision,
    )
    .pipe(
      Effect.catchTags({ NotFound: Effect.die, Conflict: Effect.die, UniqueViolation: Effect.die }),
    );
  yield* emitMatchedAlert({
    workspaceId: row.workspaceId,
    bankAccountId: row.bankAccountId,
    movementId: row.id,
    targetKind,
    targetId,
    targetLabel,
    amount: BigDecimal.format(row.amount),
    currency: row.currency,
  });
  return "matched" as const;
});

const loadDocumentMatchCandidates = Effect.fn("loadDocumentMatchCandidates")(function* (
  row: BankMovementRow,
  vs: string | null,
) {
  if (row.direction !== "in" || vs === null) return [];
  const rawDocs = yield* (yield* DocumentsRepo).findByVariableSymbol(row.workspaceId, vs);
  if (rawDocs.length === 0) return [];
  const candidates = yield* (yield* DocumentPayments).matchCandidates(
    row.workspaceId,
    EffectArray.map(rawDocs, (d) => d.id),
  );
  return EffectArray.map(candidates, documentToMatchCandidate);
});

const loadExpenseMatchCandidates = Effect.fn("loadExpenseMatchCandidates")(function* (
  row: BankMovementRow,
  vs: string | null,
) {
  if (row.direction !== "out" || vs === null) return [];
  const rawExpenses = yield* (yield* ExpensesRepo).findByVariableSymbol(row.workspaceId, vs);
  if (rawExpenses.length === 0) return [];
  const candidates = yield* (yield* ExpensePayables).matchCandidates(
    row.workspaceId,
    EffectArray.map(rawExpenses, (e) => e.id),
  );
  return EffectArray.map(candidates, expenseToMatchCandidate);
});

const autoMatchMovement = Effect.fn("autoMatchMovement")(function* (
  row: BankMovementRow,
  autoMatchBlockedReason: "ambiguous_vs_in_description" | null,
) {
  const vs = normalizeVs(row.variableSymbol);
  const documents = yield* loadDocumentMatchCandidates(row, vs);
  const expenses = yield* loadExpenseMatchCandidates(row, vs);
  const decision = decideAutoMatch({
    direction: row.direction,
    currency: row.currency,
    variableSymbol: row.variableSymbol,
    autoMatchBlockedReason,
    documents,
    expenses,
  });
  switch (decision._tag) {
    case "MatchDocument":
      return yield* tryAutoRecordTarget(
        row,
        { document: decision.target.id },
        "document",
        decision.target.id,
        decision.target.label,
      );
    case "MatchExpense":
      return yield* tryAutoRecordTarget(
        row,
        { expense: decision.target.id },
        "expense",
        decision.target.id,
        decision.target.label,
      );
    case "Review":
      yield* updateReviewReason(row, decision.reason);
      yield* emitUnmatchedAlert({
        workspaceId: row.workspaceId,
        bankAccountId: row.bankAccountId,
        movementId: row.id,
        inboundLogId: row.inboundLogId,
        reason: decision.reason,
        amount: BigDecimal.format(row.amount),
        currency: row.currency,
        variableSymbol: row.variableSymbol,
      });
      return "unmatched" as const;
  }
});

const persistOneParsedMovement = Effect.fn("persistOneParsedMovement")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
  parsed: ParsedBankMovement,
) {
  const decoded = decodeParsedMoney(parsed);
  if (decoded === null) return { status: "invalid" as const, id: null };
  const fingerprint = yield* computeMovementFingerprint({
    bankProvider: parsed.bankProvider,
    providerRef: parsed.providerRef,
    messageId: envelope.messageId,
    direction: parsed.direction,
    amount: BigDecimal.format(decoded.amount),
    currency: decoded.currency,
    bookedOn: decoded.bookedOn,
    variableSymbol: parsed.variableSymbol,
    counterpartyAccount: parsed.counterpartyAccount,
    balanceAfter: parsed.balanceAfter,
    blockIndex: parsed.blockIndex,
  });
  const repo = yield* BankMovementsRepo;
  const dup = yield* repo.findByFingerprint(feed.workspaceId, feed.bankAccountId, fingerprint);
  if (Option.isSome(dup)) return { status: "duplicate" as const, id: dup.value.id };
  const id = yield* newId(BankMovementIdSchema.make);
  const now = yield* nowIso;
  const inserted = yield* repo
    .insert({
      id,
      workspaceId: feed.workspaceId,
      revision: 1,
      bankAccountId: feed.bankAccountId,
      bankProvider: parsed.bankProvider,
      direction: parsed.direction,
      amount: decoded.amount,
      currency: decoded.currency,
      allocatedAmount: ZERO,
      ignoredAmount: ZERO,
      bookedOn: decoded.bookedOn,
      variableSymbol: parsed.variableSymbol,
      constantSymbol: parsed.constantSymbol,
      specificSymbol: parsed.specificSymbol,
      counterpartyAccount: parsed.counterpartyAccount,
      counterpartyName: parsed.counterpartyName,
      message: parsed.message,
      providerRef: parsed.providerRef,
      fingerprint,
      status: "unmatched",
      reviewReason: null,
      ignoreReason: null,
      inboundLogId: null,
      createdAt: now,
      updatedAt: now,
    })
    .pipe(
      Effect.map((row) => ({ kind: "inserted" as const, row })),
      Effect.catchTag("UniqueViolation", () => Effect.succeed({ kind: "duplicate" as const })),
    );
  if (inserted.kind === "duplicate") return { status: "duplicate" as const, id: null };
  const outcome = yield* autoMatchMovement(inserted.row, parsed.autoMatchBlockedReason);
  return { status: outcome, id: inserted.row.id };
});

const handleNonMovementOutcome = Effect.fn("handleNonMovementOutcome")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
  authDetail: string,
  parsed: Exclude<ReturnType<typeof parseBankEmail>, { readonly _tag: "ParsedMovements" }>,
) {
  if (parsed._tag === "ForwardingConfirmation") {
    const log = yield* writeInboundLog({
      workspaceId: feed.workspaceId,
      bankAccountId: feed.bankAccountId,
      envelope,
      outcome: "forwarding_confirmation",
      bankProvider: null,
      authPassed: true,
      authDetail,
      errorCode: null,
      preview: makePreview(envelope.textBody, envelope.htmlBody),
      forwardingConfirmation: parsed.confirmation,
      movementId: null,
    });
    yield* touchFeedOutcome(feed, envelope.receivedAt, "forwarding_confirmation");
    return {
      outcome: "forwarding_confirmation",
      movementIds: [],
      inboundLogId: log.id,
    } satisfies BankMailIngestResult;
  }
  if (parsed._tag === "IgnoredNonPayment") {
    const log = yield* writeInboundLog({
      workspaceId: feed.workspaceId,
      bankAccountId: feed.bankAccountId,
      envelope,
      outcome: "ignored_non_payment",
      bankProvider: parsed.bankProvider,
      authPassed: true,
      authDetail,
      errorCode: parsed.reason,
      preview: makePreview(envelope.textBody, envelope.htmlBody),
      forwardingConfirmation: null,
      movementId: null,
    });
    yield* touchFeedOutcome(feed, envelope.receivedAt, "ignored_non_payment");
    return {
      outcome: "ignored_non_payment",
      movementIds: [],
      inboundLogId: log.id,
    } satisfies BankMailIngestResult;
  }
  const log = yield* writeInboundLog({
    workspaceId: feed.workspaceId,
    bankAccountId: feed.bankAccountId,
    envelope,
    outcome: "unparseable",
    bankProvider: parsed.bankProvider,
    authPassed: true,
    authDetail,
    errorCode: parsed.errorCode,
    preview: makePreview(envelope.textBody, envelope.htmlBody),
    forwardingConfirmation: null,
    movementId: null,
  });
  yield* emitUnmatchedAlert({
    workspaceId: feed.workspaceId,
    bankAccountId: feed.bankAccountId,
    movementId: null,
    inboundLogId: log.id,
    reason: parsed.errorCode,
    amount: null,
    currency: null,
    variableSymbol: null,
  });
  yield* touchFeedOutcome(feed, envelope.receivedAt, "unparseable");
  return {
    outcome: "unparseable",
    movementIds: [],
    inboundLogId: log.id,
  } satisfies BankMailIngestResult;
});

export type IngestDeps =
  | CoreStore
  | IdGenerator
  | BankMovementsRepo
  | WorkspacesRepo
  | DocumentsRepo
  | ExpensesRepo
  | Alerts
  | BankMailTokens
  | PaymentsDeps;

const recordDisabledFeed = Effect.fn("recordDisabledFeed")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
) {
  const log = yield* writeInboundLog({
    workspaceId: feed.workspaceId,
    bankAccountId: feed.bankAccountId,
    envelope,
    outcome: "feed_disabled",
    bankProvider: null,
    authPassed: false,
    authDetail: "feed_disabled",
    errorCode: null,
    preview: null,
    forwardingConfirmation: null,
    movementId: null,
  });
  yield* touchFeedOutcome(feed, envelope.receivedAt, "feed_disabled");
  return {
    outcome: "feed_disabled",
    movementIds: [],
    inboundLogId: log.id,
  } satisfies BankMailIngestResult;
});

const recordAuthRejected = Effect.fn("recordAuthRejected")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
  authDetail: string,
) {
  const log = yield* writeInboundLog({
    workspaceId: feed.workspaceId,
    bankAccountId: feed.bankAccountId,
    envelope,
    outcome: "auth_rejected",
    bankProvider: null,
    authPassed: false,
    authDetail,
    errorCode: "auth_rejected",
    preview: makePreview(envelope.textBody, envelope.htmlBody),
    forwardingConfirmation: null,
    movementId: null,
  });
  yield* emitUnmatchedAlert({
    workspaceId: feed.workspaceId,
    bankAccountId: feed.bankAccountId,
    movementId: null,
    inboundLogId: log.id,
    reason: "auth_rejected",
    amount: null,
    currency: null,
    variableSymbol: null,
  });
  yield* touchFeedOutcome(feed, envelope.receivedAt, "auth_rejected");
  return {
    outcome: "auth_rejected",
    movementIds: [],
    inboundLogId: log.id,
  } satisfies BankMailIngestResult;
});

const persistParsedMovements = Effect.fn("persistParsedMovements")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
  movements: ReadonlyArray<ParsedBankMovement>,
) {
  const results = yield* Effect.forEach(
    movements,
    (m) => persistOneParsedMovement(feed, envelope, m),
    { concurrency: 1 },
  );
  const createdIds = EffectArray.flatMap(results, (r) =>
    (r.status === "matched" || r.status === "unmatched") && r.id !== null ? [r.id] : [],
  );
  const allDuplicate =
    createdIds.length === 0 && EffectArray.some(results, (r) => r.status === "duplicate");
  const hasUnmatched = EffectArray.some(results, (r) => r.status === "unmatched");
  let feedOutcome: BankMailInboundOutcome = "matched";
  if (allDuplicate) feedOutcome = "duplicate";
  else if (hasUnmatched) feedOutcome = "unmatched";
  yield* touchFeedOutcome(feed, envelope.receivedAt, feedOutcome);
  return {
    outcome: allDuplicate ? "duplicate" : "processed",
    movementIds: createdIds,
    inboundLogId: null,
  } satisfies BankMailIngestResult;
});

const ingestForFeed = Effect.fn("ingestForFeed")(function* (
  feed: BankMailFeedRow,
  envelope: BankMailWebhookEnvelope,
) {
  const workspaces = yield* WorkspacesRepo;
  const account = yield* workspaces
    .getBankAccount(feed.workspaceId, feed.bankAccountId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  if (!feed.enabled || account === null || account.archivedAt !== null) {
    return yield* recordDisabledFeed(feed, envelope);
  }
  const auth = evaluateInboundAuth({
    envelope,
    allowForwarded: feed.allowForwarded,
    allowedSenders: feed.allowedSenders,
  });
  if (!auth.passed) {
    return yield* recordAuthRejected(feed, envelope, auth.detail);
  }
  const parsed = parseBankEmail({
    messageId: envelope.messageId,
    fromAddress: envelope.fromAddress,
    subject: envelope.subject,
    date: envelope.date,
    textBody: envelope.textBody,
    htmlBody: envelope.htmlBody,
    accountHint: { iban: account.iban, currency: account.currency },
  });
  if (parsed._tag !== "ParsedMovements") {
    return yield* handleNonMovementOutcome(feed, envelope, auth.detail, parsed);
  }
  return yield* persistParsedMovements(feed, envelope, parsed.movements);
});

/** Internal ingestion entry point called by `/api/internal/bank-mail/ingest`. */
export const ingestEmail = Effect.fn("BankMovements.ingestEmail")(
  function* (envelope: BankMailWebhookEnvelope) {
    const tokens = yield* BankMailTokens;
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const tokenHash = yield* tokens.hash(envelope.token);
    return yield* store.transaction(
      Effect.gen(function* () {
        const foundFeed = yield* repo.findFeedByTokenHash(tokenHash);
        if (Option.isNone(foundFeed)) {
          return {
            outcome: "unknown_token",
            movementIds: [],
            inboundLogId: null,
          } satisfies BankMailIngestResult;
        }
        return yield* ingestForFeed(foundFeed.value, envelope);
      }),
    );
  },
  (_) => orUnavailable(_),
);
