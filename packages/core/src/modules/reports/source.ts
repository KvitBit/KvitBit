/**
 * `ReportsSource`: the read seam Reports runs on (board #397 documents/payments, #400/#401
 * expenses). Integration provides it from the documents, payments and expenses repositories.
 * Every operation is read-only, Workspace-scoped (another Workspace's rows are never returned),
 * runs inside the caller's `CoreStore.transaction`, and fails only with `StoreUnavailable`.
 */

import type {
  ContactId,
  CurrencyCode,
  DashboardActivity,
  DocumentId,
  DocumentKind,
  DocumentSettlement,
  ExpenseId,
  IsoDate,
  Money,
  PaymentId,
  TaxProfile,
  TaxRegime,
  VatBreakdown,
  VatBucket,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { StoreUnavailable } from "../../store/CoreStore";

/** A stored CNB (or manual) fixing: `amount × rate / quantity` is CZK. */
export interface StoredFx {
  readonly rate: BigDecimal.BigDecimal;
  readonly quantity: number;
}

/** An issued or cancelled document (never a draft) as Reports needs it. */
export interface ReportDocument {
  readonly id: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly kind: DocumentKind;
  /** An Invoice that settles a Proforma (rule D8). */
  readonly finalInvoice: boolean;
  /** Credit Notes: the kind of the corrected document; null otherwise. */
  readonly correctsKind: DocumentKind | null;
  readonly status: "issued" | "cancelled";
  readonly number: string | null;
  readonly contact: { readonly id: ContactId | null; readonly name: string };
  /** The buyer's tax identity as printed on the document (KH, SH). */
  readonly counterparty: ReportCounterparty;
  /** Credit Notes: the corrected document; null otherwise. */
  readonly corrects: { readonly id: DocumentId; readonly number: string | null } | null;
  readonly currency: CurrencyCode;
  readonly issuedOn: IsoDate;
  /** DUZP; null for a Proforma (not a tax document). */
  readonly taxPoint: IsoDate | null;
  readonly dueOn: IsoDate | null;
  /**
   * Signed as stored: Credit Notes are negative (`VatMath.negate` convention). A Final Invoice
   * (and a Credit Note correcting one) carries the FULL supply, before advance deductions.
   */
  readonly totals: VatBreakdown;
  /** The fixing stored on the document; null for CZK. */
  readonly fx: StoredFx | null;
  /**
   * Advance (Payment Tax Document) buckets the document deducts, in its own currency: positive
   * on a Final Invoice, negative on a Credit Note reversing one; empty otherwise (#397, #477).
   * A deduction of Proforma cash no PTD covers is not one (it was never taxed as an advance).
   * Bucket `vatCzk` is at this document's own fixing (not the PTD's), so `totals` minus these
   * gives back the document's stored net CZK VAT exactly (D8).
   */
  readonly advanceDeductions: ReadonlyArray<VatBucket>;
  readonly settlement: DocumentSettlement;
  /** What the buyer still owes, in the document currency, >= 0. */
  readonly outstanding: BigDecimal.BigDecimal;
}

/** A counterparty's tax identity: DIČ or EU VAT ID as entered, IČO, ISO 3166-1 alpha-2 country. */
export interface ReportCounterparty {
  readonly dic: string | null;
  readonly ico: string | null;
  readonly country: string;
}

/** The Issuing Entity as tax forms identify the taxpayer (EPO `VetaP`). */
export interface ReportTaxpayer {
  readonly name: string;
  readonly legalForm: string | null;
  readonly ico: string | null;
  readonly dic: string | null;
  readonly street: string | null;
  readonly city: string | null;
  readonly postalCode: string | null;
  readonly country: string;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface ReportPayment {
  readonly id: PaymentId;
  readonly workspaceId: WorkspaceId;
  /** `in`: a payment of a document; `out`: a payment of an Expense. */
  readonly direction: "in" | "out";
  readonly target: { readonly document: DocumentId } | { readonly expense: ExpenseId };
  readonly paidOn: IsoDate;
  readonly amount: Money;
  /** The target's stored fixing (reports never use today's rate); null for CZK. */
  readonly fx: StoredFx | null;
}

/** A complete Expense (ce-expenses `ExpenseRecord`, board #400). */
export interface ReportExpense {
  readonly id: ExpenseId;
  readonly workspaceId: WorkspaceId;
  readonly supplierDocumentNumber: string | null;
  readonly supplier: {
    readonly contactId: ContactId | null;
    readonly name: string | null;
    /** DIČ or EU VAT ID as entered on the Expense. */
    readonly dic: string | null;
    /** ISO 3166-1 country from a saved Contact or the manual supplier. */
    readonly country: string | null;
  } | null;
  readonly category: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly issuedOn: IsoDate;
  /** taxableSupplyOn ?? issuedOn. */
  readonly taxPoint: IsoDate;
  readonly currency: CurrencyCode;
  /** Supplier figures as entered; reverse-charge buckets carry vat 0. */
  readonly totals: VatBreakdown;
  /** Reverse charge only: the VAT the recipient self-assesses (output and input VAT). */
  readonly selfAssessed: ReadonlyArray<VatBucket>;
  readonly fx: StoredFx | null;
  /** Share of the input VAT the Workspace may deduct, 0..100. */
  readonly deductiblePercent: number;
}

export interface DateRange {
  readonly from?: IsoDate | undefined;
  readonly to?: IsoDate | undefined;
  /** Optional ID restriction for paginated archive reads. */
  readonly ids?: ReadonlyArray<string> | undefined;
}

type ActivityOrder = Pick<DashboardActivity, "at" | "id">;

export const compareActivity: {
  (b: ActivityOrder): (a: ActivityOrder) => number;
  (a: ActivityOrder, b: ActivityOrder): number;
} = Fn.dual(2, (a: ActivityOrder, b: ActivityOrder): number => {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
});

export interface ReportsSourceService {
  readonly recentActivity: (
    workspaceId: WorkspaceId,
    kinds: ReadonlySet<DashboardActivity["kind"]>,
    through: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<DashboardActivity>, StoreUnavailable>;
  /** Issued and cancelled documents whose `field` lies in the range (inclusive). */
  readonly documents: (
    workspaceId: WorkspaceId,
    range: DateRange & { readonly field: "issuedOn" | "taxPoint" },
  ) => Effect.Effect<ReadonlyArray<ReportDocument>, StoreUnavailable>;
  /** Documents a buyer still owes on (`outstanding > 0`). */
  readonly openReceivables: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<ReadonlyArray<ReportDocument>, StoreUnavailable>;
  /** Live (not removed) payments, both directions, `paidOn` in the range. */
  readonly payments: (
    workspaceId: WorkspaceId,
    range: DateRange,
  ) => Effect.Effect<ReadonlyArray<ReportPayment>, StoreUnavailable>;
  /** Complete Expenses whose `field` lies in the range (inclusive). */
  readonly expenses: (
    workspaceId: WorkspaceId,
    range: DateRange & { readonly field: "issuedOn" | "taxPoint" },
  ) => Effect.Effect<ReadonlyArray<ReportExpense>, StoreUnavailable>;
  readonly incompleteExpenses: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<number, StoreUnavailable>;
  /**
   * The Workspace's Tax Regime history in stored order; the regime on a date is the latest
   * `effectiveFrom <= date`, the last in stored order on a tie. `[]` for an unknown Workspace
   * (total over Workspace ids like every read here; Reports asks only after authorizing it).
   */
  readonly taxRegimes: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<ReadonlyArray<TaxRegimePeriod>, StoreUnavailable>;
  /** The Issuing Entity; null for an unknown Workspace. */
  readonly taxpayer: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<ReportTaxpayer | null, StoreUnavailable>;
  /** The optional Tax Profile (DPFDP7 family, deductions, advances); null when none was saved. */
  readonly taxProfile: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<TaxProfile | null, StoreUnavailable>;
}

export interface TaxRegimePeriod {
  readonly effectiveFrom: IsoDate;
  readonly regime: TaxRegime;
}

export class ReportsSource extends Context.Service<ReportsSource, ReportsSourceService>()(
  "@kvitbit/core/modules/reports/source/ReportsSource",
) {}

// In-memory fake ------------------------------------------------------------------------------

export interface ReportsSourceData {
  readonly activity: ReadonlyArray<DashboardActivity & { readonly workspaceId: WorkspaceId }>;
  readonly documents: ReadonlyArray<ReportDocument>;
  readonly payments: ReadonlyArray<ReportPayment>;
  readonly expenses: ReadonlyArray<ReportExpense>;
  readonly incompleteExpenses: ReadonlyArray<{
    readonly workspaceId: WorkspaceId;
    readonly id: ExpenseId;
  }>;
  readonly taxRegimes: ReadonlyArray<TaxRegimePeriod & { readonly workspaceId: WorkspaceId }>;
  readonly taxpayers: ReadonlyArray<ReportTaxpayer & { readonly workspaceId: WorkspaceId }>;
  readonly taxProfiles: ReadonlyArray<{
    readonly workspaceId: WorkspaceId;
    readonly profile: TaxProfile;
  }>;
}

const EMPTY: ReportsSourceData = {
  activity: [],
  documents: [],
  payments: [],
  expenses: [],
  incompleteExpenses: [],
  taxRegimes: [],
  taxpayers: [],
  taxProfiles: [],
};

const inRange = (id: string, date: IsoDate | null, range: DateRange) =>
  date !== null &&
  (range.from === undefined || range.from <= date) &&
  (range.to === undefined || date <= range.to) &&
  (range.ids === undefined || range.ids.includes(id));

/** Test control of `ReportsSourceMemory`: the rows it serves (any order) and an outage flag. */
export class ReportsSourceFake extends Context.Service<
  ReportsSourceFake,
  {
    readonly data: Ref.Ref<ReportsSourceData>;
    readonly unavailable: Ref.Ref<boolean>;
    /** Adds rows to what is served. */
    readonly seed: (rows: Partial<ReportsSourceData>) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/reports/source/ReportsSourceFake") {}

const makeFake = Effect.gen(function* () {
  const data = yield* Ref.make(EMPTY);
  const unavailable = yield* Ref.make(false);
  return {
    data,
    unavailable,
    seed: (rows: Partial<ReportsSourceData>) =>
      Ref.update(data, (d) => ({
        activity: [...d.activity, ...(rows.activity ?? [])],
        documents: [...d.documents, ...(rows.documents ?? [])],
        payments: [...d.payments, ...(rows.payments ?? [])],
        expenses: [...d.expenses, ...(rows.expenses ?? [])],
        incompleteExpenses: [...d.incompleteExpenses, ...(rows.incompleteExpenses ?? [])],
        taxRegimes: [...d.taxRegimes, ...(rows.taxRegimes ?? [])],
        taxpayers: [...d.taxpayers, ...(rows.taxpayers ?? [])],
        taxProfiles: [...d.taxProfiles, ...(rows.taxProfiles ?? [])],
      })),
  };
});

/** In-memory `ReportsSource` serving the rows seeded through `ReportsSourceFake`. */
export const ReportsSourceMemory: Layer.Layer<ReportsSource | ReportsSourceFake> =
  ReportsSourceFake.pipe(
    Effect.map((fake): ReportsSourceService => {
      const read = Effect.fn("read")(function* <A>(f: (d: ReportsSourceData) => A) {
        if (yield* Ref.get(fake.unavailable)) {
          return yield* StoreUnavailable.make({});
        }
        const value_1 = yield* Ref.get(fake.data);
        return f(value_1);
      });
      return {
        recentActivity: (workspaceId, kinds, through, limit) =>
          read((d) => recentActivityRows(d.activity, workspaceId, kinds, through, limit)),
        documents: (workspaceId, range) =>
          read((d) =>
            EffectArray.filter(
              d.documents,
              (row) => row.workspaceId === workspaceId && inRange(row.id, row[range.field], range),
            ),
          ),
        openReceivables: (workspaceId) =>
          read((d) =>
            EffectArray.filter(
              d.documents,
              (row) =>
                row.workspaceId === workspaceId &&
                row.status === "issued" &&
                row.outstanding.value > 0n,
            ),
          ),
        payments: (workspaceId, range) =>
          read((d) =>
            EffectArray.filter(
              d.payments,
              (row) => row.workspaceId === workspaceId && inRange(row.id, row.paidOn, range),
            ),
          ),
        expenses: (workspaceId, range) =>
          read((d) =>
            EffectArray.filter(
              d.expenses,
              (row) => row.workspaceId === workspaceId && inRange(row.id, row[range.field], range),
            ),
          ),
        incompleteExpenses: (workspaceId) =>
          read(
            (d) =>
              EffectArray.filter(d.incompleteExpenses, (row) => row.workspaceId === workspaceId)
                .length,
          ),
        taxRegimes: (workspaceId) => read((d) => taxRegimesOf(d.taxRegimes, workspaceId)),
        taxpayer: (workspaceId) => read((d) => taxpayerOf(d.taxpayers, workspaceId)),
        taxProfile: (workspaceId) => read((d) => taxProfileOf(d.taxProfiles, workspaceId)),
      };
    }),
    Layer.effect(ReportsSource),
    Layer.provideMerge(Layer.effect(ReportsSourceFake, makeFake)),
  );

const recentActivityRows = (
  activity: ReportsSourceData["activity"],
  workspaceId: WorkspaceId,
  kinds: ReadonlySet<DashboardActivity["kind"]>,
  through: string,
  limit: number,
): ReadonlyArray<DashboardActivity> =>
  EffectArray.map(
    EffectArray.filter(
      activity,
      (row) => row.workspaceId === workspaceId && kinds.has(row.kind) && row.at <= through,
    )
      .sort(compareActivity)
      .slice(0, limit),
    ({ id, kind, at, document }) => ({ id, kind, at, document }),
  );

const taxRegimesOf = (
  rows: ReportsSourceData["taxRegimes"],
  workspaceId: WorkspaceId,
): ReadonlyArray<TaxRegimePeriod> =>
  EffectArray.map(
    EffectArray.filter(rows, (row) => row.workspaceId === workspaceId),
    ({ effectiveFrom, regime }) => ({ effectiveFrom, regime }),
  );

const taxProfileOf = (
  rows: ReportsSourceData["taxProfiles"],
  workspaceId: WorkspaceId,
): TaxProfile | null =>
  Option.match(
    EffectArray.findLast(rows, (row) => row.workspaceId === workspaceId),
    { onNone: () => null, onSome: (row) => row.profile },
  );

const taxpayerOf = (
  rows: ReportsSourceData["taxpayers"],
  workspaceId: WorkspaceId,
): ReportTaxpayer | null =>
  Option.match(
    EffectArray.findLast(rows, (t) => t.workspaceId === workspaceId),
    {
      onNone: () => null,
      onSome: ({ workspaceId: _, ...taxpayer }): ReportTaxpayer => taxpayer,
    },
  );
