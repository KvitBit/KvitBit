import type {
  ImportEditableField,
  ImportIssue,
  ImportResolution,
  ImportSessionState,
  ImportSessionSummary,
  ImportSessionView,
} from "@kvitbit/api-contract";
import type { Locale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { UiError } from "../api/errors";
import { formatDate, parseIsoDate } from "../format/date";
import { validateCzechDic, validateEuVatId, validateIco } from "../format/ids";
import { INTL_TAG } from "../i18n/locale";
import { formatSessionText, importSessionCopy } from "./import-session-copy";

export type ImportSessionStateValue = typeof ImportSessionState.Type;
export type ImportSessionSummaryValue = typeof ImportSessionSummary.Type;
export type ImportEditableFieldValue = typeof ImportEditableField.Type;
type ImportItemKeyValue = ImportSessionView["notAdded"][number]["item"]["key"];

export type NumberTakenIssue = Extract<ImportIssue, { readonly _tag: "NumberTaken" }>;
export type PossibleDuplicateIssue = Extract<ImportIssue, { readonly _tag: "PossibleDuplicate" }>;
export type ImportSessionIssue = ImportIssue;
export type InvoiceConflictIssue = NumberTakenIssue | PossibleDuplicateIssue;
export type SavedNumberIssue = Extract<ImportIssue, { readonly _tag: "SavedWithDifferentNumber" }>;
export type AmbiguousPaymentIssue = Extract<ImportIssue, { readonly _tag: "AmbiguousPayment" }>;
export type InvalidFieldIssue = Extract<ImportIssue, { readonly _tag: "InvalidField" }>;
export type UnsupportedIssue = Extract<ImportIssue, { readonly _tag: "Unsupported" }>;
export type UnreadableFileIssue = Extract<ImportIssue, { readonly _tag: "UnreadableFile" }>;

// --- Issue identity and navigation -------------------------------------------------------------

/** Stable identifier for any `ImportIssue`, including `UnreadableFile` (which has no item key). */
export const importIssueId = (issue: ImportSessionIssue): string =>
  issue._tag === "UnreadableFile" ? `file:${issue.fileId}` : issue.item.key;

export const findImportIssue = ({
  session,
  issueId,
}: {
  readonly session: Pick<ImportSessionView, "open">;
  readonly issueId: string;
}): ImportSessionIssue | null =>
  Option.getOrNull(Arr.findFirst(session.open, (issue) => importIssueId(issue) === issueId));

/**
 * Picks the next issue to show:
 * - if `afterIssueId` is absent or was just resolved (no longer in `open`), returns `open[0]`;
 * - if `afterIssueId` is still in `open` ("Decide later"), returns the next open issue (wrapping),
 *   or `null` when it is the only remaining issue.
 */
export const nextImportIssue = ({
  session,
  afterIssueId,
}: {
  readonly session: Pick<ImportSessionView, "open">;
  readonly afterIssueId?: string | null | undefined;
}): ImportSessionIssue | null => {
  if (session.open.length === 0) return null;
  if (afterIssueId === undefined || afterIssueId === null) return session.open[0] ?? null;
  const idx = Arr.findFirstIndex(session.open, (issue) => importIssueId(issue) === afterIssueId);
  if (Option.isNone(idx)) return session.open[0] ?? null;
  if (session.open.length === 1) return null;
  return session.open[(idx.value + 1) % session.open.length] ?? null;
};

// --- Session state predicates & polling policy -------------------------------------------------

export const isImportSessionClosed = (state: ImportSessionStateValue): boolean =>
  state === "completed" || state === "abandoned" || state === "expired";

export const isImportSessionActive = (state: ImportSessionStateValue): boolean =>
  state === "running" || state === "checking" || state === "abandoning";

export const isImportSessionActionable = (
  session: Pick<ImportSessionSummaryValue, "state" | "issues">,
): boolean => session.state === "review" && session.issues > 0;

export const canAbandonImportSession = (state: ImportSessionStateValue): boolean =>
  !isImportSessionClosed(state) && state !== "abandoning";

interface ImportSessionPollPolicy {
  readonly shouldPoll: boolean;
  readonly intervalMs: number | null;
  readonly mode: "fast" | "idle" | "stopped";
}

const FAST_RUNNING_MS = 2_000;
const FAST_CHECKING_MS = 2_500;
const IDLE_BACKOFF_MS: readonly [number, number, number, number] = [
  15_000, 30_000, 60_000, 120_000,
];

/**
 * Polling policy for an open import session:
 * - fast while running, checking, or abandoning;
 * - slow with exponential backoff (15s → 30s → 60s → 120s) while idle (review/paused);
 * - stopped when closed or offline.
 */
export const importSessionPollPolicy = ({
  state,
  idlePolls = 0,
  online = true,
}: {
  readonly state: ImportSessionStateValue;
  readonly idlePolls?: number | undefined;
  readonly online?: boolean | undefined;
}): ImportSessionPollPolicy => {
  if (!online || isImportSessionClosed(state)) {
    return { shouldPoll: false, intervalMs: null, mode: "stopped" };
  }
  if (state === "checking") {
    return { shouldPoll: true, intervalMs: FAST_CHECKING_MS, mode: "fast" };
  }
  if (state === "running" || state === "abandoning") {
    return { shouldPoll: true, intervalMs: FAST_RUNNING_MS, mode: "fast" };
  }
  const step = Math.min(Math.max(0, Math.floor(idlePolls)), IDLE_BACKOFF_MS.length - 1);
  return {
    shouldPoll: true,
    intervalMs: IDLE_BACKOFF_MS[step] ?? 120_000,
    mode: "idle",
  };
};

// --- Building ImportResolution payloads --------------------------------------------------------

export type AmbiguousPaymentChoice = "same" | "separate" | "skip";

/** Ambiguous payment choices are never preselected (screen 04). */
export const INITIAL_AMBIGUOUS_PAYMENT_CHOICE: AmbiguousPaymentChoice | null = null;

/** Builds `UseExisting`, echoing the payment effects shown to the user (ADR 0019 rule I4). */
export const buildUseExistingResolution = (
  issue: InvoiceConflictIssue,
): ImportResolution | null => {
  if (issue.existing.id === null) return null;
  return {
    _tag: "UseExisting",
    key: issue.item.key,
    document: issue.existing.id,
    payments: Arr.map(issue.payments, (payment) => ({
      key: payment.key,
      effect: payment.effect,
    })),
  };
};

export const buildImportSeparatelyResolution = (
  issue: PossibleDuplicateIssue,
): ImportResolution => ({
  _tag: "ImportSeparately",
  key: issue.item.key,
});

export const buildEditFieldResolution = ({
  key,
  field,
  value,
}: {
  readonly key: ImportItemKeyValue;
  readonly field: ImportEditableFieldValue;
  readonly value: string;
}): ImportResolution => ({
  _tag: "Edit",
  key,
  edits: [{ field, value }],
});

export const buildBulkEditResolutions = ({
  keys,
  field,
  value,
}: {
  readonly keys: ReadonlyArray<ImportItemKeyValue>;
  readonly field: ImportEditableFieldValue;
  readonly value: string;
}): ReadonlyArray<ImportResolution> =>
  Arr.map(keys, (key) => buildEditFieldResolution({ key, field, value }));

export const buildKeepSavedNumberResolution = (issue: SavedNumberIssue): ImportResolution => ({
  _tag: "KeepSavedNumber",
  key: issue.item.key,
});

export const buildChangeSavedNumberResolution = ({
  issue,
  number,
}: {
  readonly issue: SavedNumberIssue;
  readonly number: string;
}): ImportResolution | null => {
  const trimmed = Str.trim(number);
  if (trimmed === "") return null;
  return {
    _tag: "ChangeSavedNumber",
    key: issue.item.key,
    number: trimmed,
  };
};

/**
 * Builds the resolution for an `AmbiguousPayment`. Returns `null` when no choice is selected
 * or when `"same"` is requested without an existing payment id. Echoes `overpaysBy` when
 * confirming a separate payment that overpays.
 */
export const buildAmbiguousPaymentResolution = ({
  issue,
  choice,
}: {
  readonly issue: AmbiguousPaymentIssue;
  readonly choice: AmbiguousPaymentChoice | null;
}): ImportResolution | null => {
  if (choice === null) return null;
  if (choice === "skip") return { _tag: "Skip", key: issue.item.key };
  if (choice === "same") {
    if (issue.existing === null || issue.existing.id === null) return null;
    return { _tag: "SamePayment", key: issue.item.key, payment: issue.existing.id };
  }
  return issue.overpaysBy === null
    ? { _tag: "SeparatePayment", key: issue.item.key }
    : { _tag: "SeparatePayment", key: issue.item.key, overpaysBy: issue.overpaysBy };
};

export const buildSkipResolution = (key: ImportItemKeyValue): ImportResolution => ({
  _tag: "Skip",
  key,
});

// --- Bulk selection state helpers --------------------------------------------------------------

const bulkCandidateKeys = (issue: InvalidFieldIssue): ReadonlyArray<string> =>
  Arr.dedupe([issue.item.key, ...Arr.map(issue.sameProblem, (item) => item.key)]);

export const initBulkSelection = (issue: InvalidFieldIssue): ReadonlyArray<string> =>
  bulkCandidateKeys(issue);

export const isBulkKeySelected = ({
  selected,
  key,
}: {
  readonly selected: ReadonlyArray<string>;
  readonly key: string;
}): boolean => Arr.contains(selected, key);

export const toggleBulkSelection = ({
  selected,
  key,
}: {
  readonly selected: ReadonlyArray<string>;
  readonly key: string;
}): ReadonlyArray<string> =>
  isBulkKeySelected({ selected, key })
    ? Arr.filter(selected, (item) => item !== key)
    : [...selected, key];

export const setAllBulkSelection = ({
  issue,
  selectAll,
}: {
  readonly issue: InvalidFieldIssue;
  readonly selectAll: boolean;
}): ReadonlyArray<string> => (selectAll ? bulkCandidateKeys(issue) : []);

// --- Date parsing & impossible calendar dates --------------------------------------------------

export interface ImpossibleIsoDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly maxDay: number;
}

const ISO_DATE_PARTS = /^(\d{4})-(\d{2})-(\d{2})$/;
const DOTTED_DATE_PARTS = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/;
const SLASH_DATE_PARTS = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const EN_MONTH_DATE_PARTS = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/;

const EN_MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const DAYS_BY_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

export const daysInMonth = ({
  year,
  month,
}: {
  readonly year: number;
  readonly month: number;
}): number => (month === 2 && isLeapYear(year) ? 29 : (DAYS_BY_MONTH[month] ?? 31));

const parseRawDateParts = (
  raw: string,
): { readonly year: number; readonly month: number; readonly day: number } | null => {
  const trimmed = Str.trim(raw);
  const iso = ISO_DATE_PARTS.exec(trimmed);
  if (iso !== null) {
    return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  }
  const dotted = DOTTED_DATE_PARTS.exec(trimmed);
  if (dotted !== null) {
    return { year: Number(dotted[3]), month: Number(dotted[2]), day: Number(dotted[1]) };
  }
  const slash = SLASH_DATE_PARTS.exec(trimmed);
  if (slash !== null) {
    return { year: Number(slash[3]), month: Number(slash[2]), day: Number(slash[1]) };
  }
  const named = EN_MONTH_DATE_PARTS.exec(trimmed);
  if (named !== null) {
    const month = EN_MONTHS[Str.toLowerCase(named[2] ?? "")];
    if (month !== undefined) {
      return { year: Number(named[3]), month, day: Number(named[1]) };
    }
  }
  return null;
};

/** Detects calendar dates like `2026-11-31` or `31 Nov 2026` where day exceeds the month length. */
export const parseImpossibleIsoDate = (raw: string): ImpossibleIsoDate | null => {
  const parts = parseRawDateParts(raw);
  if (parts === null || parts.month < 1 || parts.month > 12) return null;
  const maxDay = daysInMonth({ year: parts.year, month: parts.month });
  if (parts.day >= 1 && parts.day <= maxDay) return null;
  return { ...parts, maxDay };
};

const pad2 = (n: number): string => Fn.pipe(String(n), Str.padStart(2, "0"));
const pad4 = (n: number): string => Fn.pipe(String(n), Str.padStart(4, "0"));

const formatImpossibleParts = (
  parts: ImpossibleIsoDate,
  locale: Locale,
  style: "default" | "long",
): string => {
  const monthOpt: "numeric" | "short" | "long" = (() => {
    if (style === "long") return "long";
    return locale === "en" ? "short" : "numeric";
  })();
  const formatter = new Intl.DateTimeFormat(INTL_TAG[locale], {
    day: "numeric",
    month: monthOpt,
    year: "numeric",
    timeZone: "UTC",
  });
  const sample = formatter.formatToParts(Date.UTC(parts.year, parts.month - 1, 1));
  return Arr.join(
    Arr.map(sample, (part) => (part.type === "day" ? String(parts.day) : part.value)),
    "",
  );
};

/** Formats a valid ISO date via `formatDate`, or an impossible date safely using locale parts. */
export const formatPossibleOrImpossibleDate = ({
  raw,
  locale,
  style = "default",
}: {
  readonly raw: string;
  readonly locale: Locale;
  readonly style?: "default" | "long" | undefined;
}): string => {
  if (parseIsoDate(raw) !== undefined) return formatDate({ locale, date: raw, style });
  const impossible = parseImpossibleIsoDate(raw);
  if (impossible !== null) return formatImpossibleParts(impossible, locale, style);
  return raw;
};

/** Standalone nominative month name for a calendar month (1–12), optionally sentence-capitalized. */
export const formatStandaloneMonth = ({
  year,
  month,
  locale,
  capitalize = false,
}: {
  readonly year: number;
  readonly month: number;
  readonly locale: Locale;
  readonly capitalize?: boolean | undefined;
}): string => {
  const name = new Intl.DateTimeFormat(INTL_TAG[locale], {
    month: "long",
    timeZone: "UTC",
  }).format(Date.UTC(year, month - 1, 1));
  if (!capitalize || name.length === 0) return name;
  return Str.toUpperCase(Str.slice(0, 1)(name)) + Str.slice(1)(name);
};

const MS_PER_DAY = 86_400_000;

/** Signed whole calendar days (`to - from`). Positive when `to` is later than `from`. */
export const calendarDaysBetween = ({
  fromIso,
  toIso,
}: {
  readonly fromIso: string;
  readonly toIso: string;
}): number | null => {
  const from = parseIsoDate(fromIso);
  const to = parseIsoDate(toIso);
  if (from === undefined || to === undefined) return null;
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const toUtc = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
};

// --- Inline field validation -------------------------------------------------------------------

export type ImportFieldInputKind = "date" | "number" | "amount" | "text";

export const importFieldInputKind = (field: ImportEditableFieldValue): ImportFieldInputKind => {
  switch (field) {
    case "issuedOn":
    case "dueOn":
    case "taxableSupplyOn":
    case "paidOn":
      return "date";
    case "amount":
    case "total":
      return "amount";
    case "number":
      return "number";
    default:
      return "text";
  }
};

export type FieldValidationResult =
  | { readonly valid: true; readonly normalized: string; readonly error: null }
  | { readonly valid: false; readonly normalized: null; readonly error: string };

const failField = (error: string): FieldValidationResult => ({
  valid: false,
  normalized: null,
  error,
});

const okField = (normalized: string): FieldValidationResult => ({
  valid: true,
  normalized,
  error: null,
});

const validateDateInput = (value: string, locale: Locale): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const parts = parseRawDateParts(value);
  if (parts === null || parts.month < 1 || parts.month > 12) return failField(copy.invalidDate);
  const maxDay = daysInMonth({ year: parts.year, month: parts.month });
  if (parts.day < 1 || parts.day > maxDay) {
    const month = formatStandaloneMonth({
      year: parts.year,
      month: parts.month,
      locale,
      capitalize: false,
    });
    return failField(
      formatSessionText({ locale, template: copy.dayOutOfRange, params: { maxDay, month } }),
    );
  }
  const iso = `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`;
  return parseIsoDate(iso) === undefined ? failField(copy.invalidDate) : okField(iso);
};

const CONTROL_CHARS = /[\r\n\t]/;

const validateDocumentNumberInput = (
  value: string,
  locale: Locale,
  currentValue?: string | null,
  takenValues?: ReadonlyArray<string>,
): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const trimmed = Str.trim(value);
  if (trimmed === "") return failField(copy.requiredNumber);
  if (trimmed.length > 64 || CONTROL_CHARS.test(trimmed)) return failField(copy.invalidNumber);
  if (currentValue !== undefined && currentValue !== null && trimmed === Str.trim(currentValue)) {
    return failField(copy.numberUnchanged);
  }
  if (takenValues !== undefined && Arr.contains(takenValues, trimmed)) {
    return failField(copy.numberInUse);
  }
  return okField(trimmed);
};

const AMOUNT_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;

const validateAmountInput = (
  value: string,
  locale: Locale,
  requirePositive: boolean,
): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const compact = Fn.pipe(Str.trim(value), Str.replace(/[\s\u00a0]/g, ""), Str.replace(",", "."));
  if (compact === "" || !AMOUNT_PATTERN.test(compact)) return failField(copy.invalidAmount);
  const numeric = Number(compact);
  if (!Number.isFinite(numeric)) return failField(copy.invalidAmount);
  if (requirePositive && numeric <= 0) return failField(copy.positiveAmount);
  if (!requirePositive && numeric < 0) return failField(copy.nonNegativeAmount);
  return okField(compact);
};

const validateIcoInput = (value: string, locale: Locale): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const res = validateIco(value);
  if (Result.isSuccess(res)) return okField(res.success);
  return failField(
    res.failure.code === "ico.checksum" ? copy.invalidIcoChecksum : copy.invalidIcoFormat,
  );
};

const validateDicInput = (value: string, locale: Locale): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const eu = validateEuVatId(value);
  if (Result.isSuccess(eu)) return okField(eu.success);
  const cz = validateCzechDic(value);
  return Result.isSuccess(cz) ? okField(cz.success) : failField(copy.invalidDic);
};

const validateNameInput = (value: string, locale: Locale): FieldValidationResult => {
  const copy = importSessionCopy(locale).fieldFix.validation;
  const trimmed = Str.trim(value);
  if (trimmed === "") return failField(copy.requiredName);
  if (trimmed.length > 200) return failField(copy.tooLong);
  return okField(trimmed);
};

/** Pure inline validator for every `ImportEditableField` (dates, numbers, amounts, IČO, DIČ, name). */
export const validateImportFieldValue = ({
  field,
  value,
  locale,
  currentValue,
  takenValues,
}: {
  readonly field: ImportEditableFieldValue;
  readonly value: string;
  readonly locale: Locale;
  readonly currentValue?: string | null | undefined;
  readonly takenValues?: ReadonlyArray<string> | undefined;
}): FieldValidationResult => {
  switch (field) {
    case "issuedOn":
    case "dueOn":
    case "taxableSupplyOn":
    case "paidOn":
      return validateDateInput(value, locale);
    case "number":
      return validateDocumentNumberInput(value, locale, currentValue, takenValues);
    case "amount":
      return validateAmountInput(value, locale, true);
    case "total":
      return validateAmountInput(value, locale, false);
    case "ico":
      return validateIcoInput(value, locale);
    case "dic":
      return validateDicInput(value, locale);
    case "name":
      return validateNameInput(value, locale);
  }
};

// --- Error mapping (stale revision, changed payment split, etc.) -------------------------------

type ImportSessionErrorKind =
  | "stale_revision"
  | "payment_split_changed"
  | "permission_lost"
  | "not_found"
  | "offline"
  | "unavailable"
  | "rate_limited"
  | "payload_too_large"
  | "unexpected";

export interface ImportSessionErrorView {
  readonly kind: ImportSessionErrorKind;
  readonly message: string;
  readonly shouldReload: boolean;
  readonly reloadLabel: string | null;
  readonly retryable: boolean;
}

const describeConflictSessionError = (
  error: Extract<UiError, { readonly _tag: "Conflict" }>,
  locale: Locale,
  action?: "use_existing" | "resolve" | "replace_file" | "abandon" | undefined,
): ImportSessionErrorView => {
  const copy = importSessionCopy(locale).errors;
  if (error.reason === "revision_changed") {
    return {
      kind: "stale_revision",
      message: copy.staleRevision,
      shouldReload: true,
      reloadLabel: copy.reloadImport,
      retryable: false,
    };
  }
  if (action === "use_existing" && error.reason === "illegal_transition") {
    return {
      kind: "payment_split_changed",
      message: copy.paymentSplitChanged,
      shouldReload: true,
      reloadLabel: copy.reloadImport,
      retryable: false,
    };
  }
  return {
    kind: "stale_revision",
    message: copy.staleRevision,
    shouldReload: true,
    reloadLabel: copy.reloadImport,
    retryable: false,
  };
};

/** Maps a wire/transport `UiError` from any session endpoint into user-facing copy and recovery flags. */
export const describeImportSessionError = ({
  error,
  locale,
  action,
}: {
  readonly error: UiError;
  readonly locale: Locale;
  readonly action?: "use_existing" | "resolve" | "replace_file" | "abandon" | undefined;
}): ImportSessionErrorView => {
  const copy = importSessionCopy(locale).errors;
  switch (error._tag) {
    case "PreconditionFailed":
      return {
        kind: "stale_revision",
        message: copy.staleRevision,
        shouldReload: true,
        reloadLabel: copy.reloadImport,
        retryable: false,
      };
    case "Conflict":
      return describeConflictSessionError(error, locale, action);
    case "Forbidden":
      return {
        kind: "permission_lost",
        message: copy.permissionLost,
        shouldReload: true,
        reloadLabel: copy.reloadImport,
        retryable: false,
      };
    case "NotFound":
      return {
        kind: "not_found",
        message: copy.sessionNotFound,
        shouldReload: false,
        reloadLabel: null,
        retryable: false,
      };
    case "Offline":
    case "Timeout":
      return {
        kind: "offline",
        message: copy.offline,
        shouldReload: false,
        reloadLabel: null,
        retryable: true,
      };
    case "Unavailable":
      return {
        kind: "unavailable",
        message: copy.unavailable,
        shouldReload: false,
        reloadLabel: null,
        retryable: true,
      };
    case "RateLimited":
      return {
        kind: "rate_limited",
        message: copy.rateLimited,
        shouldReload: false,
        reloadLabel: null,
        retryable: true,
      };
    case "PayloadTooLarge":
      return {
        kind: "payload_too_large",
        message: copy.payloadTooLarge,
        shouldReload: false,
        reloadLabel: null,
        retryable: false,
      };
    default:
      return {
        kind: "unexpected",
        message: copy.unexpected,
        shouldReload: false,
        reloadLabel: null,
        retryable: true,
      };
  }
};
