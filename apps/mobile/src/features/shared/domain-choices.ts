/** Shared domain option lists derived from `@kvitbit/domain/contract`. */
import { PaymentMethod, type VatTreatment } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";

/** Canonical domain payment method order (`bank_transfer`, `cash`, `card`, `other`). */
export const PAYMENT_METHODS: ReadonlyArray<PaymentMethod> = PaymentMethod.literals;

/** Expense & template display order puts card before cash while staying derived from `PaymentMethod.literals`. */
export const EXPENSE_PAYMENT_METHODS: ReadonlyArray<PaymentMethod> = [
  "bank_transfer",
  "card",
  "cash",
  ...Arr.filter(
    PaymentMethod.literals,
    (method) => method !== "bank_transfer" && method !== "card" && method !== "cash",
  ),
];

export const EXPENSE_VAT_TREATMENTS: ReadonlyArray<VatTreatment> = [
  "standard",
  "reduced",
  "reverse_charge",
  "exempt_intra_eu_goods",
  "outside_scope",
];
