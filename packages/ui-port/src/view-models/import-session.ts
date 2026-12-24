/**
 * Pure view models, copy and client-side state helpers for durable import sessions (ADR 0019).
 * Both web and mobile render these directly without duplicating issue/state logic.
 */

import type { ImportItemKindSchema, ImportSessionView } from "@kvitbit/api-contract";
import type { Locale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { formatDate, formatInstantDate, formatTime } from "../format/date";
import { formatMoney, type MoneyDisplay } from "../format/money";
import {
  formatSessionText,
  importProviderLabel,
  importProviderMonogram,
  importSessionCopy,
  importSessionReasonText,
  selectSessionPlural,
} from "./import-session-copy";
import {
  type FormattedItemParts,
  formatDependentsWaiting,
  formatItemLabel,
  formatKindBreakdown,
  formatSessionFileRow,
  type ImportSessionFileRowView,
  isRatesUnavailable,
} from "./import-session-issues";
import {
  type AmbiguousPaymentIssue,
  canAbandonImportSession,
  formatPossibleOrImpossibleDate,
  type ImportSessionIssue,
  type ImportSessionStateValue,
  type ImportSessionSummaryValue,
  type InvalidFieldIssue,
  importIssueId,
  isImportSessionActionable,
  parseImpossibleIsoDate,
  type SavedNumberIssue,
  type UnreadableFileIssue,
} from "./import-session-state";

type ImportItemKind = typeof ImportItemKindSchema.Type;
type ImportItemLabel = ImportSessionView["notAdded"][number]["item"];
type NotAddedEntry = ImportSessionView["notAdded"][number];

// --- Shared details panel (support reference lives here, never as a required step) -------------

export interface ImportSessionDetailsView {
  readonly toggleLabel: string;
  readonly referenceLabel: string;
  readonly reference: string;
  readonly referenceNote: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly files: ReadonlyArray<ImportSessionFileRowView>;
  readonly canAbandon: boolean;
  readonly abandonLabel: string | null;
}

const buildSessionDetails = (
  session: ImportSessionView,
  locale: Locale,
  withOptions: boolean,
): ImportSessionDetailsView => {
  const catalog = importSessionCopy(locale);
  const unreadableReasons = new Map<string, UnreadableFileIssue["reason"]>();
  for (const issue of session.open) {
    if (issue._tag === "UnreadableFile") unreadableReasons.set(issue.fileId, issue.reason);
  }
  const canAbandon = withOptions && canAbandonImportSession(session.state);
  return {
    toggleLabel: withOptions ? catalog.detailsAndOptionsToggle : catalog.detailsToggle,
    referenceLabel: catalog.supportReferenceLabel,
    reference: session.reference,
    referenceNote: catalog.supportReferenceNote,
    copyLabel: catalog.copyReference,
    copiedLabel: catalog.copiedReference,
    files: Arr.map(session.files, (file) =>
      formatSessionFileRow({ file, locale, issueReason: unreadableReasons.get(file.id) }),
    ),
    canAbandon,
    abandonLabel: canAbandon ? catalog.abandon.confirmAbandon : null,
  };
};

// --- Screen 08: Open imports list row ----------------------------------------------------------

export interface ImportSessionListRowView {
  readonly id: string;
  readonly provider: ImportSessionSummaryValue["provider"];
  readonly providerName: string;
  readonly providerMonogram: string | null;
  readonly state: ImportSessionStateValue;
  readonly actionable: boolean;
  readonly title: string;
  readonly progressText: string;
  readonly metaLine: string;
  readonly actionLabel: string;
  readonly actionEmphasis: "primary" | "secondary";
}

const JUST_NOW_MS = 120_000;

const isJustNow = (instant: string, now?: string | Date): boolean => {
  if (now === undefined) return false;
  const a = Date.parse(instant);
  const b = Predicate.isString(now) ? Date.parse(now) : now.getTime();
  const aOk = DateTime.make(a);
  const bOk = DateTime.make(b);
  if (Option.isNone(aOk) || Option.isNone(bOk)) return false;
  return (
    Math.abs(DateTime.toEpochMillis(bOk.value) - DateTime.toEpochMillis(aOk.value)) < JUST_NOW_MS
  );
};

const sessionListStatusText = (summary: ImportSessionSummaryValue, locale: Locale): string => {
  const catalog = importSessionCopy(locale);
  if (summary.state === "review") {
    return summary.issues > 0
      ? selectSessionPlural({ locale, forms: catalog.issuesNeedReview, count: summary.issues })
      : catalog.allIssuesReviewed;
  }
  return catalog.sessionStates[summary.state];
};

const sessionListAction = (
  summary: ImportSessionSummaryValue,
  locale: Locale,
): { readonly label: string; readonly emphasis: "primary" | "secondary" } => {
  const actions = importSessionCopy(locale).listActions;
  if (summary.state === "review") return { label: actions.reviewIssues, emphasis: "primary" };
  if (summary.state === "paused") return { label: actions.viewStatus, emphasis: "secondary" };
  if (
    summary.state === "completed" ||
    summary.state === "abandoned" ||
    summary.state === "expired"
  ) {
    return { label: actions.viewSummary, emphasis: "secondary" };
  }
  return { label: actions.viewProgress, emphasis: "secondary" };
};

const sessionListMetaLine = (
  summary: ImportSessionSummaryValue,
  locale: Locale,
  now?: string | Date,
): string => {
  const catalog = importSessionCopy(locale);
  if (summary.closedAt !== null) {
    return formatSessionText({
      locale,
      template: catalog.closedOn,
      params: { date: formatInstantDate({ locale, instant: summary.closedAt }) },
    });
  }
  const activePart = isJustNow(summary.lastActiveAt, now)
    ? catalog.lastActiveJustNow
    : formatSessionText({
        locale,
        template: catalog.lastActiveOn,
        params: { date: formatInstantDate({ locale, instant: summary.lastActiveAt }) },
      });
  if (summary.openUntil === null) return activePart;
  const untilPart = formatSessionText({
    locale,
    template: catalog.openUntil,
    params: { date: formatInstantDate({ locale, instant: summary.openUntil }) },
  });
  return `${activePart} · ${untilPart}`;
};

/** View model for one row in the Open imports list (screen 08). */
export const presentImportSessionListRow = ({
  summary,
  locale,
  now,
}: {
  readonly summary: ImportSessionSummaryValue;
  readonly locale: Locale;
  readonly now?: string | Date | undefined;
}): ImportSessionListRowView => {
  const catalog = importSessionCopy(locale);
  const providerName = importProviderLabel({ provider: summary.provider, locale });
  const action = sessionListAction(summary, locale);
  const progressText =
    summary.total > 0
      ? formatSessionText({
          locale,
          template: catalog.progressComplete,
          params: { settled: summary.settled, total: summary.total },
        })
      : catalog.progressPreparing;
  return {
    id: summary.id,
    provider: summary.provider,
    providerName,
    providerMonogram: importProviderMonogram(summary.provider),
    state: summary.state,
    actionable: isImportSessionActionable(summary),
    title: `${providerName} · ${sessionListStatusText(summary, locale)}`,
    progressText,
    metaLine: sessionListMetaLine(summary, locale, now),
    actionLabel: action.label,
    actionEmphasis: action.emphasis,
  };
};

// --- Screen 01: Issue list & progress overview -------------------------------------------------

interface ImportIssueRowView {
  readonly id: string;
  readonly tag: ImportSessionIssue["_tag"];
  readonly title: string;
  readonly number: string | null;
  readonly subtitle: string;
  readonly detail: string | null;
  readonly dependentCount: number;
  readonly actionLabel: string;
  readonly actionEmphasis: "primary" | "secondary";
}

export interface ImportSessionOverviewView {
  readonly id: string;
  readonly header: string;
  readonly heading: string;
  readonly metaLine: string;
  readonly summaryLine: string;
  readonly issues: ReadonlyArray<ImportIssueRowView>;
  readonly expiryLine: string | null;
  readonly details: ImportSessionDetailsView;
}

const fieldFixActionLabel = (field: InvalidFieldIssue["field"], locale: Locale): string => {
  const actions = importSessionCopy(locale).issueActions;
  switch (field) {
    case "issuedOn":
    case "dueOn":
    case "taxableSupplyOn":
    case "paidOn":
      return actions.fixDate;
    case "number":
      return actions.fixNumber;
    case "amount":
    case "total":
      return actions.fixAmount;
    case "ico":
      return actions.fixIco;
    case "dic":
      return actions.fixDic;
    case "name":
      return actions.fixName;
  }
};

const invalidFieldRowDetail = (issue: InvalidFieldIssue, locale: Locale): string => {
  const catalog = importSessionCopy(locale);
  if (issue.sourceValue === null) {
    return formatSessionText({
      locale,
      template: catalog.issueDetails.invalidMissingField,
      params: { field: catalog.fieldFix.fieldNames[issue.field] },
    });
  }
  const impossible = parseImpossibleIsoDate(issue.sourceValue);
  if (impossible !== null) {
    return formatSessionText({
      locale,
      template: catalog.issueDetails.invalidDateValue,
      params: {
        value: formatPossibleOrImpossibleDate({ raw: issue.sourceValue, locale, style: "long" }),
      },
    });
  }
  return importSessionReasonText(issue.reason, locale);
};

const presentInvalidFieldRow = (
  issue: InvalidFieldIssue,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const item = formatItemLabel({ item: issue.item, locale });
  const deps = formatDependentsWaiting({ dependents: issue.dependents, locale });
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title: catalog.fieldFix.invalidHeading[issue.field],
    number: item.number,
    subtitle: item.line,
    detail: deps ?? invalidFieldRowDetail(issue, locale),
    dependentCount: issue.dependents.length,
    actionLabel: fieldFixActionLabel(issue.field, locale),
    actionEmphasis: emphasis,
  };
};

const presentAmbiguousPaymentRow = (
  issue: AmbiguousPaymentIssue,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const amount = formatMoney(locale, issue.imported.amount);
  const subtitle = `${issue.document.number} · ${issue.document.customer} · ${amount}`;
  const detail = (() => {
    if (issue.existing !== null) return catalog.issueDetails.ambiguousPaymentDifferentDate;
    if (issue.overpaysBy !== null) {
      return formatSessionText({
        locale,
        template: catalog.issueDetails.ambiguousPaymentOverpay,
        params: { amount: formatMoney(locale, issue.overpaysBy) },
      });
    }
    return null;
  })();
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title:
      issue.existing !== null
        ? catalog.issueTitles.ambiguousPaymentDuplicate
        : catalog.issueTitles.ambiguousPaymentOverpay,
    number: issue.document.number,
    subtitle,
    detail,
    dependentCount: issue.dependents.length,
    actionLabel:
      issue.existing !== null
        ? catalog.issueActions.comparePayments
        : catalog.issueActions.reviewPayment,
    actionEmphasis: emphasis,
  };
};

const presentUnreadableFileRow = (
  issue: UnreadableFileIssue,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const title = (() => {
    if (issue.reason === "unrecognized") return catalog.issueTitles.unreadableUnrecognized;
    if (issue.reason === "empty") return catalog.issueTitles.unreadableEmpty;
    return catalog.issueTitles.unreadableIncomplete;
  })();
  const detail = (() => {
    if (issue.reason === "unrecognized") return catalog.issueDetails.unreadableUnrecognized;
    if (issue.reason === "empty") return catalog.issueDetails.unreadableEmpty;
    return catalog.issueDetails.unreadableIncomplete;
  })();
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title,
    number: null,
    subtitle: issue.fileName,
    detail,
    dependentCount: 0,
    actionLabel: catalog.issueActions.replaceFile,
    actionEmphasis: emphasis,
  };
};

const presentSavedNumberRow = (
  issue: SavedNumberIssue,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const deps = formatDependentsWaiting({ dependents: issue.dependents, locale });
  const subtitle = `${issue.saved.number} · ${issue.saved.customer} · ${formatMoney(locale, issue.saved.total)}`;
  const detail = (() => {
    if (issue.possibleDuplicate) return catalog.issueDetails.savedPossibleDuplicate;
    if (deps !== null) return deps;
    return formatSessionText({
      locale,
      template: catalog.issueDetails.savedDifferentNumber,
      params: { saved: issue.saved.number, source: issue.sourceNumber },
    });
  })();
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title: catalog.issueTitles.savedWithDifferentNumber,
    number: issue.saved.number,
    subtitle,
    detail,
    dependentCount: issue.dependents.length,
    actionLabel: issue.possibleDuplicate
      ? catalog.issueActions.reviewPossibleDuplicate
      : catalog.issueActions.reviewNumber,
    actionEmphasis: emphasis,
  };
};

const presentInvoiceConflictRow = (
  issue: Extract<ImportSessionIssue, { readonly _tag: "NumberTaken" | "PossibleDuplicate" }>,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const item = formatItemLabel({ item: issue.item, locale });
  const deps = formatDependentsWaiting({ dependents: issue.dependents, locale });
  const isNumberTaken = issue._tag === "NumberTaken";
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title: isNumberTaken ? catalog.issueTitles.numberTaken : catalog.issueTitles.possibleDuplicate,
    number: item.number,
    subtitle: item.line,
    detail: deps ?? (isNumberTaken ? null : catalog.issueDetails.possibleDuplicateMatch),
    dependentCount: issue.dependents.length,
    actionLabel: catalog.issueActions.compareInvoices,
    actionEmphasis: emphasis,
  };
};

const presentUnsupportedRow = (
  issue: Extract<ImportSessionIssue, { readonly _tag: "Unsupported" }>,
  locale: Locale,
  emphasis: "primary" | "secondary",
): ImportIssueRowView => {
  const catalog = importSessionCopy(locale);
  const item = formatItemLabel({ item: issue.item, locale });
  const deps = formatDependentsWaiting({ dependents: issue.dependents, locale });
  return {
    id: importIssueId(issue),
    tag: issue._tag,
    title: isRatesUnavailable(issue)
      ? catalog.unsupported.ratesHeading
      : catalog.issueTitles.unsupported,
    number: item.number,
    subtitle: item.line,
    detail: deps ?? importSessionReasonText(issue.reason, locale),
    dependentCount: issue.dependents.length,
    actionLabel: catalog.issueActions.reviewItem,
    actionEmphasis: emphasis,
  };
};

const presentIssueRow = (
  issue: ImportSessionIssue,
  locale: Locale,
  index: number,
): ImportIssueRowView => {
  const emphasis: "primary" | "secondary" = index === 0 ? "primary" : "secondary";
  if (issue._tag === "SavedWithDifferentNumber") {
    return presentSavedNumberRow(issue, locale, emphasis);
  }
  if (issue._tag === "AmbiguousPayment") {
    return presentAmbiguousPaymentRow(issue, locale, emphasis);
  }
  if (issue._tag === "InvalidField") {
    return presentInvalidFieldRow(issue, locale, emphasis);
  }
  if (issue._tag === "UnreadableFile") {
    return presentUnreadableFileRow(issue, locale, emphasis);
  }
  if (issue._tag === "Unsupported") {
    return presentUnsupportedRow(issue, locale, emphasis);
  }
  return presentInvoiceConflictRow(issue, locale, emphasis);
};

const heldBreakdownSummary = (session: ImportSessionView, locale: Locale): string | null => {
  const catalog = importSessionCopy(locale);
  const held = formatKindBreakdown({
    counts: {
      contact: session.counts.contact.held,
      document: session.counts.document.held,
      expense: session.counts.expense.held,
      payment: session.counts.payment.held,
    },
    locale,
  });
  if (held !== "") {
    return formatSessionText({ locale, template: catalog.itemsOnHold, params: { items: held } });
  }
  const brokenFiles = Arr.filter(session.open, (issue) => issue._tag === "UnreadableFile").length;
  return brokenFiles > 0
    ? selectSessionPlural({ locale, forms: catalog.filesNeedReplacement, count: brokenFiles })
    : null;
};

/** View model for screen 01 (Import progress and issue list). */
export const presentImportSessionOverview = ({
  session,
  locale,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
}): ImportSessionOverviewView => {
  const catalog = importSessionCopy(locale);
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const startedDate = formatInstantDate({ locale, instant: session.startedAt });
  const completePart = formatSessionText({
    locale,
    template: catalog.progressComplete,
    params: { settled: session.settled, total: session.total },
  });
  const heldPart = heldBreakdownSummary(session, locale);
  const issueCount = session.open.length > 0 ? session.open.length : session.issues;
  return {
    id: session.id,
    header: catalog.header,
    heading:
      issueCount > 0
        ? selectSessionPlural({ locale, forms: catalog.issuesNeedReview, count: issueCount })
        : catalog.allIssuesReviewed,
    metaLine: `${providerName} · ${startedDate}`,
    summaryLine: heldPart !== null ? `${completePart} · ${heldPart}` : completePart,
    issues: Arr.map(session.open, (issue, index) => presentIssueRow(issue, locale, index)),
    expiryLine:
      session.openUntil !== null
        ? formatSessionText({
            locale,
            template: catalog.expiryLine,
            params: { date: formatInstantDate({ locale, instant: session.openUntil }) },
          })
        : null,
    details: buildSessionDetails(session, locale, true),
  };
};

// --- Screens 07, 07-check, 07c & running/paused/abandoning progress states ---------------------

export interface ImportSessionProgressView {
  readonly id: string;
  readonly header: string;
  readonly state: "running" | "checking" | "resumed" | "paused" | "abandoning";
  readonly showSpinner: boolean;
  readonly heading: string;
  readonly summary: string;
  readonly progressCard: {
    readonly heading: string;
    readonly percent: number;
    readonly caption: string;
  } | null;
  readonly itemCard: {
    readonly heading: string;
    readonly primaryLine: string;
    readonly secondaryLine: string | null;
    readonly number: string | null;
    readonly link: { readonly label: string; readonly target: ImportRecordLinkTarget } | null;
  } | null;
  readonly checkStatusCard: {
    readonly heading: string;
    readonly body: string;
  } | null;
  readonly asideHeading: string;
  readonly asideBody: string;
  readonly asideNote: string | null;
  readonly backLabel: string;
  readonly backEmphasis: "primary" | "secondary";
  readonly details: ImportSessionDetailsView;
}

const progressPercent = (settled: number, total: number): number =>
  total <= 0 ? 0 : Math.min(100, Math.max(0, Math.round((settled / total) * 100)));

type CheckingState = NonNullable<ImportSessionView["checking"]>;

const checkingLink = (
  checking: CheckingState,
  locale: Locale,
): NonNullable<ImportSessionProgressView["itemCard"]>["link"] =>
  checking.document === null
    ? null
    : {
        label:
          checking.item.kind === "payment"
            ? importSessionCopy(locale).summary.viewInvoicePayments
            : importSessionCopy(locale).summary.viewInvoice,
        target: {
          kind: checking.item.kind === "payment" ? "document_payments" : "document",
          id: checking.document,
        },
      };

const buildCheckingItemCard = (
  checking: CheckingState,
  heading: string,
  locale: Locale,
  invoiceLineStyle: boolean,
): NonNullable<ImportSessionProgressView["itemCard"]> => {
  const { item } = checking;
  const link = checkingLink(checking, locale);
  const catalog = importSessionCopy(locale);
  const amount = item.total !== null ? formatMoney(locale, item.total) : null;
  const date = item.date !== null ? formatDate({ locale, date: item.date }) : null;
  if (invoiceLineStyle) {
    const primary = Arr.join(
      Arr.getSomes([Option.fromNullOr(item.name), Option.fromNullOr(amount)]),
      " · ",
    );
    const inv =
      item.number !== null
        ? formatSessionText({
            locale,
            template: catalog.progress.invoicePrefix,
            params: { number: item.number },
          })
        : null;
    const secondary = Arr.join(
      Arr.getSomes([Option.fromNullOr(inv), Option.fromNullOr(date)]),
      " · ",
    );
    return {
      heading: primary !== "" ? primary : heading,
      primaryLine: secondary,
      secondaryLine: null,
      number: item.number,
      link,
    };
  }
  const primary = Arr.join(
    Arr.getSomes([Option.fromNullOr(item.name), Option.fromNullOr(item.number)]),
    " · ",
  );
  const secondary = Arr.join(
    Arr.getSomes([Option.fromNullOr(amount), Option.fromNullOr(date)]),
    " · ",
  );
  return {
    heading,
    primaryLine: primary,
    secondaryLine: secondary !== "" ? secondary : null,
    number: item.number,
    link,
  };
};

const presentCheckingProgress = (
  session: ImportSessionView,
  locale: Locale,
  online: boolean,
): ImportSessionProgressView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.progress;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const remaining = Math.max(0, session.total - session.settled);
  const checking = session.checking;
  const complete = formatSessionText({
    locale,
    template: catalog.progressComplete,
    params: { settled: session.settled, total: session.total },
  });
  if (!online) {
    const time = formatTime({ locale, instant: checking?.checkedAt ?? session.lastActiveAt });
    return {
      id: session.id,
      header: catalog.header,
      state: "checking",
      showSpinner: true,
      heading: copy.checkingHeading,
      summary: formatSessionText({
        locale,
        template: copy.connectionDroppedSummary,
        params: { provider: providerName },
      }),
      progressCard: {
        heading: copy.lastConfirmedProgress,
        percent: progressPercent(session.settled, session.total),
        caption: `${complete} · ${time}`,
      },
      itemCard:
        checking !== null
          ? buildCheckingItemCard(
              checking,
              copy.checkingCardHeading[checking.item.kind],
              locale,
              false,
            )
          : null,
      checkStatusCard: null,
      asideHeading: copy.noActionNeededHeading,
      asideBody: copy.offlineContinueBody,
      asideNote: copy.closeScreenStaysOpen,
      backLabel: catalog.backToImports,
      backEmphasis: "secondary",
      details: buildSessionDetails(session, locale, true),
    };
  }
  const singleRemaining = remaining <= 1 && checking !== null;
  const heading = singleRemaining
    ? copy.checkingOneHeading[checking.item.kind]
    : copy.checkingHeading;
  return {
    id: session.id,
    header: catalog.header,
    state: "checking",
    showSpinner: true,
    heading,
    summary: `${complete} · ${providerName}`,
    progressCard: singleRemaining
      ? null
      : {
          heading: copy.lastConfirmedProgress,
          percent: progressPercent(session.settled, session.total),
          caption: complete,
        },
    itemCard:
      checking !== null
        ? buildCheckingItemCard(
            checking,
            copy.checkingCardHeading[checking.item.kind],
            locale,
            singleRemaining,
          )
        : null,
    checkStatusCard:
      checking !== null
        ? {
            heading: formatSessionText({
              locale,
              template: copy.lastCheckedAt,
              params: { time: formatTime({ locale, instant: checking.checkedAt }) },
            }),
            body: copy.checkingConfirmBody[checking.item.kind],
          }
        : null,
    asideHeading: copy.keepWorkingHeading,
    asideBody: copy.keepWorkingBody,
    asideNote: null,
    backLabel: catalog.backToImports,
    backEmphasis: "primary",
    details: buildSessionDetails(session, locale, true),
  };
};

const presentResumedProgress = (
  session: ImportSessionView,
  resumedItem: ImportItemLabel,
  locale: Locale,
): ImportSessionProgressView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.progress;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const remaining = Math.max(0, session.total - session.settled);
  const complete = formatSessionText({
    locale,
    template: catalog.progressComplete,
    params: { settled: session.settled, total: session.total },
  });
  const amount = resumedItem.total !== null ? formatMoney(locale, resumedItem.total) : null;
  const confirmedHeading =
    amount !== null
      ? `${copy.confirmedItemHeading[resumedItem.kind]} · ${amount}`
      : copy.confirmedItemHeading[resumedItem.kind];
  const primary = Arr.join(
    Arr.getSomes([Option.fromNullOr(resumedItem.name), Option.fromNullOr(resumedItem.number)]),
    " · ",
  );
  return {
    id: session.id,
    header: catalog.header,
    state: "resumed",
    showSpinner: true,
    heading: copy.resumedHeading,
    summary: copy.resumedSummary[resumedItem.kind],
    progressCard: {
      heading: `${providerName} · ${complete}`,
      percent: progressPercent(session.settled, session.total),
      caption:
        remaining > 0
          ? selectSessionPlural({
              locale,
              forms: catalog.progressImportingRemaining,
              count: remaining,
            })
          : complete,
    },
    itemCard: {
      heading: confirmedHeading,
      primaryLine: primary,
      secondaryLine:
        resumedItem.date !== null ? formatDate({ locale, date: resumedItem.date }) : null,
      number: resumedItem.number,
      link: null,
    },
    checkStatusCard: null,
    asideHeading: copy.leaveScreenHeading,
    asideBody: copy.leaveScreenBody,
    asideNote: null,
    backLabel: catalog.backToImports,
    backEmphasis: "secondary",
    details: buildSessionDetails(session, locale, true),
  };
};

/** View model for screens 07, 07-check, 07c, plus `running`, `paused`, and `abandoning`. */
export const presentImportSessionProgress = ({
  session,
  locale,
  online = true,
  resumedItem = null,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
  readonly online?: boolean | undefined;
  /** Item previously shown in `session.checking` when transitioning from `checking` to `running`. */
  readonly resumedItem?: ImportItemLabel | null | undefined;
}): ImportSessionProgressView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.progress;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const complete = formatSessionText({
    locale,
    template: catalog.progressComplete,
    params: { settled: session.settled, total: session.total },
  });
  if (session.state === "checking") {
    return presentCheckingProgress(session, locale, online);
  }
  if (session.state === "paused") {
    return {
      id: session.id,
      header: catalog.header,
      state: "paused",
      showSpinner: false,
      heading: copy.pausedHeading,
      summary: `${complete} · ${providerName}`,
      progressCard: {
        heading: copy.lastConfirmedProgress,
        percent: progressPercent(session.settled, session.total),
        caption: complete,
      },
      itemCard: null,
      checkStatusCard: null,
      asideHeading: copy.pausedHeading,
      asideBody: copy.pausedBody,
      asideNote: copy.pausedGuidance,
      backLabel: catalog.backToImports,
      backEmphasis: "primary",
      details: buildSessionDetails(session, locale, true),
    };
  }
  if (session.state === "abandoning") {
    return {
      id: session.id,
      header: catalog.header,
      state: "abandoning",
      showSpinner: true,
      heading: copy.abandoningHeading,
      summary: `${complete} · ${providerName}`,
      progressCard: {
        heading: copy.lastConfirmedProgress,
        percent: progressPercent(session.settled, session.total),
        caption: complete,
      },
      itemCard: null,
      checkStatusCard: null,
      asideHeading: copy.leaveScreenHeading,
      asideBody: copy.abandoningBody,
      asideNote: null,
      backLabel: catalog.backToImports,
      backEmphasis: "secondary",
      details: buildSessionDetails(session, locale, false),
    };
  }
  if (resumedItem !== null) {
    return presentResumedProgress(session, resumedItem, locale);
  }
  const remaining = Math.max(0, session.total - session.settled);
  const runningHeading =
    session.provider === "other"
      ? copy.runningOtherHeading
      : formatSessionText({
          locale,
          template: copy.runningHeading,
          params: { provider: providerName },
        });
  const runningCaption = (() => {
    if (session.total === 0) return catalog.progressPreparing;
    return remaining > 0
      ? selectSessionPlural({
          locale,
          forms: catalog.progressImportingRemaining,
          count: remaining,
        })
      : complete;
  })();
  return {
    id: session.id,
    header: catalog.header,
    state: "running",
    showSpinner: true,
    heading: runningHeading,
    summary: `${complete} · ${providerName}`,
    progressCard: {
      heading: `${providerName} · ${complete}`,
      percent: progressPercent(session.settled, session.total),
      caption: runningCaption,
    },
    itemCard: null,
    checkStatusCard: null,
    asideHeading: copy.leaveScreenHeading,
    asideBody: copy.leaveScreenBody,
    asideNote: null,
    backLabel: catalog.backToImports,
    backEmphasis: "secondary",
    details: buildSessionDetails(session, locale, true),
  };
};

// --- Screen 08b: Abandon confirmation ----------------------------------------------------------

export interface ImportAbandonConfirmView {
  readonly id: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly staysHeading: string;
  readonly staysBody: string;
  readonly droppedHeading: string | null;
  readonly droppedBody: string | null;
  readonly cannotResumeHeading: string;
  readonly keepOpenLabel: string;
  readonly confirmLabel: string;
}

/** View model for screen 08b (Abandon confirmation). Never mentions deleting user files. */
export const presentAbandonConfirmation = ({
  session,
  locale,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
}): ImportAbandonConfirmView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.abandon;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const startedDate = formatInstantDate({ locale, instant: session.startedAt });
  const remaining = Math.max(0, session.total - session.settled);
  const heldBreakdown = formatKindBreakdown({
    counts: {
      contact: session.counts.contact.held,
      document: session.counts.document.held,
      expense: session.counts.expense.held,
      payment: session.counts.payment.held,
    },
    locale,
  });
  const heldTotal =
    session.counts.contact.held +
    session.counts.document.held +
    session.counts.expense.held +
    session.counts.payment.held;
  const droppedBody = (() => {
    if (session.state === "checking" || session.checking !== null) return copy.finishingSaveFirst;
    if (heldBreakdown === "") return null;
    return formatSessionText({
      locale,
      template: heldTotal === 1 ? copy.stillOnHoldOne : copy.stillOnHold,
      params: { items: heldBreakdown },
    });
  })();
  return {
    id: session.id,
    backLabel: catalog.backToIssues,
    heading: copy.heading,
    subtitle: `${providerName} · ${startedDate}`,
    staysHeading:
      session.settled > 0
        ? selectSessionPlural({ locale, forms: copy.staysInKvitbit, count: session.settled })
        : copy.noneImportedYet,
    staysBody: session.settled > 0 ? copy.staysBody : copy.noneImportedBody,
    droppedHeading:
      remaining > 0
        ? selectSessionPlural({ locale, forms: copy.wontBeImported, count: remaining })
        : null,
    droppedBody,
    cannotResumeHeading: copy.cannotResume,
    keepOpenLabel: copy.keepOpen,
    confirmLabel: copy.confirmAbandon,
  };
};

// --- Screen 08c: Closed after 30 days (expired) or abandoned -----------------------------------

export interface ImportClosedSessionView {
  readonly id: string;
  readonly header: string;
  readonly reason: "expired" | "abandoned";
  readonly heading: string;
  readonly subtitle: string;
  readonly importedHeading: string;
  readonly importedBody: string | null;
  readonly notImportedHeading: string | null;
  readonly notImportedBody: string | null;
  readonly viewNotImportedLabel: string | null;
  readonly notImportedItems: ReadonlyArray<FormattedItemParts>;
  readonly backLabel: string;
  readonly startAnotherLabel: string;
  readonly details: ImportSessionDetailsView;
}

const totalAddedCount = (counts: ImportSessionView["counts"]): number =>
  counts.contact.added + counts.document.added + counts.expense.added + counts.payment.added;

const totalNotImportedCount = (counts: ImportSessionView["counts"]): number =>
  counts.contact.notImported +
  counts.document.notImported +
  counts.expense.notImported +
  counts.payment.notImported;

/** View model for screen 08c (expired after 30 days) and abandoned sessions. */
export const presentClosedSession = ({
  session,
  locale,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
}): ImportClosedSessionView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.closed;
  const isExpired = session.state === "expired";
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const startedDate = formatInstantDate({ locale, instant: session.startedAt });
  const importedCount = session.settled;
  const notImportedEntries = Arr.filter(
    session.notAdded,
    (entry) => entry.outcome === "not_imported",
  );
  const notImportedCount = Math.max(
    notImportedEntries.length,
    totalNotImportedCount(session.counts),
    Math.max(0, session.total - session.settled),
  );
  const closedDate =
    session.closedAt !== null ? formatInstantDate({ locale, instant: session.closedAt }) : null;
  const notImportedBody = (() => {
    if (isExpired) {
      return closedDate !== null
        ? formatSessionText({
            locale,
            template: copy.expiredReason,
            params: { date: closedDate },
          })
        : copy.expiredReasonNoDate;
    }
    return closedDate !== null
      ? formatSessionText({
          locale,
          template: copy.abandonedReason,
          params: { date: closedDate },
        })
      : copy.abandonedReasonNoDate;
  })();
  const importedBody = (() => {
    if (importedCount <= 0) return null;
    return importedCount === 1 ? copy.stillInKvitbitOne : copy.stillInKvitbit;
  })();
  return {
    id: session.id,
    header: catalog.header,
    reason: isExpired ? "expired" : "abandoned",
    heading: isExpired ? copy.expiredHeading : copy.abandonedHeading,
    subtitle: `${providerName} · ${startedDate}`,
    importedHeading:
      importedCount > 0
        ? selectSessionPlural({ locale, forms: copy.wereImported, count: importedCount })
        : copy.noneWereImported,
    importedBody,
    notImportedHeading:
      notImportedCount > 0
        ? selectSessionPlural({ locale, forms: copy.werentImported, count: notImportedCount })
        : null,
    notImportedBody: notImportedCount > 0 ? notImportedBody : null,
    viewNotImportedLabel:
      notImportedCount > 0
        ? selectSessionPlural({ locale, forms: copy.viewNotImported, count: notImportedCount })
        : null,
    notImportedItems: Arr.map(notImportedEntries, (entry) =>
      formatItemLabel({ item: entry.item, locale }),
    ),
    backLabel: catalog.backToImports,
    startAnotherLabel: copy.startAnother,
    details: buildSessionDetails(session, locale, false),
  };
};

// --- Screens 09 & 09b: Final summary -----------------------------------------------------------

interface ImportSummaryCountRowView {
  readonly kind: ImportItemKind;
  readonly label: string;
  readonly added: number;
}

export type ImportRecordLinkTarget =
  | { readonly kind: "document"; readonly id: string }
  | { readonly kind: "document_payments"; readonly id: string }
  | { readonly kind: "contact"; readonly id: string }
  | { readonly kind: "expense"; readonly id: string };

interface ImportNotAddedRowView {
  readonly key: string;
  readonly outcome: NotAddedEntry["outcome"];
  readonly title: string;
  readonly number: string | null;
  readonly subtitle: string;
  readonly total: MoneyDisplay | null;
  readonly linkLabel: string | null;
  readonly linkTarget: ImportRecordLinkTarget | null;
}

export interface ImportSummaryView {
  readonly id: string;
  readonly header: string;
  readonly heading: string;
  readonly summaryLine: string;
  readonly addedHeading: string | null;
  readonly counts: ReadonlyArray<ImportSummaryCountRowView>;
  readonly notAddedHeading: string | null;
  readonly notAdded: ReadonlyArray<ImportNotAddedRowView>;
  readonly details: ImportSessionDetailsView;
  readonly importMoreLabel: string;
  readonly goToInvoicesLabel: string;
}

const notAddedTitle = (entry: NotAddedEntry, locale: Locale): string => {
  const copy = importSessionCopy(locale).summary;
  switch (entry.outcome) {
    case "matched":
      return copy.notAddedMatched[entry.item.kind];
    case "already_recorded":
      return copy.notAddedAlreadyRecorded[entry.item.kind];
    case "skipped":
      return copy.notAddedSkipped;
    case "not_imported":
      return copy.notAddedNotImported;
  }
};

const notAddedLink = (
  entry: NotAddedEntry,
  locale: Locale,
): { readonly label: string | null; readonly target: ImportRecordLinkTarget | null } => {
  if (entry.record === null) return { label: null, target: null };
  const copy = importSessionCopy(locale).summary;
  if ("document" in entry.record) {
    return entry.item.kind === "payment"
      ? {
          label: copy.viewInvoicePayments,
          target: { kind: "document_payments", id: entry.record.document },
        }
      : { label: copy.viewInvoice, target: { kind: "document", id: entry.record.document } };
  }
  if ("contact" in entry.record) {
    return { label: copy.viewContact, target: { kind: "contact", id: entry.record.contact } };
  }
  return { label: copy.viewExpense, target: { kind: "expense", id: entry.record.expense } };
};

const summaryCountRows = (
  counts: ImportSessionView["counts"],
  locale: Locale,
): ReadonlyArray<ImportSummaryCountRowView> => {
  const labels = importSessionCopy(locale).kindSectionLabels;
  const ordered: ReadonlyArray<{
    readonly kind: ImportItemKind;
    readonly total: number;
    readonly added: number;
  }> = [
    { kind: "contact", total: counts.contact.total, added: counts.contact.added },
    { kind: "document", total: counts.document.total, added: counts.document.added },
    { kind: "payment", total: counts.payment.total, added: counts.payment.added },
    { kind: "expense", total: counts.expense.total, added: counts.expense.added },
  ];
  return Arr.map(
    Arr.filter(ordered, (row) => row.total > 0 || row.added > 0),
    (row) => ({ kind: row.kind, label: labels[row.kind], added: row.added }),
  );
};

/** View model for screens 09 (all added) and 09b (added + not-added list). */
export const presentImportSummary = ({
  session,
  locale,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
}): ImportSummaryView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.summary;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const addedCount = totalAddedCount(session.counts);
  const hasNotAdded = session.notAdded.length > 0;
  const summaryLine = hasNotAdded
    ? formatSessionText({
        locale,
        template: copy.partialInKvitbit,
        params: { added: addedCount, total: session.total, provider: providerName },
      })
    : selectSessionPlural({
        locale,
        forms: copy.allInKvitbit,
        count: session.total,
        extra: { provider: providerName },
      });
  const notAdded: ReadonlyArray<ImportNotAddedRowView> = Arr.map(session.notAdded, (entry) => {
    const item = formatItemLabel({ item: entry.item, locale });
    const link = notAddedLink(entry, locale);
    return {
      key: entry.item.key,
      outcome: entry.outcome,
      title: notAddedTitle(entry, locale),
      number: item.number,
      subtitle: item.line,
      total: item.total,
      linkLabel: link.label,
      linkTarget: link.target,
    };
  });
  return {
    id: session.id,
    header: catalog.header,
    heading: copy.heading,
    summaryLine,
    addedHeading: hasNotAdded ? copy.addedHeading : null,
    counts: summaryCountRows(session.counts, locale),
    notAddedHeading: hasNotAdded ? copy.notAddedHeading : null,
    notAdded,
    details: buildSessionDetails(session, locale, false),
    importMoreLabel: copy.importMoreFiles,
    goToInvoicesLabel: copy.goToInvoices,
  };
};

// --- Top-level screen dispatcher ---------------------------------------------------------------

export type ImportSessionScreenView =
  | { readonly _tag: "Progress"; readonly view: ImportSessionProgressView }
  | { readonly _tag: "Overview"; readonly view: ImportSessionOverviewView }
  | { readonly _tag: "Summary"; readonly view: ImportSummaryView }
  | { readonly _tag: "Closed"; readonly view: ImportClosedSessionView };

/** Dispatches an `ImportSessionView` into the render-ready top-level screen for its state. */
export const presentImportSessionScreen = ({
  session,
  locale,
  online,
  resumedItem,
}: {
  readonly session: ImportSessionView;
  readonly locale: Locale;
  readonly online?: boolean | undefined;
  readonly resumedItem?: ImportItemLabel | null | undefined;
}): ImportSessionScreenView => {
  switch (session.state) {
    case "running":
    case "checking":
    case "paused":
    case "abandoning":
      return {
        _tag: "Progress",
        view: presentImportSessionProgress({ session, locale, online, resumedItem }),
      };
    case "review":
      return { _tag: "Overview", view: presentImportSessionOverview({ session, locale }) };
    case "completed":
      return { _tag: "Summary", view: presentImportSummary({ session, locale }) };
    case "abandoned":
    case "expired":
      return { _tag: "Closed", view: presentClosedSession({ session, locale }) };
  }
};

// --- Re-exports for single-module consumption --------------------------------------------------

export {
  formatSessionText,
  importProviderLabel,
  importSessionCatalogs,
  importSessionCopy,
  importSessionReasonText,
  selectSessionPlural,
} from "./import-session-copy";
export type {
  ComparedLineView,
  ComparisonRowView,
  FilePreviewGroupView,
  ImportBulkFixPreviewView,
  ImportFileReplacementView,
  ImportInvalidFieldView,
  ImportInvoiceComparisonView,
  ImportSavedNumberView,
  PaymentComparisonRowView,
  ReplaceableFile,
  SavedDocumentCardView,
} from "./import-session-issues";
export {
  findReplaceableFile,
  presentAmbiguousPayment,
  presentBulkFieldPreview,
  presentFileReplacement,
  presentInvalidFieldFix,
  presentInvoiceComparison,
  presentSavedNumberIssue,
  presentUnsupportedIssue,
} from "./import-session-issues";
export type {
  AmbiguousPaymentChoice,
  AmbiguousPaymentIssue,
  ImportSessionErrorView,
  ImportSessionIssue,
  ImportSessionStateValue,
  ImportSessionSummaryValue,
  InvalidFieldIssue,
  InvoiceConflictIssue,
  NumberTakenIssue,
  PossibleDuplicateIssue,
  SavedNumberIssue,
  UnreadableFileIssue,
  UnsupportedIssue,
} from "./import-session-state";
export {
  buildAmbiguousPaymentResolution,
  buildBulkEditResolutions,
  buildChangeSavedNumberResolution,
  buildEditFieldResolution,
  buildImportSeparatelyResolution,
  buildKeepSavedNumberResolution,
  buildSkipResolution,
  buildUseExistingResolution,
  canAbandonImportSession,
  daysInMonth,
  describeImportSessionError,
  findImportIssue,
  INITIAL_AMBIGUOUS_PAYMENT_CHOICE,
  importIssueId,
  importSessionPollPolicy,
  initBulkSelection,
  isBulkKeySelected,
  isImportSessionActionable,
  isImportSessionActive,
  isImportSessionClosed,
  nextImportIssue,
  setAllBulkSelection,
  toggleBulkSelection,
  validateImportFieldValue,
} from "./import-session-state";
