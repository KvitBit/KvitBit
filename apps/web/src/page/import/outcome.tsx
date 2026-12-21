/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  canDismissImportOutcome,
  correctionPredecessorOf,
  describeImportOutcome,
  type ImportOutcomeCountItem,
  type ImportOutcomeView,
  type ImportWarning,
  importCopy,
  importOutcomeCopy,
  importReport,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Badge, Banner, Button, Card, CardActions, CardTitle, LinkButton } from "../../ui/kit";
import { buttonVariants, cn } from "../../ui/styles";
import { type CopyFeedback, canReturnToImportPreview, ImportMessage, type Wizard } from "./state";

type Outcome = Extract<Wizard, { _tag: "Outcome" }>;

export const webBadgeTone = (tone: ImportOutcomeView["badgeTone"]) => {
  switch (tone) {
    case "success":
      return "paid" as const;
    case "error":
      return "error" as const;
    case "warning":
      return "overdue" as const;
    case "info":
      return "proforma" as const;
  }
};

const countCardClass = (tone: ImportOutcomeCountItem["tone"]): string => {
  switch (tone) {
    case "error":
      return "border-error/50 bg-error-container/30";
    case "warning":
      return "border-overdue-container bg-overdue-container/40";
    case "positive":
      return "border-paid-container bg-paid-container/25";
    case "neutral":
      return "border-outline-variant";
  }
};

export const outcomeCountsList = (counts: ReadonlyArray<ImportOutcomeCountItem>): Markup | null => {
  if (counts.length === 0) return null;
  return (
    <dl class="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {Arr.map(counts, (item) => (
        <div
          class={cn(
            "flex flex-col-reverse gap-1 rounded-panel border p-3",
            countCardClass(item.tone),
          )}
        >
          <dt class="text-sm text-on-surface-variant">{item.label}</dt>
          <dd class="text-xl font-semibold tabular-nums">{item.count}</dd>
        </div>
      ))}
    </dl>
  );
};

export const OutcomeGuidance = ({
  view,
  locale,
}: {
  readonly view: ImportOutcomeView;
  readonly locale: PageContext["locale"];
}): Markup => {
  const outcomeCopy = importOutcomeCopy(locale);
  return (
    <div class="grid gap-1 rounded-panel border border-outline-variant bg-surface-container-low p-3 text-sm">
      <p class="font-semibold text-on-surface">{outcomeCopy.actionLabel}</p>
      <p class="text-on-surface">{view.actionText}</p>
      {view.showSupportNote && (
        <p class="text-xs text-on-surface-variant">{outcomeCopy.noExportUploadNotice}</p>
      )}
    </div>
  );
};

export const CopyableReference = ({
  reference,
  attemptId,
  copyFeedback,
  locale,
  send,
}: {
  readonly reference: string;
  readonly attemptId?: string | null | undefined;
  readonly copyFeedback: CopyFeedback;
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importOutcomeCopy(locale);
  const statusText = {
    idle: "",
    copied: copy.copiedReference,
    failed: copy.copyFailed,
  }[copyFeedback];
  return (
    <div class="grid gap-2 rounded-panel border border-outline-variant bg-surface-container-low p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="grid gap-0.5">
          <span class="text-xs font-medium text-on-surface-variant">{copy.referenceLabel}</span>
          <code class="break-all font-mono text-sm text-on-surface">{reference}</code>
        </div>
        <div class="flex items-center gap-2">
          <Button
            small
            label={copy.copyReference}
            onClick={send(ImportMessage.CopyReference({ reference }))}
          />
          <span role="status" class="text-xs text-on-surface-variant">
            {statusText}
          </span>
        </div>
      </div>
      {attemptId !== undefined && attemptId !== null && (
        <p class="text-xs text-on-surface-variant">
          {`${copy.attemptLabel}: `}
          <code class="break-all font-mono">{attemptId}</code>
        </p>
      )}
    </div>
  );
};

export const diagnosticDetails = ({
  view,
  locale,
}: {
  readonly view: ImportOutcomeView;
  readonly locale: PageContext["locale"];
}): Markup | null => {
  const copy = importOutcomeCopy(locale);
  const rows = Arr.filter(
    [
      [copy.reasonLabel, view.reasonText],
      [copy.operationLabel, view.operationText],
      [copy.lastConfirmedLabel, view.lastConfirmedText],
      [copy.deliveryLabel, view.deliveryText],
    ] as const,
    (entry): entry is readonly [string, string] => entry[1] !== null,
  );
  if (rows.length === 0) return null;
  return (
    <dl class="grid gap-2 rounded-panel border border-outline-variant p-3 text-sm sm:grid-cols-2">
      {Arr.map(rows, ([label, value]) => (
        <div class="grid gap-0.5">
          <dt class="text-xs font-medium text-on-surface-variant">{label}</dt>
          <dd class="text-on-surface">{value}</dd>
        </div>
      ))}
    </dl>
  );
};

export const warningsDownload = ({
  warnings,
  locale,
}: {
  readonly warnings: ReadonlyArray<ImportWarning>;
  readonly locale: PageContext["locale"];
}): Markup | null => {
  if (warnings.length === 0) return null;
  const copy = importCopy(locale);
  const skipped = Arr.filter(warnings, isSkippedImportItem).length;
  return (
    <div
      class={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-panel border p-3",
        skipped > 0
          ? "border-overdue-container bg-overdue-container/40"
          : "border-outline-variant bg-surface-container-low",
      )}
    >
      <p>{skipped > 0 ? `${copy.skipped(skipped)}. ${copy.addSkippedManually}` : copy.details}</p>
      <a
        class={buttonVariants()}
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(`\uFEFF${importReport(warnings, locale)}`)}`}
        use={(builder) => builder.attr("download", "kvitbit-import.csv")}
      >
        {copy.download}
      </a>
    </div>
  );
};

export const viewOutcome = ({
  state,
  ctx,
  send,
}: {
  readonly state: Outcome;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importCopy(ctx.locale);
  const outcomeCopy = importOutcomeCopy(ctx.locale);
  const view = describeImportOutcome(
    {
      canDismiss: canDismissImportOutcome(state),
      canReturnToPreview: canReturnToImportPreview(state),
      status: state.status,
      handle: state.handle,
      requestId: state.requestId,
      delivery: state.delivery,
      statusLookupError: state.statusLookupError,
      fallbackReason: state.fallbackReason,
      recovered: state.recovered,
    },
    ctx.locale,
  );
  const slug = ctx.workspace?.slug;
  const authorized = state.statusLookupError === null;
  const canCorrect =
    authorized && state.provider !== null && correctionPredecessorOf(state.status) !== null;
  const canReturnToPreview = canReturnToImportPreview(state);
  const showInvoices =
    authorized &&
    slug !== undefined &&
    ((state.status?.committed ?? 0) > 0 || state.status?.state === "completed");

  return (
    <Card>
      <CardTitle
        title={view.title}
        actions={[<Badge label={view.badgeLabel} tone={webBadgeTone(view.badgeTone)} />]}
      />
      {view.recoveredNotice !== null && <Banner text={view.recoveredNotice} tone="info" />}
      {view.uncertaintyText !== null && <Banner text={view.uncertaintyText} tone="warning" />}
      {view.lookupErrorText !== null && <Banner text={view.lookupErrorText} tone="error" />}
      {outcomeCountsList(view.counts)}
      {diagnosticDetails({ view, locale: ctx.locale })}
      <OutcomeGuidance view={view} locale={ctx.locale} />
      {view.reference !== null && (
        <CopyableReference
          reference={view.reference}
          attemptId={view.attemptId}
          copyFeedback={state.copyFeedback}
          locale={ctx.locale}
          send={send}
        />
      )}
      {warningsDownload({ warnings: state.warnings, locale: ctx.locale })}
      <CardActions>
        {view.canCheckStatus && (
          <Button
            label={state.checking ? outcomeCopy.checkingStatus : outcomeCopy.checkStatus}
            busy={state.checking}
            variant="primary"
            onClick={send(ImportMessage.CheckStatus())}
          />
        )}
        {canCorrect && (
          <Button
            label={outcomeCopy.startCorrection}
            onClick={send(ImportMessage.StartCorrection())}
          />
        )}
        {canReturnToPreview && (
          <Button
            label={outcomeCopy.backToPreview}
            onClick={send(ImportMessage.ReturnToPreview())}
          />
        )}
        {state.multiple === true && (
          <Button label={outcomeCopy.nextSaved} onClick={send(ImportMessage.NextPending())} />
        )}
        {canDismissImportOutcome(state) && (
          <Button label={outcomeCopy.dismiss} onClick={send(ImportMessage.DismissOutcome())} />
        )}
        {showInvoices && (
          <LinkButton
            label={copy.invoices}
            variant={view.canCheckStatus ? "secondary" : "primary"}
            href={href({ _tag: "Documents", ws: slug, query: {} })}
          />
        )}
      </CardActions>
    </Card>
  );
};
