/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Reports page panel for EPO tax exports (DPHDP3, DPHKH1, DPHSHV, DPFDP7): pick the form, period
 * and filing details, preview core's summary and checks, then download the XML for MOJE daně.
 * Core computes every figure and check; this panel only collects the query and renders the view.
 */
import { UiSchema, View } from "@effect/ui";
import { TaxExportXmlBytes } from "@kvitbit/api-contract";
import {
  compatibleWorkplace,
  IncomeExpenseMode,
  IsoDate,
  isCorrectiveFiling,
  TAX_FILING_TYPES,
  type TaxExportProfileUse,
  TaxExportView,
  type TaxExportWarning,
  TaxFilingDefaults,
  TaxFilingType,
  TaxForm,
  TaxOfficeCode,
  TaxSubjectType,
  type TaxSummaryLine,
  type WorkspaceId,
  workplaceOffice,
} from "@kvitbit/domain/contract";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { Format } from "@kvitbit/ui-port";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { Failure, lookupStrict, request, settle } from "../../app/api";
import { saveBytes } from "../../app/browser";
import { browserCommand, type PageCommand } from "../../app/commands";
import { copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import {
  canExportTaxProfile,
  canManageWorkspaceSettings,
  type MessageHandlers,
  type PageContext,
  type PageReturn,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import { workplaceOptions } from "../../app/tax-workplaces";
import { readTextFile } from "../../app/text-file";
import { TaxExportPrefs, taxExportPrefsKey, ViewerPreferences } from "../../app/viewer-preferences";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Mono,
  Segmented,
  SelectField,
  TextArea,
  TextField,
} from "../../ui/kit";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { apiCommand, dateText, enumLabel } from "./shared";

type Tr = ReturnType<typeof translator>;

/** Tax Profile notes on a DPFDP7 preview; `{path}` is Settings → Tax profile in catalog words. */
const profileText = copy({
  cs: {
    applied: "Daňový profil použit",
    edit: "Výchozí údaje pro podání nastavíte v {path}",
    missing: "Rodinu, slevy, odpočty a zálohy doplníte v {path}",
  },
  en: {
    applied: "Tax profile applied",
    edit: "Set filing defaults in {path}",
    missing: "Add family, deductions and advances in {path}",
  },
  pl: {
    applied: "Zastosowano profil podatkowy",
    edit: "Ustaw domyślne dane deklaracji w {path}",
    missing: "Rodzinę, ulgi, odliczenia i zaliczki dodasz w {path}",
  },
  sk: {
    applied: "Daňový profil použitý",
    edit: "Predvolené údaje pre podanie nastavíte v {path}",
    missing: "Rodinu, zľavy, odpočty a preddavky doplníte v {path}",
  },
  uk: {
    applied: "Податковий профіль застосовано",
    edit: "Налаштуйте типові дані декларації в {path}",
    missing: "Сім’ю, знижки, відрахування та аванси додайте в {path}",
  },
  vi: {
    applied: "Đã áp dụng hồ sơ thuế",
    edit: "Đặt thông tin mặc định cho tờ khai trong {path}",
    missing: "Thêm gia đình, khoản giảm trừ và tạm nộp trong {path}",
  },
});

const defaultFilingType = (form: TaxForm): TaxFilingType => TAX_FILING_TYPES[form][0] ?? "B";

/** Corrective inputs per form; core rejects one sent where it does not apply (not_applicable). */
type CorrectiveField =
  | "discoveredOn"
  | "callReference"
  | "reason"
  | "previousFilings"
  | "lastKnown";
const CORRECTIVE_FIELDS: Readonly<Record<TaxForm, ReadonlyArray<CorrectiveField>>> = {
  DPHDP3: ["discoveredOn", "reason", "previousFilings"],
  DPHKH1: ["discoveredOn", "callReference"],
  DPHSHV: ["previousFilings"],
  DPFDP7: ["discoveredOn", "reason", "lastKnown"],
};
const CALL_REFERENCE = /^\d{1,8}\/\d{2}\/\d{4}-\d{5}-\d{6}$/u;
/** Whole CZK as the DPFDP7 XSD takes them: up to 14 digits; only the tax may be negative. */
const WHOLE_CZK = /^\d{1,14}$/u;
const SIGNED_CZK = /^-?\d{1,14}$/u;
const REASON_MAX = 4000;
const PREVIOUS_FILINGS_MAX = 12;
const PREVIOUS_FILING_BYTES = 512 * 1024;

/** Legal persons file the control statement monthly (core: monthly_for_legal_person). */
const monthlyOnly = (model: Pick<Model, "form" | "subjectType">): boolean =>
  model.form === "DPHKH1" && model.subjectType === "P";

/** The Invalid reasons core reports for a tax export query, each with its own copy. */
const INVALID_REASONS = [
  "out_of_range",
  "month_or_quarter",
  "yearly_form",
  "four_digits",
  "not_supported",
  "monthly_for_legal_person",
  "natural_person_form",
  "tax_export_blocked",
  "not_applicable",
  "call_reference_format",
  "too_long",
] as const;

const MOJE_DANE_URL = "https://mojedane.gov.cz";
const WORKPLACE = /^[0-9]{4}$/u;
const PERIOD_MONTHS = 24;
const PERIOD_QUARTERS = 8;
const INCOME_YEARS = 5;

const Cadence = Schema.Literals(["month", "quarter"]);
type Cadence = typeof Cadence.Type;

/** What a subsequent control statement answers: reasons the filer found, or a tax office call. */
const KhTrigger = Schema.Literals(["discovered", "call"]);

const CorrectiveInputs = Schema.Struct({
  /** `YYYY-MM-DD` from the date input, `""` when empty. */
  discoveredOn: Schema.String,
  callReference: Schema.String,
  reason: Schema.String,
  lastKnownTax: Schema.String,
  lastKnownLoss: Schema.String,
});
type CorrectiveInputs = typeof CorrectiveInputs.Type;
const CorrectiveInput = Schema.Literals([
  "discoveredOn",
  "callReference",
  "reason",
  "lastKnownTax",
  "lastKnownLoss",
]);

const ReadFiling = Schema.Struct({ name: Schema.String, text: Schema.String });
const PreviousFiling = Schema.Struct({ id: Schema.Int, ...ReadFiling.fields });
/** A chosen file set the panel refused: unreadable, over the size limit, or too many files. */
const FilingError = Schema.Struct({
  reason: Schema.Literals(["unreadable", "too_large", "too_many"]),
  name: Schema.String,
});
type FilingError = typeof FilingError.Type;

export const Model = Schema.Struct({
  form: TaxForm,
  cadence: Cadence,
  /** `YYYY-MM` or `YYYY-Qn` for the VAT forms. */
  vatPeriod: Schema.String,
  incomeYear: Schema.Int,
  office: Schema.NullOr(TaxOfficeCode),
  workplace: Schema.String,
  /** Null until chosen: the server then takes it from the business's legal form. */
  subjectType: Schema.NullOr(TaxSubjectType),
  filingType: TaxFilingType,
  expenseMode: IncomeExpenseMode,
  /** Set once restored from prefs or edited; the Tax Profile prefill then leaves the input alone. */
  workplaceChosen: Schema.Boolean,
  subjectTypeChosen: Schema.Boolean,
  workspaceDefaults: Schema.Boolean,
  expenseModeChosen: Schema.Boolean,
  /** One-shot: the first DPFDP7 preview's Tax Profile defaults filled the unchosen inputs. */
  profilePrefilled: Schema.Boolean,
  /** Corrective filing inputs: kept across filing type changes, sent only where they apply. */
  corrective: CorrectiveInputs,
  khTrigger: KhTrigger,
  /** Earlier EPO files in the order added; held in memory only, never in prefs. */
  previousFilings: Schema.Array(PreviousFiling),
  /** The next file id; it also re-keys the file input so the same file can be picked again. */
  nextFilingId: Schema.Int,
  /** Bumped when the form changes, so a read started for the old form is dropped. */
  filingEpoch: Schema.Int,
  filingError: Schema.NullOr(FilingError),
  showErrors: Schema.Boolean,
  preview: Remote.remoteSchema(TaxExportView),
  /** The query the preview answers; a preview for other settings is hidden. */
  previewKey: Schema.NullOr(Schema.String),
  downloading: Schema.Boolean,
  downloadError: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedDefaults: { defaults: TaxFilingDefaults },
  RestoredPrefs: { prefs: Schema.NullOr(TaxExportPrefs) },
  ChangedForm: { form: TaxForm },
  ChangedCadence: { cadence: Cadence },
  ChangedVatPeriod: { period: Schema.String },
  ChangedIncomeYear: { year: Schema.Int },
  ChangedOffice: { office: TaxOfficeCode },
  ChangedWorkplace: { workplace: Schema.String },
  ChangedSubjectType: { subjectType: Schema.NullOr(TaxSubjectType) },
  ChangedFilingType: { filingType: TaxFilingType },
  ChangedExpenseMode: { expenseMode: IncomeExpenseMode },
  ChangedKhTrigger: { trigger: KhTrigger },
  ChangedCorrective: { field: CorrectiveInput, value: Schema.String },
  AddedPreviousFilings: { files: Schema.Array(Schema.instanceOf(File)) },
  ReadPreviousFilings: { epoch: Schema.Int, files: Schema.Array(ReadFiling) },
  FailedPreviousFilings: { epoch: Schema.Int, name: Schema.String },
  RemovedPreviousFiling: { id: Schema.Int },
  SubmittedPreview: {},
  FocusedOffice: {},
  LoadedPreview: { seq: Remote.Seq, result: TaxExportView },
  FailedPreview: { seq: Remote.Seq, failure: Failure },
  RequestedDownload: {},
  CompletedDownload: {},
  FailedDownload: { failure: Failure },
});
export type Message = typeof Message.Type;

// --- Periods ----------------------------------------------------------------------------------

interface Month {
  readonly year: number;
  readonly month: number;
}

const todayMonth = (today: string): Month => {
  const [year = "1970", month = "1"] = Str.split(today, "-");
  return { year: Number(year), month: Number(month) };
};

const monthsBack = ({ year, month }: Month, back: number): Month => {
  const index = year * 12 + (month - 1) - back;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
};

const monthValue = ({ year, month }: Month): string =>
  `${year}-${Str.padStart(2, "0")(`${month}`)}`;
const quarterValue = ({ year, month }: Month): string => `${year}-Q${Math.ceil(month / 3)}`;

const defaultVatPeriod = (today: string, cadence: Cadence): string => {
  const now = todayMonth(today);
  return cadence === "month"
    ? monthValue(monthsBack(now, 1))
    : quarterValue(monthsBack(now, ((now.month - 1) % 3) + 1));
};

/** `YYYY-MM` → month, `YYYY-Qn` → quarter. */
const parseVatPeriod = (
  period: string,
): { readonly year: number; readonly month?: number; readonly quarter?: number } => {
  const [year = "", part = ""] = Str.split(period, "-");
  return Str.startsWith("Q")(part)
    ? { year: Number(year), quarter: Number(Str.slice(1)(part)) }
    : { year: Number(year), month: Number(part) };
};

const vatPeriodOptions = (locale: PageContext["locale"], today: string, cadence: Cadence) => {
  const now = todayMonth(today);
  return cadence === "month"
    ? Arr.makeBy(PERIOD_MONTHS, (back) => {
        const value = monthValue(monthsBack(now, back));
        return { value, label: Format.formatMonth(locale, value) };
      })
    : Arr.makeBy(PERIOD_QUARTERS, (back) => {
        const month = monthsBack(now, back * 3);
        return {
          value: quarterValue(month),
          label: `${translator(locale).t("reports.tax.quarterOption", {
            quarter: Math.ceil(month.month / 3),
          })} ${month.year}`,
        };
      });
};

const incomeYearOptions = (today: string) =>
  Arr.makeBy(INCOME_YEARS, (back) => {
    const year = todayMonth(today).year - back;
    return { value: `${year}`, label: `${year}` };
  });

// --- Query ------------------------------------------------------------------------------------

interface TaxQuery {
  readonly year: number;
  readonly month?: number;
  readonly quarter?: number;
  readonly office: TaxOfficeCode;
  readonly workplace?: string | undefined;
  readonly subjectType?: TaxSubjectType | undefined;
  readonly filingType: TaxFilingType;
  readonly expenseMode?: IncomeExpenseMode;
  readonly discoveredOn?: IsoDate | undefined;
  readonly callReference?: string | undefined;
  readonly reason?: string | undefined;
  readonly previousFilings?: ReadonlyArray<string> | undefined;
  readonly lastKnownTax?: number | undefined;
  readonly lastKnownLoss?: number | undefined;
}

const workplaceValid = (workplace: string): boolean =>
  workplace === "" || WORKPLACE.test(workplace);

/** The corrective inputs the form and filing type take; a control statement takes one trigger. */
const correctiveFields = (
  model: Pick<Model, "form" | "filingType" | "khTrigger">,
): ReadonlyArray<CorrectiveField> => {
  if (!isCorrectiveFiling(model.filingType)) return [];
  const fields = CORRECTIVE_FIELDS[model.form];
  if (model.form !== "DPHKH1") return fields;
  const unused = model.khTrigger === "call" ? "discoveredOn" : "callReference";
  return Arr.filter(fields, (field) => field !== unused);
};

const decodeIsoDate = Schema.is(IsoDate);

const filled = (value: string): string | undefined => {
  const trimmed = Str.trim(value);
  return trimmed === "" ? undefined : trimmed;
};

const callReferenceValid = (value: string): boolean => {
  const reference = filled(value);
  return reference === undefined || CALL_REFERENCE.test(reference);
};

const wholeCzkValid = (value: string, pattern: RegExp): boolean => {
  const amount = filled(value);
  return amount === undefined || pattern.test(amount);
};

const dateValid = (value: string): boolean => {
  const date = filled(value);
  return date === undefined || decodeIsoDate(date);
};

const wholeCzkOf = (value: string): number | undefined => {
  const amount = filled(value);
  return amount === undefined ? undefined : Number(amount);
};

type CorrectiveIssue = keyof CorrectiveInputs;

/** The applicable corrective inputs the panel can already tell core would reject. */
const correctiveIssues = (model: Model): ReadonlyArray<CorrectiveIssue> => {
  const inputs = model.corrective;
  const checks: ReadonlyArray<readonly [CorrectiveIssue, CorrectiveField, boolean]> = [
    ["discoveredOn", "discoveredOn", dateValid(inputs.discoveredOn)],
    ["callReference", "callReference", callReferenceValid(inputs.callReference)],
    ["reason", "reason", (filled(inputs.reason)?.length ?? 0) <= REASON_MAX],
    ["lastKnownTax", "lastKnown", wholeCzkValid(inputs.lastKnownTax, SIGNED_CZK)],
    ["lastKnownLoss", "lastKnown", wholeCzkValid(inputs.lastKnownLoss, WHOLE_CZK)],
  ];
  const fields = correctiveFields(model);
  return Arr.flatMap(checks, ([issue, field, valid]) =>
    valid || !Arr.contains(fields, field) ? [] : [issue],
  );
};

/** Only the corrective fields that apply; the rest stay undefined and are never sent. */
const correctiveOf = (model: Model) => {
  const fields = correctiveFields(model);
  const when = <A,>(field: CorrectiveField, value: A): A | undefined =>
    Arr.contains(fields, field) ? value : undefined;
  const inputs = model.corrective;
  const discoveredOn = Str.trim(inputs.discoveredOn);
  return {
    discoveredOn: when("discoveredOn", decodeIsoDate(discoveredOn) ? discoveredOn : undefined),
    callReference: when("callReference", filled(inputs.callReference)),
    reason: when("reason", filled(inputs.reason)),
    previousFilings: when(
      "previousFilings",
      Arr.isReadonlyArrayNonEmpty(model.previousFilings)
        ? Arr.map(model.previousFilings, (file) => file.text)
        : undefined,
    ),
    lastKnownTax: when("lastKnown", wholeCzkOf(inputs.lastKnownTax)),
    lastKnownLoss: when("lastKnown", wholeCzkOf(inputs.lastKnownLoss)),
  };
};

/** The typed client writes an unset optional field as `null`; the body leaves it out instead. */
const definedOnly = <A extends object>(value: A): A => {
  const result = { ...value };
  for (const [key, field] of Rec.toEntries(value)) {
    if (field === undefined) Reflect.deleteProperty(result, key);
  }
  return result;
};

/** The request for the current settings, or null while a field is invalid. */
const queryOf = (model: Model): TaxQuery | null => {
  if (model.office === null || !workplaceValid(model.workplace)) return null;
  if (Arr.isReadonlyArrayNonEmpty(correctiveIssues(model))) return null;
  const shared = {
    office: model.office,
    filingType: model.filingType,
    workplace:
      model.workplace === "" && !(model.form === "DPFDP7" && model.workplaceChosen)
        ? undefined
        : model.workplace,
    ...correctiveOf(model),
  };
  return definedOnly(
    model.form === "DPFDP7"
      ? { ...shared, year: model.incomeYear, expenseMode: model.expenseMode }
      : {
          ...shared,
          ...parseVatPeriod(model.vatPeriod),
          subjectType: model.subjectType ?? undefined,
        },
  );
};

const searchOf = (query: TaxQuery): string => {
  const fields: ReadonlyArray<readonly [string, string | number | undefined]> = [
    ["year", query.year],
    ["month", query.month],
    ["quarter", query.quarter],
    ["office", query.office],
    ["workplace", query.workplace],
    ["subjectType", query.subjectType],
    ["filingType", query.filingType],
    ["expenseMode", query.expenseMode],
    ["discoveredOn", query.discoveredOn],
    ["callReference", query.callReference],
    ["reason", query.reason],
    ["lastKnownTax", query.lastKnownTax],
    ["lastKnownLoss", query.lastKnownLoss],
  ];
  return new URLSearchParams(
    Arr.flatMap(fields, ([key, value]) =>
      value === undefined ? [] : [[key, `${value}`] as const],
    ),
  ).toString();
};

/** Identifies the settings a preview answers; previous files count by id, not by their text. */
const keyOf = (model: Model, query: TaxQuery): string => {
  const files =
    query.previousFilings === undefined
      ? ""
      : `#${Arr.join(
          Arr.map(model.previousFilings, (file) => `${file.id}`),
          ",",
        )}`;
  return `${model.form}?${searchOf(query)}${files}`;
};

// --- Commands ---------------------------------------------------------------------------------

const restorePrefsCommand = (ctx: PageContext, workspaceId: WorkspaceId): PageCommand<Message> => {
  const key = taxExportPrefsKey({ session: ctx.session, workspaceId });
  const local = Effect.flatMap(ViewerPreferences, (vp) =>
    Effect.map(vp.readTaxExport(key), (prefs): Message => Message.RestoredPrefs({ prefs })),
  );
  const restore = canExportTaxProfile(ctx)
    ? lookupStrict({ kind: "taxDefaults", workspaceId, policy: "networkFirst" }).pipe(
        Effect.map((defaults): Message => Message.LoadedDefaults({ defaults })),
        Effect.catch((error) =>
          Effect.logWarning("Tax defaults lookup failed; restoring local preferences", error).pipe(
            Effect.andThen(local),
          ),
        ),
      )
    : local;
  return apiCommand(Message, "TaxExportRestorePrefs", restore);
};

const previewCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly prefsKey: string;
  readonly model: Model;
  readonly query: TaxQuery;
  readonly seq: number;
}): PageCommand<Message> =>
  apiCommand(
    Message,
    "TaxExportPreview",
    (input.model.workspaceDefaults
      ? Effect.void
      : Effect.flatMap(ViewerPreferences, (vp) =>
          vp.writeTaxExport({
            key: input.prefsKey,
            prefs: {
              office: input.query.office,
              workplace: input.model.workplace,
              subjectType: input.model.subjectType,
            },
          }),
        )
    ).pipe(
      Effect.andThen(
        request(
          (client) =>
            client.reports.taxExportPreview({
              params: { workspaceId: input.workspaceId, form: input.model.form },
              payload: input.query,
            }),
          (result): Message => Message.LoadedPreview({ seq: input.seq, result }),
          (failure): Message => Message.FailedPreview({ seq: input.seq, failure }),
        ),
      ),
    ),
  );

const focusOfficeCommand = (): PageCommand<Message> =>
  browserCommand(
    "TaxExportFocusOffice",
    Effect.sync(() => {
      globalThis.document?.getElementById("tax-export-office")?.querySelector("button")?.focus();
      return Message.FocusedOffice();
    }),
  );

/** Reads the chosen EPO files in their declared encoding; the first unreadable one fails the batch. */
const readFilingsCommand = (epoch: number, files: ReadonlyArray<File>): PageCommand<Message> =>
  browserCommand(
    "TaxExportReadFilings",
    Effect.forEach(
      files,
      (file) =>
        readTextFile(file).pipe(
          Effect.map(({ name, content }) => ({ name, text: content })),
          Effect.catch((error) =>
            Effect.logWarning("Previous filing could not be read", error).pipe(
              Effect.andThen(Effect.fail(file.name)),
            ),
          ),
        ),
      { concurrency: 1 },
    ).pipe(
      Effect.match({
        onSuccess: (read): Message => Message.ReadPreviousFilings({ epoch, files: read }),
        onFailure: (name): Message => Message.FailedPreviousFilings({ epoch, name }),
      }),
    ),
  );

// --- State ------------------------------------------------------------------------------------

export const init = (ctx: PageContext): PageReturn<Model, Message> => {
  const workspaceId = ctx.workspace?.id;
  return {
    model: {
      form: "DPHDP3",
      cadence: "month",
      vatPeriod: defaultVatPeriod(ctx.today, "month"),
      incomeYear: todayMonth(ctx.today).year - 1,
      office: null,
      workplace: "",
      subjectType: null,
      filingType: defaultFilingType("DPHDP3"),
      expenseMode: "flat_60",
      workplaceChosen: false,
      subjectTypeChosen: false,
      workspaceDefaults: false,
      expenseModeChosen: false,
      profilePrefilled: false,
      corrective: {
        discoveredOn: "",
        callReference: "",
        reason: "",
        lastKnownTax: "",
        lastKnownLoss: "",
      },
      khTrigger: "discovered",
      previousFilings: [],
      nextFilingId: 1,
      filingEpoch: 0,
      filingError: null,
      showErrors: false,
      preview: Remote.idle,
      previewKey: null,
      downloading: false,
      downloadError: null,
    },
    commands: workspaceId === undefined ? [] : [restorePrefsCommand(ctx, workspaceId)],
  };
};

/** Settings edits clear the download error; the preview hides itself once its key differs. */
const edit = (model: Model, patch: Partial<Model>): PageReturn<Model, Message> => ({
  model: { ...model, ...patch, downloadError: null },
});

const reasonOf = (issue: Failure["issues"][number]) => {
  const reason = issue.text.params?.["reason"];
  return Arr.findFirst(INVALID_REASONS, (known) => known === reason);
};

/** Core's Invalid reason in the panel's own words, else the generic failure copy. */
const failureText = (tr: Tr, failure: Failure): string =>
  Option.match(Arr.findFirst(failure.issues, reasonOf), {
    onNone: () => textOf(tr, failure.text),
    onSome: (reason) => tr.t(`reports.tax.invalid.${reason}`),
  });

/** Switches a quarterly control statement of a legal person to the default month. */
const fitCadence = (
  result: PageReturn<Model, Message>,
  today: string,
): PageReturn<Model, Message> =>
  monthlyOnly(result.model) && result.model.cadence === "quarter"
    ? {
        ...result,
        model: { ...result.model, cadence: "month", vatPeriod: defaultVatPeriod(today, "month") },
      }
    : result;

const submitPreview = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const workspaceId = ctx.workspace?.id;
  const query = queryOf(model);
  if (query === null) {
    return {
      model: { ...model, showErrors: true },
      commands: model.office === null ? [focusOfficeCommand()] : [],
    };
  }
  if (workspaceId === undefined) return { model };
  const preview = Remote.load(model.preview);
  return {
    model: {
      ...model,
      showErrors: false,
      preview,
      previewKey: keyOf(model, query),
      downloadError: null,
    },
    commands: [
      previewCommand({
        workspaceId,
        prefsKey: taxExportPrefsKey({ session: ctx.session, workspaceId }),
        model,
        query,
        seq: Remote.seqOf(preview),
      }),
    ],
  };
};

/** Only a settled preview: while a new one loads, the old figures belong to other settings. */
const currentPreview = (model: Model): TaxExportView | undefined => {
  const query = queryOf(model);
  return query !== null &&
    model.previewKey === keyOf(model, query) &&
    model.preview._tag === "Loaded"
    ? model.preview.data
    : undefined;
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(
  3,
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
    Message.match(message, {
      LoadedDefaults: ({ defaults }) => fitCadence(loadDefaults(model, defaults), ctx.today),
      RestoredPrefs: ({ prefs }) => fitCadence(restorePrefs(model, prefs), ctx.today),
      ChangedForm: ({ form }) => changeForm(model, form, ctx.today),
      ChangedCadence: ({ cadence }) =>
        edit(model, { cadence, vatPeriod: defaultVatPeriod(ctx.today, cadence) }),
      ChangedVatPeriod: ({ period }) => edit(model, { vatPeriod: period }),
      ChangedIncomeYear: ({ year }) => edit(model, { incomeYear: year }),
      ChangedOffice: ({ office }) =>
        office === model.office
          ? { model }
          : edit(model, { office, workplace: "", workplaceChosen: model.office !== null }),
      ChangedWorkplace: ({ workplace }) =>
        edit(model, { workplace: Str.trim(workplace), workplaceChosen: true }),
      ChangedSubjectType: ({ subjectType }) =>
        fitCadence(edit(model, { subjectType, subjectTypeChosen: true }), ctx.today),
      ChangedFilingType: ({ filingType }) => edit(model, { filingType }),
      ChangedExpenseMode: ({ expenseMode }) =>
        edit(model, { expenseMode, expenseModeChosen: true }),
      ChangedKhTrigger: ({ trigger }) => edit(model, { khTrigger: trigger }),
      ChangedCorrective: ({ field, value }) =>
        edit(model, { corrective: { ...model.corrective, [field]: value } }),
      AddedPreviousFilings: ({ files }) => addFilings(model, files),
      ReadPreviousFilings: ({ epoch, files }) =>
        epoch === model.filingEpoch ? appendFilings(model, files) : { model },
      FailedPreviousFilings: ({ epoch, name }) =>
        epoch === model.filingEpoch
          ? refuseFilings(model, { reason: "unreadable", name })
          : { model },
      RemovedPreviousFiling: ({ id }) =>
        edit(model, {
          previousFilings: Arr.filter(model.previousFilings, (file) => file.id !== id),
          filingError: null,
        }),
      SubmittedPreview: () => submitPreview(model, ctx),
      FocusedOffice: () => ({ model }),
      LoadedPreview: ({ seq, result }) =>
        prefillFromProfile({ ...model, preview: Remote.succeed(model.preview, seq, result) }, ctx),
      FailedPreview: ({ seq, failure }) => ({
        model: { ...model, preview: Remote.fail(model.preview, seq, failure) },
      }),
      RequestedDownload: () => requestDownload(model, ctx),
      CompletedDownload: () => ({
        model: { ...model, downloading: false },
        outMessage: Intent_.toast(translator(ctx.locale).t("reports.tax.downloaded"), "info"),
      }),
      FailedDownload: ({ failure }) => ({
        model: {
          ...model,
          downloading: false,
          downloadError: failureText(translator(ctx.locale), failure),
        },
      }),
    } satisfies MessageHandlers<Message, PageReturn<Model, Message>>),
);

/**
 * POSTs the settings through the typed client (the earlier EPO files ride in the body, so the
 * store's same-origin `site` refuses it) and saves the XML under the name the preview reported.
 */
const downloadCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly form: TaxForm;
  readonly query: TaxQuery;
  readonly filename: string;
}): PageCommand<Message> =>
  apiCommand(
    Message,
    "TaxExportDownload",
    LocalStore.pipe(
      Effect.flatMap((store) =>
        store.online((client) =>
          client.reports
            .taxExport({
              params: { workspaceId: input.workspaceId, form: input.form },
              payload: input.query,
            })
            .pipe(Effect.flatMap(Stream.mkUint8Array)),
        ),
      ),
      Effect.flatMap((bytes) =>
        saveBytes({
          bytes,
          filename: input.filename,
          contentType: TaxExportXmlBytes.contentType,
        }),
      ),
      settle(
        (): Message => Message.CompletedDownload(),
        (failure): Message => Message.FailedDownload({ failure }),
      ),
    ),
  );

const requestDownload = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const workspaceId = ctx.workspace?.id;
  const query = queryOf(model);
  const result = currentPreview(model);
  if (workspaceId === undefined || query === null || result === undefined) return { model };
  if (result.blocked || model.downloading) return { model };
  return {
    model: { ...model, downloading: true, downloadError: null },
    commands: [
      downloadCommand({ workspaceId, form: model.form, query, filename: result.filename }),
    ],
  };
};

// Previous files belong to one form and never carry over to another.
const changeForm = (model: Model, form: TaxForm, today: string) =>
  fitCadence(
    edit(model, {
      form,
      filingType: defaultFilingType(form),
      previousFilings: [],
      filingEpoch: model.filingEpoch + 1,
      filingError: null,
    }),
    today,
  );

const loadDefaults = (model: Model, defaults: TaxFilingDefaults): PageReturn<Model, Message> => {
  // A slow read must never retarget an edited filing or invalidate a preview already in flight.
  if (model.previewKey !== null) return { model: { ...model, workspaceDefaults: true } };
  return edit(model, {
    workspaceDefaults: true,
    office:
      model.office ?? defaults.officeCode ?? workplaceOffice(defaults.workplaceCode ?? "") ?? null,
    workplace:
      model.office !== null || model.workplaceChosen
        ? model.workplace
        : (compatibleWorkplace({ office: defaults.officeCode, code: defaults.workplaceCode }) ??
          ""),
    subjectType: model.subjectTypeChosen ? model.subjectType : (defaults.subjectType ?? null),
    expenseMode: model.expenseModeChosen
      ? model.expenseMode
      : (defaults.defaultExpenseMode ?? model.expenseMode),
  });
};

const restorePrefs = (model: Model, prefs: TaxExportPrefs | null): PageReturn<Model, Message> =>
  // A choice made before storage answered wins over the stored one.
  prefs === null || model.office !== null
    ? { model }
    : {
        model: {
          ...model,
          ...prefs,
          workplace: compatibleWorkplace({ office: prefs.office, code: prefs.workplace }) ?? "",
          subjectType: model.subjectTypeChosen ? model.subjectType : prefs.subjectType,
          workplaceChosen: prefs.workplace !== "",
        },
      };

/** The profile's workplace for an unchosen input; one the panel would reject is skipped. */
const profileWorkplace = (model: Model, profile: TaxExportProfileUse): Partial<Model> =>
  model.workplaceChosen ||
  (profile.officeCode !== undefined && profile.officeCode !== model.office) ||
  profile.workplaceCode === undefined ||
  compatibleWorkplace({ office: model.office, code: profile.workplaceCode }) === undefined ||
  !WORKPLACE.test(profile.workplaceCode)
    ? {}
    : { workplace: profile.workplaceCode };

const profileExpenseMode = (model: Model, profile: TaxExportProfileUse): Partial<Model> =>
  model.expenseModeChosen || profile.expenseMode === undefined
    ? {}
    : { expenseMode: profile.expenseMode };

/**
 * Fills unchosen DPFDP7 inputs once from the Tax Profile defaults of a current preview. The office
 * is always chosen by then (the query needs it). A changed query re-keys the preview, and the
 * expense mode changes its figures, so it is requested again; the one-shot flag stops a loop.
 */
const prefillFromProfile = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const profile = currentPreview(model)?.taxProfile;
  if (model.profilePrefilled || profile === undefined) return { model };
  const withDefaults: Model = {
    ...model,
    ...profileWorkplace(model, profile),
    ...profileExpenseMode(model, profile),
    profilePrefilled: true,
  };
  const query = queryOf(withDefaults);
  return query !== null && keyOf(withDefaults, query) !== model.previewKey
    ? submitPreview(withDefaults, ctx)
    : { model: withDefaults };
};

/** Shows why a file set was refused and clears the file input for another choice. */
const refuseFilings = (model: Model, error: FilingError): PageReturn<Model, Message> =>
  edit(model, { filingError: error, nextFilingId: model.nextFilingId + 1 });

const tooMany = (model: Model, added: number): boolean =>
  model.previousFilings.length + added > PREVIOUS_FILINGS_MAX;

/** Checks count and size before reading, so an oversized file is never loaded. */
const addFilings = (model: Model, files: ReadonlyArray<File>): PageReturn<Model, Message> => {
  if (!Arr.isReadonlyArrayNonEmpty(files)) return { model };
  if (tooMany(model, files.length)) return refuseFilings(model, { reason: "too_many", name: "" });
  return Option.match(
    Arr.findFirst(files, (file) => file.size > PREVIOUS_FILING_BYTES),
    {
      onSome: (file) => refuseFilings(model, { reason: "too_large", name: file.name }),
      onNone: () => ({
        model: { ...model, filingError: null },
        commands: [readFilingsCommand(model.filingEpoch, files)],
      }),
    },
  );
};

const appendFilings = (
  model: Model,
  files: ReadonlyArray<typeof ReadFiling.Type>,
): PageReturn<Model, Message> =>
  // Two picks read at once can pass the count check separately.
  tooMany(model, files.length)
    ? refuseFilings(model, { reason: "too_many", name: "" })
    : edit(model, {
        previousFilings: [
          ...model.previousFilings,
          ...Arr.map(files, (file, index) => ({ ...file, id: model.nextFilingId + index })),
        ],
        nextFilingId: model.nextFilingId + files.length,
      });

// --- View -------------------------------------------------------------------------------------

type Act = (message: Message) => Action;

const decodeTaxForm = Schema.is(TaxForm);
const decodeOffice = Schema.is(TaxOfficeCode);
const decodeSubjectType = Schema.is(TaxSubjectType);
const SUBJECT_TYPE_AUTO = "auto";
const decodeFilingType = Schema.is(TaxFilingType);
const decodeExpenseMode = Schema.is(IncomeExpenseMode);
const decodeCadence = Schema.is(Cadence);
const decodeKhTrigger = Schema.is(KhTrigger);

/** The control statement and EC sales list name some filing types their own way. */
const filingLabel = (tr: Tr, form: TaxForm, filingType: TaxFilingType): string => {
  if (form === "DPHKH1" && filingType === "O") return tr.t("reports.tax.filingKh.O");
  if (form === "DPHKH1" && filingType === "E") return tr.t("reports.tax.filingKh.E");
  if (form === "DPHSHV" && filingType === "N") return tr.t("reports.tax.filingSh.N");
  return enumLabel(tr, "taxFilingType", filingType);
};

const viewCadence = (model: Model, tr: Tr, act: Act): Markup =>
  monthlyOnly(model) ? (
    <p class={cn(ui.small, ui.muted)}>{tr.t("reports.tax.khMonthly")}</p>
  ) : (
    <Segmented
      label={tr.t("reports.tax.cadence")}
      selected={model.cadence}
      items={[
        { id: "month", label: tr.t("reports.tax.cadence.month") },
        { id: "quarter", label: tr.t("reports.tax.cadence.quarter") },
      ]}
      onSelect={(id) =>
        decodeCadence(id) ? act(Message.ChangedCadence({ cadence: id })) : undefined
      }
    />
  );

const viewPeriodFields = (model: Model, ctx: PageContext, tr: Tr, act: Act): Markup =>
  model.form === "DPFDP7" ? (
    <SelectField
      id={"tax-export-year"}
      label={tr.t("reports.tax.year")}
      value={`${model.incomeYear}`}
      options={incomeYearOptions(ctx.today)}
      onChange={(value) => act(Message.ChangedIncomeYear({ year: Number(value) }))}
    />
  ) : (
    <div data-slot={"field"} class={ui.field}>
      <span class={ui.fieldLabel}>{tr.t("reports.tax.cadence")}</span>
      <div class={"flex flex-col gap-2"}>
        {viewCadence(model, tr, act)}
        <SelectField
          id={"tax-export-period"}
          label={tr.t(model.cadence === "month" ? "reports.tax.month" : "reports.tax.quarter")}
          value={model.vatPeriod}
          options={vatPeriodOptions(ctx.locale, ctx.today, model.cadence)}
          onChange={(period) => act(Message.ChangedVatPeriod({ period }))}
        />
      </div>
    </div>
  );

const viewTaxpayerFields = (model: Model, tr: Tr, act: Act): ReadonlyArray<Markup> => [
  <SelectField
    id={"tax-export-office"}
    label={tr.t("reports.tax.office")}
    value={model.office ?? ""}
    options={[
      { value: "", label: tr.t("reports.tax.officePlaceholder") },
      ...Arr.map(TaxOfficeCode.literals, (office) => ({
        value: office,
        label: enumLabel(tr, "taxOffice", office),
      })),
    ]}
    error={
      model.showErrors && model.office === null ? tr.t("reports.tax.officeRequired") : undefined
    }
    onChange={(office) =>
      decodeOffice(office) ? act(Message.ChangedOffice({ office })) : undefined
    }
  />,
  <SelectField
    id={"tax-export-workplace"}
    label={tr.t("reports.tax.workplace")}
    value={model.workplace}
    options={[
      { value: "", label: tr.t("settings.taxProfile.notSet") },
      ...workplaceOptions({ office: model.office, current: model.workplace }),
    ]}
    disabled={model.office === null}
    error={
      model.showErrors && !workplaceValid(model.workplace)
        ? tr.t("reports.tax.workplaceInvalid")
        : undefined
    }
    onChange={(workplace) => act(Message.ChangedWorkplace({ workplace }))}
  />,
];

const viewFilingFields = (model: Model, tr: Tr, act: Act): ReadonlyArray<Markup> => [
  ...(model.form === "DPFDP7"
    ? [
        <SelectField
          id={"tax-export-expenses"}
          label={tr.t("reports.tax.expenseMode")}
          value={model.expenseMode}
          options={Arr.map(IncomeExpenseMode.literals, (mode) => ({
            value: mode,
            label: enumLabel(tr, "incomeExpenseMode", mode),
          }))}
          onChange={(mode) =>
            decodeExpenseMode(mode)
              ? act(Message.ChangedExpenseMode({ expenseMode: mode }))
              : undefined
          }
        />,
      ]
    : [
        <div data-slot={"field"} class={ui.field}>
          <span class={ui.fieldLabel}>{tr.t("reports.tax.subjectType")}</span>
          <Segmented
            label={tr.t("reports.tax.subjectType")}
            selected={model.subjectType ?? SUBJECT_TYPE_AUTO}
            items={[
              { id: SUBJECT_TYPE_AUTO, label: tr.t("reports.tax.subjectType.auto") },
              ...Arr.map(TaxSubjectType.literals, (type) => ({
                id: type,
                label: enumLabel(tr, "taxSubjectType", type),
              })),
            ]}
            onSelect={(id) => {
              if (id === SUBJECT_TYPE_AUTO) {
                return act(Message.ChangedSubjectType({ subjectType: null }));
              }
              return decodeSubjectType(id)
                ? act(Message.ChangedSubjectType({ subjectType: id }))
                : undefined;
            }}
          />
        </div>,
      ]),
  <SelectField
    id={"tax-export-filing"}
    label={tr.t("reports.tax.filingType")}
    value={model.filingType}
    options={Arr.map(TAX_FILING_TYPES[model.form], (type) => ({
      value: type,
      label: filingLabel(tr, model.form, type),
    }))}
    onChange={(type) =>
      decodeFilingType(type) ? act(Message.ChangedFilingType({ filingType: type })) : undefined
    }
  />,
];

interface CorrectiveView {
  readonly model: Model;
  readonly tr: Tr;
  readonly act: Act;
  readonly issues: ReadonlyArray<CorrectiveIssue>;
}

const correctiveText = (
  { model, act }: CorrectiveView,
  field: keyof CorrectiveInputs,
): { readonly value: string; readonly onInput: (value: string) => Action } => ({
  value: model.corrective[field],
  onInput: (value) => act(Message.ChangedCorrective({ field, value })),
});

const issueText = (panel: CorrectiveView, issue: CorrectiveIssue, text: string) =>
  Arr.contains(panel.issues, issue) ? text : undefined;

const viewKhTrigger = ({ model, tr, act }: CorrectiveView): Markup => (
  <div data-slot={"field"} class={cn(ui.field, "col-span-full")}>
    <span class={ui.fieldLabel}>{tr.t("reports.tax.khTrigger")}</span>
    <Segmented
      label={tr.t("reports.tax.khTrigger")}
      selected={model.khTrigger}
      items={[
        { id: "discovered", label: tr.t("reports.tax.khTrigger.discovered") },
        { id: "call", label: tr.t("reports.tax.khTrigger.call") },
      ]}
      onSelect={(id) =>
        decodeKhTrigger(id) ? act(Message.ChangedKhTrigger({ trigger: id })) : undefined
      }
    />
    <span class={ui.fieldHint}>{tr.t("reports.tax.khTriggerHint")}</span>
  </div>
);

const previousFilingsError = (tr: Tr, error: FilingError): string => {
  switch (error.reason) {
    case "unreadable":
      return tr.t("reports.tax.previousFilingsReadFailed", { name: error.name });
    case "too_large":
      return tr.t("reports.tax.previousFilingTooLarge", { name: error.name });
    case "too_many":
      return tr.t("reports.tax.previousFilingsLimit");
  }
};

const PREVIOUS_FILINGS_ID = "tax-export-previous";

const viewPreviousFilings = (panel: CorrectiveView): Markup => {
  const { model, tr, act } = panel;
  const error =
    model.filingError === null ? undefined : previousFilingsError(tr, model.filingError);
  const hintId = `${PREVIOUS_FILINGS_ID}-hint`;
  const errorId = `${PREVIOUS_FILINGS_ID}-error`;
  return (
    <div data-slot={"field"} class={cn(ui.field, "col-span-full")}>
      <span class={ui.fieldLabel} id={`${PREVIOUS_FILINGS_ID}-label`}>
        {tr.t("reports.tax.previousFilings")}
      </span>
      {/* The kit's picker look: a button-styled label over a transparent native file input. */}
      <label class="relative inline-flex w-fit rounded-control focus-within:outline-2 focus-within:outline-primary">
        <span class={buttonVariants({ size: "small" })}>
          <Icon name="upload" size={14} />
          {tr.t("reports.tax.previousFilingsAdd")}
        </span>
        <input
          class="absolute inset-0 size-full cursor-pointer opacity-0"
          id={PREVIOUS_FILINGS_ID}
          name={PREVIOUS_FILINGS_ID}
          type="file"
          aria-labelledby={`${PREVIOUS_FILINGS_ID}-label`}
          aria-describedby={error === undefined ? hintId : `${hintId} ${errorId}`}
          aria-invalid={error === undefined ? undefined : true}
          use={(builder) =>
            builder
              .key(String(model.nextFilingId))
              .attr("multiple", "")
              .attr("accept", ".xml,application/xml,text/xml")
          }
          onChange={({ files }) =>
            act(Message.AddedPreviousFilings({ files: Arr.fromIterable(files) }))
          }
        />
      </label>
      <span id={hintId} class={ui.fieldHint}>
        {tr.t(
          model.form === "DPHSHV"
            ? "reports.tax.previousFilingsHint.DPHSHV"
            : "reports.tax.previousFilingsHint.DPHDP3",
        )}
      </span>
      {error !== undefined && (
        <span class={ui.fieldError} id={errorId} role={"alert"}>
          {error}
        </span>
      )}
      {Arr.isReadonlyArrayNonEmpty(model.previousFilings) && (
        <ol class={"grid list-decimal gap-1 pl-5"} data-testid={"tax-export-previous-list"}>
          {Arr.map(model.previousFilings, (file) => (
            <li>
              <span class={cn(ui.row, ui.small)}>
                <Mono value={file.name} />
                <Button
                  label={tr.t("common.action.remove")}
                  ariaLabel={tr.t("reports.tax.previousFilingRemove", { name: file.name })}
                  variant={"ghost"}
                  small={true}
                  icon={<Icon name={"close"} size={14} />}
                  onClick={act(Message.RemovedPreviousFiling({ id: file.id }))}
                />
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

const CORRECTIVE_VIEWS: Readonly<
  Record<CorrectiveField, (panel: CorrectiveView) => ReadonlyArray<Markup>>
> = {
  discoveredOn: (panel) => [
    <TextField
      id={"tax-export-discovered"}
      label={panel.tr.t("reports.tax.discoveredOn")}
      type={"date"}
      hint={panel.tr.t("reports.tax.discoveredOnHint")}
      error={issueText(panel, "discoveredOn", panel.tr.t("reports.tax.discoveredOnInvalid"))}
      {...correctiveText(panel, "discoveredOn")}
    />,
  ],
  callReference: (panel) => [
    <TextField
      id={"tax-export-call"}
      label={panel.tr.t("reports.tax.callReference")}
      hint={panel.tr.t("reports.tax.callReferenceHint")}
      autocomplete={"off"}
      mono={true}
      error={issueText(panel, "callReference", panel.tr.t("reports.tax.callReferenceInvalid"))}
      {...correctiveText(panel, "callReference")}
    />,
  ],
  reason: (panel) => [
    <div class={"col-span-full"}>
      <TextArea
        id={"tax-export-reason"}
        label={panel.tr.t("reports.tax.reason")}
        hint={panel.tr.t("reports.tax.reasonHint")}
        error={issueText(panel, "reason", panel.tr.t("reports.tax.reasonTooLong"))}
        {...correctiveText(panel, "reason")}
      />
    </div>,
  ],
  previousFilings: (panel) => [viewPreviousFilings(panel)],
  lastKnown: (panel) => [
    <TextField
      id={"tax-export-last-tax"}
      label={panel.tr.t("reports.tax.lastKnownTax")}
      hint={panel.tr.t("reports.tax.lastKnownTaxHint")}
      autocomplete={"off"}
      error={issueText(panel, "lastKnownTax", panel.tr.t("reports.tax.wholeCzkSigned"))}
      {...correctiveText(panel, "lastKnownTax")}
    />,
    <TextField
      id={"tax-export-last-loss"}
      label={panel.tr.t("reports.tax.lastKnownLoss")}
      hint={panel.tr.t("reports.tax.lastKnownLossHint")}
      inputMode={"numeric"}
      autocomplete={"off"}
      error={issueText(panel, "lastKnownLoss", panel.tr.t("reports.tax.wholeCzk"))}
      {...correctiveText(panel, "lastKnownLoss")}
    />,
  ],
};

/** Shows the corrective inputs for D, E and N filings. */
const viewCorrective = (model: Model, tr: Tr, act: Act): Markup => {
  if (!isCorrectiveFiling(model.filingType)) return View.text("");
  const issues = model.showErrors ? correctiveIssues(model) : [];
  const panel: CorrectiveView = { model, tr, act, issues };
  return (
    <fieldset class={"m-0 min-w-0 border-0 p-0"} data-testid={"tax-export-corrective"}>
      <legend class={cn(ui.fieldLabel, "mb-3 p-0")}>{tr.t("reports.tax.corrective")}</legend>
      <div class={ui.formGrid}>
        {model.form === "DPHKH1" && viewKhTrigger(panel)}
        {Arr.flatMap(correctiveFields(model), (field) => CORRECTIVE_VIEWS[field](panel))}
      </div>
    </fieldset>
  );
};

const summaryValue = (ctx: PageContext, line: TaxSummaryLine): string => {
  if (line.amount !== undefined) {
    return Format.formatMoney(ctx.locale, line.amount);
  }
  return line.count === undefined
    ? ""
    : translator(ctx.locale).t("reports.tax.rows", { count: line.count });
};

const viewSummary = (model: Model, result: TaxExportView, ctx: PageContext, tr: Tr): Markup => (
  <div class={"grid gap-2"}>
    <h3 class={ui.fieldLabel}>{tr.t("reports.tax.summary")}</h3>
    {/* Dodatečné VAT returns state each line as the change against the previous filings. */}
    {result.form === "DPHDP3" && isCorrectiveFiling(model.filingType) && (
      <p class={cn(ui.small, ui.muted)}>{tr.t("reports.tax.summaryDifferences")}</p>
    )}
    {result.form === "DPHSHV" && isCorrectiveFiling(model.filingType) && (
      <p class={cn(ui.small, ui.muted)}>{tr.t("reports.tax.summaryChanges")}</p>
    )}
    <dl class={"grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5"}>
      {Arr.flatMap(result.summary, (line) => [
        <dt class={ui.muted}>{enumLabel(tr, "taxSummary", line.key)}</dt>,
        <dd class={cn("m-0 text-right", ui.num)}>{summaryValue(ctx, line)}</dd>,
      ])}
    </dl>
  </div>
);

const SEVERITY_TONE = {
  error: "overdue",
  warning: "proforma",
  info: "draft",
} as const;

/** A previous_filing_* subject is the 1-based file number; it reads as that file's name. */
const subjectText = (model: Model, warning: TaxExportWarning, tr: Tr): string | undefined => {
  const subject = warning.subject;
  if (subject === undefined || !Str.startsWith("previous_filing_")(warning.code)) return subject;
  return Option.match(Arr.get(model.previousFilings, Number(subject) - 1), {
    onNone: () => subject,
    onSome: (file) =>
      tr.t("reports.tax.previousFilingSubject", { number: subject, name: file.name }),
  });
};

const viewWarningDetail = (
  model: Model,
  warning: TaxExportWarning,
  ctx: PageContext,
  tr: Tr,
): Markup => {
  const subject = subjectText(model, warning, tr);
  return (
    <span class={cn(ui.row, ui.small, ui.muted)}>
      {subject !== undefined && <Mono value={subject} />}
      {warning.amount !== undefined && (
        <span class={ui.num}>{Format.formatMoney(ctx.locale, warning.amount)}</span>
      )}
      {warning.count !== undefined && (
        <span>{tr.t("reports.tax.warningCount", { count: warning.count })}</span>
      )}
    </span>
  );
};

const viewWarnings = (model: Model, result: TaxExportView, ctx: PageContext, tr: Tr): Markup => (
  <div class={"grid gap-2"}>
    <h3 class={ui.fieldLabel}>{tr.t("reports.tax.checks")}</h3>
    {Arr.isReadonlyArrayEmpty(result.warnings) ? (
      <p class={ui.muted}>{tr.t("reports.tax.checksClear")}</p>
    ) : (
      <ul class={"grid gap-2"}>
        {Arr.map(result.warnings, (warning) => (
          <li class={"flex flex-col gap-1"} data-severity={warning.severity}>
            <span class={"flex flex-wrap items-start gap-2"}>
              <Badge
                label={enumLabel(tr, "taxWarningSeverity", warning.severity)}
                tone={SEVERITY_TONE[warning.severity]}
              />
              <span class={"min-w-0 flex-1"}>{enumLabel(tr, "taxWarning", warning.code)}</span>
            </span>
            {viewWarningDetail(model, warning, ctx, tr)}
          </li>
        ))}
      </ul>
    )}
  </div>
);

const viewDownload = (model: Model, result: TaxExportView, tr: Tr, act: Act): Markup => (
  <div class={"grid gap-2"}>
    {result.blocked && <Banner text={tr.t("reports.tax.blocked")} tone={"error"} />}
    {model.downloadError !== null && <Banner text={model.downloadError} tone={"error"} />}
    <div class={ui.row}>
      <Button
        label={tr.t("reports.tax.download")}
        variant={"primary"}
        disabled={result.blocked}
        busy={model.downloading}
        icon={<Icon name={"download"} size={16} />}
        onClick={act(Message.RequestedDownload())}
      />
      <Mono value={result.filename} />
    </div>
  </div>
);

/** Settings → Tax profile, for the roles that may open it. */
const taxProfileLink = (ctx: PageContext, tr: Tr, key: "edit" | "missing"): Markup => {
  const slug = ctx.workspace?.slug;
  if (slug === undefined || !canManageWorkspaceSettings(ctx)) return View.text("");
  const path = `${tr.t("settings.title")} → ${tr.t("settings.nav.taxProfile")}`;
  return (
    <a
      class={"text-primary underline"}
      href={href({ _tag: "Settings", ws: slug, section: "taxProfile" })}
    >
      {profileText(ctx.locale, key, { path })}
    </a>
  );
};

/** DPFDP7 only: whether the Tax Profile fed the return, else where to fill it in. */
const viewTaxProfile = (result: TaxExportView, ctx: PageContext, tr: Tr): Markup => {
  const profile = result.taxProfile;
  if (result.form !== "DPFDP7" || profile === undefined) return View.text("");
  return profile.applied ? (
    <p class={cn("flex flex-wrap items-center gap-2", ui.small)} data-testid={"tax-profile-use"}>
      <Badge label={profileText(ctx.locale, "applied")} tone={"paid"} />
    </p>
  ) : (
    <p class={cn(ui.small, ui.muted)} data-testid={"tax-profile-use"}>
      {taxProfileLink(ctx, tr, "missing")}
    </p>
  );
};

const viewPreview = (model: Model, ctx: PageContext, tr: Tr, act: Act): Markup => {
  const result = currentPreview(model);
  if (result !== undefined) {
    return (
      <div class={"grid gap-4 border-t border-outline-variant pt-4"}>
        <p class={cn(ui.small, ui.muted)}>
          {tr.t("reports.tax.period", {
            from: dateText(ctx.locale, result.period.from),
            to: dateText(ctx.locale, result.period.to),
          })}
        </p>
        {viewTaxProfile(result, ctx, tr)}
        {viewSummary(model, result, ctx, tr)}
        {viewWarnings(model, result, ctx, tr)}
        {viewDownload(model, result, tr, act)}
      </div>
    );
  }
  if (model.preview._tag === "Failed") {
    return <Banner text={failureText(tr, model.preview.failure)} tone={"error"} />;
  }
  const stale = model.previewKey !== null && !Remote.isPending(model.preview);
  return stale ? (
    <p class={cn(ui.small, ui.muted)}>{tr.t("reports.tax.previewStale")}</p>
  ) : (
    View.text("")
  );
};

const viewHowTo = (tr: Tr): Markup => (
  <div class={cn("grid gap-1 border-t border-outline-variant pt-3", ui.small, ui.muted)}>
    <p>{tr.t("reports.tax.howTo")}</p>
    <p>{tr.t("reports.tax.disclaimer")}</p>
    <p>
      {/* @effect/ui types omit target and rel; the spread passes them through. */}
      <a
        class={"text-primary underline"}
        href={MOJE_DANE_URL}
        {...{ target: "_blank", rel: "noopener noreferrer" }}
      >
        {tr.t("reports.tax.portal")}
      </a>
    </p>
  </div>
);

export const view: {
  (ctx: PageContext, act: Act): (model: Model) => Markup;
  (model: Model, ctx: PageContext, act: Act): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, act: Act): Markup => {
  const tr = translator(ctx.locale);
  return (
    <div id={"tax-export-panel"}>
      <Card data-testid={"tax-export-panel"}>
        <div class={"@container flex flex-col gap-4"}>
          <div class={"grid gap-1"}>
            <CardTitle title={tr.t("reports.tax.title")} />
            {taxProfileLink(ctx, tr, "edit")}
          </div>
          <form
            class={"grid gap-4"}
            aria-label={tr.t("reports.tax.title")}
            use={(element) =>
              element.on("submit", act(Message.SubmittedPreview()), { preventDefault: true })
            }
          >
            <div class={ui.formGrid}>
              <SelectField
                id={"tax-export-form"}
                label={tr.t("reports.tax.form")}
                value={model.form}
                options={Arr.map(TaxForm.literals, (form) => ({
                  value: form,
                  label: enumLabel(tr, "taxForm", form),
                }))}
                onChange={(form) =>
                  decodeTaxForm(form) ? act(Message.ChangedForm({ form })) : undefined
                }
              />
              {viewPeriodFields(model, ctx, tr, act)}
              {viewTaxpayerFields(model, tr, act)}
              {viewFilingFields(model, tr, act)}
            </div>
            {viewCorrective(model, tr, act)}
            <div class={ui.row}>
              <Button
                label={tr.t("reports.tax.preview")}
                type={"submit"}
                busy={Remote.isPending(model.preview)}
              />
            </div>
          </form>
          <div aria-live={"polite"}>{viewPreview(model, ctx, tr, act)}</div>
          {viewHowTo(tr)}
        </div>
      </Card>
    </div>
  );
});
