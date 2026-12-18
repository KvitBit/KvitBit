/**
 * Pure matching, candidate ranking, duplicate-payment detection, and deduplication
 * fingerprinting for Bank Movements (ADR-0015 §4).
 */

import type {
  BankMovementCandidateView,
  BankMovementDirection,
  BankMovementReviewReason,
  CurrencyCode,
  DocumentId,
  DocumentKind,
  ExpenseId,
  IsoDate,
  PossibleDuplicatePaymentView,
} from "@kvitbit/domain/contract";
import { MoneyMath } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { sha256Hex } from "../../shared/hash";
import type { DocumentPayableCandidate } from "../documents/payments";
import type { ExpensePayableCandidate } from "../payments/ports";
import type { PaymentRecord } from "../payments/record";

const ZERO = BigDecimal.fromBigInt(0n);
const MS_PER_DAY = 86_400_000;
const POSSIBLE_DUPLICATE_WINDOW_DAYS = 2;

const NON_DIGITS_RE = /\D+/g;
const LEADING_ZEROS_RE = /^0+/;

/** Keeps digits only and strips leading zeros. Returns null when empty or all zeros. */
export const normalizeVs = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) return null;
  const digits = Fn.pipe(raw, Str.replace(NON_DIGITS_RE, ""), Str.replace(LEADING_ZEROS_RE, ""));
  return digits === "" ? null : digits;
};

const dayEpoch = (iso: IsoDate): number | null => {
  const parsed = DateTime.make(`${iso}T00:00:00Z`);
  return Option.isSome(parsed)
    ? Math.floor(DateTime.toEpochMillis(parsed.value) / MS_PER_DAY)
    : null;
};

/** True when `|a - b| <= POSSIBLE_DUPLICATE_WINDOW_DAYS` (calendar days). */
export const withinDuplicateWindow = (pair: {
  readonly a: IsoDate;
  readonly b: IsoDate;
}): boolean => {
  const da = dayEpoch(pair.a);
  const db = dayEpoch(pair.b);
  if (da === null || db === null) return false;
  return Math.abs(da - db) <= POSSIBLE_DUPLICATE_WINDOW_DAYS;
};

/** Finds an existing manual (`bankMovementId === null`) payment with exact amount within ±2 days. */
export const findPossibleDuplicatePayment = (input: {
  readonly livePayments: ReadonlyArray<PaymentRecord>;
  readonly movementAmount: BigDecimal.BigDecimal;
  readonly bookedOn: IsoDate;
}): PaymentRecord | null => {
  const normalizedAmt = BigDecimal.normalize(input.movementAmount);
  const hit = EffectArray.findFirst(
    input.livePayments,
    (p) =>
      p.bankMovementId === null &&
      p.removedAt === null &&
      p.amount.pipe(BigDecimal.normalize, BigDecimal.equals(normalizedAmt)) &&
      withinDuplicateWindow({ a: p.paidOn, b: input.bookedOn }),
  );
  return Option.getOrNull(hit);
};

export interface IncomingMatchCandidate {
  readonly kind: "document";
  readonly id: DocumentId;
  readonly documentKind: DocumentKind;
  readonly label: string | null;
  readonly counterpartyName: string | null;
  readonly variableSymbol: string | null;
  readonly currency: CurrencyCode;
  readonly total: BigDecimal.BigDecimal;
  /** Gross net of Credit Notes (`owedOf`), or zero for a Proforma settled via Final Invoice. */
  readonly owed: BigDecimal.BigDecimal;
  readonly paid: BigDecimal.BigDecimal;
  readonly dueOn: IsoDate | null;
  readonly payable: boolean;
}

export interface OutgoingMatchCandidate {
  readonly kind: "expense";
  readonly id: ExpenseId;
  readonly label: string | null;
  readonly counterpartyName: string | null;
  readonly variableSymbol: string | null;
  readonly supplierNumberVs: string | null;
  readonly currency: CurrencyCode | null;
  readonly total: BigDecimal.BigDecimal | null;
  readonly paid: BigDecimal.BigDecimal;
  readonly dueOn: IsoDate | null;
  readonly payable: boolean;
}

export const documentToMatchCandidate = (
  doc: DocumentPayableCandidate,
): IncomingMatchCandidate => ({
  kind: "document",
  id: doc.id,
  documentKind: doc.kind,
  label: doc.number,
  counterpartyName: doc.counterpartyName,
  variableSymbol: doc.variableSymbol,
  currency: doc.currency,
  total: doc.gross,
  owed: doc.owed,
  paid: doc.paid,
  dueOn: doc.dueOn,
  payable: doc.payable,
});

export const expenseToMatchCandidate = (exp: ExpensePayableCandidate): OutgoingMatchCandidate => ({
  kind: "expense",
  id: exp.id,
  label: exp.label,
  counterpartyName: exp.counterpartyName,
  variableSymbol: exp.variableSymbol,
  supplierNumberVs: exp.variableSymbol === null ? normalizeVs(exp.label) : null,
  currency: exp.currency,
  total: exp.total,
  paid: exp.paid,
  dueOn: exp.dueOn,
  payable: exp.payable,
});

export type AutoMatchDecision =
  | { readonly _tag: "MatchDocument"; readonly target: IncomingMatchCandidate }
  | { readonly _tag: "MatchExpense"; readonly target: OutgoingMatchCandidate }
  | { readonly _tag: "Review"; readonly reason: BankMovementReviewReason };

const resolveIncomingDecision = (
  vs: string,
  currency: CurrencyCode,
  docs: ReadonlyArray<IncomingMatchCandidate>,
): AutoMatchDecision => {
  const byVs = EffectArray.filter(docs, (d) => normalizeVs(d.variableSymbol) === vs);
  if (byVs.length === 0) return { _tag: "Review", reason: "unmatched" };
  const payable = EffectArray.filter(byVs, (d) => d.payable);
  if (payable.length === 0) return { _tag: "Review", reason: "target_not_payable" };
  const sameCurrency = EffectArray.filter(payable, (d) => d.currency === currency);
  if (sameCurrency.length === 0) return { _tag: "Review", reason: "currency_mismatch" };
  if (sameCurrency.length > 1) return { _tag: "Review", reason: "ambiguous_match" };
  const [winner] = sameCurrency;
  return winner === undefined
    ? { _tag: "Review", reason: "unmatched" }
    : { _tag: "MatchDocument", target: winner };
};

const resolveOutgoingDecision = (
  vs: string,
  currency: CurrencyCode,
  expenses: ReadonlyArray<OutgoingMatchCandidate>,
): AutoMatchDecision => {
  const exactVs = EffectArray.filter(expenses, (e) => normalizeVs(e.variableSymbol) === vs);
  const byVs =
    exactVs.length > 0 ? exactVs : EffectArray.filter(expenses, (e) => e.supplierNumberVs === vs);
  if (byVs.length === 0) return { _tag: "Review", reason: "unmatched" };
  const payable = EffectArray.filter(byVs, (e) => e.payable);
  if (payable.length === 0) return { _tag: "Review", reason: "target_not_payable" };
  const sameCurrency = EffectArray.filter(payable, (e) => e.currency === currency);
  if (sameCurrency.length === 0) return { _tag: "Review", reason: "currency_mismatch" };
  if (sameCurrency.length > 1) return { _tag: "Review", reason: "ambiguous_match" };
  const [winner] = sameCurrency;
  return winner === undefined
    ? { _tag: "Review", reason: "unmatched" }
    : { _tag: "MatchExpense", target: winner };
};

/** Evaluates auto-matching rules before the duplicate-payment guard. */
export const decideAutoMatch = (input: {
  readonly direction: BankMovementDirection;
  readonly currency: CurrencyCode;
  readonly variableSymbol: string | null;
  readonly autoMatchBlockedReason: "ambiguous_vs_in_description" | null;
  readonly documents: ReadonlyArray<IncomingMatchCandidate>;
  readonly expenses: ReadonlyArray<OutgoingMatchCandidate>;
}): AutoMatchDecision => {
  if (input.autoMatchBlockedReason !== null) {
    return { _tag: "Review", reason: input.autoMatchBlockedReason };
  }
  const vs = normalizeVs(input.variableSymbol);
  if (vs === null) return { _tag: "Review", reason: "unmatched" };
  return input.direction === "in"
    ? resolveIncomingDecision(vs, input.currency, input.documents)
    : resolveOutgoingDecision(vs, input.currency, input.expenses);
};

const clampOutstanding = (
  total: BigDecimal.BigDecimal,
  paid: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal => {
  const diff = total.pipe(BigDecimal.subtract(paid), BigDecimal.normalize);
  return BigDecimal.isPositive(diff) ? diff : ZERO;
};

type DocumentCandidateReason = Extract<
  BankMovementCandidateView,
  { readonly targetKind: "document" }
>["reason"];
type ExpenseCandidateReason = Extract<
  BankMovementCandidateView,
  { readonly targetKind: "expense" }
>["reason"];

const toDocCandidateView = (
  d: IncomingMatchCandidate,
  reason: DocumentCandidateReason,
): BankMovementCandidateView => ({
  targetKind: "document",
  targetId: d.id,
  label: d.label,
  documentKind: d.documentKind,
  counterpartyName: d.counterpartyName,
  variableSymbol: d.variableSymbol,
  total: MoneyMath.make(d.total, d.currency),
  outstanding: MoneyMath.make(clampOutstanding(d.owed, d.paid), d.currency),
  dueOn: d.dueOn,
  reason,
});

const toExpCandidateView = (
  e: OutgoingMatchCandidate,
  reason: ExpenseCandidateReason,
): BankMovementCandidateView | null => {
  if (e.currency === null || e.total === null) return null;
  return {
    targetKind: "expense",
    targetId: e.id,
    label: e.label,
    documentKind: null,
    counterpartyName: e.counterpartyName,
    variableSymbol: e.variableSymbol,
    total: MoneyMath.make(e.total, e.currency),
    outstanding: MoneyMath.make(clampOutstanding(e.total, e.paid), e.currency),
    dueOn: e.dueOn,
    reason,
  };
};

const docCandidateReason = (
  d: IncomingMatchCandidate,
  vs: string | null,
  rem: BigDecimal.BigDecimal,
  duplicateTargetId: string | null | undefined,
): DocumentCandidateReason | null => {
  if (duplicateTargetId === d.id) return "possible_duplicate_target";
  if (vs !== null && normalizeVs(d.variableSymbol) === vs) return "exact_vs";
  const outstanding = clampOutstanding(d.owed, d.paid);
  if (BigDecimal.isPositive(rem) && BigDecimal.equals(outstanding, rem)) return "amount_match";
  return null;
};

const expenseCandidateReason = (
  e: OutgoingMatchCandidate,
  vs: string | null,
  rem: BigDecimal.BigDecimal,
  duplicateTargetId: string | null | undefined,
): ExpenseCandidateReason | null => {
  if (duplicateTargetId === e.id) return "possible_duplicate_target";
  if (vs !== null && normalizeVs(e.variableSymbol) === vs) return "exact_vs";
  if (vs !== null && e.supplierNumberVs === vs) return "supplier_number";
  const outstanding = clampOutstanding(e.total ?? ZERO, e.paid);
  if (BigDecimal.isPositive(rem) && BigDecimal.equals(outstanding, rem)) return "amount_match";
  return null;
};

const buildDocCandidates = (
  docs: ReadonlyArray<IncomingMatchCandidate>,
  currency: CurrencyCode,
  vs: string | null,
  rem: BigDecimal.BigDecimal,
  excludeIds: ReadonlySet<string>,
  duplicateTargetId: string | null | undefined,
): ReadonlyArray<BankMovementCandidateView> =>
  EffectArray.take(
    EffectArray.flatMap(docs, (d) => {
      if (!d.payable || d.currency !== currency || excludeIds.has(d.id)) return [];
      const reason = docCandidateReason(d, vs, rem, duplicateTargetId);
      return reason === null ? [] : [toDocCandidateView(d, reason)];
    }),
    10,
  );

const buildExpenseCandidates = (
  expenses: ReadonlyArray<OutgoingMatchCandidate>,
  currency: CurrencyCode,
  vs: string | null,
  rem: BigDecimal.BigDecimal,
  excludeIds: ReadonlySet<string>,
  duplicateTargetId: string | null | undefined,
): ReadonlyArray<BankMovementCandidateView> =>
  EffectArray.take(
    EffectArray.flatMap(expenses, (e) => {
      if (!e.payable || e.currency !== currency || excludeIds.has(e.id)) return [];
      const reason = expenseCandidateReason(e, vs, rem, duplicateTargetId);
      const view = reason === null ? null : toExpCandidateView(e, reason);
      return view === null ? [] : [view];
    }),
    10,
  );

/** Builds ranked candidate targets for the movement detail screen. */
export const buildCandidates = (input: {
  readonly direction: BankMovementDirection;
  readonly currency: CurrencyCode;
  readonly remaining: BigDecimal.BigDecimal;
  readonly variableSymbol: string | null;
  readonly documents: ReadonlyArray<IncomingMatchCandidate>;
  readonly expenses: ReadonlyArray<OutgoingMatchCandidate>;
  readonly excludeIds: ReadonlySet<string>;
  readonly duplicateTargetId?: string | null;
}): ReadonlyArray<BankMovementCandidateView> => {
  const vs = normalizeVs(input.variableSymbol);
  const rem = BigDecimal.normalize(input.remaining);
  return input.direction === "in"
    ? buildDocCandidates(
        input.documents,
        input.currency,
        vs,
        rem,
        input.excludeIds,
        input.duplicateTargetId,
      )
    : buildExpenseCandidates(
        input.expenses,
        input.currency,
        vs,
        rem,
        input.excludeIds,
        input.duplicateTargetId,
      );
};

export const toPossibleDuplicateView = (input: {
  readonly payment: PaymentRecord;
  readonly targetLabel: string | null;
}): PossibleDuplicatePaymentView => {
  const base = {
    paymentId: input.payment.id,
    targetLabel: input.targetLabel,
    amount: MoneyMath.make(input.payment.amount, input.payment.currency),
    paidOn: input.payment.paidOn,
    method: input.payment.method,
  };
  if (input.payment.documentId !== null) {
    return {
      ...base,
      targetKind: "document",
      targetId: input.payment.documentId,
    };
  }
  return {
    ...base,
    targetKind: "expense",
    targetId: Option.getOrThrow(Option.fromNullOr(input.payment.expenseId)),
  };
};

/**
 * Computes the canonical deduplication fingerprint per ADR-0015 §4:
 * 1. Provider transaction ref (`provider:<bank>:<ref>`) when available,
 * 2. Signed `Message-ID` + `blockIndex` when available,
 * 3. Canonical movement tuple (`tuple:...`).
 */
export const computeMovementFingerprint = Effect.fn("computeMovementFingerprint")(
  (input: {
    readonly bankProvider: string;
    readonly providerRef: string | null;
    readonly messageId: string | null;
    readonly direction: BankMovementDirection;
    readonly amount: string;
    readonly currency: string;
    readonly bookedOn: string;
    readonly variableSymbol: string | null;
    readonly counterpartyAccount: string | null;
    readonly balanceAfter: string | null;
    readonly blockIndex: number;
  }) => {
    const ref = input.providerRef !== null ? Str.trim(input.providerRef) : "";
    if (ref !== "") {
      return sha256Hex(`provider:${input.bankProvider}:${ref}`);
    }
    const msg = input.messageId !== null ? Str.trim(input.messageId) : "";
    if (msg !== "") {
      return sha256Hex(`msg:${msg}:${input.blockIndex}`);
    }
    const tuple = EffectArray.join(
      [
        input.bankProvider,
        input.direction,
        input.amount,
        input.currency,
        input.bookedOn,
        input.variableSymbol ?? "",
        input.counterpartyAccount ?? "",
        input.balanceAfter ?? "",
        String(input.blockIndex),
      ],
      "|",
    );
    return sha256Hex(`tuple:${tuple}`);
  },
);
