import {
  type BankAccountId,
  type BankMovementAllocationInput,
  type BankMovementCandidateView,
  type BankMovementDirection,
  type BankMovementReviewReason,
  type BankMovementStatus,
  type BankMovementView,
  type CurrencyCode,
  DocumentId,
  type DocumentSummary,
  ExpenseId,
  type ExpenseSummary,
  type Money,
  MoneyMath,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { cleanFilters } from "@kvitbit/ui-port/api";
import { formatMoney } from "@kvitbit/ui-port/format";
import type { Locale } from "@kvitbit/ui-port/i18n";
import type { Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { BadgeTone } from "../../ui";
import { parseDecimalInput, parseDocumentSummary } from "../shared/document-codecs";
import { decodeExpenseSummary } from "../shared/expense-codecs";

export type BankMovementStatusFilter = "all" | BankMovementStatus;
export type BankMovementDirectionFilter = "all" | BankMovementDirection;

export interface BankMovementFilters {
  readonly status: BankMovementStatusFilter;
  readonly direction: BankMovementDirectionFilter;
  readonly bankAccountId: BankAccountId | null;
  readonly search: string;
}

export const MOVEMENT_STATUS_FILTERS: ReadonlyArray<BankMovementStatusFilter> = [
  "all",
  "unmatched",
  "partially_matched",
  "matched",
  "ignored",
];

export const MOVEMENT_DIRECTION_FILTERS: ReadonlyArray<BankMovementDirectionFilter> = [
  "all",
  "in",
  "out",
];

export const movementStatusTone = (status: BankMovementStatus): BadgeTone => {
  switch (status) {
    case "matched":
      return "success";
    case "partially_matched":
      return "info";
    case "unmatched":
      return "warning";
    case "ignored":
      return "neutral";
  }
};

export const reviewReasonTone = (reason: BankMovementReviewReason): BadgeTone =>
  reason === "possible_duplicate" ? "danger" : "warning";

export const signedMovementAmount = ({
  locale,
  direction,
  money,
}: {
  readonly locale: Locale;
  readonly direction: BankMovementDirection;
  readonly money: Money;
}): string => {
  const formatted = formatMoney(locale, money);
  return direction === "in" ? `+${formatted}` : `−${formatted}`;
};

export const isPositiveMoney = (money: Money): boolean =>
  BigDecimal.isGreaterThan(money.amount, BigDecimal.fromBigInt(0n));

export const formatDecimalForInput = (value: BigDecimal.BigDecimal): string =>
  value.pipe(BigDecimal.normalize, BigDecimal.format);

export interface AllocationProportions {
  readonly allocatedPct: number;
  readonly stagedPct: number;
  readonly ignoredPct: number;
  readonly remainingPct: number;
}

const toFloat = (value: BigDecimal.BigDecimal): number => {
  const num = Number(BigDecimal.format(value));
  return Number.isFinite(num) && num > 0 ? num : 0;
};

export const allocationProportions = ({
  movement,
  stagedAmount,
}: {
  readonly movement: Pick<
    BankMovementView,
    "amount" | "allocatedAmount" | "ignoredAmount" | "remainingAmount"
  >;
  readonly stagedAmount: BigDecimal.BigDecimal;
}): AllocationProportions => {
  const total = toFloat(movement.amount.amount);
  if (total <= 0) return { allocatedPct: 0, stagedPct: 0, ignoredPct: 0, remainingPct: 100 };
  const allocatedPct = Math.min(100, (toFloat(movement.allocatedAmount.amount) / total) * 100);
  const ignoredPct = Math.min(
    100 - allocatedPct,
    (toFloat(movement.ignoredAmount.amount) / total) * 100,
  );
  const maxStaged = Math.max(0, 100 - allocatedPct - ignoredPct);
  const stagedPct = Math.min(maxStaged, (toFloat(stagedAmount) / total) * 100);
  const remainingPct = Math.max(0, 100 - allocatedPct - ignoredPct - stagedPct);
  return { allocatedPct, stagedPct, ignoredPct, remainingPct };
};

export const targetRouteFor = ({
  ws,
  targetKind,
  targetId,
}: {
  readonly ws: WorkspaceSlug;
  readonly targetKind: "document" | "expense";
  readonly targetId: string;
}): Route | null => {
  if (targetKind === "document") {
    const id = Schema.decodeOption(DocumentId)(targetId);
    return Option.isSome(id) ? { _tag: "Document", ws, id: id.value, tab: "payments" } : null;
  }
  const id = Schema.decodeOption(ExpenseId)(targetId);
  return Option.isSome(id) ? { _tag: "Expense", ws, id: id.value, mode: "view" } : null;
};

export const bankMovementListQuery = ({
  filters,
  cursor,
}: {
  readonly filters: BankMovementFilters;
  readonly cursor: string | null;
}) => {
  const search = Str.trim(filters.search);
  const base = cleanFilters({
    status: filters.status === "all" ? undefined : filters.status,
    direction: filters.direction === "all" ? undefined : filters.direction,
    bankAccountId: filters.bankAccountId ?? undefined,
    search: search === "" ? undefined : search,
  });
  return cursor === null ? base : { ...base, cursor };
};

export const hasActiveFilters = (filters: BankMovementFilters): boolean =>
  filters.status !== "all" ||
  filters.direction !== "all" ||
  filters.bankAccountId !== null ||
  Str.trim(filters.search) !== "";

export interface AllocationTargetOption {
  readonly value: string;
  readonly label: string;
  readonly suggestedAmount: BigDecimal.BigDecimal | null;
}

export interface SplitDraftRow {
  readonly id: string;
  readonly targetId: string | null;
  readonly amount: string;
  readonly note: string;
}

export const defaultSplitAmount = ({
  candidateAmount,
  available,
}: {
  readonly candidateAmount: BigDecimal.BigDecimal | null;
  readonly available: BigDecimal.BigDecimal;
}): string => {
  const zero = BigDecimal.fromBigInt(0n);
  if (!BigDecimal.isGreaterThan(available, zero)) return "";
  if (candidateAmount === null || !BigDecimal.isGreaterThan(candidateAmount, zero)) {
    return formatDecimalForInput(available);
  }
  const chosen = BigDecimal.isLessThanOrEqualTo(candidateAmount, available)
    ? candidateAmount
    : available;
  return formatDecimalForInput(chosen);
};

export const buildAllocationOptions = ({
  direction,
  currency,
  candidates,
  documents,
  expenses,
  locale,
}: {
  readonly direction: BankMovementDirection;
  readonly currency: CurrencyCode;
  readonly candidates: ReadonlyArray<BankMovementCandidateView>;
  readonly documents: ReadonlyArray<DocumentSummary>;
  readonly expenses: ReadonlyArray<ExpenseSummary>;
  readonly locale: Locale;
}): ReadonlyArray<AllocationTargetOption> => {
  const seen = new Set<string>();
  const out: Array<AllocationTargetOption> = [];

  for (const candidate of candidates) {
    if (seen.has(candidate.targetId)) continue;
    seen.add(candidate.targetId);
    const label = Arr.join(
      Arr.filter(
        [
          candidate.label ?? candidate.targetId,
          candidate.counterpartyName,
          formatMoney(locale, candidate.outstanding),
        ],
        (part): part is string => part !== null && part !== "",
      ),
      " · ",
    );
    out.push({ value: candidate.targetId, label, suggestedAmount: candidate.outstanding.amount });
  }

  if (direction === "in") {
    appendDocumentOptions(out, seen, documents, currency, locale);
  } else {
    appendExpenseOptions(out, seen, expenses, currency, locale);
  }
  return out;
};

function appendDocumentOptions(
  out: Array<AllocationTargetOption>,
  seen: Set<string>,
  documents: ReadonlyArray<DocumentSummary>,
  currency: CurrencyCode,
  locale: Locale,
) {
  for (const raw of documents) {
    const doc = parseDocumentSummary(raw);
    if (seen.has(doc.id)) continue;
    if (doc.status !== "issued") continue;
    if (doc.kind !== "invoice" && doc.kind !== "proforma") continue;
    if (doc.total.currency !== currency) continue;
    seen.add(doc.id);
    const label = Arr.join(
      Arr.filter(
        [doc.number ?? doc.id, doc.contact.name, formatMoney(locale, doc.total)],
        (part): part is string => part !== "",
      ),
      " · ",
    );
    out.push({ value: doc.id, label, suggestedAmount: doc.total.amount });
  }
}

function appendExpenseOptions(
  out: Array<AllocationTargetOption>,
  seen: Set<string>,
  expenses: ReadonlyArray<ExpenseSummary>,
  currency: CurrencyCode,
  locale: Locale,
) {
  for (const raw of expenses) {
    const exp = decodeExpenseSummary(raw);
    if (exp === null || seen.has(exp.id)) continue;
    if (exp.currency !== null && exp.currency !== currency) continue;
    seen.add(exp.id);
    const parsedTotal = exp.total === null ? null : parseDecimalInput(exp.total);
    const moneyText =
      exp.total !== null && exp.currency !== null
        ? formatMoney(locale, { amount: exp.total, currency: exp.currency })
        : null;
    const label = Arr.join(
      Arr.filter(
        [exp.supplierDocumentNumber ?? exp.supplierName ?? exp.id, exp.supplierName, moneyText],
        (part): part is string => part !== null && part !== "",
      ),
      " · ",
    );
    out.push({ value: exp.id, label, suggestedAmount: parsedTotal });
  }
}

export type SplitValidationResult =
  | {
      readonly _tag: "Valid";
      readonly allocations: readonly [
        BankMovementAllocationInput,
        ...Array<BankMovementAllocationInput>,
      ];
      readonly totalStaged: BigDecimal.BigDecimal;
    }
  | {
      readonly _tag: "Invalid";
      readonly totalStaged: BigDecimal.BigDecimal;
      readonly overRemaining: boolean;
      readonly reason: "empty" | "missing_target" | "invalid_amount" | "exceeds_remaining";
    };

export const sumStagedAmounts = (rows: ReadonlyArray<SplitDraftRow>): BigDecimal.BigDecimal => {
  let sum = BigDecimal.fromBigInt(0n);
  for (const row of rows) {
    const parsed = parseDecimalInput(row.amount);
    if (parsed !== null && BigDecimal.isGreaterThan(parsed, BigDecimal.fromBigInt(0n))) {
      sum = BigDecimal.sum(sum, parsed);
    }
  }
  return sum;
};

export const updateSplitRows = ({
  rows,
  id,
  patch,
  options,
  remaining,
}: {
  readonly rows: ReadonlyArray<SplitDraftRow>;
  readonly id: string;
  readonly patch: Partial<SplitDraftRow>;
  readonly options: ReadonlyArray<AllocationTargetOption>;
  readonly remaining: BigDecimal.BigDecimal;
}): ReadonlyArray<SplitDraftRow> =>
  Arr.map(rows, (row) => {
    if (row.id !== id) return row;
    const next = { ...row, ...patch };
    if (patch.targetId === undefined || Str.trim(row.amount) !== "") return next;
    const match = Option.getOrUndefined(
      Arr.findFirst(options, (opt) => opt.value === patch.targetId),
    );
    const others = Arr.filter(rows, (other) => other.id !== id);
    const available = BigDecimal.subtract(remaining, sumStagedAmounts(others));
    return {
      ...next,
      amount: defaultSplitAmount({ candidateAmount: match?.suggestedAmount ?? null, available }),
    };
  });

const decodeTarget = (
  direction: BankMovementDirection,
  targetId: string,
): BankMovementAllocationInput["target"] | null => {
  if (direction === "in") {
    const doc = Schema.decodeOption(DocumentId)(targetId);
    return Option.isSome(doc) ? { document: doc.value } : null;
  }
  const exp = Schema.decodeOption(ExpenseId)(targetId);
  return Option.isSome(exp) ? { expense: exp.value } : null;
};

export const validateSplitDrafts = ({
  rows,
  direction,
  remaining,
}: {
  readonly rows: ReadonlyArray<SplitDraftRow>;
  readonly direction: BankMovementDirection;
  readonly remaining: Money;
}): SplitValidationResult => {
  const zero = BigDecimal.fromBigInt(0n);
  const totalStaged = sumStagedAmounts(rows);
  if (rows.length === 0) {
    return { _tag: "Invalid", totalStaged, overRemaining: false, reason: "empty" };
  }
  const built: Array<BankMovementAllocationInput> = [];
  for (const row of rows) {
    if (row.targetId === null || Str.trim(row.targetId) === "") {
      return { _tag: "Invalid", totalStaged, overRemaining: false, reason: "missing_target" };
    }
    const target = decodeTarget(direction, row.targetId);
    if (target === null) {
      return { _tag: "Invalid", totalStaged, overRemaining: false, reason: "missing_target" };
    }
    const parsed = parseDecimalInput(row.amount);
    if (parsed === null || !BigDecimal.isGreaterThan(parsed, zero)) {
      return { _tag: "Invalid", totalStaged, overRemaining: false, reason: "invalid_amount" };
    }
    const note = Str.trim(row.note);
    const amount = MoneyMath.make(parsed, remaining.currency);
    built.push(note === "" ? { target, amount } : { target, amount, note });
  }
  if (BigDecimal.isGreaterThan(totalStaged, remaining.amount)) {
    return { _tag: "Invalid", totalStaged, overRemaining: true, reason: "exceeds_remaining" };
  }
  const [first, ...rest] = built;
  if (first === undefined) {
    return { _tag: "Invalid", totalStaged, overRemaining: false, reason: "empty" };
  }
  return { _tag: "Valid", allocations: [first, ...rest], totalStaged };
};
