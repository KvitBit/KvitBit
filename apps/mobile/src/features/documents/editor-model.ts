import * as Fn from "effect/Function";
/**
 * Pure document editor state, contact/price-list defaults, live VAT/FX calculation via
 * `@kvitbit/ui-port/view-models`, validation, and API payload builders.
 */

import {
  type BankAccountId,
  type ContactId,
  CurrencyCode,
  type DocumentInput,
  type DocumentKind,
  type DocumentPatch,
  type DocumentView,
  type FxRateView,
  IsoDate,
  type LineInput,
  type Locale,
  type NumberingSeriesId,
  type NumberingSeriesView,
  type PaymentMethod,
  type PriceListItemId,
  type Role,
  type TaxRegime,
  type VatTreatment,
} from "@kvitbit/domain/contract";
import { resolveBilling } from "@kvitbit/domain/engines";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import {
  calculate,
  type FxRate,
  type LivePreview,
  type PreviewLine,
  roleCan,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import {
  addDaysIso,
  type BankAccountOption,
  type ContactOption,
  decimalToInputString,
  type PriceListOption,
  parseContactSnapshot,
  parseDecimalInput,
  parseIssuerSnapshot,
  parseLineView,
  todayIsoPrague,
  type WorkspaceDefaultsView,
} from "./codecs";
import type { TemplateSeed } from "./template-import";

export type EditableDocumentKind = "invoice" | "proforma";

export interface EditorLineDraft {
  readonly key: string;
  readonly itemId: PriceListItemId | null;
  readonly description: string;
  readonly quantity: string;
  readonly unit: string;
  readonly unitPrice: string;
  readonly treatment: VatTreatment;
}

export interface EditorDraft {
  readonly kind: EditableDocumentKind;
  readonly contactId: ContactId | null;
  readonly currency: CurrencyCode;
  readonly issuedOn: string;
  readonly taxableSupplyOn: string;
  readonly dueOn: string;
  readonly language: Locale | null;
  readonly seriesId: NumberingSeriesId | null;
  readonly bankAccountId: BankAccountId | null;
  readonly paymentMethod: PaymentMethod;
  readonly pricesIncludeVat: boolean | null;
  readonly variableSymbol: string;
  readonly orderNumber: string;
  readonly note: string;
  readonly fxMode: "cnb" | "manual";
  readonly manualFxRate: string;
  readonly manualFxQuantity: string;
  readonly refreshParties: boolean;
  readonly overrideNumber: string;
  readonly lines: ReadonlyArray<EditorLineDraft>;
}

export const COMMON_CURRENCIES = Arr.map(["CZK", "EUR", "USD", "GBP", "PLN"], (currency) =>
  CurrencyCode.make(currency),
);

export const PAYMENT_METHODS: ReadonlyArray<PaymentMethod> = [
  "bank_transfer",
  "cash",
  "card",
  "other",
];

export const VAT_TREATMENTS: ReadonlyArray<VatTreatment> = [
  "standard",
  "reduced",
  "exempt_intra_eu_goods",
  "reverse_charge",
  "outside_scope",
];

let lineSeq = 0;
const nextLineKey = (): string => `line-${++lineSeq}`;

export const defaultTreatmentForRegime = (regime: TaxRegime): VatTreatment =>
  regime === "vat_payer" ? "standard" : "outside_scope";

export const createEmptyLine = (treatment: VatTreatment = "standard"): EditorLineDraft => ({
  key: nextLineKey(),
  itemId: null,
  description: "",
  quantity: "1",
  unit: "",
  unitPrice: "",
  treatment,
});

export const matchingBankAccounts: {
  (
    bankAccounts: ReadonlyArray<BankAccountOption>,
    currency: CurrencyCode,
  ): ReadonlyArray<BankAccountOption>;
  (
    currency: CurrencyCode,
  ): (bankAccounts: ReadonlyArray<BankAccountOption>) => ReadonlyArray<BankAccountOption>;
} = Fn.dual(
  2,
  (
    bankAccounts: ReadonlyArray<BankAccountOption>,
    currency: CurrencyCode,
  ): ReadonlyArray<BankAccountOption> =>
    Arr.filter(bankAccounts, (b) => Str.toUpperCase(b.currency) === Str.toUpperCase(currency)),
);

export const defaultBankAccountId: {
  (bankAccounts: ReadonlyArray<BankAccountOption>, currency: CurrencyCode): BankAccountId | null;
  (
    currency: CurrencyCode,
  ): (bankAccounts: ReadonlyArray<BankAccountOption>) => BankAccountId | null;
} = Fn.dual(
  2,
  (
    bankAccounts: ReadonlyArray<BankAccountOption>,
    currency: CurrencyCode,
  ): BankAccountId | null => {
    const matching = matchingBankAccounts(bankAccounts, currency);
    return (
      (Option.getOrUndefined(Arr.findFirst(matching, (b) => b.isDefault)) ?? matching[0])?.id ??
      null
    );
  },
);

export const matchingSeries: {
  (
    seriesList: ReadonlyArray<NumberingSeriesView>,
    kind: DocumentKind,
  ): ReadonlyArray<NumberingSeriesView>;
  (
    kind: DocumentKind,
  ): (seriesList: ReadonlyArray<NumberingSeriesView>) => ReadonlyArray<NumberingSeriesView>;
} = Fn.dual(
  2,
  (
    seriesList: ReadonlyArray<NumberingSeriesView>,
    kind: DocumentKind,
  ): ReadonlyArray<NumberingSeriesView> => Arr.filter(seriesList, (s) => s.kind === kind),
);

const defaultSeriesId = (
  seriesList: ReadonlyArray<NumberingSeriesView>,
  kind: DocumentKind,
  preferred?: NumberingSeriesId,
): NumberingSeriesId | null => {
  const list = matchingSeries(seriesList, kind);
  if (preferred !== undefined && Arr.some(list, (s) => s.id === preferred)) return preferred;
  return (Option.getOrUndefined(Arr.findFirst(list, (s) => s.isDefault)) ?? list[0])?.id ?? null;
};

export const draftForNew = (params: {
  readonly kind: EditableDocumentKind;
  readonly workspaceDefaults: WorkspaceDefaultsView;
  readonly contact?: ContactOption | null;
  readonly bankAccounts: ReadonlyArray<BankAccountOption>;
  readonly seriesList: ReadonlyArray<NumberingSeriesView>;
  readonly today?: IsoDate;
}): EditorDraft => {
  const today = params.today ?? todayIsoPrague();
  const ws = params.workspaceDefaults;
  const billing = resolveBilling({
    kind: params.kind,
    contact: params.contact?.defaults,
    workspace: {
      currency: ws.currency,
      language: ws.language,
      dueDays: ws.dueDays,
      paymentMethod: ws.paymentMethod,
      seriesByKind: ws.preferredSeriesByKind,
      defaultNote: ws.note,
    },
  });
  const currency = billing.currency.value;
  return {
    kind: params.kind,
    contactId: params.contact?.id ?? null,
    currency,
    issuedOn: today,
    taxableSupplyOn: today,
    dueOn: addDaysIso(today, billing.dueDays.value),
    language: billing.language.value,
    seriesId: defaultSeriesId(params.seriesList, params.kind, billing.series.value ?? undefined),
    bankAccountId: defaultBankAccountId(params.bankAccounts, currency),
    paymentMethod: billing.paymentMethod.value,
    pricesIncludeVat: false,
    variableSymbol: "",
    orderNumber: "",
    note: billing.note.value,
    fxMode: "cnb",
    manualFxRate: "",
    manualFxQuantity: "1",
    refreshParties: false,
    overrideNumber: "",
    lines: [createEmptyLine(defaultTreatmentForRegime(ws.taxRegime))],
  };
};

/** Reconstructs an unnumbered local draft from its queued create payload. */
export const draftFromPendingInput: {
  (
    input: DocumentInput,
    params: {
      readonly workspaceDefaults: WorkspaceDefaultsView;
      readonly contact: ContactOption | null;
      readonly bankAccounts: ReadonlyArray<BankAccountOption>;
      readonly seriesList: ReadonlyArray<NumberingSeriesView>;
    },
  ): EditorDraft;
  (params: {
    readonly workspaceDefaults: WorkspaceDefaultsView;
    readonly contact: ContactOption | null;
    readonly bankAccounts: ReadonlyArray<BankAccountOption>;
    readonly seriesList: ReadonlyArray<NumberingSeriesView>;
  }): (input: DocumentInput) => EditorDraft;
} = Fn.dual(2, (input: DocumentInput, params) => {
  const base = draftForNew({
    kind: input.kind,
    workspaceDefaults: params.workspaceDefaults,
    contact: params.contact,
    bankAccounts: params.bankAccounts,
    seriesList: params.seriesList,
  });
  const issuedOn = input.issuedOn ?? base.issuedOn;
  const dueOn =
    input.due === undefined
      ? base.dueOn
      : "on" in input.due
        ? input.due.on
        : addDaysIso(issuedOn, input.due.inDays);
  return {
    ...base,
    contactId: input.contact,
    currency: input.currency ?? base.currency,
    issuedOn,
    taxableSupplyOn: input.taxableSupplyOn ?? issuedOn,
    dueOn,
    language: input.language ?? base.language,
    seriesId: input.series ?? base.seriesId,
    bankAccountId: input.bankAccount ?? base.bankAccountId,
    paymentMethod: input.paymentMethod ?? base.paymentMethod,
    pricesIncludeVat: input.pricesIncludeVat ?? base.pricesIncludeVat,
    variableSymbol: input.variableSymbol ?? "",
    orderNumber: input.orderNumber ?? "",
    note: input.note ?? "",
    fxMode: input.fx === undefined ? "cnb" : "manual",
    manualFxRate: input.fx === undefined ? "" : decimalToInputString(input.fx.manual.rate),
    manualFxQuantity: input.fx === undefined ? "1" : String(input.fx.manual.quantity),
    refreshParties: false,
    overrideNumber: "",
    lines: Arr.map(input.lines, (line) => {
      const empty = createEmptyLine(
        line.vat ?? defaultTreatmentForRegime(params.workspaceDefaults.taxRegime),
      );
      const quantity = line.quantity ?? BigDecimal.fromBigInt(1n);
      const unitPrice = line.unitPrice ?? BigDecimal.fromBigInt(0n);
      return {
        ...empty,
        itemId: line.item ?? null,
        description: line.description ?? "",
        quantity: decimalToInputString(quantity),
        unit: line.unit ?? "",
        unitPrice: decimalToInputString(unitPrice),
      };
    }),
  };
});

/** The queued draft patch excludes number and party refresh fields until server confirmation. */
export const buildPendingDocumentPatch: {
  (draft: EditorDraft, baseline: EditorDraft): DocumentPatch;
  (baseline: EditorDraft): (draft: EditorDraft) => DocumentPatch;
} = Fn.dual(2, (draft: EditorDraft, baseline: EditorDraft): DocumentPatch => {
  const changed: ChangedEditorField = (field) => draft[field] !== baseline[field];
  const patch: Types.Mutable<DocumentPatch> = {
    ...patchDocumentContent(draft, changed),
    ...patchDocumentSettings(draft, changed, true),
    ...documentMetadata(draft, baseline),
  };
  if (changed("paymentMethod")) patch.paymentMethod = draft.paymentMethod;
  const fxChange = fxChangeForPatch(draft, changed, buildFxOverride(draft));
  if (fxChange !== undefined) patch.fx = fxChange;
  return patch;
});

export const draftFromDocument: {
  (
    doc: DocumentView,
    params: {
      readonly workspaceDefaults: WorkspaceDefaultsView;
      readonly bankAccounts: ReadonlyArray<BankAccountOption>;
      readonly seriesList: ReadonlyArray<NumberingSeriesView>;
      readonly duplicate?: boolean;
      readonly importedSeed?: TemplateSeed | null;
      readonly today?: IsoDate;
    },
  ): EditorDraft;
  (params: {
    readonly workspaceDefaults: WorkspaceDefaultsView;
    readonly bankAccounts: ReadonlyArray<BankAccountOption>;
    readonly seriesList: ReadonlyArray<NumberingSeriesView>;
    readonly duplicate?: boolean;
    readonly importedSeed?: TemplateSeed | null;
    readonly today?: IsoDate;
  }): (doc: DocumentView) => EditorDraft;
} = Fn.dual(
  2,
  (
    doc: DocumentView,
    params: {
      readonly workspaceDefaults: WorkspaceDefaultsView;
      readonly bankAccounts: ReadonlyArray<BankAccountOption>;
      readonly seriesList: ReadonlyArray<NumberingSeriesView>;
      readonly duplicate?: boolean;
      readonly importedSeed?: TemplateSeed | null;
      readonly today?: IsoDate;
    },
  ): EditorDraft => {
    const contact = parseContactSnapshot(doc.contact);
    const issuer = parseIssuerSnapshot(doc.issuer);
    const lines = Arr.map(doc.lines, (raw) => {
      const line = parseLineView(raw);
      return {
        key: nextLineKey(),
        itemId: line.item,
        description: line.description,
        quantity: decimalToInputString(line.quantity),
        unit: line.unit ?? "",
        unitPrice: decimalToInputString(line.unitPrice),
        treatment: line.treatment,
      };
    });
    const kind: EditableDocumentKind = doc.kind === "proforma" ? "proforma" : "invoice";
    const currency = doc.totals.gross.currency;
    const today = params.today ?? todayIsoPrague();
    const isDuplicate = params.duplicate === true;
    // DocumentView omits these persisted terms. Defaults are suitable only for a new copy.
    const stored = params.importedSeed ?? undefined;
    return {
      kind,
      contactId: contact.contactId,
      currency,
      issuedOn: isDuplicate ? today : doc.dates.issuedOn,
      taxableSupplyOn: isDuplicate ? today : (doc.dates.taxableSupplyOn ?? doc.dates.issuedOn),
      dueOn: isDuplicate ? addDaysIso(today, params.workspaceDefaults.dueDays) : doc.dates.dueOn,
      language: stored?.language ?? (isDuplicate ? params.workspaceDefaults.language : null),
      seriesId:
        stored?.series ??
        (isDuplicate && stored === undefined
          ? defaultSeriesId(
              params.seriesList,
              kind,
              params.workspaceDefaults.preferredSeriesByKind[kind],
            )
          : null),
      bankAccountId:
        issuer.bankAccount?.id ??
        stored?.bankAccount ??
        (isDuplicate ? defaultBankAccountId(params.bankAccounts, currency) : null),
      paymentMethod: doc.paymentMethod,
      pricesIncludeVat: stored?.pricesIncludeVat ?? (isDuplicate ? false : null),
      variableSymbol: stored?.variableSymbol ?? "",
      orderNumber: stored?.orderNumber ?? "",
      note: stored?.note ?? "",
      fxMode: doc.fx?.source === "manual" ? "manual" : "cnb",
      manualFxRate: doc.fx !== null ? decimalToInputString(doc.fx.rate) : "",
      manualFxQuantity: doc.fx !== null ? String(doc.fx.quantity) : "1",
      refreshParties: false,
      overrideNumber: doc.number ?? "",
      lines:
        lines.length > 0
          ? lines
          : [createEmptyLine(defaultTreatmentForRegime(params.workspaceDefaults.taxRegime))],
    };
  },
);

export const applyContactDefaults: {
  (
    draft: EditorDraft,
    contact: ContactOption,
    workspaceDefaults: WorkspaceDefaultsView,
    bankAccounts: ReadonlyArray<BankAccountOption>,
    seriesList: ReadonlyArray<NumberingSeriesView>,
  ): EditorDraft;
  (
    contact: ContactOption,
    workspaceDefaults: WorkspaceDefaultsView,
    bankAccounts: ReadonlyArray<BankAccountOption>,
    seriesList: ReadonlyArray<NumberingSeriesView>,
  ): (draft: EditorDraft) => EditorDraft;
} = Fn.dual(
  5,
  (
    draft: EditorDraft,
    contact: ContactOption,
    workspaceDefaults: WorkspaceDefaultsView,
    bankAccounts: ReadonlyArray<BankAccountOption>,
    seriesList: ReadonlyArray<NumberingSeriesView>,
  ): EditorDraft => {
    const cd = contact.defaults;
    const billing = resolveBilling({
      kind: draft.kind,
      contact: cd,
      workspace: {
        currency: workspaceDefaults.currency,
        dueDays: workspaceDefaults.dueDays,
        seriesByKind: workspaceDefaults.preferredSeriesByKind,
      },
    });
    const currency = billing.currency.value;
    return {
      ...draft,
      contactId: contact.id,
      currency,
      language: cd.language ?? draft.language,
      paymentMethod: cd.paymentMethod ?? draft.paymentMethod,
      dueOn:
        parseIsoDate(draft.issuedOn) !== undefined
          ? addDaysIso(draft.issuedOn, billing.dueDays.value)
          : draft.dueOn,
      bankAccountId: defaultBankAccountId(bankAccounts, currency),
      seriesId:
        defaultSeriesId(seriesList, draft.kind, billing.series.value ?? undefined) ??
        draft.seriesId,
      note: draft.note === "" && cd.defaultNote !== undefined ? cd.defaultNote : draft.note,
    };
  },
);

export const applyPriceListItem: {
  (
    draft: EditorDraft,
    lineKey: string,
    item: PriceListOption,
    taxRegime: TaxRegime,
  ): { readonly draft: EditorDraft; readonly currencyMismatch: CurrencyCode | null };
  (
    lineKey: string,
    item: PriceListOption,
    taxRegime: TaxRegime,
  ): (draft: EditorDraft) => {
    readonly draft: EditorDraft;
    readonly currencyMismatch: CurrencyCode | null;
  };
} = Fn.dual(
  4,
  (
    draft: EditorDraft,
    lineKey: string,
    item: PriceListOption,
    taxRegime: TaxRegime,
  ): { readonly draft: EditorDraft; readonly currencyMismatch: CurrencyCode | null } => {
    const mismatch =
      Str.toUpperCase(item.currency) !== Str.toUpperCase(draft.currency) ? item.currency : null;
    const treatment = item.vat !== null ? item.vat : defaultTreatmentForRegime(taxRegime);
    const nextLines = Arr.map(draft.lines, (line) =>
      line.key !== lineKey
        ? line
        : {
            ...line,
            itemId: item.id,
            description:
              (item.description ?? "") !== "" ? `${item.name} — ${item.description}` : item.name,
            unit: item.unit ?? "",
            unitPrice: decimalToInputString(item.unitPrice),
            treatment,
          },
    );
    return {
      draft: { ...draft, lines: nextLines },
      currencyMismatch: mismatch,
    };
  },
);

// --- Live preview via @kvitbit/ui-port/view-models ----------------------------------------------

const resolvePreviewFx = (draft: EditorDraft, cnbFx: FxRateView | null): FxRate | null => {
  if (Str.toUpperCase(draft.currency) === "CZK") return null;
  if (draft.fxMode === "manual") {
    const rate = parseDecimalInput(draft.manualFxRate);
    const qty = Number.parseInt(Str.trim(draft.manualFxQuantity), 10);
    if (rate === null || !Number.isInteger(qty) || qty <= 0) return null;
    return { rate, quantity: qty };
  }
  if (cnbFx === null) return null;
  return { rate: cnbFx.rate, quantity: cnbFx.quantity };
};

export const computeLivePreview: {
  (
    draft: EditorDraft,
    taxRegime: TaxRegime,
    paymentRounding: "none" | "whole_unit",
    cnbFx: FxRateView | null,
  ): LivePreview | null;
  (
    taxRegime: TaxRegime,
    paymentRounding: "none" | "whole_unit",
    cnbFx: FxRateView | null,
  ): (draft: EditorDraft) => LivePreview | null;
} = Fn.dual(
  4,
  (
    draft: EditorDraft,
    taxRegime: TaxRegime,
    paymentRounding: "none" | "whole_unit",
    cnbFx: FxRateView | null,
  ): LivePreview | null => {
    if (taxRegime === "vat_payer" && draft.pricesIncludeVat === null) return null;
    const readDate = Schema.decodeUnknownOption(IsoDate);
    const taxPoint =
      Option.getOrUndefined(readDate(draft.taxableSupplyOn)) ??
      Option.getOrUndefined(readDate(draft.issuedOn)) ??
      todayIsoPrague();
    const previewLines: PreviewLine[] = Arr.map(draft.lines, (line) => ({
      quantity: parseDecimalInput(line.quantity) ?? BigDecimal.fromBigInt(0n),
      unitPrice: parseDecimalInput(line.unitPrice) ?? BigDecimal.fromBigInt(0n),
      treatment: line.treatment,
    }));
    const result = calculate({
      lines: previewLines,
      currency: draft.currency,
      taxPoint,
      pricesIncludeVat: draft.pricesIncludeVat ?? false,
      fx: resolvePreviewFx(draft, cnbFx),
      paymentRounding,
      direction: "outgoing",
      taxRegime,
      kind: draft.kind,
    });
    return Result.isSuccess(result) ? result.success : null;
  },
);

// --- Validation & payload builders --------------------------------------------------------------

export interface EditorValidation {
  readonly contact?: string;
  readonly issuedOn?: string;
  readonly taxableSupplyOn?: string;
  readonly dueOn?: string;
  readonly fx?: string;
  readonly lines: Readonly<Record<string, string>>;
  readonly hasErrors: boolean;
}

interface EditorValidationMessages {
  readonly contactRequired: string;
  readonly invalidDate: string;
  readonly dueBeforeIssue: string;
  readonly invalidLine: string;
  readonly invalidFx: string;
}

type EditorFieldErrors = Types.Mutable<Omit<EditorValidation, "lines" | "hasErrors">>;

function validateEditorDates(
  draft: EditorDraft,
  messages: EditorValidationMessages,
  errors: EditorFieldErrors,
) {
  if (parseIsoDate(draft.issuedOn) === undefined) errors.issuedOn = messages.invalidDate;
  if (Str.trim(draft.taxableSupplyOn) !== "" && parseIsoDate(draft.taxableSupplyOn) === undefined) {
    errors.taxableSupplyOn = messages.invalidDate;
  }
  if (parseIsoDate(draft.dueOn) === undefined) {
    errors.dueOn = messages.invalidDate;
  } else if (errors.issuedOn === undefined && draft.dueOn < draft.issuedOn) {
    errors.dueOn = messages.dueBeforeIssue;
  }
}

function invalidEditorFx(draft: EditorDraft): boolean {
  if (Str.toUpperCase(draft.currency) === "CZK" || draft.fxMode !== "manual") return false;
  const rate = parseDecimalInput(draft.manualFxRate);
  const qty = Number.parseInt(Str.trim(draft.manualFxQuantity), 10);
  return (
    rate === null ||
    BigDecimal.isLessThanOrEqualTo(rate, BigDecimal.fromBigInt(0n)) ||
    !Number.isInteger(qty) ||
    qty <= 0
  );
}

function validateEditorLines(lines: EditorDraft["lines"], message: string) {
  const errors: Record<string, string> = {};
  for (const line of lines) {
    const qty = parseDecimalInput(line.quantity);
    const price = parseDecimalInput(line.unitPrice);
    if (
      Str.trim(line.description) === "" ||
      qty === null ||
      BigDecimal.isLessThanOrEqualTo(qty, BigDecimal.fromBigInt(0n)) ||
      price === null
    ) {
      errors[line.key] = message;
    }
  }
  return errors;
}

export const validateEditorDraft: {
  (draft: EditorDraft, messages: EditorValidationMessages): EditorValidation;
  (messages: EditorValidationMessages): (draft: EditorDraft) => EditorValidation;
} = Fn.dual(2, (draft: EditorDraft, messages: EditorValidationMessages): EditorValidation => {
  const fields: EditorFieldErrors = {};
  if (draft.contactId === null) fields.contact = messages.contactRequired;
  validateEditorDates(draft, messages, fields);
  if (invalidEditorFx(draft)) fields.fx = messages.invalidFx;
  const lines = validateEditorLines(draft.lines, messages.invalidLine);
  const hasErrors =
    EffectRecord.keys<string, string>(fields).length > 0 ||
    draft.lines.length === 0 ||
    EffectRecord.keys(lines).length > 0;

  return { lines, hasErrors, ...fields };
});

const toLineInputs = (lines: ReadonlyArray<EditorLineDraft>): [LineInput, ...LineInput[]] => {
  const mapped = Arr.map(lines, (line): LineInput => {
    const qty = parseDecimalInput(line.quantity) ?? BigDecimal.fromBigInt(1n);
    const price = parseDecimalInput(line.unitPrice) ?? BigDecimal.fromBigInt(0n);
    const input: Types.Mutable<LineInput> = {
      description: Str.trim(line.description),
      quantity: qty,
      unitPrice: price,
      vat: line.treatment,
    };
    if (line.itemId !== null) input.item = line.itemId;
    const unit = Str.trim(line.unit);
    if (unit !== "") input.unit = unit;
    return input;
  });
  return [Option.getOrThrow(Arr.head(mapped)), ...Arr.drop(mapped, 1)];
};

const buildFxOverride = (draft: EditorDraft) => {
  if (Str.toUpperCase(draft.currency) === "CZK") return;
  if (draft.fxMode !== "manual") return;
  const rate = parseDecimalInput(draft.manualFxRate);
  const quantity = Number.parseInt(Str.trim(draft.manualFxQuantity), 10);
  if (rate === null || !Number.isInteger(quantity) || quantity <= 0) return;
  return { manual: { rate, quantity } } as const;
};

function documentMetadata(draft: EditorDraft, baseline?: EditorDraft) {
  const metadata: Types.Mutable<Pick<DocumentInput, "variableSymbol" | "orderNumber" | "note">> =
    {};
  const variableSymbol = Str.trim(draft.variableSymbol);
  const orderNumber = Str.trim(draft.orderNumber);
  const note = Str.trim(draft.note);
  if (draft.variableSymbol !== baseline?.variableSymbol && variableSymbol !== "") {
    metadata.variableSymbol = variableSymbol;
  }
  if (draft.orderNumber !== baseline?.orderNumber && orderNumber !== "") {
    metadata.orderNumber = orderNumber;
  }
  if (draft.note !== baseline?.note && note !== "") metadata.note = note;
  return metadata;
}

export const buildDocumentInput = (draft: EditorDraft): DocumentInput => {
  const fx = buildFxOverride(draft);
  const input: Types.Mutable<DocumentInput> = {
    kind: draft.kind,
    contact: Option.getOrThrow(Option.fromNullOr(draft.contactId)),
    lines: toLineInputs(draft.lines),
    currency: draft.currency,
    issuedOn: IsoDate.make(draft.issuedOn),
    due: { on: IsoDate.make(draft.dueOn) },
    paymentMethod: draft.paymentMethod,
  };
  if (Str.trim(draft.taxableSupplyOn) !== "")
    input.taxableSupplyOn = IsoDate.make(draft.taxableSupplyOn);
  if (draft.language !== null) input.language = draft.language;
  if (draft.seriesId !== null) input.series = draft.seriesId;
  if (draft.bankAccountId !== null) input.bankAccount = draft.bankAccountId;
  if (draft.pricesIncludeVat !== null) input.pricesIncludeVat = draft.pricesIncludeVat;
  const payload = { ...input, ...documentMetadata(draft) };
  if (fx !== undefined) payload.fx = fx;
  return payload;
};

type ChangedEditorField = (field: keyof EditorDraft) => boolean;

function patchDocumentContent(draft: EditorDraft, changed: ChangedEditorField) {
  const patch: Types.Mutable<
    Pick<DocumentPatch, "contact" | "lines" | "currency" | "issuedOn" | "taxableSupplyOn" | "due">
  > = {};
  if (changed("contactId") && draft.contactId !== null) patch.contact = draft.contactId;
  if (changed("lines")) patch.lines = toLineInputs(draft.lines);
  if (changed("currency")) patch.currency = draft.currency;
  if (changed("issuedOn")) patch.issuedOn = IsoDate.make(draft.issuedOn);
  if (changed("taxableSupplyOn") && Str.trim(draft.taxableSupplyOn) !== "") {
    patch.taxableSupplyOn = IsoDate.make(draft.taxableSupplyOn);
  }
  if (changed("dueOn")) patch.due = { on: IsoDate.make(draft.dueOn) };
  return patch;
}

function patchDocumentSettings(draft: EditorDraft, changed: ChangedEditorField, isDraft: boolean) {
  const patch: Types.Mutable<
    Pick<DocumentPatch, "language" | "series" | "bankAccount" | "pricesIncludeVat">
  > = {};
  if (changed("language") && draft.language !== null) patch.language = draft.language;
  if (isDraft && changed("seriesId") && draft.seriesId !== null) patch.series = draft.seriesId;
  if (changed("bankAccountId") && draft.bankAccountId !== null) {
    patch.bankAccount = draft.bankAccountId;
  }
  if (changed("pricesIncludeVat") && draft.pricesIncludeVat !== null) {
    patch.pricesIncludeVat = draft.pricesIncludeVat;
  }
  return patch;
}

function numberOverrideForPatch(draft: EditorDraft, original: DocumentView, role: Role) {
  const number = Str.trim(draft.overrideNumber);
  if (original.status === "draft" || !roleCan(role, "document.overrideNumber")) return;
  if (number !== "" && number !== (original.number ?? "")) return number;
}

function fxChangeForPatch(
  draft: EditorDraft,
  changed: ChangedEditorField,
  override: ReturnType<typeof buildFxOverride>,
) {
  const fxChanged =
    changed("currency") ||
    changed("fxMode") ||
    (draft.fxMode === "manual" && (changed("manualFxRate") || changed("manualFxQuantity")));
  if (!fxChanged || Str.toUpperCase(draft.currency) === "CZK") return;
  return draft.fxMode === "manual" ? (override ?? null) : null;
}

export const buildDocumentPatch: {
  (draft: EditorDraft, baseline: EditorDraft, original: DocumentView, role: Role): DocumentPatch;
  (
    baseline: EditorDraft,
    original: DocumentView,
    role: Role,
  ): (draft: EditorDraft) => DocumentPatch;
} = Fn.dual(
  4,
  (
    draft: EditorDraft,
    baseline: EditorDraft,
    original: DocumentView,
    role: Role,
  ): DocumentPatch => {
    const fx = buildFxOverride(draft);
    const number = numberOverrideForPatch(draft, original, role);
    const changed: ChangedEditorField = (field) => draft[field] !== baseline[field];
    const patch: Types.Mutable<DocumentPatch> = {
      ...patchDocumentContent(draft, changed),
      ...patchDocumentSettings(draft, changed, original.status === "draft"),
      ...documentMetadata(draft, baseline),
    };
    if (changed("paymentMethod")) patch.paymentMethod = draft.paymentMethod;
    const fxChange = fxChangeForPatch(draft, changed, fx);
    if (fxChange !== undefined) patch.fx = fxChange;
    if (number !== undefined) patch.number = number;
    if (changed("refreshParties") && draft.refreshParties) patch.refreshParties = true;
    return patch;
  },
);
