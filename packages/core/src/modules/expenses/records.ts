/**
 * `ExpenseRecords`: the read seam Reports uses (board #397/#401/#404, agreement=current).
 * Read-only, no authorize or audit, called inside the caller's transaction. Removed Expenses
 * and other Workspaces' rows are never returned; incomplete Expenses are left out and counted.
 */

import type {
  CurrencyCode,
  ExpenseId,
  IsoDate,
  VatBreakdown,
  VatBucket,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { FxRate } from "../../engines/fx";
import type { StoreUnavailable } from "../../store/CoreStore";
import type { ExpenseRow, SupplierRecord } from "./model";
import { ExpensesRepo } from "./repo";

export interface ExpenseRecord {
  readonly id: ExpenseId;
  readonly supplierDocumentNumber: string | null;
  readonly variableSymbol: string | null;
  readonly supplier: SupplierRecord | null;
  readonly category: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly issuedOn: IsoDate;
  /** taxableSupplyOn ?? issuedOn. */
  readonly taxPoint: IsoDate;
  readonly currency: CurrencyCode;
  /** Supplier figures; reverse_charge buckets at vat 0; a receipt with no VAT lines is one outside_scope bucket. */
  readonly totals: VatBreakdown;
  /** reverse_charge and exempt_intra_eu_goods buckets as the recipient self-assesses them. */
  readonly selfAssessed: ReadonlyArray<VatBucket>;
  readonly fx: FxRate | null;
  /** 0..100 share of input VAT the Workspace may claim. */
  readonly deductiblePercent: number;
  readonly deductibleVat: BigDecimal.BigDecimal;
  readonly deductibleVatCzk: BigDecimal.BigDecimal;
  readonly paid: BigDecimal.BigDecimal;
  readonly payments: number;
}

export interface ExpenseRange {
  readonly field: "issuedOn" | "taxPoint";
  /** Inclusive when supplied. */
  readonly from?: IsoDate | undefined;
  /** Inclusive when supplied. */
  readonly to?: IsoDate | undefined;
  readonly ids?: ReadonlyArray<string> | undefined;
}

export class ExpenseRecords extends Context.Service<
  ExpenseRecords,
  {
    readonly complete: (
      workspaceId: WorkspaceId,
      range: ExpenseRange,
    ) => Effect.Effect<ReadonlyArray<ExpenseRecord>, StoreUnavailable>;
    readonly incompleteCount: (workspaceId: WorkspaceId) => Effect.Effect<number, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/expenses/records/ExpenseRecords") {}

/** A complete row's record; null for a row without figures (incomplete). */
const toRecord = (row: ExpenseRow): ExpenseRecord | null => {
  const f = row.figures;
  if (f === null || row.issuedOn === null || row.currency === null) return null;
  return {
    id: row.id,
    supplierDocumentNumber: row.supplierDocumentNumber,
    variableSymbol: row.variableSymbol,
    supplier:
      row.supplier === null ? null : { ...row.supplier, country: row.supplier.country ?? null },
    category: row.category,
    tags: row.tags,
    issuedOn: row.issuedOn,
    taxPoint: f.taxPoint,
    currency: row.currency,
    totals: f.totals,
    selfAssessed: f.selfAssessed,
    fx: f.fx,
    deductiblePercent: row.deductiblePercent,
    deductibleVat: f.deductibleVat,
    deductibleVatCzk: f.deductibleVatCzk,
    paid: row.paid,
    payments: row.payments,
  };
};

export const ExpenseRecordsLive: Layer.Layer<ExpenseRecords, never, ExpensesRepo> =
  ExpensesRepo.pipe(
    Effect.map((repo): typeof ExpenseRecords.Service => ({
      complete: (workspaceId, range) =>
        Effect.map(repo.completeIn(workspaceId, range), (rows) =>
          EffectArray.flatMap(rows, (row) => {
            const record = toRecord(row);
            return record === null ? [] : [record];
          }),
        ),
      incompleteCount: (workspaceId) => repo.countIncomplete(workspaceId),
    })),
    Layer.effect(ExpenseRecords),
  );
