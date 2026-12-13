/**
 * Records in the palette: the device's cached rows and queued creates (`LocalStore.snapshot`)
 * as search entries, and the drill-down actions a picked record offers. Rows are open structs
 * from storage, so each is decoded to the few fields the palette shows; a row that does not
 * decode is left out rather than guessed at.
 */

import {
  ContactId,
  DocumentId,
  DocumentKind,
  DocumentSettlement,
  DocumentStatus,
  ExpenseId,
  PriceListItemId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { LocalSnapshot, PendingCreate } from "../local/store";
import { COMMANDS } from "./catalog";
import { availability } from "./context";
import { type CopyLocale, paletteText } from "./copy";
import type { Entry, Section } from "./search";
import type { Availability, CommandSpec, PaletteContext, Subject } from "./types";

/** A record the palette lists: confirmed (with a subject to act on) or a queued create. */
export type PaletteRecord =
  | { readonly _tag: "Confirmed"; readonly subject: Subject }
  | { readonly _tag: "Pending"; readonly intentId: string; readonly kind: PendingCreate["_tag"] };

const text = Schema.String.pipe(Schema.NullOr, Schema.optional);

const ContactRow = Schema.Struct({
  id: ContactId,
  name: Schema.String,
  ico: text,
  billingEmails: Schema.String.pipe(Schema.Array, Schema.optional),
  archived: Schema.optional(Schema.Boolean),
});

const DocumentRow = Schema.Struct({
  id: DocumentId,
  number: text,
  kind: Schema.optional(DocumentKind),
  status: Schema.optional(DocumentStatus),
  locked: Schema.optional(Schema.Boolean),
  settlement: Schema.optional(DocumentSettlement),
  issuedOn: text,
  contact: Schema.optional(Schema.Struct({ name: Schema.String })),
  revision: Schema.optional(Schema.Int),
});

const ExpenseRow = Schema.Struct({
  id: ExpenseId,
  supplierName: text,
  supplierDocumentNumber: text,
  issuedOn: text,
  category: text,
  tags: Schema.String.pipe(Schema.Array, Schema.optional),
  revision: Schema.optional(Schema.Int),
});

const PriceListRow = Schema.Struct({
  id: PriceListItemId,
  name: Schema.String,
  description: text,
  unit: text,
  archived: Schema.optional(Schema.Boolean),
});

const joined = (parts: ReadonlyArray<string | null | undefined>): string =>
  Arr.join(
    Arr.filter(parts, (part): part is string => part !== null && part !== undefined && part !== ""),
    " · ",
  );

interface RecordEntry {
  readonly key: string;
  readonly section: Section;
  readonly title: string;
  readonly detail: string;
  readonly keywords?: string;
  readonly record: PaletteRecord;
}

const isFocused = (record: PaletteRecord, focus: Subject | null): boolean =>
  record._tag === "Confirmed" && focus !== null && focus.id === record.subject.id;

const toEntry = (row: RecordEntry, focus: Subject | null): Entry<PaletteRecord> => ({
  key: row.key,
  section: row.section,
  title: row.title,
  alt: "",
  detail: row.detail,
  keywords: row.keywords ?? "",
  quick: false,
  context: isFocused(row.record, focus),
  value: row.record,
});

const confirmed = (subject: Subject): PaletteRecord => ({ _tag: "Confirmed", subject });

const contactRow = (row: typeof ContactRow.Type): RecordEntry => ({
  key: `contact:${row.id}`,
  section: "contacts",
  title: row.name,
  detail: joined([row.ico, ...(row.billingEmails ?? [])]),
  record: confirmed({ kind: "contact", id: row.id, archived: row.archived ?? false }),
});

const settled = (settlement: DocumentSettlement | undefined): boolean =>
  settlement === "paid" || settlement === "overpaid" || settlement === "credited";

const documentRow =
  (copy: CopyLocale) =>
  (row: typeof DocumentRow.Type): RecordEntry => ({
    key: `document:${row.id}`,
    section: "documents",
    title: row.number ?? paletteText(copy)("palette.entity.draft"),
    detail: joined([row.contact?.name, row.issuedOn]),
    record: confirmed({
      kind: "document",
      id: row.id,
      revision: row.revision ?? null,
      facts: {
        status: row.status ?? null,
        kind: row.kind ?? null,
        locked: row.locked ?? false,
        settled: settled(row.settlement),
      },
    }),
  });

const expenseRow = (row: typeof ExpenseRow.Type): RecordEntry => ({
  key: `expense:${row.id}`,
  section: "expenses",
  title: row.supplierName ?? row.supplierDocumentNumber ?? row.id,
  detail: joined([row.supplierDocumentNumber, row.issuedOn]),
  keywords: joined([row.category, ...(row.tags ?? [])]),
  record: confirmed({ kind: "expense", id: row.id, revision: row.revision ?? null }),
});

const priceListRow = (row: typeof PriceListRow.Type): RecordEntry => ({
  key: `priceListItem:${row.id}`,
  section: "priceListItems",
  title: row.name,
  detail: joined([row.description, row.unit]),
  record: confirmed({
    kind: "priceListItem",
    id: row.id,
    name: row.name,
    archived: row.archived ?? false,
  }),
});

const pendingRow =
  (copy: CopyLocale) =>
  (pending: PendingCreate): RecordEntry => {
    const record: PaletteRecord = {
      _tag: "Pending",
      intentId: pending.intentId,
      kind: pending._tag,
    };
    const detail = paletteText(copy)("palette.badge.pending");
    const key = `pending:${pending.intentId}`;
    if (pending._tag === "Document") {
      const title = paletteText(copy)("palette.entity.newDraft");
      return { key, section: "documents", title, detail, record };
    }
    const name = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }))(pending.input);
    const title = name.pipe(
      Option.map((named) => named.name),
      Option.getOrElse(() => detail),
    );
    return { key, section: "contacts", title, detail, record };
  };

const decodeRows = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  rows: ReadonlyArray<unknown>,
): ReadonlyArray<S["Type"]> => {
  const decode = Schema.decodeUnknownOption(schema);
  return Arr.getSomes(Arr.map(rows, (row) => decode(row)));
};

/** Distinct by key: overlapping cached pages list a record once. */
const distinct = (rows: ReadonlyArray<RecordEntry>): ReadonlyArray<RecordEntry> =>
  Arr.dedupeWith(rows, (a, b) => a.key === b.key);

const recordEntriesImpl = (
  snapshot: LocalSnapshot,
  options: { readonly copy: CopyLocale; readonly focus: Subject | null },
): ReadonlyArray<Entry<PaletteRecord>> =>
  Arr.map(
    distinct([
      ...Arr.map(decodeRows(ContactRow, snapshot.contacts), contactRow),
      ...Arr.map(decodeRows(DocumentRow, snapshot.documents), documentRow(options.copy)),
      ...Arr.map(decodeRows(ExpenseRow, snapshot.expenses), expenseRow),
      ...Arr.map(decodeRows(PriceListRow, snapshot.priceListItems), priceListRow),
      ...Arr.map(snapshot.pendingCreates, pendingRow(options.copy)),
    ]),
    (row) => toEntry(row, options.focus),
  );

/** Search entries for every record the device holds, in snapshot order. */
export const recordEntries: {
  (options: {
    readonly copy: CopyLocale;
    readonly focus: Subject | null;
  }): (snapshot: LocalSnapshot) => ReadonlyArray<Entry<PaletteRecord>>;
  (
    snapshot: LocalSnapshot,
    options: { readonly copy: CopyLocale; readonly focus: Subject | null },
  ): ReadonlyArray<Entry<PaletteRecord>>;
} = Fn.dual(2, recordEntriesImpl);

export interface RecordAction {
  readonly spec: CommandSpec;
  readonly availability: Exclude<Availability, { readonly _tag: "Hidden" }>;
}

const recordActionsImpl = (
  record: PaletteRecord,
  context: PaletteContext,
): ReadonlyArray<RecordAction> => {
  if (record._tag === "Pending") return [];
  const focused: PaletteContext = { ...context, subject: record.subject };
  return Arr.filterMap(COMMANDS, (spec): Result.Result<RecordAction, void> => {
    if (spec.subject !== record.subject.kind) return Result.failVoid;
    const state = availability(spec, focused);
    return state._tag === "Hidden"
      ? Result.failVoid
      : Result.succeed({ spec, availability: state });
  });
};

/**
 * The drill-down list for a picked record: its subject's commands the Member may run now, in
 * catalog order (open first). A queued create has none until the server confirms it.
 */
export const recordActions: {
  (context: PaletteContext): (record: PaletteRecord) => ReadonlyArray<RecordAction>;
  (record: PaletteRecord, context: PaletteContext): ReadonlyArray<RecordAction>;
} = Fn.dual(2, recordActionsImpl);
