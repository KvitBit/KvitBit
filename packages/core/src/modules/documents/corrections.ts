/**
 * Corrections (P3; rules D5, D7, D13): `correct` issues a Credit Note against an issued Invoice
 * or Payment Tax Document, `previewCorrection` returns the Credit Note it would issue,
 * unnumbered and unstored. Both build the same `CreditSpec` (rule D15).
 *
 * `lines: "full"` credits the uncorrected remainder (`remainderSpec`, as cancel does). A partial
 * correction names original lines and the quantity and/or unit price to credit (default: the
 * line's own); each Credit Note line negates the picked quantity at the original's treatment,
 * rate, exchange rate and price basis (§42, user-flows Q5), so its totals are the §45(1) deltas.
 * D7's cap: per rate bucket, cumulative credits never exceed the original's base, VAT or gross
 * (`Invalid{credit_note.exceeds_original}`).
 */

import type {
  Caller,
  CorrectionInput,
  DocumentId,
  IsoDate,
  Issue,
  RequestOptions,
  VatBucket,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  DocumentId as DocumentIdSchema,
  Invalid,
  IsoDate as IsoDateSchema,
  LineId as LineIdSchema,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { VatMath } from "../../engines/vat";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { fxDryRun } from "../../shared/fx";
import { withIdempotency } from "../../shared/idempotency";
import { newId } from "../../shared/ids";
import { checkRevision } from "../../shared/revision";
import { NumberingSeries } from "../numbering";
import { mergeBuckets } from "./compose";
import type { CreditLine, CreditSpec } from "./credit";
import {
  creditNoteRecord,
  deductionBucketsOf,
  deductionsOpen,
  issueCreditNote,
  negateBucket,
  remainderSpec,
  remainingBuckets,
  roundingLeft,
  withRounding,
} from "./credit";
import type { DocumentRecord, LineRecord } from "./record";
import { DocumentsRepo } from "./repo";
import { now, rolledBack, viewOf, withDraftRow } from "./support";
import { guard } from "./transitions";
import { DocumentViewCodec } from "./view";

const neg = (v: BigDecimal.BigDecimal) => v.pipe(BigDecimal.negate, BigDecimal.normalize);

const malformed = (path: Issue["path"], reason: string) =>
  Invalid.make({ issues: [{ path, code: "request.malformed", params: { reason } }] });

/** D7, with what is left to credit (user-flows 3.9: "blocked with the remaining amount"). */
const exceeds = (remaining: ReadonlyArray<VatBucket>, currency: string) =>
  Invalid.make({
    issues: [
      {
        path: ["lines"],
        code: "credit_note.exceeds_original",
        params: {
          remaining: EffectArray.reduce(remaining, BigDecimal.fromBigInt(0n), (sum, bucket) =>
            BigDecimal.sum(sum, bucket.gross),
          ).pipe(BigDecimal.normalize, BigDecimal.format),
          currency,
        },
      },
    ],
  });

const bucketKey = (b: Pick<VatBucket, "treatment" | "ratePercent">) =>
  `${b.treatment}|${b.ratePercent.pipe(BigDecimal.normalize, BigDecimal.format)}`;

/** Checks the input that needs no stored state: the reason (trimmed) and the date. */
const checkInput = Effect.fn("checkInput")(function* (
  original: DocumentRecord,
  input: CorrectionInput,
  today: IsoDate,
) {
  const reason = EffectString.trim(input.reason);
  if (reason === "") return yield* malformed(["reason"], "required");
  // P2 interim (parent ruling): from the original's issue date through today.
  const correctedOn = input.correctedOn ?? today;
  if (correctedOn < original.issuedOn || correctedOn > today) {
    return yield* malformed(["correctedOn"], "out_of_range");
  }
  return { reason, correctedOn };
});

/**
 * The Credit Note's lines and totals for a partial correction: one line per pick, negated
 * quantity, original price basis and rate; totals by VatMath at the original's tax point and
 * exchange rate, without whole-unit rounding (a remainder credit carries it, `remainderSpec`).
 */
const partialSpec = (
  original: DocumentRecord,
  picks: Exclude<CorrectionInput["lines"], "full">,
): Effect.Effect<CreditSpec, Invalid> =>
  Effect.gen(function* () {
    if (picks.length === 0) return yield* malformed(["lines"], "required");
    const byId = new Map<string, LineRecord>(
      EffectArray.map(original.lines, (line) => [line.id, line]),
    );
    const seen = new Set<string>();
    const lines: Array<CreditLine> = [];
    for (const [i, pick] of picks.entries()) {
      const line: LineRecord | undefined = byId.get(pick.line);
      if (line === undefined) return yield* malformed(["lines", i, "line"], "unknown_line");
      if (seen.has(pick.line)) return yield* malformed(["lines", i, "line"], "duplicate_line");
      seen.add(pick.line);
      // A deduction is reversed only with its whole Final Invoice ("full").
      if (line.deducts !== null) return yield* malformed(["lines", i, "line"], "deduction_line");
      // The credited delta: `quantity` units (default: all) at `unitPrice` (default: the
      // line's), both given as magnitudes. The Credit Note line keeps the original price's
      // sign and runs against the original quantity's, so it always offsets the line (a
      // discount line is credited with a positive amount); a zero effect is refused.
      const baseQuantity = line.quantity ?? BigDecimal.fromBigInt(1n);
      const quantity = pick.quantity ?? BigDecimal.abs(baseQuantity);
      if (!BigDecimal.isPositive(quantity)) {
        return yield* malformed(["lines", i, "quantity"], "out_of_range");
      }
      const magnitude = pick.unitPrice ?? BigDecimal.abs(line.unitPrice);
      if (!BigDecimal.isPositive(magnitude) || BigDecimal.isZero(line.unitPrice)) {
        return yield* malformed(["lines", i, "unitPrice"], "out_of_range");
      }
      const unitPrice = BigDecimal.isNegative(line.unitPrice) ? neg(magnitude) : magnitude;
      const credited = BigDecimal.isNegative(baseQuantity) ? quantity : neg(quantity);
      lines.push(buildCreditedLine(line, credited, unitPrice, pick.quantity === undefined));
    }
    const totals = VatMath.calculate({
      lines: EffectArray.map(lines, (l) => ({
        quantity: l.quantity ?? BigDecimal.fromBigInt(1n),
        unitPrice: l.unitPrice,
        treatment: l.treatment,
      })),
      currency: original.currency,
      taxPoint: original.taxableSupplyOn ?? original.issuedOn,
      pricesIncludeVat: original.pricesIncludeVat,
      fx: original.fx === null ? null : { rate: original.fx.rate, quantity: original.fx.quantity },
      paymentRounding: "none",
    });
    // The original's rates, not those in force today (VatMath rates by the tax point given).
    return { lines, totals, pricesIncludeVat: original.pricesIncludeVat };
  });

const buildCreditedLine = (
  line: LineRecord,
  quantity: BigDecimal.BigDecimal,
  unitPrice: BigDecimal.BigDecimal,
  quantityOmitted: boolean,
): Omit<LineRecord, "id"> => {
  const keepUnitless = line.quantity === null && quantityOmitted;
  const { id: _id, ...rest } = line;
  return {
    ...rest,
    quantity: keepUnitless ? null : BigDecimal.normalize(quantity),
    unitPrice: BigDecimal.normalize(keepUnitless ? neg(unitPrice) : unitPrice),
    amount: quantity.pipe(BigDecimal.multiply(unitPrice), BigDecimal.normalize),
    itemPrice: null,
  };
};

/**
 * D7: every Credit Note bucket component is zero or of the opposite sign to the uncredited
 * remainder and at most its size; a bucket the original lacks has nothing to credit.
 */
const withinRemainder = (
  remaining: ReadonlyArray<VatBucket>,
  credit: ReadonlyArray<VatBucket>,
): boolean => {
  const byKey = new Map(EffectArray.map(remaining, (b) => [bucketKey(b), b]));
  const fits = (c: BigDecimal.BigDecimal, r: BigDecimal.BigDecimal | undefined) => {
    if (BigDecimal.isZero(c)) return true;
    if (r === undefined || BigDecimal.isZero(r)) return false;
    return (
      BigDecimal.sign(c) === -BigDecimal.sign(r) &&
      c.pipe(BigDecimal.abs, BigDecimal.isLessThanOrEqualTo(BigDecimal.abs(r)))
    );
  };
  return EffectArray.every(credit, (c) => {
    const r = byKey.get(bucketKey(c));
    return (
      fits(c.base, r?.base) &&
      fits(c.vat, r?.vat) &&
      fits(c.gross, r?.gross) &&
      (c.vatCzk === null || fits(c.vatCzk, r?.vatCzk ?? undefined))
    );
  });
};

const linksOf = (row: DocumentRecord, relation: DocumentRecord["links"][number]["relation"]) =>
  EffectArray.map(
    EffectArray.filter(row.links, (l) => l.relation === relation),
    (l) => l.id,
  );

const activeDeduction = (finalInvoice: DocumentRecord | null, id: DocumentId) =>
  finalInvoice !== null &&
  finalInvoice.status === "issued" &&
  finalInvoice.settlement !== "credited" &&
  EffectArray.some(finalInvoice.lines, (l) => l.deducts === id)
    ? finalInvoice
    : null;

/**
 * Loads (`lock`: row-locks) the document to credit, S4 order: a Payment Tax Document's
 * Proforma first. Returns the Final Invoice that still deducts the PTD, if any.
 */
export const loadForCredit = Effect.fn("loadForCredit")(function* (
  workspaceId: DocumentRecord["workspaceId"],
  id: DocumentId,
  lock: boolean,
  expectedRevision?: number,
) {
  const repo = yield* DocumentsRepo;
  const read = (docId: DocumentId) =>
    lock ? repo.lock(workspaceId, docId) : repo.get(workspaceId, docId);
  const peek = yield* repo.get(workspaceId, id);
  const proformaId =
    peek.kind === "payment_tax_document" ? linksOf(peek, "advance_of")[0] : undefined;
  const proforma = proformaId === undefined ? null : yield* read(proformaId);
  const row = yield* read(id);
  if (expectedRevision !== undefined) yield* checkRevision(row, expectedRevision);
  const finalId = proforma === null ? undefined : linksOf(proforma, "final_invoice_for")[0];
  const finalInvoice = finalId === undefined ? null : yield* repo.get(workspaceId, finalId);
  const deductedBy = activeDeduction(finalInvoice, id);
  return { row, deductedBy, proforma };
});

/** A partial credit closes whole-unit rounding only when no bucket or deduction remains. */
const closePartialRounding = (
  original: DocumentRecord,
  earlier: ReadonlyArray<DocumentRecord>,
  remaining: ReadonlyArray<VatBucket>,
  partial: CreditSpec,
): CreditSpec => {
  const after = mergeBuckets(remaining, partial.totals.buckets);
  const closes =
    !deductionsOpen(original, earlier) &&
    EffectArray.every(
      after,
      (b) =>
        BigDecimal.isZero(b.base) &&
        BigDecimal.isZero(b.vat) &&
        BigDecimal.isZero(b.gross) &&
        (b.vatCzk === null || BigDecimal.isZero(b.vatCzk)),
    );
  return closes
    ? {
        ...partial,
        totals: withRounding(partial.totals, neg(roundingLeft([original, ...earlier]))),
      }
    : partial;
};

const planPartialCredit = Effect.fnUntraced(function* (
  original: DocumentRecord,
  earlier: ReadonlyArray<DocumentRecord>,
  remaining: ReadonlyArray<VatBucket>,
  picks: Exclude<CorrectionInput["lines"], "full">,
) {
  const partial = yield* partialSpec(original, picks);
  // Partial credits touch supply lines only, so they are capped by the uncredited supply
  // (a Final Invoice's open deductions added back): a prepaid Final Invoice stays creditable.
  // As for any invoice, its CZK VAT is the supply's CZK VAT less what earlier Credit Notes
  // stored; the supply's is converted once at the original's fixing (D8, VatMath rule 9),
  // never with the PTDs' CZK VAT at their fixings.
  const supply = deductionsOpen(original, earlier)
    ? mergeBuckets(
        VatMath.netDeductions(
          original.totals.buckets,
          EffectArray.map(deductionBucketsOf(original), negateBucket),
          original.currency,
          original.fx,
        ),
        ...EffectArray.map(earlier, (c) => c.totals.buckets),
      )
    : remaining;
  if (!withinRemainder(supply, partial.totals.buckets)) {
    return yield* exceeds(supply, original.currency);
  }
  if (
    !EffectArray.some(
      partial.totals.buckets,
      (b) => !(BigDecimal.isZero(b.gross) && BigDecimal.isZero(b.vat)),
    )
  ) {
    return yield* malformed(["lines"], "zero_effect");
  }
  return closePartialRounding(original, earlier, remaining, partial);
});

/**
 * The Credit Note `correct` would issue: state and kind checks (D5, D7, D8, D13), the input
 * checks, the spec and D7's cap. `original` is the (locked, for `correct`) stored row;
 * `deductedBy` a live Final Invoice deducting it (a PTD), which must be reversed first.
 */
const plan = Effect.fn("plan")(function* (
  original: DocumentRecord,
  deductedBy: DocumentRecord | null,
  input: CorrectionInput,
  today: IsoDate,
) {
  yield* guard(original, "correct");
  if (original.kind !== "invoice" && original.kind !== "payment_tax_document") {
    return yield* Conflict.make({ reason: "illegal_transition" });
  }
  // Nothing is left to credit (D6/D7); a deducted PTD is corrected after its Final Invoice.
  if (original.settlement === "credited" || deductedBy !== null) {
    return yield* Conflict.make({ reason: "illegal_transition" });
  }
  const { reason, correctedOn } = yield* checkInput(original, input, today);
  const earlier = yield* (yield* DocumentsRepo).getMany(
    original.workspaceId,
    linksOf(original, "corrected_by"),
  );
  const remaining = remainingBuckets(original, earlier);
  const credit =
    input.lines === "full"
      ? remainderSpec(original, earlier)
      : yield* planPartialCredit(original, earlier, remaining, input.lines);
  return { reason, correctedOn, credit };
});

const CorrectPayload = Schema.Struct({
  id: DocumentIdSchema,
  reason: Schema.String,
  lines: Schema.Union([
    Schema.Literal("full"),
    Schema.Array(
      Schema.Struct({
        line: LineIdSchema,
        quantity: Schema.optional(Schema.BigDecimal),
        unitPrice: Schema.optional(Schema.BigDecimal),
      }),
    ),
  ]),
  correctedOn: Schema.optional(IsoDateSchema),
});

/** Credit Note against an issued Invoice or Payment Tax Document (rule D7). */
export const correct = Effect.fn("correct")(
  function* (
    caller: Caller,
    id: DocumentId,
    input: CorrectionInput,
    opts?: RequestOptions & { readonly expectedRevision?: number },
  ) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "document.correct");
    return yield* withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        method: "Documents.correct",
        payload: {
          schema: CorrectPayload,
          value: {
            id,
            reason: input.reason,
            lines: input.lines,
            correctedOn: input.correctedOn,
          },
        },
        result: DocumentViewCodec,
      },
      Effect.gen(function* () {
        const { today } = yield* now;
        const source = yield* loadForCredit(workspaceId, id, true, opts?.expectedRevision);
        const { row: original, deductedBy } = source;
        const { reason, correctedOn, credit } = yield* plan(original, deductedBy, input, today);
        const { original: updated, creditNote } = yield* issueCreditNote(caller, source, {
          reason,
          issuedOn: today,
          correctedOn,
          credit,
        });
        yield* appendAudit(caller, {
          workspaceId,
          subject: { entity: "Document", id },
          action: "document.correct",
          revision: updated.revision,
          changes: [
            { path: "settlement", before: original.settlement, after: updated.settlement },
            { path: "creditNote", before: null, after: creditNote.id },
          ],
          reason,
        });
        return yield* viewOf(creditNote);
      }),
    );
  },
  (_) => orUnavailable(_),
);

/** The Credit Note `correct(id, input)` would issue, unnumbered; nothing is stored. */
export const previewCorrection = Effect.fnUntraced(
  function* (caller: Caller, id: DocumentId, input: CorrectionInput) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "document.correct");

    const { today, at } = yield* now;
    const { row: original, deductedBy } = yield* loadForCredit(workspaceId, id, false);
    const { reason, correctedOn, credit } = yield* plan(original, deductedBy, input, today);
    const lines: Array<LineRecord> = [];
    for (const l of credit.lines) lines.push({ ...l, id: yield* newId(LineIdSchema.make) });
    const cnId = yield* newId(DocumentIdSchema.make);
    const record = creditNoteRecord(
      original,
      { reason, issuedOn: today, correctedOn, credit },
      { id: cnId, number: null, seriesId: null, lines, at },
    );
    // D15: store the row and allocate from the credit-note series like correct would, then
    // roll both back.
    yield* rolledBack(
      withDraftRow(
        record,
        Effect.fnUntraced(function* () {
          const numbering = yield* NumberingSeries;
          const series = yield* numbering.resolve(workspaceId, "credit_note");
          yield* numbering.allocate({
            workspaceId,
            kind: "credit_note",
            seriesId: series.id,
            documentId: cnId,
            issuedOn: today,
          });
        }),
      ),
    );
    return yield* viewOf({
      ...record,
      revision: original.revision,
      status: "draft",
      issuedAt: null,
    });
  },
  fxDryRun,
  orUnavailable,
);
