/**
 * Pure matching rules for import sessions (ADR 0019, rules I2 and I4). Similarity only decides
 * whether a person is asked; nothing here merges or changes a record.
 */
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import type { IsoDate, Money } from "../vocabulary";
import { toEpochDay } from "./calendar";

export interface PaymentFacts {
  readonly amount: Money;
  readonly paidOn: IsoDate;
}

type PaymentEffect = "add" | "already_recorded" | "review";

export interface PaymentMatch<Id> {
  readonly key: string;
  readonly effect: PaymentEffect;
  /** The existing payment this one equals or resembles; null when it is only about the amount. */
  readonly existing: Id | null;
}

const subtract = (from: BigDecimal.BigDecimal, amount: BigDecimal.BigDecimal) =>
  from.pipe(BigDecimal.subtract(amount), BigDecimal.normalize);

const sameMoney = (left: Money, right: Money): boolean =>
  left.currency === right.currency && BigDecimal.equals(left.amount, right.amount);

/** What `amount` exceeds `outstanding` by, or null. Amounts in another currency never overpay. */
export const overpayment = ({
  amount,
  outstanding,
}: {
  readonly amount: Money;
  readonly outstanding: Money;
}): Money | null =>
  amount.currency === outstanding.currency &&
  BigDecimal.isGreaterThan(amount.amount, outstanding.amount)
    ? {
        amount: subtract(amount.amount, outstanding.amount),
        currency: amount.currency,
      }
    : null;

const daysApart = (left: IsoDate, right: IsoDate): number =>
  Math.abs(toEpochDay(left) - toEpochDay(right));

/**
 * Splits imported payments against the ones a document already has. Each existing payment
 * accounts for at most one imported payment: exact matches first, then the closest date with the
 * same amount. What is left is new unless it exceeds the amount still outstanding.
 */
export const splitPayments = <Id>({
  imported,
  existing,
  outstanding,
}: {
  readonly imported: ReadonlyArray<PaymentFacts & { readonly key: string }>;
  readonly existing: ReadonlyArray<PaymentFacts & { readonly id: Id }>;
  readonly outstanding: Money;
}): { readonly matches: ReadonlyArray<PaymentMatch<Id>>; readonly outstandingAfter: Money } => {
  const unused = new Set(existing);
  const taken = new Map<string, PaymentMatch<Id>>();
  for (const payment of imported) {
    const exact = EffectArray.findFirst(
      EffectArray.fromIterable(unused),
      (row) => sameMoney(row.amount, payment.amount) && row.paidOn === payment.paidOn,
    );
    if (Option.isNone(exact)) continue;
    unused.delete(exact.value);
    taken.set(payment.key, {
      key: payment.key,
      effect: "already_recorded",
      existing: exact.value.id,
    });
  }
  for (const payment of imported) {
    if (taken.has(payment.key)) continue;
    const [closest] = EffectArray.sort(
      EffectArray.filter(EffectArray.fromIterable(unused), (row) =>
        sameMoney(row.amount, payment.amount),
      ),
      Order.mapInput(Order.Number, (row: PaymentFacts) => daysApart(row.paidOn, payment.paidOn)),
    );
    if (closest === undefined) continue;
    unused.delete(closest);
    taken.set(payment.key, { key: payment.key, effect: "review", existing: closest.id });
  }
  let left = outstanding;
  const matches = EffectArray.map(imported, (payment): PaymentMatch<Id> => {
    const match = taken.get(payment.key);
    if (match !== undefined) return match;
    if (overpayment({ amount: payment.amount, outstanding: left }) !== null)
      return { key: payment.key, effect: "review", existing: null };
    if (payment.amount.currency === left.currency)
      left = {
        amount: subtract(left.amount, payment.amount.amount),
        currency: left.currency,
      };
    return { key: payment.key, effect: "add", existing: null };
  });
  return { matches, outstandingAfter: left };
};

/** The document facts the similarity rule and the comparison read. */
export interface DocumentFacts {
  readonly number: string;
  readonly customer: string;
  readonly issuedOn: IsoDate;
  readonly dueOn: IsoDate;
  readonly total: Money;
}

export type DocumentDifference =
  | "number"
  | "customer"
  | "currency"
  | "issuedOn"
  | "dueOn"
  | "total";

/** The fields a person should look at, in the order the comparison shows them. */
export const documentDifferences = ({
  imported,
  existing,
}: {
  readonly imported: DocumentFacts;
  readonly existing: DocumentFacts;
}): ReadonlyArray<DocumentDifference> => {
  const differs: ReadonlyArray<readonly [DocumentDifference, boolean]> = [
    ["number", imported.number !== existing.number],
    ["customer", imported.customer !== existing.customer],
    ["currency", imported.total.currency !== existing.total.currency],
    ["issuedOn", imported.issuedOn !== existing.issuedOn],
    ["dueOn", imported.dueOn !== existing.dueOn],
    ["total", !BigDecimal.equals(imported.total.amount, existing.total.amount)],
  ];
  return EffectArray.flatMap(differs, ([field, changed]) => (changed ? [field] : []));
};

/** Same customer, currency, total and issue date (rule I2). `customer` compares contact ids. */
export const isSimilarDocument = ({
  imported,
  existing,
}: {
  readonly imported: Pick<DocumentFacts, "customer" | "issuedOn" | "total">;
  readonly existing: Pick<DocumentFacts, "customer" | "issuedOn" | "total">;
}): boolean =>
  imported.customer === existing.customer &&
  imported.issuedOn === existing.issuedOn &&
  sameMoney(imported.total, existing.total);
