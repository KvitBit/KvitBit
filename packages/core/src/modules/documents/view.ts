/**
 * Record -> `DocumentView` / `DocumentSummary`. Concrete view schemas live in
 * `@kvitbit/domain/contract` and are re-exported here under their legacy core aliases.
 */

import type {
  DocumentId,
  DocumentKind,
  DocumentRelation,
  IsoDate,
  Locale,
} from "@kvitbit/domain/contract";
import {
  DocumentSummary,
  DocumentView,
  LineView,
  localizeRegisterEntry,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import { StatutoryText } from "../../engines/statutory";
import type { DocumentRecord } from "./record";
import { isOverdue } from "./record";

export {
  DocumentSummary as DocumentSummaryCodec,
  DocumentSummary as DocumentSummaryData,
  DocumentView as DocumentViewCodec,
  DocumentView as DocumentViewData,
  LineView as LineViewData,
};

export interface RelatedDocument {
  readonly relation: DocumentRelation;
  readonly id: DocumentId;
  readonly kind: DocumentKind;
  readonly number: string;
}

/** Per-read values the record does not hold. */
export interface ViewContext {
  /** Prague today, for `overdue`. */
  readonly today: IsoDate;
  /** Resolved links (numbered documents only). */
  readonly related?: ReadonlyArray<RelatedDocument>;
  /** Stage 2 (share links, deliveries) fills these. */
  readonly share?: DocumentView["share"];
  readonly deliveries?: DocumentView["deliveries"];
  /** Language of the printed texts (statutory notes); default the document's (pdf override). */
  readonly language?: Locale;
}

export const toLineView = (line: DocumentRecord["lines"][number]): LineView => ({
  id: line.id,
  item: line.item,
  description: line.description,
  quantity: line.quantity,
  unit: line.unit,
  unitPrice: line.unitPrice,
  treatment: line.treatment,
  ratePercent: line.ratePercent,
  amount: line.amount,
  deducts: line.deducts,
  deductedVat: line.deductedVat,
});

export const toView: {
  (ctx: ViewContext): (row: DocumentRecord) => DocumentView;
  (row: DocumentRecord, ctx: ViewContext): DocumentView;
} = Fn.dual(2, (row: DocumentRecord, ctx: ViewContext): DocumentView => {
  const language = ctx.language ?? row.language;
  const registerEntry = localizeRegisterEntry(row.issuer.registerEntry, language);
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    locked: row.locked,
    settlement: row.settlement,
    overdue: isOverdue(row, ctx.today),
    revision: row.revision,
    taxDocument: row.taxDocument,
    pricesIncludeVat: row.pricesIncludeVat,
    variableSymbol: row.variableSymbol ?? undefined,
    contact: row.contact,
    issuer: { ...row.issuer, registerEntry },
    dates: { issuedOn: row.issuedOn, taxableSupplyOn: row.taxableSupplyOn, dueOn: row.dueOn },
    paymentMethod: row.paymentMethod,
    lines: EffectArray.map(row.lines, toLineView),
    totals: row.totals,
    fx: row.fx,
    statutoryNotes: StatutoryText.notes({
      kind: row.kind,
      regime: row.issuer.regime,
      // Deduction lines (D8) print the advance's treatment, not a supply of their own.
      treatments: new Set(
        EffectArray.map(
          EffectArray.filter(row.lines, (l) => l.deducts === null),
          (l) => l.treatment,
        ),
      ),
      issuerRegisterEntry: registerEntry,
      language,
    }),
    // Rule D12 waits on the PaymentQr engine (core-ports 5.3, src/engines): null until it lands.
    paymentQr: null,
    related: ctx.related ?? [],
    share: ctx.share ?? null,
    deliveries: ctx.deliveries ?? [],
  };
});

export const toSummary: {
  (today: IsoDate): (row: DocumentRecord) => DocumentSummary;
  (row: DocumentRecord, today: IsoDate): DocumentSummary;
} = Fn.dual(
  2,
  (row: DocumentRecord, today: IsoDate): DocumentSummary => ({
    id: row.id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    locked: row.locked,
    settlement: row.settlement,
    overdue: isOverdue(row, today),
    revision: row.revision,
    contact: { id: row.contactId, name: row.contact.name },
    issuedOn: row.issuedOn,
    dueOn: row.dueOn,
    total: row.totals.gross,
  }),
);
