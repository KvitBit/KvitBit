/**
 * The one computation every document write and dry run shares (rule D15: "same code path"):
 * a `DocumentSpec` (what the caller asked for, from `DocumentInput`, a stored record, or a
 * record plus `DocumentPatch`) is composed into the stored fields: Document → Contact →
 * Workspace defaults (core-ports 4.2), lines with resolved VAT treatment (rule D9), the CNB or
 * manual rate (rule D11) and the VatMath breakdown (section 5.1).
 *
 * P2's `issue` composes again at issue time (fresh party snapshots, today's date when
 * `issuedOn` was not given) and then allocates the number; P3 builds Credit Note and Final
 * Invoice specs (deduction lines carry `deducts`) and runs them through `compose` too.
 *
 * Floating defaults: a draft without an explicit `issuedOn` (or due date, currency, ...) takes
 * today / the current Contact and Workspace defaults again on every recompute (each edit, and
 * issue); only the caller's own values (`given`) persist. Issue pins the resolved values.
 */

import type {
  BankAccountId,
  Caller,
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentInput,
  DocumentKind,
  DocumentPatch,
  FxOverride,
  IsoDate,
  Issue,
  LineId,
  LineInput,
  NumberingSeriesId,
  PriceListItemId,
  TaxRegime,
  VatBucket,
  VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { Invalid, LineId as LineIdSchema, NotFound } from "@kvitbit/domain/contract";
import type { RatesUnavailable } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { addDaysWithinRange, isCalendarDate } from "../../engines/calendar";
import { HUNDRED, ZERO } from "../../engines/decimal";
import { Fx } from "../../engines/fx";
import type { VatInput } from "../../engines/vat";
import { VatMath } from "../../engines/vat";
import { FxFixings } from "../../shared/fx";
import { type IdGenerator, newId } from "../../shared/ids";
import { resolveDocumentDefaults } from "../../shared/overrides";
import type { StoreUnavailable } from "../../store/CoreStore";
import { NumberingSeries } from "../numbering";
import type { ContactForDocument, IssuerForDocument, PriceListItemForLine } from "./ports";
import { DocumentContacts, DocumentIssuers, DocumentPriceList } from "./ports";
import type {
  BankAccountRecord,
  ContactSnapshotRecord,
  DocumentRecord,
  FxRecord,
  IssuerSnapshotRecord,
  LineRecord,
  PaymentRounding,
} from "./record";
import { GivenFields } from "./record";

const VARIABLE_SYMBOL = /^\d{1,10}$/;
const ONE = BigDecimal.fromBigInt(1n);

/** A line before treatment resolution. */
export interface LineSpec {
  /** Kept from the stored line; null for a new line (a fresh id is generated). */
  readonly id: LineId | null;
  readonly item: PriceListItemId | null;
  readonly description: string;
  readonly quantity: BigDecimal.BigDecimal | null;
  readonly unit: string | null;
  readonly unitPrice: BigDecimal.BigDecimal;
  readonly vat: VatTreatment | null;
  readonly itemVat: VatTreatment | null;
  /**
   * The Price List Item's net price when the line's price was copied from it (not given):
   * recomputes re-derive `unitPrice` from it (currency check, VAT-inclusive gross-up).
   */
  readonly itemPrice: LineRecord["itemPrice"];
  readonly deducts: DocumentId | null;
  /** A Final Invoice deduction line (rule D8); null on every other line. */
  readonly deduction: Deduction | null;
}

/**
 * What a Final Invoice deduction line deducts, as stored on the deducted document (negative
 * amounts, its currency, treatment and rate): `compose` never recomputes it. A Payment Tax
 * Document bucket carries its VAT and CZK VAT; outside `vat_payer` the paid amount is one
 * `outside_scope` deduction with zero VAT.
 */
export interface Deduction {
  readonly currency: CurrencyCode;
  readonly treatment: VatTreatment;
  readonly ratePercent: BigDecimal.BigDecimal;
  readonly base: BigDecimal.BigDecimal;
  readonly vat: BigDecimal.BigDecimal;
  readonly vatCzk: BigDecimal.BigDecimal | null;
}

/** What the caller asked for; `compose` resolves everything else. */
export interface DocumentSpec {
  readonly kind: DocumentKind;
  readonly contactId: ContactId;
  readonly given: GivenFields;
  readonly lines: ReadonlyArray<LineSpec>;
  readonly pricesIncludeVat: boolean;
  readonly orderNumber: string | null;
  readonly fxOverride: FxOverride | null;
}

/** The record fields `compose` produces. */
export type Composed = Pick<
  DocumentRecord,
  | "kind"
  | "contactId"
  | "contact"
  | "issuer"
  | "given"
  | "seriesId"
  | "currency"
  | "language"
  | "paymentMethod"
  | "note"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueOn"
  | "pricesIncludeVat"
  | "variableSymbol"
  | "orderNumber"
  | "lines"
  | "totals"
  | "fx"
  | "fxOverride"
  | "taxDocument"
  | "paymentRounding"
>;

export interface ComposeOptions {
  /** Prague today (default for `issuedOn`). */
  readonly today: IsoDate;
  /**
   * An issued document's frozen values (rule D10). Printed particulars: `contact` / `issuer`
   * snapshots are kept when given (left out for a new Contact or `refreshParties`); the bank
   * account (`bankAccount`, null = none) is kept while the currency is unchanged and no other
   * account is given (left out = pick afresh). Tax results are kept whatever the parties:
   * the regime and the rate (`fx`) while the tax point, currency and manual rate are the same,
   * and the whole-unit payment rounding always. VAT checks use the kept buyer.
   */
  readonly freeze?: {
    readonly contact?: ContactSnapshotRecord | undefined;
    readonly issuer?: IssuerSnapshotRecord | undefined;
    readonly bankAccount?: BankAccountRecord | null | undefined;
    readonly currency: CurrencyCode;
    readonly taxableSupplyOn: IsoDate | null;
    readonly regime: TaxRegime;
    readonly fx: FxRecord | null;
    readonly fxOverride: FxOverride | null;
    readonly paymentRounding: PaymentRounding;
  };
}

export type ComposeError = Invalid | NotFound | StoreUnavailable | RatesUnavailable;
export type ComposeServices =
  | DocumentContacts
  | DocumentIssuers
  | NumberingSeries
  | FxFixings
  | IdGenerator;

const issue = (path: Issue["path"], code: Issue["code"], params?: Record<string, string>): Issue =>
  params !== undefined ? { path, code, params } : { path, code };

const invalid = (issues: readonly [Issue, ...Array<Issue>]) => Invalid.make({ issues });

// Specs -------------------------------------------------------------------------------------

const lineDescription = (line: LineInput, item: PriceListItemForLine | null) =>
  // Blank values fall back to the item description, then its name.
  Option.getOrUndefined(
    EffectArray.findFirst(
      EffectArray.map([line.description, item?.description, item?.name], (value) =>
        value === undefined || value === null ? undefined : EffectString.trim(value),
      ),
      (value) => value !== undefined && value !== "",
    ),
  );

const expandLine = (
  line: LineInput,
  item: PriceListItemForLine | null,
  i: number,
  issues: Array<Issue>,
): LineSpec | undefined => {
  const description = lineDescription(line, item);
  const unitPrice = line.unitPrice ?? item?.unitPrice;
  if (description === undefined)
    issues.push(issue(["lines", i, "description"], "request.malformed", { reason: "required" }));
  if (unitPrice === undefined)
    issues.push(issue(["lines", i, "unitPrice"], "request.malformed", { reason: "required" }));
  if (description === undefined || unitPrice === undefined) return undefined;
  const rawUnit = line.unit === undefined ? item?.unit : line.unit;
  const trimmedUnit = rawUnit === undefined || rawUnit === null ? "" : EffectString.trim(rawUnit);
  return {
    id: null,
    item: line.item ?? null,
    description,
    quantity: line.quantity ?? null,
    unit: trimmedUnit === "" ? null : trimmedUnit,
    unitPrice,
    vat: line.vat ?? null,
    itemVat: item?.vat ?? null,
    itemPrice:
      line.unitPrice === undefined && item !== null
        ? { currency: item.currency, net: item.unitPrice }
        : null,
    deducts: null,
    deduction: null,
  };
};

/** Expands `LineInput`s (Price List Item fill-in) into line specs. */
export const expandLines: {
  (
    lines: ReadonlyArray<LineInput>,
  ): (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<
    ReadonlyArray<LineSpec>,
    Invalid | NotFound | StoreUnavailable,
    DocumentPriceList
  >;
  (
    workspaceId: WorkspaceId,
    lines: ReadonlyArray<LineInput>,
  ): Effect.Effect<
    ReadonlyArray<LineSpec>,
    Invalid | NotFound | StoreUnavailable,
    DocumentPriceList
  >;
} = Fn.dual(
  2,
  (
    workspaceId: WorkspaceId,
    lines: ReadonlyArray<LineInput>,
  ): Effect.Effect<
    ReadonlyArray<LineSpec>,
    Invalid | NotFound | StoreUnavailable,
    DocumentPriceList
  > =>
    Effect.gen(function* () {
      const priceList = yield* DocumentPriceList;
      const issues: Array<Issue> = [];
      const out: Array<LineSpec> = [];
      for (const [i, line] of lines.entries()) {
        const item =
          line.item === undefined ? null : yield* priceList.forLine(workspaceId, line.item);
        const expanded = expandLine(line, item, i, issues);
        if (expanded !== undefined) out.push(expanded);
      }
      if (EffectArray.isArrayNonEmpty(issues)) return yield* invalid(issues);
      return out;
    }),
);

const decodeGiven = Schema.decodeUnknownOption(GivenFields);
const definedGiven = (given: GivenFields): GivenFields =>
  Option.getOrThrow(
    decodeGiven(
      EffectRecord.fromEntries(
        EffectArray.filter(
          EffectRecord.toEntries<string, GivenFields[keyof GivenFields]>(given),
          ([, value]) => value !== undefined,
        ),
      ),
    ),
  );

/** The spec of a new document. */
const specFromInputImpl = (workspaceId: WorkspaceId, input: DocumentInput) =>
  Effect.map(
    expandLines(workspaceId, input.lines),
    (lines): DocumentSpec => ({
      kind: input.kind,
      contactId: input.contact,
      given: definedGiven({
        currency: input.currency,
        issuedOn: input.issuedOn,
        taxableSupplyOn: input.taxableSupplyOn,
        due: input.due,
        language: input.language,
        series: input.series,
        bankAccount: input.bankAccount,
        note: input.note,
        paymentMethod: input.paymentMethod,
        variableSymbol: input.variableSymbol,
        emailTexts: input.emailTexts,
      }),
      lines,
      pricesIncludeVat: input.pricesIncludeVat ?? false,
      orderNumber: input.orderNumber ?? null,
      fxOverride: input.fx ?? null,
    }),
  );
export const specFromInput: {
  (input: DocumentInput): (workspaceId: WorkspaceId) => ReturnType<typeof specFromInputImpl>;
  (workspaceId: WorkspaceId, input: DocumentInput): ReturnType<typeof specFromInputImpl>;
} = Fn.dual(2, specFromInputImpl);

/** The spec a stored record was composed from (for recomputes). */
export const specFromRecord = (row: DocumentRecord): DocumentSpec => ({
  kind: row.kind,
  contactId: row.contactId,
  given: row.given,
  lines: EffectArray.map(row.lines, (l) => ({
    id: l.id,
    item: l.item,
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    vat: l.vat,
    itemVat: l.itemVat,
    itemPrice: l.itemPrice,
    deducts: l.deducts,
    deduction:
      l.deducts === null
        ? null
        : {
            currency: row.currency,
            treatment: l.treatment,
            ratePercent: l.ratePercent,
            // The stored amount is gross when prices include VAT.
            base: row.pricesIncludeVat
              ? l.amount.pipe(BigDecimal.subtract(l.deductedVat ?? ZERO), BigDecimal.normalize)
              : l.amount,
            vat: l.deductedVat ?? ZERO,
            vatCzk: l.deductedVatCzk,
          },
  })),
  pricesIncludeVat: row.pricesIncludeVat,
  orderNumber: row.orderNumber,
  fxOverride: row.fxOverride,
});

/** The fields of `DocumentPatch` that `applyPatch` handles (number/refreshParties are P2's). */
export const applyPatch = Effect.fn("applyPatch")(function* (
  workspaceId: WorkspaceId,
  spec: DocumentSpec,
  patch: DocumentPatch,
) {
  // A Final Invoice keeps its deduction lines (D8) whatever lines the patch gives.
  const lines =
    patch.lines === undefined
      ? spec.lines
      : [
          ...(yield* expandLines(workspaceId, patch.lines)),
          ...EffectArray.filter(spec.lines, (l) => l.deduction !== null),
        ];
  const given: GivenFields = definedGiven({
    ...spec.given,
    currency: patch.currency ?? spec.given.currency,
    issuedOn: patch.issuedOn ?? spec.given.issuedOn,
    taxableSupplyOn: patch.taxableSupplyOn ?? spec.given.taxableSupplyOn,
    due: patch.due ?? spec.given.due,
    language: patch.language ?? spec.given.language,
    series: patch.series ?? spec.given.series,
    bankAccount: patch.bankAccount ?? spec.given.bankAccount,
    note: patch.note ?? spec.given.note,
    paymentMethod: patch.paymentMethod ?? spec.given.paymentMethod,
    variableSymbol: patch.variableSymbol ?? spec.given.variableSymbol,
    emailTexts: patch.emailTexts === null ? undefined : (patch.emailTexts ?? spec.given.emailTexts),
  });
  return {
    ...spec,
    contactId: patch.contact ?? spec.contactId,
    given,
    lines,
    pricesIncludeVat: patch.pricesIncludeVat ?? spec.pricesIncludeVat,
    orderNumber: patch.orderNumber ?? spec.orderNumber,
    fxOverride: patch.fx === undefined ? spec.fxOverride : patch.fx,
  } satisfies DocumentSpec;
});

// Rule D9 -----------------------------------------------------------------------------------

/** A caller's variable symbol (Czech payment reference) must be 1-10 digits. */
const isValidVariableSymbol = (vs: string): boolean => VARIABLE_SYMBOL.test(vs);

/** EU member states (ISO 3166-1 alpha-2, Greece as GR) other than CZ. */
const EU = new Set([
  "AT",
  "BE",
  "BG",
  "CY",
  "DE",
  "DK",
  "EE",
  "ES",
  "FI",
  "FR",
  "GR",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
]);

const countryOf = (contact: ContactForDocument) =>
  EffectString.toUpperCase(EffectString.trim(contact.party.address.country));
const isDomestic = (contact: ContactForDocument) => countryOf(contact) === "CZ";
const isOtherEu = (contact: ContactForDocument) => EU.has(countryOf(contact));
const hasVatId = (contact: ContactForDocument) => EffectString.trim(contact.party.dic ?? "") !== "";

/**
 * Default treatment (rule D9): vat_payer + domestic Contact → standard; vat_payer + EU
 * business Contact with a VAT ID → reverse_charge (services); everyone else → outside_scope.
 */
export const defaultTreatment: {
  (contact: ContactForDocument): (regime: TaxRegime) => VatTreatment;
  (regime: TaxRegime, contact: ContactForDocument): VatTreatment;
} = Fn.dual(2, (regime: TaxRegime, contact: ContactForDocument): VatTreatment => {
  if (regime !== "vat_payer") return "outside_scope";
  if (isDomestic(contact)) return "standard";
  if (isOtherEu(contact) && hasVatId(contact)) return "reverse_charge";
  return "outside_scope";
});

/**
 * Treatment of one line: the caller's `vat`; else, for a vat_payer, the Price List Item's;
 * else the regime default. A non-payer never inherits a rated item treatment.
 */
const treatmentOf = (line: LineSpec, regime: TaxRegime, contact: ContactForDocument) =>
  line.vat ?? (regime === "vat_payer" ? line.itemVat : null) ?? defaultTreatment(regime, contact);

/**
 * Rule D9 checks: non_vat_payer (and identified_person on a domestic supply) accept only
 * outside_scope; identified_person may otherwise use only reverse_charge (services to another
 * EU state; interpretation to confirm with product/legal); exempt_intra_eu_goods (§64) is a
 * vat_payer's supply to a buyer in another EU state; reverse_charge and exempt_intra_eu_goods
 * need the buyer's VAT ID.
 */
const regimeIssues = (
  regime: TaxRegime,
  contact: ContactForDocument,
  treatments: ReadonlyArray<VatTreatment>,
): ReadonlyArray<Issue> =>
  EffectArray.flatMap(treatments, (treatment, i): ReadonlyArray<Issue> => {
    const path = ["lines", i, "vat"];
    const allowed =
      regime === "vat_payer" ||
      treatment === "outside_scope" ||
      (regime === "identified_person" && isOtherEu(contact) && treatment === "reverse_charge");
    if (!allowed) return [issue(path, "vat.not_allowed_for_regime", { regime, treatment })];
    if (treatment === "exempt_intra_eu_goods" && !isOtherEu(contact)) {
      return [issue(path, "vat.not_allowed_for_regime", { regime, treatment })];
    }
    if (
      (treatment === "reverse_charge" || treatment === "exempt_intra_eu_goods") &&
      !hasVatId(contact)
    ) {
      return [issue(path, "document.buyer_vat_id_required")];
    }
    return [];
  });

/** Tax document (rule D6): a vat_payer's, or an identified_person's carrying VAT; never a Proforma. */
const isTaxDocumentImpl = (
  kind: DocumentKind,
  regime: TaxRegime,
  treatments: ReadonlyArray<VatTreatment>,
) =>
  kind !== "proforma" &&
  (regime === "vat_payer" ||
    (regime === "identified_person" && EffectArray.some(treatments, (t) => t !== "outside_scope")));
export const isTaxDocument: {
  (
    regime: TaxRegime,
    treatments: ReadonlyArray<VatTreatment>,
  ): (kind: DocumentKind) => ReturnType<typeof isTaxDocumentImpl>;
  (
    kind: DocumentKind,
    regime: TaxRegime,
    treatments: ReadonlyArray<VatTreatment>,
  ): ReturnType<typeof isTaxDocumentImpl>;
} = Fn.dual(3, isTaxDocumentImpl);

// Compose -----------------------------------------------------------------------------------

const pickBankAccount = (
  issuer: IssuerForDocument,
  currency: string,
  given: BankAccountId | undefined,
) => {
  if (given !== undefined)
    return Option.getOrUndefined(EffectArray.findFirst(issuer.bankAccounts, (a) => a.id === given));
  const inCurrency = EffectArray.filter(issuer.bankAccounts, (a) => a.currency === currency);
  return (
    Option.getOrUndefined(EffectArray.findFirst(inCurrency, (a) => a.isDefault)) ??
    inCurrency[0] ??
    null
  );
};

const contactSnapshot = (contact: ContactForDocument): ContactSnapshotRecord => ({
  contactId: contact.party.contactId,
  name: contact.party.name,
  ico: contact.party.ico,
  dic: contact.party.dic,
  legalForm: contact.party.legalForm,
  address: contact.party.address,
  billingEmails: contact.billingEmails,
});

const sameOverride = (a: FxOverride | null, b: FxOverride | null) =>
  a === null || b === null
    ? a === b
    : BigDecimal.equals(a.manual.rate, b.manual.rate) && a.manual.quantity === b.manual.quantity;

const bucketKey = (b: Pick<VatBucket, "treatment" | "ratePercent">) =>
  `${b.treatment}|${b.ratePercent.pipe(BigDecimal.normalize, BigDecimal.format)}`;

const addOpt = (a: BigDecimal.BigDecimal | null, b: BigDecimal.BigDecimal | null) => {
  if (a === null) return b;
  if (b === null) return a;
  return a.pipe(BigDecimal.sum(b), BigDecimal.normalize);
};

/** Sums buckets per (treatment, rate), first-seen order. */
export const mergeBuckets = (
  ...lists: ReadonlyArray<ReadonlyArray<VatBucket>>
): ReadonlyArray<VatBucket> => {
  const byKey = new Map<string, VatBucket>();
  for (const b of lists.flat()) {
    const key = bucketKey(b);
    const prev = byKey.get(key);
    byKey.set(
      key,
      prev === undefined
        ? b
        : {
            ...prev,
            base: prev.base.pipe(BigDecimal.sum(b.base), BigDecimal.normalize),
            vat: prev.vat.pipe(BigDecimal.sum(b.vat), BigDecimal.normalize),
            gross: prev.gross.pipe(BigDecimal.sum(b.gross), BigDecimal.normalize),
            vatCzk: addOpt(prev.vatCzk, b.vatCzk),
          },
    );
  }
  return [...byKey.values()];
};

export const compose: {
  (
    workspaceId: WorkspaceId,
    spec: DocumentSpec,
    options: ComposeOptions,
  ): (caller: Caller) => Effect.Effect<Composed, ComposeError, ComposeServices>;
  (
    caller: Caller,
    workspaceId: WorkspaceId,
    spec: DocumentSpec,
    options: ComposeOptions,
  ): Effect.Effect<Composed, ComposeError, ComposeServices>;
} = Fn.dual(
  4,
  (
    caller: Caller,
    workspaceId: WorkspaceId,
    spec: DocumentSpec,
    options: ComposeOptions,
  ): Effect.Effect<Composed, ComposeError, ComposeServices> =>
    Effect.gen(function* () {
      const { given, kind } = spec;
      const contact = yield* (yield* DocumentContacts).forDocument(workspaceId, spec.contactId);
      const issuedOn = given.issuedOn ?? options.today;
      // DocumentInput: default issuedOn, for every kind; it drives the VAT rate and CNB fixing.
      const taxPoint = given.taxableSupplyOn ?? issuedOn;
      // NotFound{Workspace} (agreements #414/#418) passes through.
      const issuer = yield* (yield* DocumentIssuers).forDocument(caller, workspaceId, taxPoint);
      const frozen = options.freeze;
      const frozenTax =
        frozen !== undefined && frozen.taxableSupplyOn === taxPoint ? frozen : undefined;
      // D10: keep the issued regime while the tax point stays the same.
      const regime = frozenTax === undefined ? issuer.regime : frozenTax.regime;
      const buyer = buyerForVat(contact, frozen?.contact);
      const defaults = compositionDefaults(spec, contact, issuer);
      const { currency } = defaults;

      const { dueOn, treatments, supplyTreatments } = yield* validateComposition(
        spec,
        issuedOn,
        defaults,
        regime,
        buyer,
      );
      const seriesId = yield* resolveSeriesId(workspaceId, kind, defaults.series, issuer.billing);
      const bankAccount = yield* resolveBankAccount(issuer, currency, given.bankAccount, frozen);
      const fx = yield* resolveCompositionFx(currency, taxPoint, spec.fxOverride, frozenTax);
      const paymentRounding = frozen?.paymentRounding ?? issuer.paymentRounding;

      const { unitPrices, deductions, totals } = calculateComposition(spec.lines, treatments, {
        currency,
        taxPoint,
        pricesIncludeVat: spec.pricesIncludeVat,
        fx,
        paymentRounding,
      });
      const lines = yield* composeLineRecords(spec.lines, treatments, unitPrices, taxPoint);

      return {
        kind,
        contactId: spec.contactId,
        contact: options.freeze?.contact ?? contactSnapshot(contact),
        issuer: { ...(frozen?.issuer ?? issuer.party), regime, bankAccount },
        given,
        seriesId,
        currency,
        language: defaults.language,
        paymentMethod: defaults.paymentMethod,
        note: given.note === null ? null : defaults.note,
        issuedOn,
        taxableSupplyOn: taxPoint,
        dueOn,
        pricesIncludeVat: spec.pricesIncludeVat,
        variableSymbol: given.variableSymbol ?? null,
        orderNumber: spec.orderNumber,
        lines,
        totals,
        fx,
        fxOverride: spec.fxOverride,
        // D6: deducted advance VAT makes an identified_person document carry VAT too.
        taxDocument: isTaxDocument(kind, regime, [
          ...supplyTreatments,
          ...EffectArray.map(
            EffectArray.filter(deductions, (d) => !BigDecimal.isZero(d.vat)),
            (d) => d.treatment,
          ),
        ]),
        paymentRounding,
      };
    }),
);

const buyerForVat = (
  contact: ContactForDocument,
  frozen: ContactSnapshotRecord | undefined,
): ContactForDocument =>
  frozen === undefined
    ? contact
    : {
        ...contact,
        party: {
          contactId: frozen.contactId,
          name: frozen.name,
          ico: frozen.ico,
          dic: frozen.dic,
          legalForm: frozen.legalForm,
          address: frozen.address,
        },
      };

const compositionDefaults = (
  spec: DocumentSpec,
  contact: ContactForDocument,
  issuer: IssuerForDocument,
) => {
  const { given } = spec;
  return resolveDocumentDefaults({
    kind: spec.kind,
    document: {
      currency: given.currency,
      language: given.language,
      dueDays: given.due !== undefined && "inDays" in given.due ? given.due.inDays : undefined,
      paymentMethod: given.paymentMethod,
      series: given.series,
      note: given.note ?? undefined,
    },
    contact: contact.defaults,
    workspace: issuer.billing,
  });
};

const validateComposition = Effect.fnUntraced(function* (
  spec: DocumentSpec,
  issuedOn: IsoDate,
  defaults: Pick<ReturnType<typeof resolveDocumentDefaults>, "currency" | "dueDays">,
  regime: TaxRegime,
  buyer: ContactForDocument,
) {
  const { due, variableSymbol } = spec.given;
  const { lines } = spec;
  const { currency, dueDays } = defaults;
  const { dueOn, issues } = checkDueDate(due, issuedOn, dueDays);

  // Deduction lines keep the deducted document's treatment and rate (D8): no D9 checks.
  const treatments = EffectArray.map(
    lines,
    (line) => line.deduction?.treatment ?? treatmentOf(line, regime, buyer),
  );
  const supplyTreatments = EffectArray.filter(treatments, (_, i) => lines[i]?.deduction === null);
  issues.push(...regimeIssues(regime, buyer, supplyTreatments));
  checkLineCurrencies(lines, currency, issues);
  if (supplyTreatments.length === 0) issues.push(issue(["lines"], "document.lines_required"));
  if (variableSymbol !== undefined && !isValidVariableSymbol(variableSymbol)) {
    issues.push(
      issue(["variableSymbol"], "request.malformed", { reason: "variable_symbol_invalid" }),
    );
  }
  if (EffectArray.isArrayNonEmpty(issues)) return yield* invalid(issues);
  if (dueOn === null) return yield* Effect.die(new Error("Missing due date after validation"));
  return { dueOn, treatments, supplyTreatments };
});

const checkDueDate = (due: GivenFields["due"], issuedOn: IsoDate, dueDays: number) => {
  const dueOn = due !== undefined && "on" in due ? due.on : addDaysWithinRange(issuedOn, dueDays);
  const issues: Array<Issue> = [];
  if (dueOn === null || !isCalendarDate(dueOn)) {
    // e.g. a huge `inDays`: the result must still be an IsoDate (four-digit year).
    issues.push(issue(["due"], "request.malformed", { reason: "out_of_range" }));
  } else if (dueOn < issuedOn) issues.push(issue(["due"], "document.due_before_issue"));
  return { dueOn, issues };
};

const checkLineCurrencies = (
  lines: ReadonlyArray<LineSpec>,
  currency: CurrencyCode,
  issues: Array<Issue>,
) => {
  EffectArray.forEach(lines, (l, i) => {
    // A price copied from the Price List is in the item's currency: it must match (also
    // after an edit changes the document currency); else the caller gives a unitPrice.
    if (l.itemPrice !== null && l.itemPrice.currency !== currency) {
      issues.push(
        issue(["lines", i, "unitPrice"], "request.malformed", {
          reason: "currency_mismatch",
          currency: l.itemPrice.currency,
        }),
      );
    }
  });
  EffectArray.forEach(lines, (l) => {
    // Deducted amounts are in the deducted document's currency.
    if (l.deduction !== null && l.deduction.currency !== currency) {
      issues.push(
        issue(["currency"], "request.malformed", {
          reason: "currency_mismatch",
          currency: l.deduction.currency,
        }),
      );
    }
  });
};

const resolveSeriesId = Effect.fnUntraced(function* (
  workspaceId: WorkspaceId,
  kind: DocumentKind,
  chosen: NumberingSeriesId | null,
  billing: IssuerForDocument["billing"],
) {
  // An explicit Document or Contact series must belong to this Workspace and kind.
  if (chosen === null || chosen === billing.seriesByKind[kind]) return chosen;
  const series = yield* (yield* NumberingSeries).resolve(workspaceId, kind, chosen);
  return series.id;
});

const selectBankAccount = (
  issuer: IssuerForDocument,
  currency: CurrencyCode,
  given: BankAccountId | undefined,
  frozen: ComposeOptions["freeze"],
) => {
  const kept = frozen?.bankAccount;
  if (
    kept !== undefined &&
    frozen?.currency === currency &&
    (given === undefined || given === kept?.id)
  ) {
    return kept === null ? null : { ...kept, isDefault: false };
  }
  return pickBankAccount(issuer, currency, given);
};

const resolveBankAccount = Effect.fnUntraced(function* (
  issuer: IssuerForDocument,
  currency: CurrencyCode,
  given: BankAccountId | undefined,
  frozen: ComposeOptions["freeze"],
): Effect.fn.Return<BankAccountRecord | null, Invalid | NotFound> {
  const account = selectBankAccount(issuer, currency, given, frozen);
  if (account === undefined) {
    return yield* NotFound.make({ entity: "BankAccount", id: given ?? "" });
  }
  // Payments go to an account in the document currency.
  if (account !== null && account.currency !== currency) {
    return yield* invalid([
      issue(["bankAccount"], "request.malformed", {
        reason: "currency_mismatch",
        currency: account.currency,
      }),
    ]);
  }
  return account === null
    ? null
    : {
        id: account.id,
        name: account.name,
        currency: account.currency,
        accountNumber: account.accountNumber,
        iban: account.iban,
        bic: account.bic,
      };
});

const resolveCompositionFx = Effect.fnUntraced(function* (
  currency: CurrencyCode,
  taxPoint: IsoDate,
  override: FxOverride | null,
  frozenTax: ComposeOptions["freeze"],
) {
  if (
    frozenTax !== undefined &&
    frozenTax.currency === currency &&
    sameOverride(frozenTax.fxOverride, override)
  ) {
    return frozenTax.fx;
  }
  // Rule D11: manual rate, else the CNB fixing valid on the tax point (carried back).
  const fixing = Fx.needsFixing(currency, override)
    ? yield* (yield* FxFixings).fixing(taxPoint)
    : null;
  const fxResult = Fx.resolve({ currency, override, fixing });
  if (Result.isFailure(fxResult)) return yield* fxResult.failure;
  return fxResult.success;
});

// A Price List price is net. With VAT-inclusive prices, gross it up at the line's rate.
const lineUnitPrice = (
  line: LineSpec,
  pricesIncludeVat: boolean,
  treatment: VatTreatment,
  taxPoint: IsoDate,
) => {
  // A deduction line prints quantity -1 at the deducted base (gross with VAT-inclusive prices).
  if (line.deduction !== null) {
    const price = pricesIncludeVat
      ? BigDecimal.sum(line.deduction.base, line.deduction.vat)
      : line.deduction.base;
    return price.pipe(BigDecimal.negate, BigDecimal.normalize);
  }
  if (line.itemPrice === null) return line.unitPrice;
  if (!pricesIncludeVat) return line.itemPrice.net;
  const rate = VatMath.rateFor(treatment, taxPoint);
  return line.itemPrice.net.pipe(
    BigDecimal.multiply(BigDecimal.sum(HUNDRED, rate)),
    BigDecimal.divideUnsafe(HUNDRED),
    BigDecimal.normalize,
  );
};

const calculateComposition = (
  lines: ReadonlyArray<LineSpec>,
  treatments: ReadonlyArray<VatTreatment>,
  vat: Omit<VatInput, "lines">,
) => {
  const { currency, taxPoint, pricesIncludeVat, fx, paymentRounding } = vat;
  const unitPrices = EffectArray.map(lines, (line, i) =>
    lineUnitPrice(line, pricesIncludeVat, treatments[i] ?? "outside_scope", taxPoint),
  );
  const supply = EffectArray.flatMap(lines, (l, i) =>
    l.deduction === null
      ? [
          {
            quantity: l.quantity ?? ONE,
            unitPrice: unitPrices[i] ?? l.unitPrice,
            treatment: treatments[i] ?? "outside_scope",
          },
        ]
      : [],
  );
  const deductions = EffectArray.flatMap(lines, (l) => (l.deduction === null ? [] : [l.deduction]));
  const calculated = VatMath.calculate({
    lines: supply,
    ...vat,
  });
  // D8 (§37a ZDPH, VatMath rule 9): the deducted buckets are subtracted as stored in the
  // document currency (never re-derived), and each net bucket's VAT is converted once at this
  // document's own fixing, as the VAT report declares it. The PTDs keep their own CZK VAT.
  const totals =
    deductions.length === 0
      ? calculated
      : VatMath.fromBuckets(
          VatMath.netDeductions(
            calculated.buckets,
            EffectArray.map(deductions, (d) => ({
              treatment: d.treatment,
              ratePercent: d.ratePercent,
              base: d.base,
              vat: d.vat,
              gross: d.base.pipe(BigDecimal.sum(d.vat), BigDecimal.normalize),
              vatCzk: null,
            })),
            currency,
            fx,
          ),
          currency,
          paymentRounding,
        );
  return { unitPrices, deductions, totals };
};

const composeLineRecords = Effect.fnUntraced(function* (
  specLines: ReadonlyArray<LineSpec>,
  treatments: ReadonlyArray<VatTreatment>,
  unitPrices: ReadonlyArray<BigDecimal.BigDecimal>,
  taxPoint: IsoDate,
) {
  const lines: Array<LineRecord> = [];
  for (const [i, l] of specLines.entries()) {
    const treatment = treatments[i] ?? "outside_scope";
    const unitPrice = unitPrices[i] ?? l.unitPrice;
    lines.push({
      id: l.id ?? (yield* newId(LineIdSchema.make)),
      item: l.item,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      unitPrice,
      itemPrice: l.itemPrice,
      vat: l.vat,
      itemVat: l.itemVat,
      treatment,
      ratePercent: l.deduction?.ratePercent ?? VatMath.rateFor(treatment, taxPoint),
      amount:
        l.quantity === null
          ? BigDecimal.normalize(unitPrice)
          : l.quantity.pipe(BigDecimal.multiply(unitPrice), BigDecimal.normalize),
      deducts: l.deducts,
      deductedVat: l.deduction?.vat ?? null,
      deductedVatCzk: l.deduction?.vatCzk ?? null,
    });
  }
  return lines;
});
