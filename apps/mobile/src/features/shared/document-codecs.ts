/** Shared projections from closed `@kvitbit/domain/contract` document summaries and decimal input helpers. */
import {
  type CurrencyCode,
  type DocumentId,
  type DocumentKind,
  type DocumentSettlement,
  type DocumentStatus,
  DocumentSummary,
  type IsoDate,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** Parses user-typed decimal text (accepts `.` or `,`, ignores spaces). */
export const parseDecimalInput = (raw: string): BigDecimal.BigDecimal | null => {
  const normalized = Str.replace(",", ".")(Str.replace(/\s+/g, "")(raw));
  if (normalized === "" || normalized === "-" || normalized === "." || normalized === "-.") {
    return null;
  }
  const parsed = BigDecimal.fromString(normalized);
  return Option.isSome(parsed) ? parsed.value : null;
};

export type DocumentSummaryView = DocumentSummary;

export const parseDocumentSummary = (raw: DocumentSummary): DocumentSummaryView => raw;

export interface DashboardDocument {
  readonly id: DocumentId;
  readonly kind: DocumentKind;
  readonly number: string | null;
  readonly status: DocumentStatus;
  readonly locked: boolean;
  readonly settlement: DocumentSettlement;
  readonly overdue: boolean;
  readonly contactName: string;
  readonly issuedOn: IsoDate;
  readonly dueOn: IsoDate;
  readonly total: { readonly amount: BigDecimal.BigDecimal; readonly currency: CurrencyCode };
}

const decodeDocumentSummary = Schema.decodeUnknownOption(DocumentSummary);

export const parseDocumentSummaries = (
  items: ReadonlyArray<unknown>,
): ReadonlyArray<DashboardDocument> =>
  Arr.flatMap(items, (item) => {
    const decoded = decodeDocumentSummary(item);
    if (decoded._tag === "None") return [];
    const row = decoded.value;
    return [
      {
        id: row.id,
        kind: row.kind,
        number: row.number,
        status: row.status,
        locked: row.locked,
        settlement: row.settlement,
        overdue: row.overdue,
        contactName: row.contact.name,
        issuedOn: row.issuedOn,
        dueOn: row.dueOn,
        total: {
          amount: row.total.amount,
          currency: row.total.currency,
        },
      },
    ];
  });
