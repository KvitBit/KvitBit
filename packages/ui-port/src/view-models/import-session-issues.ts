import type {
  ImportCheckResponse,
  ImportComparedDocument,
  ImportComparedField,
  ImportItemKindSchema,
  ImportProviderIdSchema,
  ImportReplacePreview,
  ImportSessionFile,
  ImportSessionView,
} from "@kvitbit/api-contract";
import { type Locale, type Money, MoneyMath } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { formatDate } from "../format/date";
import { formatMoney, type MoneyDisplay, moneyDisplay } from "../format/money";
import {
  formatSessionText,
  importProviderLabel,
  importSessionCopy,
  importSessionReasonText,
  joinSessionList,
  selectSessionPlural,
} from "./import-session-copy";
import {
  type AmbiguousPaymentChoice,
  type AmbiguousPaymentIssue,
  calendarDaysBetween,
  findImportIssue,
  formatPossibleOrImpossibleDate,
  formatStandaloneMonth,
  type ImportFieldInputKind,
  type InvalidFieldIssue,
  type InvoiceConflictIssue,
  importFieldInputKind,
  importIssueId,
  isBulkKeySelected,
  parseImpossibleIsoDate,
  type SavedNumberIssue,
  type UnreadableFileIssue,
  type UnsupportedIssue,
  validateImportFieldValue,
} from "./import-session-state";
import { importGuide } from "./imports";

type ImportProvider = typeof ImportProviderIdSchema.Type;
type ImportItemKind = typeof ImportItemKindSchema.Type;
type ImportItemLabel = ImportSessionView["notAdded"][number]["item"];
type ImportCheckResultItem = (typeof ImportCheckResponse.Type)["results"][number];
type ImportSessionFileValue = typeof ImportSessionFile.Type;
type ImportReplacePreviewValue = typeof ImportReplacePreview.Type;
type ImportComparedFieldValue = typeof ImportComparedField.Type;

export interface FormattedItemParts {
  readonly key: string;
  readonly kind: ImportItemKind;
  readonly number: string | null;
  readonly name: string | null;
  readonly total: MoneyDisplay | null;
  readonly date: string | null;
  /** Joined single-line summary, e.g. `FV-2026-042 · Studio Lípa · CZK 12,400.00`. */
  readonly line: string;
}

export const formatItemLabel = ({
  item,
  locale,
}: {
  readonly item: ImportItemLabel;
  readonly locale: Locale;
}): FormattedItemParts => {
  const total = item.total !== null ? moneyDisplay(locale, item.total) : null;
  const date = item.date !== null ? formatDate({ locale, date: item.date }) : null;
  const parts = Arr.getSomes([
    Option.fromNullOr(item.number),
    Option.fromNullOr(item.name),
    total !== null ? Option.some(total.text) : Option.none(),
  ]);
  const fallback = parts.length === 0 && date !== null ? [date] : parts;
  return {
    key: item.key,
    kind: item.kind,
    number: item.number,
    name: item.name,
    total,
    date,
    line: Arr.join(fallback, " · "),
  };
};

export const formatKindBreakdown = ({
  counts,
  locale,
}: {
  readonly counts: {
    readonly contact: number;
    readonly document: number;
    readonly expense: number;
    readonly payment: number;
  };
  readonly locale: Locale;
}): string => {
  const kindCopy = importSessionCopy(locale).kindCounts;
  const parts: Array<string> = [];
  if (counts.contact > 0) {
    parts.push(selectSessionPlural({ locale, forms: kindCopy.contact, count: counts.contact }));
  }
  if (counts.document > 0) {
    parts.push(selectSessionPlural({ locale, forms: kindCopy.document, count: counts.document }));
  }
  if (counts.expense > 0) {
    parts.push(selectSessionPlural({ locale, forms: kindCopy.expense, count: counts.expense }));
  }
  if (counts.payment > 0) {
    parts.push(selectSessionPlural({ locale, forms: kindCopy.payment, count: counts.payment }));
  }
  return joinSessionList({ locale, parts });
};

const countItemKinds = (
  items: ReadonlyArray<Pick<ImportItemLabel, "kind">>,
): {
  readonly contact: number;
  readonly document: number;
  readonly expense: number;
  readonly payment: number;
} => {
  let contact = 0;
  let document = 0;
  let expense = 0;
  let payment = 0;
  for (const item of items) {
    if (item.kind === "contact") contact += 1;
    else if (item.kind === "document") document += 1;
    else if (item.kind === "expense") expense += 1;
    else payment += 1;
  }
  return { contact, document, expense, payment };
};

export const formatDependentsWaiting = ({
  dependents,
  locale,
}: {
  readonly dependents: ReadonlyArray<ImportItemLabel>;
  readonly locale: Locale;
}): string | null => {
  if (dependents.length === 0) return null;
  const copy = importSessionCopy(locale).dependentsWaiting;
  const allPayments = Arr.every(dependents, (dep) => dep.kind === "payment");
  return selectSessionPlural({
    locale,
    forms: allPayments ? copy.payment : copy.item,
    count: dependents.length,
  });
};

const formatDependentsOnHold = (
  dependents: ReadonlyArray<ImportItemLabel>,
  locale: Locale,
): string | null => {
  if (dependents.length === 0) return null;
  const copy = importSessionCopy(locale).dependentsOnHold;
  const allPayments = Arr.every(dependents, (dep) => dep.kind === "payment");
  return selectSessionPlural({
    locale,
    forms: allPayments ? copy.payment : copy.item,
    count: dependents.length,
  });
};

const formatNextReviewDependents = (
  dependents: ReadonlyArray<ImportItemLabel>,
  locale: Locale,
): string | null => {
  if (dependents.length === 0) return null;
  const copy = importSessionCopy(locale).nextReviewDependents;
  const allPayments = Arr.every(dependents, (dep) => dep.kind === "payment");
  return selectSessionPlural({
    locale,
    forms: allPayments ? copy.payment : copy.item,
    count: dependents.length,
  });
};

const isSettledAmount = (money: Money): boolean =>
  MoneyMath.isZero(money) || MoneyMath.isNegative(money);

// --- Screen 02 & 02b: Compare invoices & preview payments --------------------------------------

export interface ComparisonRowView {
  readonly field: "number" | "customer" | "issuedOn" | "dueOn" | "total";
  readonly label: string;
  readonly importedValue: string;
  readonly existingValue: string;
  readonly isDifferent: boolean;
  readonly monospace: boolean;
}

export interface ComparedLineView {
  readonly description: string;
  readonly quantity: string | null;
  readonly unitPrice: string;
  readonly ratePercent: string;
}

interface PaymentEffectRowView {
  readonly key: string;
  readonly amount: MoneyDisplay;
  readonly paidOn: string;
  readonly note: string | null;
  readonly effect: "add" | "already_recorded" | "review";
  readonly effectLabel: string;
  readonly emphasizeEffect: boolean;
}

export interface ImportInvoiceComparisonView {
  readonly issueId: string;
  readonly kind: "NumberTaken" | "PossibleDuplicate";
  readonly backLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly importedColumnLabel: string;
  readonly existingColumnLabel: string;
  readonly rows: ReadonlyArray<ComparisonRowView>;
  readonly compareLinesLabel: string;
  readonly vatLabel: string;
  readonly importedVat: MoneyDisplay;
  readonly existingVat: MoneyDisplay;
  readonly importedLines: ReadonlyArray<ComparedLineView>;
  readonly existingLines: ReadonlyArray<ComparedLineView>;
  readonly lineHeaders: {
    readonly description: string;
    readonly quantity: string;
    readonly unitPrice: string;
    readonly vatRate: string;
  };
  readonly paymentsHeading: string;
  readonly payments: ReadonlyArray<PaymentEffectRowView>;
  readonly outcomeText: string;
  readonly confirmLabel: string;
  readonly canConfirmExisting: boolean;
  readonly alternativesHeading: string;
  readonly canCorrectNumber: boolean;
  readonly correctNumberLabel: string | null;
  readonly canImportSeparately: boolean;
  readonly importSeparatelyLabel: string | null;
  readonly skipLabel: string;
}

const differenceSentence = (
  differences: ReadonlyArray<ImportComparedFieldValue>,
  locale: Locale,
): string => {
  const copy = importSessionCopy(locale).compareInvoice;
  if (differences.length === 0) return copy.diffNone;
  if (differences.length > 1) return copy.diffMultiple;
  switch (differences[0]) {
    case "number":
      return copy.diffNumber;
    case "customer":
      return copy.diffCustomer;
    case "currency":
      return copy.diffCurrency;
    case "issuedOn":
      return copy.diffIssuedOn;
    case "dueOn":
      return copy.diffDueOn;
    case "total":
      return copy.diffTotal;
    default:
      return copy.diffMultiple;
  }
};

const buildComparisonRows = (
  issue: InvoiceConflictIssue,
  locale: Locale,
): ReadonlyArray<ComparisonRowView> => {
  const copy = importSessionCopy(locale).compareInvoice;
  const hasDiff = (field: ImportComparedFieldValue): boolean =>
    Arr.contains(issue.differences, field);
  return [
    {
      field: "number",
      label: copy.fieldNumber,
      importedValue: issue.imported.number,
      existingValue: issue.existing.number,
      isDifferent: hasDiff("number"),
      monospace: true,
    },
    {
      field: "customer",
      label: copy.fieldCustomer,
      importedValue: issue.imported.customer,
      existingValue: issue.existing.customer,
      isDifferent: hasDiff("customer"),
      monospace: false,
    },
    {
      field: "issuedOn",
      label: copy.fieldIssued,
      importedValue: formatDate({ locale, date: issue.imported.issuedOn }),
      existingValue: formatDate({ locale, date: issue.existing.issuedOn }),
      isDifferent: hasDiff("issuedOn"),
      monospace: false,
    },
    {
      field: "dueOn",
      label: copy.fieldDue,
      importedValue: formatDate({ locale, date: issue.imported.dueOn }),
      existingValue: formatDate({ locale, date: issue.existing.dueOn }),
      isDifferent: hasDiff("dueOn"),
      monospace: false,
    },
    {
      field: "total",
      label: copy.fieldTotal,
      importedValue: formatMoney(locale, issue.imported.total),
      existingValue: formatMoney(locale, issue.existing.total),
      isDifferent: hasDiff("total") || hasDiff("currency"),
      monospace: false,
    },
  ];
};

const addPaymentsSentence = (issue: InvoiceConflictIssue, locale: Locale): string | null => {
  const copy = importSessionCopy(locale).compareInvoice;
  const added = Arr.filter(issue.payments, (p) => p.effect === "add");
  if (added.length === 0) return null;
  const paidAfter = isSettledAmount(issue.outstandingAfter);
  const remaining = formatMoney(locale, issue.outstandingAfter);
  const summed = MoneyMath.sum(
    issue.existing.total.currency,
    Arr.map(added, (p) => p.payment.amount),
  );
  if (Result.isSuccess(summed)) {
    const amount = formatMoney(locale, summed.success);
    return paidAfter
      ? formatSessionText({ locale, template: copy.addingMarksPaid, params: { amount } })
      : formatSessionText({
          locale,
          template: copy.addingLeavesDue,
          params: { amount, remaining },
        });
  }
  return paidAfter
    ? selectSessionPlural({ locale, forms: copy.addingManyMarksPaid, count: added.length })
    : selectSessionPlural({
        locale,
        forms: copy.addingManyLeavesDue,
        count: added.length,
        extra: { remaining },
      });
};

const reviewPaymentsSentence = (issue: InvoiceConflictIssue, locale: Locale): string | null => {
  const copy = importSessionCopy(locale).compareInvoice;
  const review = Arr.filter(issue.payments, (p) => p.effect === "review");
  if (review.length === 0) return null;
  if (review.length === 1 && review[0] !== undefined) {
    return formatSessionText({
      locale,
      template: copy.reviewSinglePayment,
      params: { amount: formatMoney(locale, review[0].payment.amount) },
    });
  }
  return selectSessionPlural({ locale, forms: copy.reviewMultiplePayments, count: review.length });
};

const invoiceOutcomeSentence = (issue: InvoiceConflictIssue, locale: Locale): string => {
  const copy = importSessionCopy(locale).compareInvoice;
  const dueDiffOnly = issue.differences.length === 1 && issue.differences[0] === "dueOn";
  const keepSentence = dueDiffOnly ? copy.keepExistingAndDueDate : copy.keepExisting;
  const addSentence = addPaymentsSentence(issue, locale);
  const reviewSentence = reviewPaymentsSentence(issue, locale);
  const parts = [keepSentence];
  if (addSentence !== null) parts.push(addSentence);
  if (reviewSentence !== null) parts.push(reviewSentence);
  if (addSentence === null && reviewSentence === null && issue.payments.length > 0) {
    parts.push(copy.noNewPayments);
  }
  return Arr.join(parts, " ");
};

const mapPaymentEffects = (
  issue: InvoiceConflictIssue,
  locale: Locale,
): ReadonlyArray<PaymentEffectRowView> => {
  const copy = importSessionCopy(locale).compareInvoice;
  return Arr.map(issue.payments, (entry) => ({
    key: entry.key,
    amount: moneyDisplay(locale, entry.payment.amount),
    paidOn: formatDate({ locale, date: entry.payment.paidOn }),
    note: entry.payment.note,
    effect: entry.effect,
    effectLabel: (() => {
      if (entry.effect === "already_recorded") return copy.paymentAlreadyRecorded;
      return entry.effect === "add" ? copy.paymentWillBeAdded : copy.paymentNeedsReview;
    })(),
    emphasizeEffect: entry.effect !== "already_recorded",
  }));
};

/** View model for screens 02 (`NumberTaken`) and 02b (`PossibleDuplicate`). */
export const presentInvoiceComparison = ({
  issue,
  provider,
  locale,
}: {
  readonly issue: InvoiceConflictIssue;
  readonly provider: ImportProvider;
  readonly locale: Locale;
}): ImportInvoiceComparisonView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.compareInvoice;
  const isNumberTaken = issue._tag === "NumberTaken";
  const lead = isNumberTaken ? copy.numberTakenLead : copy.possibleDuplicateLead;
  const diff = differenceSentence(issue.differences, locale);
  const addCount = Arr.filter(issue.payments, (p) => p.effect === "add").length;
  const hasPayments = issue.payments.length > 0 || issue.dependents.length > 0;
  return {
    issueId: importIssueId(issue),
    kind: issue._tag,
    backLabel: catalog.backToIssues,
    heading: copy.heading,
    subtitle: `${lead} ${diff}`,
    importedColumnLabel: importProviderLabel({ provider, locale }),
    existingColumnLabel: catalog.inKvitbit,
    rows: buildComparisonRows(issue, locale),
    compareLinesLabel: copy.compareLinesToggle,
    vatLabel: copy.fieldVat,
    importedVat: moneyDisplay(locale, issue.imported.vat),
    existingVat: moneyDisplay(locale, issue.existing.vat),
    importedLines: issue.imported.lines,
    existingLines: issue.existing.lines,
    lineHeaders: {
      description: copy.lineDescription,
      quantity: copy.lineQuantity,
      unitPrice: copy.lineUnitPrice,
      vatRate: copy.lineVatRate,
    },
    paymentsHeading: copy.paymentsHeading,
    payments: mapPaymentEffects(issue, locale),
    outcomeText: invoiceOutcomeSentence(issue, locale),
    confirmLabel:
      addCount > 0
        ? selectSessionPlural({ locale, forms: copy.confirmUseExistingAndAdd, count: addCount })
        : copy.confirmUseExisting,
    canConfirmExisting: issue.existing.id !== null,
    alternativesHeading: copy.alternativesHeading,
    canCorrectNumber: isNumberTaken && issue.canEditNumber,
    correctNumberLabel: isNumberTaken && issue.canEditNumber ? copy.correctNumber : null,
    canImportSeparately: !isNumberTaken,
    importSeparatelyLabel: !isNumberTaken ? copy.importSeparately : null,
    skipLabel: hasPayments ? copy.skipInvoiceAndPayments : copy.skipInvoice,
  };
};

// --- Screen 03, 03b, 03c: Saved with a different number ----------------------------------------

export interface SavedDocumentCardView {
  readonly heading: string;
  readonly documentId: string | null;
  readonly number: string;
  readonly openLabel: string;
  readonly summaryLine: string;
  readonly issuedLine: string;
}

interface SavedNumberEditView {
  readonly label: string;
  readonly value: string;
  readonly statusText: string | null;
  readonly statusTone: "neutral" | "positive" | "error";
  readonly reservedNote: string;
  readonly canSave: boolean;
  readonly saveLabel: string;
  readonly cancelLabel: string;
}

export interface ImportSavedNumberView {
  readonly issueId: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly savedCard: SavedDocumentCardView;
  readonly holderCard: SavedDocumentCardView | null;
  readonly mode: "possible_duplicate" | "choose" | "edit";
  readonly possibleDuplicate: {
    readonly heading: string;
    readonly body: string;
    readonly note: string;
    readonly reviewLabel: string;
    readonly laterLabel: string;
  } | null;
  readonly choice: {
    readonly heading: string;
    readonly body: string;
    readonly keepLabel: string;
    readonly canChangeNumber: boolean;
    readonly changeLabel: string;
  };
  readonly edit: SavedNumberEditView;
  readonly dependentsNextHint: string | null;
}

const buildDocumentCard = (
  heading: string,
  doc: typeof ImportComparedDocument.Type,
  locale: Locale,
): SavedDocumentCardView => {
  const copy = importSessionCopy(locale).savedNumber;
  return {
    heading,
    documentId: doc.id,
    number: doc.number,
    openLabel: copy.openInvoice,
    summaryLine: `${doc.customer} · ${formatMoney(locale, doc.total)}`,
    issuedLine: formatSessionText({
      locale,
      template: copy.issuedOn,
      params: { date: formatDate({ locale, date: doc.issuedOn }) },
    }),
  };
};

const evaluateSavedNumberEdit = ({
  issue,
  draftNumber,
  checking,
  checkResult,
  locale,
}: {
  readonly issue: SavedNumberIssue;
  readonly draftNumber: string;
  readonly checking: boolean;
  readonly checkResult: ImportCheckResultItem | null;
  readonly locale: Locale;
}): SavedNumberEditView => {
  const copy = importSessionCopy(locale).savedNumber;
  const takenValues = issue.holder !== null ? [issue.holder.number] : [];
  const validation = validateImportFieldValue({
    field: "number",
    value: draftNumber,
    locale,
    currentValue: issue.saved.number,
    takenValues,
  });
  let statusText: string | null = null;
  let statusTone: "neutral" | "positive" | "error" = "neutral";
  let canSave = false;
  if (!validation.valid) {
    statusText = Str.trim(draftNumber) === "" ? null : validation.error;
    statusTone = statusText === null ? "neutral" : "error";
  } else if (checking) {
    statusText = copy.checkingNumber;
    statusTone = "neutral";
  } else if (checkResult !== null && checkResult.problem !== null) {
    statusText = importSessionReasonText(checkResult.problem.reason, locale);
    statusTone = "error";
  } else if (checkResult !== null) {
    statusText = copy.numberAvailable;
    statusTone = "positive";
    canSave = true;
  } else {
    canSave = true;
  }
  return {
    label: formatSessionText({
      locale,
      template: copy.newNumberLabel,
      params: { customer: issue.saved.customer },
    }),
    value: draftNumber,
    statusText,
    statusTone,
    reservedNote: formatSessionText({
      locale,
      template: copy.oldNumberReserved,
      params: { number: issue.saved.number },
    }),
    canSave,
    saveLabel: copy.saveNewNumber,
    cancelLabel: copy.cancel,
  };
};

/** View model for screens 03 (keep/change), 03b (edit number) and 03c (possible duplicate). */
export const presentSavedNumberIssue = ({
  issue,
  provider,
  locale,
  editing = false,
  reviewDuplicateExpanded = false,
  draftNumber = "",
  checking = false,
  checkResult = null,
}: {
  readonly issue: SavedNumberIssue;
  readonly provider: ImportProvider;
  readonly locale: Locale;
  readonly editing?: boolean | undefined;
  readonly reviewDuplicateExpanded?: boolean | undefined;
  readonly draftNumber?: string | undefined;
  readonly checking?: boolean | undefined;
  readonly checkResult?: ImportCheckResultItem | null | undefined;
}): ImportSavedNumberView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.savedNumber;
  const providerName = importProviderLabel({ provider, locale });
  const mode: ImportSavedNumberView["mode"] = (() => {
    if (editing && issue.canEditNumber) return "edit";
    if (issue.possibleDuplicate && !reviewDuplicateExpanded) return "possible_duplicate";
    return "choose";
  })();
  const depsOnHold = formatDependentsOnHold(issue.dependents, locale);
  const duplicateNote =
    depsOnHold !== null
      ? `${depsOnHold} ${copy.possibleDuplicateNoMerge}`
      : copy.possibleDuplicateNoMerge;
  return {
    issueId: importIssueId(issue),
    backLabel: catalog.backToIssues,
    heading: copy.heading,
    subtitle: formatSessionText({
      locale,
      template: copy.subtitle,
      params: { provider: providerName },
    }),
    savedCard: buildDocumentCard(copy.savedByImport, issue.saved, locale),
    holderCard:
      issue.holder !== null
        ? buildDocumentCard(
            formatSessionText({
              locale,
              template: copy.alreadyUsingProviderNumber,
              params: { provider: providerName },
            }),
            issue.holder,
            locale,
          )
        : null,
    mode,
    possibleDuplicate: issue.possibleDuplicate
      ? {
          heading: copy.possibleDuplicateHeading,
          body: copy.possibleDuplicateBody,
          note: duplicateNote,
          reviewLabel: copy.reviewPossibleDuplicate,
          laterLabel: copy.decideLater,
        }
      : null,
    choice: {
      heading: formatSessionText({
        locale,
        template: copy.whichNumberHeading,
        params: { customer: issue.saved.customer },
      }),
      body: copy.whichNumberBody,
      keepLabel: formatSessionText({
        locale,
        template: copy.keepNumber,
        params: { number: issue.saved.number },
      }),
      canChangeNumber: issue.canEditNumber,
      changeLabel: copy.changeNumber,
    },
    edit: evaluateSavedNumberEdit({
      issue,
      draftNumber,
      checking,
      checkResult,
      locale,
    }),
    dependentsNextHint: formatNextReviewDependents(issue.dependents, locale),
  };
};

// --- Screen 04, 04b, 04c & 07-match: Ambiguous payment -----------------------------------------

export interface PaymentComparisonRowView {
  readonly field: "amount" | "paidOn" | "note";
  readonly label: string;
  readonly importedValue: string;
  readonly existingValue: string | null;
  readonly isDifferent: boolean;
}

interface AmbiguousPaymentChoiceOptionView {
  readonly value: AmbiguousPaymentChoice;
  readonly title: string;
  readonly description: string;
  readonly selected: boolean;
}

interface AmbiguousPaymentFocusView {
  readonly heading: string;
  readonly itemHeading: string;
  readonly itemSubtitle: string;
  readonly matchHeading: string | null;
  readonly matchBody: string | null;
  readonly promptHeading: string;
  readonly promptBody: string;
  readonly compareLabel: string;
  readonly laterLabel: string;
}

interface ImportAmbiguousPaymentView {
  readonly issueId: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly documentId: string;
  readonly documentCustomer: string;
  readonly documentNumber: string;
  readonly balanceLine: string;
  readonly importedColumnLabel: string;
  readonly existingColumnLabel: string;
  readonly hasExistingMatch: boolean;
  readonly rows: ReadonlyArray<PaymentComparisonRowView>;
  readonly viewAllPaymentsLabel: string;
  readonly choiceHeading: string;
  readonly selectedChoice: AmbiguousPaymentChoice | null;
  readonly choices: ReadonlyArray<AmbiguousPaymentChoiceOptionView>;
  readonly overpaymentWarning: string | null;
  readonly confirmLabel: string;
  readonly confirmDisabled: boolean;
  readonly laterLabel: string;
  readonly focusSummary: AmbiguousPaymentFocusView;
}

const buildPaymentRows = (
  issue: AmbiguousPaymentIssue,
  locale: Locale,
): ReadonlyArray<PaymentComparisonRowView> => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  const importedAmount = formatMoney(locale, issue.imported.amount);
  const existingAmount =
    issue.existing !== null ? formatMoney(locale, issue.existing.amount) : null;
  const importedDate = formatDate({ locale, date: issue.imported.paidOn });
  const existingDate =
    issue.existing !== null ? formatDate({ locale, date: issue.existing.paidOn }) : null;
  const rows: Array<PaymentComparisonRowView> = [
    {
      field: "amount",
      label: copy.fieldAmount,
      importedValue: importedAmount,
      existingValue: existingAmount,
      isDifferent:
        issue.existing !== null && !MoneyMath.equals(issue.imported.amount, issue.existing.amount),
    },
    {
      field: "paidOn",
      label: copy.fieldPaidOn,
      importedValue: importedDate,
      existingValue: existingDate,
      isDifferent: issue.existing !== null && issue.imported.paidOn !== issue.existing.paidOn,
    },
  ];
  const hasNote =
    (issue.imported.note !== null && Str.trim(issue.imported.note) !== "") ||
    (issue.existing !== null &&
      issue.existing.note !== null &&
      Str.trim(issue.existing.note) !== "");
  if (hasNote) {
    const importedNote = issue.imported.note ?? "—";
    const existingNote = issue.existing !== null ? (issue.existing.note ?? "—") : null;
    rows.push({
      field: "note",
      label: copy.fieldNote,
      importedValue: importedNote,
      existingValue: existingNote,
      isDifferent: issue.existing !== null && importedNote !== existingNote,
    });
  }
  return rows;
};

const separateOptionDescription = (issue: AmbiguousPaymentIssue, locale: Locale): string => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  const amount = formatMoney(locale, issue.imported.amount);
  const paidAlready = isSettledAmount(issue.document.outstanding);
  if (issue.overpaysBy !== null) {
    return paidAlready
      ? formatSessionText({ locale, template: copy.separatePaymentAlreadyPaid, params: { amount } })
      : formatSessionText({
          locale,
          template: copy.separatePaymentOnlyDue,
          params: { amount, outstanding: formatMoney(locale, issue.document.outstanding) },
        });
  }
  if (isSettledAmount(issue.outstandingIfSeparate)) {
    return formatSessionText({
      locale,
      template: copy.separatePaymentMarksPaid,
      params: { amount },
    });
  }
  return formatSessionText({
    locale,
    template: copy.separatePaymentRemainsDue,
    params: { amount, remaining: formatMoney(locale, issue.outstandingIfSeparate) },
  });
};

const buildPaymentChoices = (
  issue: AmbiguousPaymentIssue,
  selected: AmbiguousPaymentChoice | null,
  locale: Locale,
): ReadonlyArray<AmbiguousPaymentChoiceOptionView> => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  const paidAlready = isSettledAmount(issue.document.outstanding);
  const choices: Array<AmbiguousPaymentChoiceOptionView> = [];
  if (issue.existing !== null) {
    choices.push({
      value: "same",
      title: copy.samePaymentTitle,
      description: paidAlready
        ? copy.samePaymentStaysPaid
        : formatSessionText({
            locale,
            template: copy.samePaymentStaysDue,
            params: { outstanding: formatMoney(locale, issue.document.outstanding) },
          }),
      selected: selected === "same",
    });
  }
  choices.push({
    value: "separate",
    title: copy.separatePaymentTitle,
    description: separateOptionDescription(issue, locale),
    selected: selected === "separate",
  });
  if (issue.existing === null) {
    choices.push({
      value: "skip",
      title: copy.skipPaymentTitle,
      description: copy.skipPaymentBody,
      selected: selected === "skip",
    });
  }
  return choices;
};

const confirmPaymentLabel = (
  issue: AmbiguousPaymentIssue,
  selected: AmbiguousPaymentChoice | null,
  locale: Locale,
): string => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  if (selected === null) return copy.confirmChoice;
  if (selected === "same") return copy.confirmSame;
  if (selected === "skip") return copy.confirmSkip;
  if (issue.overpaysBy !== null) return copy.confirmOverpayment;
  return copy.confirmSeparate;
};

const buildPaymentFocusSummary = (
  issue: AmbiguousPaymentIssue,
  locale: Locale,
): AmbiguousPaymentFocusView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.ambiguousPayment;
  const amount = formatMoney(locale, issue.imported.amount);
  const paidOn = formatDate({ locale, date: issue.imported.paidOn });
  let matchBody: string | null = null;
  if (issue.existing !== null) {
    const existingAmount = formatMoney(locale, issue.existing.amount);
    const existingDate = formatDate({ locale, date: issue.existing.paidOn });
    const diff =
      calendarDaysBetween({ fromIso: issue.imported.paidOn, toIso: issue.existing.paidOn }) ?? 0;
    if (diff > 0) {
      matchBody = selectSessionPlural({
        locale,
        forms: copy.singleFocusMatchLater,
        count: diff,
        extra: { amount: existingAmount, date: existingDate },
      });
    } else if (diff < 0) {
      matchBody = selectSessionPlural({
        locale,
        forms: copy.singleFocusMatchEarlier,
        count: Math.abs(diff),
        extra: { amount: existingAmount, date: existingDate },
      });
    } else {
      matchBody = formatSessionText({
        locale,
        template: copy.singleFocusMatchSameDay,
        params: { amount: existingAmount, date: existingDate },
      });
    }
  }
  const invoicePrefix = formatSessionText({
    locale,
    template: catalog.progress.invoicePrefix,
    params: { number: issue.document.number },
  });
  return {
    heading: copy.singleFocusHeading,
    itemHeading: `${issue.document.customer} · ${amount}`,
    itemSubtitle: `${invoicePrefix} · ${paidOn}`,
    matchHeading: issue.existing !== null ? copy.singleFocusMatchHeading : null,
    matchBody,
    promptHeading: issue.existing !== null ? copy.headingDuplicate : copy.headingOverpay,
    promptBody: copy.singleFocusPausedBody,
    compareLabel: copy.singleFocusCompareAction,
    laterLabel: copy.decideLater,
  };
};

const ambiguousPaymentSubtitle = (issue: AmbiguousPaymentIssue, locale: Locale): string => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  if (issue.existing === null) return copy.subtitleOverpayOnly;
  const diff = calendarDaysBetween({
    fromIso: issue.imported.paidOn,
    toIso: issue.existing.paidOn,
  });
  if (diff === null || diff === 0) return copy.subtitleSameDay;
  return selectSessionPlural({ locale, forms: copy.subtitleDiffDays, count: Math.abs(diff) });
};

const ambiguousPaymentBalanceLine = (issue: AmbiguousPaymentIssue, locale: Locale): string => {
  const copy = importSessionCopy(locale).ambiguousPayment;
  if (isSettledAmount(issue.document.outstanding)) {
    return formatSessionText({
      locale,
      template: copy.totalAndPaid,
      params: { total: formatMoney(locale, issue.document.total) },
    });
  }
  return formatSessionText({
    locale,
    template: copy.totalAndDue,
    params: {
      total: formatMoney(locale, issue.document.total),
      outstanding: formatMoney(locale, issue.document.outstanding),
    },
  });
};

const ambiguousOverpaymentWarning = (
  issue: AmbiguousPaymentIssue,
  selectedChoice: AmbiguousPaymentChoice | null,
  locale: Locale,
): string | null => {
  if (selectedChoice !== "separate" || issue.overpaysBy === null) return null;
  return formatSessionText({
    locale,
    template: importSessionCopy(locale).ambiguousPayment.overpayWarning,
    params: { amount: formatMoney(locale, issue.overpaysBy) },
  });
};

/**
 * View model for screens 04, 04b, 04c and 07-match (`AmbiguousPayment`).
 * `selectedChoice` defaults to `null` (no choice is ever preselected).
 */
export const presentAmbiguousPayment = ({
  issue,
  provider,
  locale,
  selectedChoice = null,
}: {
  readonly issue: AmbiguousPaymentIssue;
  readonly provider: ImportProvider;
  readonly locale: Locale;
  readonly selectedChoice?: AmbiguousPaymentChoice | null | undefined;
}): ImportAmbiguousPaymentView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.ambiguousPayment;
  return {
    issueId: importIssueId(issue),
    backLabel: catalog.backToIssues,
    heading: issue.existing !== null ? copy.headingDuplicate : copy.headingOverpay,
    subtitle: ambiguousPaymentSubtitle(issue, locale),
    documentId: issue.document.id,
    documentCustomer: issue.document.customer,
    documentNumber: issue.document.number,
    balanceLine: ambiguousPaymentBalanceLine(issue, locale),
    importedColumnLabel: importProviderLabel({ provider, locale }),
    existingColumnLabel: catalog.inKvitbit,
    hasExistingMatch: issue.existing !== null,
    rows: buildPaymentRows(issue, locale),
    viewAllPaymentsLabel: copy.viewAllPayments,
    choiceHeading: copy.choiceHeading,
    selectedChoice,
    choices: buildPaymentChoices(issue, selectedChoice, locale),
    overpaymentWarning: ambiguousOverpaymentWarning(issue, selectedChoice, locale),
    confirmLabel: confirmPaymentLabel(issue, selectedChoice, locale),
    confirmDisabled: selectedChoice === null,
    laterLabel: copy.decideLater,
    focusSummary: buildPaymentFocusSummary(issue, locale),
  };
};

// --- Screen 05, 05b, 05c: Single-field fix & bulk-fix preview ----------------------------------

export interface ImportInvalidFieldView {
  readonly issueId: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly reasonText: string;
  readonly itemHeading: string;
  readonly itemNumber: string | null;
  readonly itemSubtitle: string;
  readonly field: InvalidFieldIssue["field"];
  readonly inputKind: ImportFieldInputKind;
  readonly inputLabel: string;
  readonly value: string;
  readonly errorText: string | null;
  readonly normalizedValue: string | null;
  readonly canSubmit: boolean;
  readonly hintText: string | null;
  readonly submitLabel: string;
  readonly skipLabel: string;
  readonly bulkOffer: {
    readonly count: number;
    readonly text: string;
    readonly actionLabel: string;
    readonly disabled: boolean;
  } | null;
}

const formatInvalidFieldReason = ({
  issue,
  provider,
  locale,
}: {
  readonly issue: InvalidFieldIssue;
  readonly provider: ImportProvider;
  readonly locale: Locale;
}): string => {
  const copy = importSessionCopy(locale).fieldFix;
  const providerName = importProviderLabel({ provider, locale });
  const inputKind = importFieldInputKind(issue.field);
  if (issue.sourceValue === null || Str.trim(issue.sourceValue) === "") {
    return formatSessionText({
      locale,
      template: copy.missingValueReason,
      params: { provider: providerName, field: copy.fieldNames[issue.field] },
    });
  }
  if (inputKind === "date") {
    const impossible = parseImpossibleIsoDate(issue.sourceValue);
    if (impossible !== null) {
      return formatSessionText({
        locale,
        template: copy.impossibleDateReason,
        params: {
          provider: providerName,
          date: formatPossibleOrImpossibleDate({
            raw: issue.sourceValue,
            locale,
            style: "long",
          }),
          month: formatStandaloneMonth({
            year: impossible.year,
            month: impossible.month,
            locale,
            capitalize: true,
          }),
          maxDay: impossible.maxDay,
        },
      });
    }
  }
  return formatSessionText({
    locale,
    template: copy.sourceValueReason,
    params: {
      provider: providerName,
      value: issue.sourceValue,
      reason: importSessionReasonText(issue.reason, locale),
    },
  });
};

const formatFieldItemMeta = (item: ImportItemLabel, locale: Locale): string => {
  const catalog = importSessionCopy(locale);
  const parts: Array<string> = [];
  if (item.date !== null) {
    const formatted = formatDate({ locale, date: item.date });
    parts.push(
      item.kind === "document"
        ? formatSessionText({
            locale,
            template: catalog.savedNumber.issuedOn,
            params: { date: formatted },
          })
        : formatted,
    );
  }
  if (item.total !== null) parts.push(formatMoney(locale, item.total));
  return Arr.join(parts, " · ");
};

/** View model for screens 05 (valid inline fix) and 05c (inline validation error). */
export const presentInvalidFieldFix = ({
  issue,
  provider,
  locale,
  value: draftValue,
  serverProblem = null,
}: {
  readonly issue: InvalidFieldIssue;
  readonly provider: ImportProvider;
  readonly locale: Locale;
  readonly value?: string | undefined;
  readonly serverProblem?: string | null | undefined;
}): ImportInvalidFieldView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.fieldFix;
  const inputKind = importFieldInputKind(issue.field);
  const value = draftValue ?? issue.sourceValue ?? "";
  const validation = validateImportFieldValue({ field: issue.field, value, locale });
  const serverError =
    serverProblem !== null ? importSessionReasonText(serverProblem, locale) : null;
  const errorText = validation.valid ? serverError : validation.error;
  const canSubmit = validation.valid && serverError === null;
  const otherCount = issue.sameProblem.length;
  const hintText = (() => {
    if (!canSubmit) return null;
    return inputKind === "date"
      ? copy.onlyThisDateHint[issue.item.kind]
      : copy.onlyThisValueHint[issue.item.kind];
  })();
  return {
    issueId: importIssueId(issue),
    backLabel: catalog.backToIssues,
    heading: copy.fixHeading[issue.field],
    reasonText: formatInvalidFieldReason({ issue, provider, locale }),
    itemHeading: issue.item.name ?? issue.item.number ?? issue.item.key,
    itemNumber: issue.item.number,
    itemSubtitle: formatFieldItemMeta(issue.item, locale),
    field: issue.field,
    inputKind,
    inputLabel: copy.fieldLabels[issue.field],
    value,
    errorText,
    normalizedValue: validation.valid ? validation.normalized : null,
    canSubmit,
    hintText,
    submitLabel: copy.importThisItem[issue.item.kind],
    skipLabel: copy.skipThisItem[issue.item.kind],
    bulkOffer:
      otherCount > 0
        ? {
            count: otherCount,
            text: selectSessionPlural({
              locale,
              forms:
                inputKind === "date"
                  ? copy.otherSameDate[issue.item.kind]
                  : copy.otherSameValue[issue.item.kind],
              count: otherCount,
            }),
            actionLabel: copy.previewBulkFix,
            disabled: !canSubmit,
          }
        : null,
  };
};

interface BulkFixRowView {
  readonly key: string;
  readonly number: string | null;
  readonly name: string | null;
  readonly subtitle: string;
  readonly total: MoneyDisplay | null;
  readonly selected: boolean;
  readonly problemText: string | null;
}

export interface ImportBulkFixPreviewView {
  readonly issueId: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly rows: ReadonlyArray<BulkFixRowView>;
  readonly selectedCount: number;
  readonly unselectedCount: number;
  readonly asideHeading: string;
  readonly beforeValue: string;
  readonly afterValue: string;
  readonly summaryText: string;
  readonly canSubmit: boolean;
  readonly submitLabel: string;
  readonly changeLabel: string;
}

const formatBulkSummary = ({
  kind,
  selectedCount,
  unselectedCount,
  problemCount,
  locale,
}: {
  readonly kind: ImportItemKind;
  readonly selectedCount: number;
  readonly unselectedCount: number;
  readonly problemCount: number;
  readonly locale: Locale;
}): string => {
  const copy = importSessionCopy(locale).fieldFix;
  if (selectedCount === 0) return copy.bulkSelectAtLeastOne;
  if (problemCount > 0) {
    return selectSessionPlural({ locale, forms: copy.bulkProblemsRemain, count: problemCount });
  }
  const readyText = (() => {
    if (selectedCount === 1) return copy.bulkReadyOne[kind];
    if (selectedCount === 2) return copy.bulkReadyBoth[kind];
    if (unselectedCount === 0) {
      return formatSessionText({
        locale,
        template: copy.bulkReadyAll[kind],
        params: { count: selectedCount },
      });
    }
    return selectSessionPlural({ locale, forms: copy.bulkReadyMany[kind], count: selectedCount });
  })();
  if (unselectedCount === 0) return readyText;
  const stayText = selectSessionPlural({
    locale,
    forms: copy.bulkUnselectedStay[kind],
    count: unselectedCount,
  });
  return `${readyText} ${stayText}`;
};

const formatBulkRowSubtitle = (item: ImportItemLabel, locale: Locale): string => {
  const catalog = importSessionCopy(locale);
  const parts: Array<string> = [];
  if (item.name !== null) parts.push(item.name);
  if (item.date !== null) {
    const formatted = formatDate({ locale, date: item.date });
    parts.push(
      item.kind === "document"
        ? formatSessionText({
            locale,
            template: catalog.savedNumber.issuedOn,
            params: { date: formatted },
          })
        : formatted,
    );
  }
  return Arr.join(parts, " · ");
};

/** View model for screen 05b (bulk-fix preview with selectable rows). */
export const presentBulkFieldPreview = ({
  issue,
  locale,
  newValue,
  selectedKeys,
  checkResults = [],
}: {
  readonly issue: InvalidFieldIssue;
  readonly locale: Locale;
  readonly newValue: string;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly checkResults?: ReadonlyArray<ImportCheckResultItem> | undefined;
}): ImportBulkFixPreviewView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.fieldFix;
  const inputKind = importFieldInputKind(issue.field);
  const candidates = Arr.dedupeWith([issue.item, ...issue.sameProblem], (a, b) => a.key === b.key);
  const problemByKey = new Map<string, string>();
  for (const res of checkResults) {
    if (res.problem !== null) {
      problemByKey.set(res.key, importSessionReasonText(res.problem.reason, locale));
    }
  }
  const rows: ReadonlyArray<BulkFixRowView> = Arr.map(candidates, (item) => ({
    key: item.key,
    number: item.number,
    name: item.name,
    subtitle: formatBulkRowSubtitle(item, locale),
    total: item.total !== null ? moneyDisplay(locale, item.total) : null,
    selected: isBulkKeySelected({ selected: selectedKeys, key: item.key }),
    problemText: problemByKey.get(item.key) ?? null,
  }));
  const selectedRows = Arr.filter(rows, (row) => row.selected);
  const selectedCount = selectedRows.length;
  const unselectedCount = rows.length - selectedCount;
  const problemCount = Arr.filter(selectedRows, (row) => row.problemText !== null).length;
  const beforeValue = (() => {
    if (issue.sourceValue === null) return "—";
    return inputKind === "date"
      ? formatPossibleOrImpossibleDate({ raw: issue.sourceValue, locale, style: "default" })
      : issue.sourceValue;
  })();
  const afterValue =
    inputKind === "date"
      ? formatPossibleOrImpossibleDate({ raw: newValue, locale, style: "default" })
      : newValue;
  const asideHeading =
    selectedCount === 0
      ? copy.bulkNoneSelectedHeading
      : formatSessionText({
          locale,
          template: copy.bulkSelectedHeading,
          params: {
            fieldLabel: copy.fieldLabels[issue.field],
            selected: selectSessionPlural({
              locale,
              forms: copy.selectedKind[issue.item.kind],
              count: selectedCount,
            }),
          },
        });
  const countLabel = selectSessionPlural({
    locale,
    forms: catalog.kindCounts[issue.item.kind],
    count: Math.max(1, selectedCount),
  });
  return {
    issueId: importIssueId(issue),
    backLabel: catalog.backToIssues,
    heading: copy.bulkHeading[issue.field],
    subtitle:
      inputKind === "date"
        ? copy.bulkSubtitleDate[issue.item.kind]
        : copy.bulkSubtitleValue[issue.item.kind],
    rows,
    selectedCount,
    unselectedCount,
    asideHeading,
    beforeValue,
    afterValue,
    summaryText: formatBulkSummary({
      kind: issue.item.kind,
      selectedCount,
      unselectedCount,
      problemCount,
      locale,
    }),
    canSubmit: selectedCount > 0 && problemCount === 0,
    submitLabel: formatSessionText({
      locale,
      template: copy.importSelected,
      params: { items: countLabel },
    }),
    changeLabel: copy.changeFieldAction[issue.field],
  };
};

// --- Unsupported item --------------------------------------------------------------------------

interface ImportUnsupportedIssueView {
  readonly issueId: string;
  readonly backLabel: string;
  readonly heading: string;
  readonly reasonText: string;
  readonly body: string;
  readonly item: FormattedItemParts;
  readonly dependentsText: string | null;
  readonly skipLabel: string;
  readonly canReplaceFile: boolean;
  readonly fileId: string | null;
  readonly replaceFileLabel: string;
  readonly laterLabel: string;
}

export const isRatesUnavailable = (issue: UnsupportedIssue): boolean =>
  issue.reason === "import.rates_unavailable";

export const presentUnsupportedIssue = ({
  issue,
  locale,
}: {
  readonly issue: UnsupportedIssue;
  readonly locale: Locale;
}): ImportUnsupportedIssueView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.unsupported;
  // A rate outage passes by itself, so the item's file is not at fault.
  const ratesUnavailable = isRatesUnavailable(issue);
  return {
    issueId: importIssueId(issue),
    backLabel: catalog.backToIssues,
    heading: ratesUnavailable ? copy.ratesHeading : copy.heading,
    reasonText: importSessionReasonText(issue.reason, locale),
    body: ratesUnavailable ? copy.ratesBody : copy.body,
    item: formatItemLabel({ item: issue.item, locale }),
    dependentsText: formatDependentsWaiting({ dependents: issue.dependents, locale }),
    skipLabel: issue.dependents.length > 0 ? copy.skipItemAndDependents : copy.skipItem,
    canReplaceFile: issue.fileId !== null && !ratesUnavailable,
    fileId: issue.fileId,
    replaceFileLabel: copy.replaceFile,
    laterLabel: copy.decideLater,
  };
};

// --- Screen 06, 06b, 06c: File replacement & preview -------------------------------------------

export interface ImportSessionFileRowView {
  readonly id: string;
  readonly name: string;
  readonly status: "ok" | "needs_replacement";
  readonly statusText: string;
  readonly isError: boolean;
  readonly isTarget: boolean;
}

export interface FilePreviewGroupView {
  readonly kind: "ready" | "already_imported" | "on_hold" | "skipped";
  readonly count: number;
  readonly title: string;
  readonly description: string;
  readonly viewItemsLabel: string;
  readonly items: ReadonlyArray<FormattedItemParts>;
}

export interface ImportFileReplacementView {
  readonly issueId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly backLabel: string;
  readonly mode: "pick" | "preview" | "wrong_file";
  readonly heading: string;
  readonly subtitle: string;
  readonly files: ReadonlyArray<ImportSessionFileRowView>;
  readonly instructionsHeading: string;
  readonly instructionsText: string;
  readonly chooseFileLabel: string;
  readonly hintText: string;
  readonly wrongFile: {
    readonly selectedFileName: string;
    readonly errorText: string;
  } | null;
  readonly preview: {
    readonly groups: ReadonlyArray<FilePreviewGroupView>;
    readonly asideHeading: string;
    readonly asideBody: string;
    readonly confirmLabel: string;
    readonly readyCount: number;
  } | null;
}

export const formatSessionFileRow = ({
  file,
  locale,
  targetFileId,
  issueReason,
}: {
  readonly file: ImportSessionFileValue;
  readonly locale: Locale;
  readonly targetFileId?: string | undefined;
  readonly issueReason?: UnreadableFileIssue["reason"] | undefined;
}): ImportSessionFileRowView => {
  const catalog = importSessionCopy(locale);
  if (file.status === "needs_replacement") {
    const statusText = (() => {
      if (issueReason === "unrecognized") return catalog.issueDetails.unreadableUnrecognized;
      if (issueReason === "empty") return catalog.issueDetails.unreadableEmpty;
      return catalog.issueDetails.unreadableIncomplete;
    })();
    return {
      id: file.id,
      name: file.name,
      status: file.status,
      statusText,
      isError: true,
      isTarget: targetFileId === file.id,
    };
  }
  const countText = (() => {
    if (file.contents === "contacts") {
      return selectSessionPlural({ locale, forms: catalog.kindCounts.contact, count: file.items });
    }
    if (file.contents === "invoices") {
      return selectSessionPlural({ locale, forms: catalog.kindCounts.document, count: file.items });
    }
    if (file.contents === "expenses") {
      return selectSessionPlural({ locale, forms: catalog.kindCounts.expense, count: file.items });
    }
    return selectSessionPlural({ locale, forms: catalog.kindCounts.item, count: file.items });
  })();
  return {
    id: file.id,
    name: file.name,
    status: file.status,
    statusText: formatSessionText({
      locale,
      template: catalog.fileReplace.fileImported,
      params: { items: countText },
    }),
    isError: false,
    isTarget: targetFileId === file.id,
  };
};

const exportInstructionForContents = (
  provider: ImportProvider,
  contents: UnreadableFileIssue["contents"],
  locale: Locale,
): string => {
  const steps = importGuide(locale, provider);
  if (contents === "contacts") return steps[0];
  if (contents === "expenses") return steps[2];
  return steps[1];
};

const unreadableSubtitle = (issue: ReplaceableFile, locale: Locale): string => {
  const copy = importSessionCopy(locale).fileReplace;
  if (issue.reason === null) return copy.subtitleReadable;
  if (issue.reason === "unrecognized") return copy.subtitleUnrecognized;
  if (issue.reason === "empty") return copy.subtitleEmpty;
  const isXml = Str.endsWith(".xml")(Str.toLowerCase(issue.fileName));
  if (isXml && issue.contents === "invoices") return copy.subtitleIncompleteXmlInvoice;
  return copy.subtitleIncomplete;
};

const wrongFileErrorText = (
  issue: ReplaceableFile,
  problem: NonNullable<ImportReplacePreviewValue["problem"]>,
  locale: Locale,
): string => {
  const copy = importSessionCopy(locale).fileReplace;
  if (problem.reason === "wrong_contents") {
    return formatSessionText({
      locale,
      template: copy.wrongContentsError,
      params: {
        actualExport: copy.expectedExport[problem.contents],
        expectedFile: copy.expectedFile[issue.contents],
      },
    });
  }
  if (problem.reason === "incomplete") return copy.wrongIncompleteError;
  if (problem.reason === "empty") return copy.wrongEmptyError;
  return copy.wrongUnrecognizedError;
};

const buildPreviewGroups = (
  preview: ImportReplacePreviewValue,
  locale: Locale,
): ReadonlyArray<FilePreviewGroupView> => {
  const copy = importSessionCopy(locale).fileReplace;
  const { ready, alreadyImported, onHold, skipped } = preview;
  const counted = (forms: typeof copy.readyCount, rows: ReadonlyArray<ImportItemLabel>) =>
    selectSessionPlural({ locale, forms, count: rows.length });
  const breakdown = (rows: ReadonlyArray<ImportItemLabel>) =>
    formatKindBreakdown({ counts: countItemKinds(rows), locale });
  const unchanged = Arr.every(alreadyImported, (item) => item.kind === "document")
    ? copy.stayUnchangedInvoices
    : copy.stayUnchangedItems;
  const groups = [
    {
      kind: "ready",
      rows: ready,
      title: counted(copy.readyCount, ready),
      description: breakdown(ready),
    },
    {
      kind: "already_imported",
      rows: alreadyImported,
      title: counted(copy.alreadyImportedCount, alreadyImported),
      description: unchanged,
    },
    {
      kind: "on_hold",
      rows: onHold,
      title: counted(copy.onHoldCount, onHold),
      description: breakdown(onHold),
    },
    {
      kind: "skipped",
      rows: skipped,
      title: importSessionCopy(locale).summary.notAddedSkipped,
      description: breakdown(skipped),
    },
  ] as const;
  return Arr.flatMap(groups, ({ rows, ...group }) =>
    rows.length === 0
      ? []
      : [
          {
            ...group,
            count: rows.length,
            viewItemsLabel: copy.viewItems,
            items: Arr.map(rows, (item) => formatItemLabel({ item, locale })),
          },
        ],
  );
};

/** The file to replace; `reason` is null when it was read but the person wants another one. */
export type ReplaceableFile = Omit<UnreadableFileIssue, "reason"> & {
  readonly reason: UnreadableFileIssue["reason"] | null;
};

export const findReplaceableFile = ({
  session,
  fileId,
}: {
  readonly session: Pick<ImportSessionView, "open" | "files">;
  readonly fileId: string;
}): ReplaceableFile | null => {
  const issue = findImportIssue({ session, issueId: `file:${fileId}` });
  if (issue?._tag === "UnreadableFile") return issue;
  return Arr.findFirst(session.files, ({ id }) => id === fileId).pipe(
    Option.map(
      ({ id, name, contents }): ReplaceableFile => ({
        _tag: "UnreadableFile",
        fileId: id,
        fileName: name,
        reason: null,
        contents,
      }),
    ),
    Option.getOrNull,
  );
};

/** View model for screens 06 (pick file), 06b (valid preview) and 06c (wrong/broken file). */
export const presentFileReplacement = ({
  issue,
  session,
  locale,
  selectedFileName = null,
  preview = null,
}: {
  readonly issue: ReplaceableFile;
  readonly session: Pick<ImportSessionView, "provider" | "files">;
  readonly locale: Locale;
  readonly selectedFileName?: string | null | undefined;
  readonly preview?: ImportReplacePreviewValue | null | undefined;
}): ImportFileReplacementView => {
  const catalog = importSessionCopy(locale);
  const copy = catalog.fileReplace;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const instructionsHeading =
    session.provider === "other"
      ? copy.getNewCopyOther
      : formatSessionText({
          locale,
          template: copy.getNewCopyFrom,
          params: { provider: providerName },
        });
  const instructionsText = exportInstructionForContents(session.provider, issue.contents, locale);
  const files = Arr.map(session.files, (file) =>
    formatSessionFileRow({
      file,
      locale,
      targetFileId: issue.fileId,
      issueReason: file.id === issue.fileId ? (issue.reason ?? undefined) : undefined,
    }),
  );
  if (preview !== null && preview.problem !== null) {
    return {
      issueId: `file:${issue.fileId}`,
      fileId: issue.fileId,
      fileName: issue.fileName,
      backLabel: catalog.backToIssues,
      mode: "wrong_file",
      heading: copy.heading[issue.contents],
      subtitle: formatSessionText({
        locale,
        template: copy.wrongFileSubtitle,
        params: { expectedExport: copy.expectedExport[issue.contents], oldFile: issue.fileName },
      }),
      files,
      instructionsHeading,
      instructionsText,
      chooseFileLabel: copy.chooseDifferent,
      hintText: copy.nothingChangedHint,
      wrongFile: {
        selectedFileName: selectedFileName ?? issue.fileName,
        errorText: wrongFileErrorText(issue, preview.problem, locale),
      },
      preview: null,
    };
  }
  if (preview !== null) {
    const readyCount = preview.ready.length;
    return {
      issueId: `file:${issue.fileId}`,
      fileId: issue.fileId,
      fileName: issue.fileName,
      backLabel: catalog.backToIssues,
      mode: "preview",
      heading: copy.previewHeading,
      subtitle: formatSessionText({
        locale,
        template: copy.previewSubtitle,
        params: { newFile: selectedFileName ?? issue.fileName, oldFile: issue.fileName },
      }),
      files,
      instructionsHeading,
      instructionsText,
      chooseFileLabel: copy.chooseDifferent,
      hintText: copy.previewHint,
      wrongFile: null,
      preview: {
        groups: buildPreviewGroups(preview, locale),
        asideHeading: readyCount > 0 ? copy.previewAsideHeading : copy.previewAsideEmptyHeading,
        asideBody: preview.onHold.length > 0 ? copy.previewAsideWithHold : copy.previewAsideNoHold,
        confirmLabel:
          readyCount > 0
            ? selectSessionPlural({ locale, forms: copy.importReady, count: readyCount })
            : copy.replaceFileAction,
        readyCount,
      },
    };
  }
  return {
    issueId: `file:${issue.fileId}`,
    fileId: issue.fileId,
    fileName: issue.fileName,
    backLabel: catalog.backToIssues,
    mode: "pick",
    heading: copy.heading[issue.contents],
    subtitle: unreadableSubtitle(issue, locale),
    files,
    instructionsHeading,
    instructionsText,
    chooseFileLabel: copy.chooseReplacement,
    hintText: copy.previewHint,
    wrongFile: null,
    preview: null,
  };
};
