/**
 * View builders and hydration helpers for Bank Movements (`BankMovementSummary`, `BankMovementView`).
 */

import type {
  BankMovementAllocationView,
  BankMovementSummary,
  BankMovementView,
  DocumentId,
  ExpenseId,
  PossibleDuplicatePaymentView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  BankMovementId as BankMovementIdSchema,
  IsoDate as IsoDateSchema,
  MoneyMath,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DocumentPayments } from "../documents/payments";
import { DocumentsRepo } from "../documents/repo";
import { ExpensesRepo } from "../expenses/repo";
import { ExpensePayables } from "../payments/ports";
import type { PaymentRecord } from "../payments/record";
import { PaymentsRepo } from "../payments/repo";
import {
  buildCandidates,
  documentToMatchCandidate,
  expenseToMatchCandidate,
  findPossibleDuplicatePayment,
  normalizeVs,
  toPossibleDuplicateView,
} from "./matching";
import type { BankMovementRow } from "./record";

const ZERO = BigDecimal.fromBigInt(0n);

export const MovementCursor = Schema.StringFromBase64.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(Schema.Tuple([Schema.String, IsoDateSchema, BankMovementIdSchema])),
  ),
);
export const encodeMovementCursor = (
  cursor: readonly [string, IsoDateSchema, BankMovementIdSchema],
) => Schema.encodeEffect(MovementCursor)(cursor);
export const decodeMovementCursor = (cursor: string) =>
  Option.getOrNull(Schema.decodeOption(MovementCursor)(cursor));

export const remainingOf = (row: BankMovementRow): BigDecimal.BigDecimal => {
  const spent = BigDecimal.sum(row.allocatedAmount, row.ignoredAmount);
  const diff = row.amount.pipe(BigDecimal.subtract(spent), BigDecimal.normalize);
  return BigDecimal.isPositive(diff) ? diff : ZERO;
};

export const movementToSummary = (input: {
  readonly row: BankMovementRow;
  readonly linked: { readonly count: number; readonly primaryTargetLabel: string | null };
}): BankMovementSummary => {
  const { row, linked } = input;
  return {
    id: row.id,
    bankAccountId: row.bankAccountId,
    bankProvider: row.bankProvider,
    direction: row.direction,
    amount: row.amount.pipe(BigDecimal.normalize, MoneyMath.make(row.currency)),
    allocatedAmount: row.allocatedAmount.pipe(BigDecimal.normalize, MoneyMath.make(row.currency)),
    ignoredAmount: row.ignoredAmount.pipe(BigDecimal.normalize, MoneyMath.make(row.currency)),
    remainingAmount: MoneyMath.make(remainingOf(row), row.currency),
    bookedOn: row.bookedOn,
    variableSymbol: row.variableSymbol,
    counterpartyAccount: row.counterpartyAccount,
    counterpartyName: row.counterpartyName,
    message: row.message,
    status: row.status,
    reviewReason: row.reviewReason,
    linkedCount: linked.count,
    primaryTargetLabel: linked.primaryTargetLabel,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const hydrateDocumentAllocation = Effect.fn("hydrateDocumentAllocation")(function* (
  workspaceId: WorkspaceId,
  payment: PaymentRecord,
  documentId: DocumentId,
) {
  const docsRepo = yield* DocumentsRepo;
  const doc = yield* docsRepo
    .get(workspaceId, documentId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  return {
    paymentId: payment.id,
    targetKind: "document",
    targetId: documentId,
    targetLabel: doc?.number ?? null,
    documentKind: doc?.kind ?? null,
    counterpartyName: doc?.contact.name ?? null,
    amount: payment.amount.pipe(BigDecimal.normalize, MoneyMath.make(payment.currency)),
    paidOn: payment.paidOn,
    taxDocumentId: payment.taxDocumentId,
  } satisfies BankMovementAllocationView;
});

const hydrateExpenseAllocation = Effect.fn("hydrateExpenseAllocation")(function* (
  workspaceId: WorkspaceId,
  payment: PaymentRecord,
  expenseId: ExpenseId,
) {
  const expensesRepo = yield* ExpensesRepo;
  const exp = yield* expensesRepo
    .get(workspaceId, expenseId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  return {
    paymentId: payment.id,
    targetKind: "expense",
    targetId: expenseId,
    targetLabel: exp?.supplierDocumentNumber ?? null,
    documentKind: null,
    counterpartyName: exp?.supplier?.name ?? null,
    amount: payment.amount.pipe(BigDecimal.normalize, MoneyMath.make(payment.currency)),
    paidOn: payment.paidOn,
    taxDocumentId: null,
  } satisfies BankMovementAllocationView;
});

export const hydrateAllocations = Effect.fn("hydrateAllocations")(function* (
  workspaceId: WorkspaceId,
  payments: ReadonlyArray<PaymentRecord>,
) {
  const out: Array<BankMovementAllocationView> = [];
  for (const p of payments) {
    const view =
      p.documentId !== null
        ? yield* hydrateDocumentAllocation(workspaceId, p, p.documentId)
        : yield* hydrateExpenseAllocation(
            workspaceId,
            p,
            Option.getOrThrow(Option.fromNullOr(p.expenseId)),
          );
    out.push(view);
  }
  return out;
});

const loadIncomingCandidates = Effect.fn("loadIncomingCandidates")(function* (
  workspaceId: WorkspaceId,
  normalizedVs: string | null,
) {
  const docsRepo = yield* DocumentsRepo;
  const byVs =
    normalizedVs === null ? [] : yield* docsRepo.findByVariableSymbol(workspaceId, normalizedVs);
  const recent = (yield* docsRepo.search(workspaceId, { status: "issued" }, { limit: 200 })).rows;
  const seen = new Set<string>();
  const ids = EffectArray.flatMap([...byVs, ...recent], (d) => {
    if (seen.has(d.id)) return [];
    seen.add(d.id);
    return [d.id];
  });
  const candidates = yield* (yield* DocumentPayments).matchCandidates(workspaceId, ids);
  return EffectArray.map(candidates, documentToMatchCandidate);
});

const loadOutgoingCandidates = Effect.fn("loadOutgoingCandidates")(function* (
  workspaceId: WorkspaceId,
  normalizedVs: string | null,
) {
  const expensesRepo = yield* ExpensesRepo;
  const byVs =
    normalizedVs === null
      ? []
      : yield* expensesRepo.findByVariableSymbol(workspaceId, normalizedVs);
  const page = yield* expensesRepo.page(workspaceId, { status: "complete", limit: 200 });
  const recent = EffectArray.map(page, (item) => item.row);
  const seen = new Set<string>();
  const ids = EffectArray.flatMap([...byVs, ...recent], (e) => {
    if (seen.has(e.id)) return [];
    seen.add(e.id);
    return [e.id];
  });
  const candidates = yield* (yield* ExpensePayables).matchCandidates(workspaceId, ids);
  return EffectArray.map(candidates, expenseToMatchCandidate);
});

const detectPossibleDuplicateForView = Effect.fn("detectPossibleDuplicateForView")(function* (
  row: BankMovementRow,
  docs: ReadonlyArray<ReturnType<typeof documentToMatchCandidate>>,
  exps: ReadonlyArray<ReturnType<typeof expenseToMatchCandidate>>,
): Effect.fn.Return<PossibleDuplicatePaymentView | null, never, PaymentsRepo> {
  if (row.reviewReason !== "possible_duplicate") return null;
  const vs = normalizeVs(row.variableSymbol);
  if (vs === null) return null;
  const paymentsRepo = yield* PaymentsRepo;
  if (row.direction === "in") {
    const hit = EffectArray.findFirst(
      docs,
      (d) => d.payable && d.currency === row.currency && normalizeVs(d.variableSymbol) === vs,
    );
    if (Option.isNone(hit)) return null;
    const live = yield* paymentsRepo
      .liveFor(row.workspaceId, { document: hit.value.id })
      .pipe(Effect.orElseSucceed(() => []));
    const dup = findPossibleDuplicatePayment({
      livePayments: live,
      movementAmount: row.amount,
      bookedOn: row.bookedOn,
    });
    return dup === null
      ? null
      : toPossibleDuplicateView({ payment: dup, targetLabel: hit.value.label });
  }
  const hit = EffectArray.findFirst(
    exps,
    (e) =>
      e.payable &&
      e.currency === row.currency &&
      (normalizeVs(e.variableSymbol) === vs || e.supplierNumberVs === vs),
  );
  if (Option.isNone(hit)) return null;
  const live = yield* paymentsRepo
    .liveFor(row.workspaceId, { expense: hit.value.id })
    .pipe(Effect.orElseSucceed(() => []));
  const dup = findPossibleDuplicatePayment({
    livePayments: live,
    movementAmount: row.amount,
    bookedOn: row.bookedOn,
  });
  return dup === null
    ? null
    : toPossibleDuplicateView({ payment: dup, targetLabel: hit.value.label });
});

export const hydrateMovementSummary = Effect.fn("hydrateMovementSummary")(function* (
  row: BankMovementRow,
) {
  const paymentsRepo = yield* PaymentsRepo;
  const live = yield* paymentsRepo.liveForMovement(row.workspaceId, row.id);
  const first = EffectArray.head(live);
  if (Option.isNone(first)) {
    return movementToSummary({ row, linked: { count: 0, primaryTargetLabel: null } });
  }
  const hydrated =
    first.value.documentId !== null
      ? yield* hydrateDocumentAllocation(row.workspaceId, first.value, first.value.documentId)
      : yield* hydrateExpenseAllocation(
          row.workspaceId,
          first.value,
          Option.getOrThrow(Option.fromNullOr(first.value.expenseId)),
        );
  return movementToSummary({
    row,
    linked: {
      count: live.length,
      primaryTargetLabel: hydrated.targetLabel,
    },
  });
});

export const hydrateMovementView = Effect.fn("hydrateMovementView")(function* (
  row: BankMovementRow,
) {
  const paymentsRepo = yield* PaymentsRepo;
  const live = yield* paymentsRepo.liveForMovement(row.workspaceId, row.id);
  const allocations = yield* hydrateAllocations(row.workspaceId, live);
  const summary = movementToSummary({
    row,
    linked: {
      count: allocations.length,
      primaryTargetLabel: allocations[0]?.targetLabel ?? null,
    },
  });
  const remaining = remainingOf(row);
  const needsCandidates = row.status === "unmatched" || row.status === "partially_matched";
  const vs = normalizeVs(row.variableSymbol);
  const docs =
    needsCandidates && row.direction === "in"
      ? yield* loadIncomingCandidates(row.workspaceId, vs)
      : [];
  const exps =
    needsCandidates && row.direction === "out"
      ? yield* loadOutgoingCandidates(row.workspaceId, vs)
      : [];
  const possibleDuplicate = needsCandidates
    ? yield* detectPossibleDuplicateForView(row, docs, exps)
    : null;
  const excludeIds = new Set(EffectArray.map(allocations, (a) => a.targetId));
  const candidates = needsCandidates
    ? buildCandidates({
        direction: row.direction,
        currency: row.currency,
        remaining,
        variableSymbol: row.variableSymbol,
        documents: docs,
        expenses: exps,
        excludeIds,
        duplicateTargetId: possibleDuplicate?.targetId ?? null,
      })
    : [];
  return {
    ...summary,
    constantSymbol: row.constantSymbol,
    specificSymbol: row.specificSymbol,
    providerRef: row.providerRef,
    ignoreReason: row.ignoreReason,
    allocations,
    candidates,
    possibleDuplicate,
  } satisfies BankMovementView;
});
