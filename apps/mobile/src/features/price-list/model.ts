import type { WorkspaceId } from "@kvitbit/domain/contract";
import {
  CurrencyCode,
  PriceListItemId,
  PriceListItemInput,
  type PriceListItemView,
  VatTreatment,
} from "@kvitbit/domain/contract";
import {
  type LocalStoreService,
  type RecordRef,
  type RecordSyncState,
  recordIdOf,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { OverlaidRow, PendingRecord } from "../shared/use-pending-records";

export interface PriceListItemRecord {
  readonly id: PriceListItemId;
  readonly name: string;
  readonly description: string | null;
  readonly unit: string | null;
  readonly unitPrice: BigDecimal.BigDecimal;
  readonly currency: CurrencyCode;
  readonly vat: VatTreatment | null;
  readonly archived: boolean;
  readonly revision: number;
}

export interface PriceListFormState {
  readonly editingId: RecordRef<PriceListItemId> | null;
  readonly editingRevision: number | null;
  readonly queuedIntentId?: string | undefined;
  readonly name: string;
  readonly description: string;
  readonly unit: string;
  readonly unitPrice: string;
  readonly currency: CurrencyCode;
  readonly vat: VatTreatment | null;
}

export type PriceListFormErrorCode = "name_required" | "price_invalid" | "currency_invalid";

export const VAT_TREATMENTS: ReadonlyArray<VatTreatment> = [
  "standard",
  "reduced",
  "exempt_intra_eu_goods",
  "reverse_charge",
  "outside_scope",
];

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const decodeItem = Schema.decodeUnknownOption(
  Schema.Struct({
    id: PriceListItemId,
    name: Schema.String,
    description: Schema.optional(Schema.Unknown),
    unit: Schema.optional(Schema.Unknown),
    unitPrice: Schema.Union([Schema.BigDecimal, Schema.BigDecimalFromString, Schema.Finite]),
    currency: Schema.String.check(Schema.isPattern(/^[a-z]{3}$/i)),
    vat: Schema.optional(Schema.Unknown),
    archived: Schema.optional(Schema.Unknown),
    revision: Schema.Finite,
  }),
);
const decodeOptionalText = Fn.flow(
  Schema.decodeUnknownOption(Schema.String),
  Option.filter((value) => Str.trim(value) !== ""),
  Option.getOrNull,
);
const decodeVat = Schema.decodeUnknownOption(VatTreatment);

/** Parses the open Price List Item payload into the fields the screen uses. */
export const parsePriceListItem = Fn.flow(
  decodeItem,
  Option.map(
    (row): PriceListItemRecord => ({
      id: row.id,
      name: row.name,
      description: decodeOptionalText(row.description),
      unit: decodeOptionalText(row.unit),
      unitPrice: BigDecimal.isBigDecimal(row.unitPrice)
        ? row.unitPrice
        : BigDecimal.fromNumberUnsafe(row.unitPrice),
      currency: CurrencyCode.make(Str.toUpperCase(row.currency)),
      vat: Option.getOrNull(decodeVat(row.vat)),
      archived: row.archived === true,
      revision: row.revision,
    }),
  ),
  Option.getOrNull,
);

export const parsePriceListItems = (
  items: ReadonlyArray<PriceListItemView>,
): ReadonlyArray<PriceListItemRecord> =>
  Arr.flatMap(items, (item) => {
    const parsed = parsePriceListItem(item);
    return parsed === null ? [] : [parsed];
  });

/** Normalizes user decimal input (strips spaces/NBSP, converts Czech comma to dot). */
export const normalizeDecimalInput = (raw: string): string =>
  Str.replace(",", ".")(Str.replace(/[\s\u00a0]/g, "")(Str.trim(raw)));

export const emptyPriceListForm = (
  defaultCurrency: CurrencyCode = CurrencyCode.make("CZK"),
): PriceListFormState => ({
  editingId: null,
  editingRevision: null,
  name: "",
  description: "",
  unit: "",
  unitPrice: "",
  currency: defaultCurrency,
  vat: null,
});

export const priceListFormFromItem = (item: PriceListItemRecord): PriceListFormState => ({
  editingId: item.id,
  editingRevision: item.revision,
  name: item.name,
  description: item.description ?? "",
  unit: item.unit ?? "",
  unitPrice: BigDecimal.format(item.unitPrice),
  currency: item.currency,
  vat: item.vat,
});

export const validatePriceListForm = (
  form: PriceListFormState,
): Readonly<Partial<Record<string, PriceListFormErrorCode>>> => {
  const errors: Partial<Record<string, PriceListFormErrorCode>> = {};
  if (Str.trim(form.name) === "") errors["name"] = "name_required";
  const normalizedPrice = normalizeDecimalInput(form.unitPrice);
  if (!DECIMAL_RE.test(normalizedPrice)) errors["unitPrice"] = "price_invalid";
  if (!CURRENCY_RE.test(Str.toUpperCase(Str.trim(form.currency))))
    errors["currency"] = "currency_invalid";
  return errors;
};

const emptyToNull = (value: string): string | null => {
  const trimmed = Str.trim(value);
  return trimmed === "" ? null : trimmed;
};

/** Builds the `PriceListItemInput` wire payload matching core's `PriceListItemSaveInput`. */
export const buildPriceListInput = (form: PriceListFormState): PriceListItemInput =>
  PriceListItemInput.make({
    name: Str.trim(form.name),
    description: emptyToNull(form.description),
    unit: emptyToNull(form.unit),
    unitPrice: BigDecimal.fromStringUnsafe(normalizeDecimalInput(form.unitPrice)),
    currency: CurrencyCode.make(Str.toUpperCase(Str.trim(form.currency))),
    vat: form.vat,
  });

export const reloadPriceListItem = ({
  store,
  workspaceId,
  editingId,
}: {
  readonly store: Pick<LocalStoreService, "list">;
  readonly workspaceId: WorkspaceId;
  readonly editingId: PriceListItemId;
}) =>
  Effect.map(
    store.list({ collection: "priceListItems", workspaceId, query: {}, policy: "serverOnly" }),
    (listed) =>
      Option.getOrUndefined(
        Arr.findFirst(
          parsePriceListItems(listed.value),
          (item) => item.id === editingId && !item.archived,
        ),
      ),
  );

const decodePendingItem = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    description: Schema.NullOr(Schema.String),
    unit: Schema.NullOr(Schema.String),
    unitPrice: Schema.String,
    currency: CurrencyCode,
    vat: Schema.NullOr(VatTreatment),
  }),
);

export function pendingPriceListForm({ head, latest }: PendingRecord): PriceListFormState | null {
  const decoded = decodePendingItem(latest.payload);
  if (Option.isNone(decoded)) return null;
  const item = decoded.value;
  const minted = head.target === null ? recordIdOf(head) : null;
  let editingId: PriceListItemId | { readonly pendingIntentId: typeof head.id } | null = null;
  if (head.target === null) {
    editingId =
      minted !== null
        ? Option.getOrElse(Schema.decodeOption(PriceListItemId)(minted), () => ({
            pendingIntentId: head.id,
          }))
        : { pendingIntentId: head.id };
  } else if (head.target._tag === "Server") {
    editingId = Option.getOrNull(Schema.decodeOption(PriceListItemId)(head.target.id));
  }
  if (editingId === null) return null;
  return {
    ...item,
    description: item.description ?? "",
    unit: item.unit ?? "",
    editingId,
    editingRevision: head.expectedRevision,
    queuedIntentId: latest.id,
  };
}

/** One identity-stable price list row (ADR-0018 L2). */
export interface PriceListRowModel {
  /** The permanent UUIDv7 id: the React key from optimistic create through confirmation. */
  readonly id: string;
  /** What the row shows: the confirmed item with any queued input applied in place. */
  readonly item: PriceListItemRecord;
  readonly sync: RecordSyncState;
  /** The queued input to continue editing, when an intent is still pending. */
  readonly pendingForm: PriceListFormState | null;
}

const appliedForm = (item: PriceListItemRecord, form: PriceListFormState): PriceListItemRecord => ({
  ...item,
  name: form.name,
  description: form.description === "" ? null : form.description,
  unit: form.unit === "" ? null : form.unit,
  unitPrice: Option.getOrElse(BigDecimal.fromString(form.unitPrice), () => item.unitPrice),
  currency: form.currency,
  vat: form.vat,
});

const pendingOnlyItem = (id: string, form: PriceListFormState | null) =>
  Option.flatMap(Option.fromNullOr(form), (pending) =>
    Option.map(
      Schema.decodeOption(PriceListItemId)(id),
      (decoded): PriceListItemRecord =>
        appliedForm(
          {
            id: decoded,
            name: pending.name,
            description: null,
            unit: null,
            unitPrice: BigDecimal.fromBigInt(0n),
            currency: pending.currency,
            vat: pending.vat,
            archived: false,
            revision: 0,
          },
          pending,
        ),
    ),
  );

const matchesSearch = (item: PriceListItemRecord, searchText: string): boolean => {
  const query = Str.toLowerCase(Str.trim(searchText));
  return query === "" || Str.includes(query)(Str.toLowerCase(item.name));
};

// A confirmed row shows its pending edit; a pending-only create comes from its form alone.
const shownItem = (
  row: OverlaidRow<PriceListItemRecord>,
  pendingForm: PriceListFormState | null,
): Option.Option<PriceListItemRecord> => {
  if (row.record === null) return pendingOnlyItem(row.id, pendingForm);
  return Option.some(pendingForm === null ? row.record : appliedForm(row.record, pendingForm));
};

/**
 * Overlays queued price list intents on the confirmed rows: an edit decorates its row in place,
 * an offline create is a row under its permanent id. A queued create the list query would filter
 * out stays hidden only by the search text.
 */
export const priceListRows = ({
  rows,
  searchText,
}: {
  readonly rows: ReadonlyArray<OverlaidRow<PriceListItemRecord>>;
  readonly searchText: string;
}): ReadonlyArray<PriceListRowModel> =>
  Arr.filterMap(rows, (row) => {
    const pendingForm = row.pendingRecord === null ? null : pendingPriceListForm(row.pendingRecord);
    const visible = Option.filter(
      shownItem(row, pendingForm),
      (item) => row.record !== null || matchesSearch(item, searchText),
    );
    return Option.isSome(visible)
      ? Result.succeed({ id: row.id, item: visible.value, sync: row.sync, pendingForm })
      : Result.failVoid;
  });
