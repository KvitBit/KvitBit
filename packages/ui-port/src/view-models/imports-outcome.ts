import { ImportIncludeSchema, ImportProviderIdSchema, ImportStatus } from "@kvitbit/api-contract";
import { byLocale, type Locale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { type DeliveryObservation, DeliveryObservationSchema, type UiError } from "../api/errors";
import { type ExplainedImportWarning, importWarningReasons } from "./imports-copy";
import {
  type ImportOutcomeCopy,
  type ImportState,
  type ImportStatusLookupError,
  importOutcomeCopies,
} from "./imports-outcome-copy";

export type ImportStatusView = typeof ImportStatus.Type;
export type { ImportStatusLookupError } from "./imports-outcome-copy";

const { warnings: _warnings, ...cachedStatusFields } = ImportStatus.fields;
const CachedImportStatus = Schema.Struct(cachedStatusFields);
type CachedImportStatusView = typeof CachedImportStatus.Type;

export const sanitizePendingImportStatus = (status: ImportStatusView): CachedImportStatusView => {
  const { warnings: _ignored, ...safe } = status;
  return safe;
};

/** Persisted user+workspace recovery metadata; never stores file contents or private reports. */
export const PendingImportRecord = Schema.Struct({
  handle: Schema.String,
  provider: ImportProviderIdSchema,
  include: ImportIncludeSchema,
  phase: Schema.Literals(["prepared", "submitted", "rejected"]),
  updatedAt: Schema.String,
  reference: Schema.optionalKey(Schema.String),
  attemptId: Schema.optionalKey(Schema.String),
  delivery: Schema.optionalKey(DeliveryObservationSchema),
  status: Schema.optionalKey(CachedImportStatus),
});
export type PendingImportRecord = typeof PendingImportRecord.Type;

const PendingImportJson = Schema.fromJsonString(PendingImportRecord);
const decodePendingJson = Schema.decodeUnknownOption(PendingImportJson);
const encodePendingJson = Schema.encodeOption(PendingImportJson);

export const decodePendingImport = (raw: string): Option.Option<PendingImportRecord> =>
  decodePendingJson(raw);

export const encodePendingImport = (record: PendingImportRecord): Option.Option<string> =>
  encodePendingJson(
    record.status === undefined
      ? record
      : { ...record, status: sanitizePendingImportStatus(record.status) },
  );

export const pendingImportStorageKey = ({
  workspaceId,
  userId,
}: {
  readonly workspaceId: string;
  readonly userId: string;
}): string => `kvitbit:import-recovery:${userId}:${workspaceId}`;

export const importOutcomeCopy = (locale: Locale): ImportOutcomeCopy =>
  byLocale(locale, importOutcomeCopies);

const importOperationLabel: {
  (locale: Locale): (operation: string) => string;
  (operation: string, locale: Locale): string;
} = Fn.dual(2, (operation: string, locale: Locale): string =>
  Option.getOrElse(Rec.get(importOutcomeCopy(locale).operations, operation), () => operation),
);

const explainedWarnings: ReadonlySet<string> = new Set(Rec.keys(importWarningReasons.en));
const isExplainedWarning = (code: string): code is ExplainedImportWarning =>
  explainedWarnings.has(code);

const importReasonLabel: {
  (locale: Locale): (reason: string) => string;
  (reason: string, locale: Locale): string;
} = Fn.dual(2, (reason: string, locale: Locale): string => {
  const fromOutcome = Rec.get(importOutcomeCopy(locale).reasons, reason);
  if (Option.isSome(fromOutcome)) return fromOutcome.value;
  if (isExplainedWarning(reason)) return byLocale(locale, importWarningReasons)[reason];
  return reason;
});

export const classifyImportStatusError = (tag: string): ImportStatusLookupError => {
  if (tag === "Unauthorized" || tag === "Forbidden" || tag === "NotFound") return "forbidden";
  if (tag === "Offline" || tag === "Timeout" || tag === "Cancelled") return "transport";
  return "unavailable";
};

/** Returns the prior attempt id eligible as an explicit correction predecessor. */
export const correctionPredecessorOf = (status: ImportStatusView | null): string | null =>
  status !== null &&
  (status.state === "stopped" || status.state === "completed") &&
  status.unknown === 0 &&
  status.action !== "reconcile" &&
  status.attemptId !== undefined &&
  status.attemptId !== ""
    ? status.attemptId
    : null;

export const importFailureReasonCode = (error: UiError): string => {
  switch (error._tag) {
    case "Conflict":
      return error.reason;
    case "Unavailable":
      return error.dependency;
    case "Invalid":
      return error.issues[0]?.code ?? "import.invalid";
    case "Forbidden":
      return "forbidden";
    case "NotFound":
      return "not_found";
    case "PayloadTooLarge":
      return "payload_too_large";
    case "RateLimited":
      return "rate_limited";
    case "Offline":
      return "offline";
    case "Timeout":
      return "timeout";
    case "Cancelled":
      return "interrupted";
    default:
      return "unknown";
  }
};

// These typed HTTP failures reject the request before import admission.
// A prepared snapshot alone cannot rule out a delayed submission.
export const isConfirmedImportRejection = ({
  delivery,
  fallbackReason: reason,
}: {
  readonly delivery: DeliveryObservation | null;
  readonly fallbackReason: string | null;
}): boolean =>
  delivery === "response_received" && (reason === "payload_too_large" || reason === "rate_limited");

export const canDismissImportOutcome = (outcome: {
  readonly status: ImportStatusView | null;
  readonly statusLookupError: ImportStatusLookupError | null;
  readonly rejectedBeforeAdmission?: boolean;
}): boolean => {
  if (outcome.statusLookupError === "forbidden") return true;
  const { status } = outcome;
  if (
    outcome.statusLookupError !== null ||
    status === null ||
    status.unknown !== 0 ||
    status.action === "reconcile"
  )
    return false;
  return (
    status.state === "completed" ||
    status.state === "stopped" ||
    (status.state === "prepared" &&
      status.committed === 0 &&
      outcome.rejectedBeforeAdmission === true)
  );
};

export interface ImportOutcomeCountItem {
  readonly key: keyof ImportOutcomeCopy["counts"];
  readonly label: string;
  readonly count: number;
  readonly tone: "neutral" | "positive" | "warning" | "error";
}

interface ImportOutcomeInput {
  readonly canReturnToPreview?: boolean;
  readonly canDismiss?: boolean;
  readonly status: ImportStatusView | null;
  readonly handle: string | null;
  readonly requestId: string | null;
  readonly delivery: DeliveryObservation | null;
  readonly statusLookupError: ImportStatusLookupError | null;
  readonly fallbackReason?: string | null | undefined;
  readonly recovered: boolean;
}

export interface ImportOutcomeView {
  readonly title: string;
  readonly badgeLabel: string;
  readonly badgeTone: "success" | "warning" | "error" | "info";
  readonly reference: string | null;
  readonly attemptId: string | null;
  readonly recoveredNotice: string | null;
  readonly deliveryText: string | null;
  readonly lookupErrorText: string | null;
  readonly uncertaintyText: string | null;
  readonly actionText: string;
  readonly operationText: string | null;
  readonly lastConfirmedText: string | null;
  readonly reasonText: string | null;
  readonly counts: ReadonlyArray<ImportOutcomeCountItem>;
  readonly canCheckStatus: boolean;
  readonly showSupportNote: boolean;
}

export const describeImportOutcome: {
  (locale: Locale): (input: ImportOutcomeInput) => ImportOutcomeView;
  (input: ImportOutcomeInput, locale: Locale): ImportOutcomeView;
} = Fn.dual(2, (input: ImportOutcomeInput, locale: Locale): ImportOutcomeView => {
  const copy = importOutcomeCopy(locale);
  if (input.statusLookupError === "forbidden") return forbiddenOutcomeView(copy);
  const reference = resolveReference(input);
  const reasonCode = input.status?.reason ?? input.fallbackReason ?? null;
  const operation = resolveOperation(input.status);
  const lastConfirmed = input.status?.lastConfirmed ?? null;
  return {
    ...resolveTitleAndBadge(input, copy),
    reference,
    attemptId: resolveAttemptId(input, reference),
    recoveredNotice: input.recovered ? copy.recoveredNotice : null,
    deliveryText: input.delivery !== null ? copy.delivery[input.delivery] : null,
    lookupErrorText:
      input.statusLookupError !== null ? copy.lookupErrors[input.statusLookupError] : null,
    uncertaintyText: outcomeUncertainty(input, copy),
    actionText: outcomeActionText(input, copy),
    operationText: operation !== null ? importOperationLabel(operation, locale) : null,
    lastConfirmedText: lastConfirmed !== null ? importOperationLabel(lastConfirmed, locale) : null,
    reasonText: reasonCode !== null ? importReasonLabel(reasonCode, locale) : null,
    counts: outcomeCounts(input.status, copy),
    canCheckStatus: canRecheckStatus(input),
    showSupportNote: needsSupportNotice(input),
  };
});

/** True when a server status is terminally complete with zero unconfirmed operations. */
export const isImportConfirmedComplete = (status: ImportStatusView | undefined): boolean =>
  status === undefined || (status.state === "completed" && status.unknown === 0);

const badgeToneForState = (state: ImportState): ImportOutcomeView["badgeTone"] => {
  switch (state) {
    case "completed":
      return "success";
    case "stopped":
      return "error";
    case "unresolved":
      return "warning";
    case "prepared":
    case "running":
      return "info";
  }
};

const outcomeUncertainty = (input: ImportOutcomeInput, copy: ImportOutcomeCopy): string | null => {
  const { status, handle } = input;
  if (status === null) return handle === null ? null : copy.uncertaintyNoStatus;
  if (status.unknown > 0) return copy.uncertaintyWithCount(status.unknown, status.committed);
  if (status.state === "prepared" && input.canDismiss !== true && input.canReturnToPreview !== true)
    return copy.uncertaintyNoStatus;
  if (status.state === "unresolved") return copy.uncertaintyUnresolved(status.committed);
  return null;
};

const outcomeActionText = (input: ImportOutcomeInput, copy: ImportOutcomeCopy): string => {
  const { status, handle } = input;
  if (status === null) return handle === null ? copy.preAdmissionSafe : copy.actions.reconcile;
  if (status.state === "prepared" && status.committed === 0 && status.unknown === 0) {
    if (input.canReturnToPreview === true) return copy.preparedNotStarted;
    return input.canDismiss === true ? copy.preAdmissionSafe : copy.actions.support;
  }
  return copy.actions[status.action];
};

const outcomeCounts = (
  status: ImportStatusView | null,
  copy: ImportOutcomeCopy,
): ReadonlyArray<ImportOutcomeCountItem> => {
  if (status === null) return [];
  const optionalRows: ReadonlyArray<ImportOutcomeCountItem> = [
    { key: "fulfilled", label: copy.counts.fulfilled, count: status.fulfilled, tone: "positive" },
    { key: "skipped", label: copy.counts.skipped, count: status.skipped, tone: "warning" },
    { key: "blocked", label: copy.counts.blocked, count: status.blocked, tone: "warning" },
    { key: "stopped", label: copy.counts.stopped, count: status.stopped, tone: "error" },
    { key: "pending", label: copy.counts.pending, count: status.pending, tone: "neutral" },
    { key: "inProgress", label: copy.counts.inProgress, count: status.inProgress, tone: "neutral" },
    { key: "unknown", label: copy.counts.unknown, count: status.unknown, tone: "error" },
    { key: "replayed", label: copy.counts.replayed, count: status.replayed, tone: "neutral" },
    { key: "matched", label: copy.counts.matched, count: status.matched, tone: "neutral" },
  ];
  return [
    {
      key: "committed",
      label: copy.counts.committed,
      count: status.committed,
      tone: status.committed > 0 ? "positive" : "neutral",
    },
    {
      key: "created",
      label: copy.counts.created,
      count: status.created,
      tone: status.created > 0 ? "positive" : "neutral",
    },
    { key: "selected", label: copy.counts.selected, count: status.selected, tone: "neutral" },
    ...Arr.filter(optionalRows, (row) => row.count > 0),
  ];
};

const nonEmptyDistinct = (
  value: string | null | undefined,
  handle: string | null,
): string | null =>
  value !== undefined && value !== null && value !== "" && value !== handle ? value : null;

const resolveReference = (input: ImportOutcomeInput): string | null =>
  nonEmptyDistinct(input.status?.reference, input.handle) ??
  nonEmptyDistinct(input.requestId, input.handle);

const resolveAttemptId = (input: ImportOutcomeInput, reference: string | null): string | null => {
  const attemptId = nonEmptyDistinct(input.status?.attemptId, input.handle);
  return attemptId !== null && attemptId !== reference ? attemptId : null;
};

const resolveTitleAndBadge = (
  input: ImportOutcomeInput,
  copy: ImportOutcomeCopy,
): Pick<ImportOutcomeView, "title" | "badgeLabel" | "badgeTone"> => {
  if (input.status !== null) {
    return {
      title: copy.headlines[input.status.state],
      badgeLabel: copy.states[input.status.state],
      badgeTone: badgeToneForState(input.status.state),
    };
  }
  const key = input.handle === null ? "not_started" : "unconfirmed";
  return {
    title: copy.headlines[key],
    badgeLabel: copy.states[input.handle === null ? "stopped" : "unresolved"],
    badgeTone: input.handle === null ? "error" : "warning",
  };
};

const canRecheckStatus = (input: ImportOutcomeInput): boolean => {
  if (input.handle === null) return false;
  if (input.status === null) return true;
  return input.status.state !== "completed" || input.status.unknown > 0;
};

const needsSupportNotice = (input: ImportOutcomeInput): boolean =>
  input.status === null ||
  (input.status.state === "prepared" && input.canDismiss !== true) ||
  input.status.action === "support" ||
  input.status.action === "reconcile" ||
  input.status.state === "stopped" ||
  input.status.state === "unresolved";

const forbiddenOutcomeView = (copy: ImportOutcomeCopy): ImportOutcomeView => ({
  title: copy.headlines.unconfirmed,
  badgeLabel: copy.states.unresolved,
  badgeTone: "error",
  reference: null,
  attemptId: null,
  recoveredNotice: null,
  deliveryText: null,
  lookupErrorText: copy.lookupErrors.forbidden,
  uncertaintyText: null,
  actionText: copy.forbiddenAction,
  operationText: null,
  lastConfirmedText: null,
  reasonText: null,
  counts: [],
  canCheckStatus: false,
  showSupportNote: false,
});

const resolveOperation = (status: ImportStatusView | null): string | null =>
  status?.operation ?? (status?.phase === "finalization" ? "import.finalize" : null);
