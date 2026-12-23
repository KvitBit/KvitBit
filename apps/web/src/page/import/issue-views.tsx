/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { DocumentId } from "@kvitbit/domain";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  type AmbiguousPaymentIssue,
  buildAmbiguousPaymentResolution,
  buildBulkEditResolutions,
  buildChangeSavedNumberResolution,
  buildEditFieldResolution,
  buildImportSeparatelyResolution,
  buildKeepSavedNumberResolution,
  buildSkipResolution,
  buildUseExistingResolution,
  type ComparedLineView,
  type ImportBulkFixPreviewView,
  type ImportFileReplacementView,
  type ImportInvalidFieldView,
  type ImportInvoiceComparisonView,
  type ImportSavedNumberView,
  type ImportSessionIssue,
  type InvalidFieldIssue,
  type InvoiceConflictIssue,
  importSessionCopy,
  importSessionReasonText,
  presentAmbiguousPayment,
  presentBulkFieldPreview,
  presentFileReplacement,
  presentInvalidFieldFix,
  presentInvoiceComparison,
  presentSavedNumberIssue,
  presentUnsupportedIssue,
  type SavedDocumentCardView,
  type SavedNumberIssue,
  type UnreadableFileIssue,
  type UnsupportedIssue,
  validateImportFieldValue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Button, Card, Checkbox, TextField } from "../../ui/kit";
import { buttonVariants, cn, ui } from "../../ui/styles";
import {
  BackLinkBar,
  ExternalRecordLink,
  MonospaceSubtitle,
  ScreenHeading,
  SessionErrorBanner,
} from "./session-views";
import { emptyIssueDraft, ImportMessage, type IssueDraft, type SessionWizard } from "./state";

const issueBusy = (state: SessionWizard): boolean =>
  state.mutating || state.refetching || state.needsRefetch;

const Th = ({
  scope,
  class: cellClass,
  children,
}: {
  readonly scope: "col" | "row";
  readonly class: string;
  readonly children: Markup | string;
}): Markup => <th use={(builder) => builder.class(cellClass).attr("scope", scope)}>{children}</th>;

// --- Screen 02 & 02b: Compare invoices ----------------------------------------------------------

const lineItemsTable = ({
  caption,
  headers,
  lines,
}: {
  readonly caption: string;
  readonly headers: ImportInvoiceComparisonView["lineHeaders"];
  readonly lines: ReadonlyArray<ComparedLineView>;
}): Markup => (
  <div class="grid gap-1.5">
    <h4 class="text-xs font-semibold text-on-surface-variant">{caption}</h4>
    <div class="overflow-x-auto rounded-panel border border-outline-variant">
      <table class="w-full border-collapse text-left text-xs">
        <caption class="sr-only">{caption}</caption>
        <thead>
          <tr class="border-b border-outline-variant bg-surface-container-low text-on-surface-variant">
            <Th scope="col" class="px-2.5 py-2 font-medium">
              {headers.description}
            </Th>
            <Th scope="col" class="px-2.5 py-2 text-right font-medium">
              {headers.quantity}
            </Th>
            <Th scope="col" class="px-2.5 py-2 text-right font-medium">
              {headers.unitPrice}
            </Th>
            <Th scope="col" class="px-2.5 py-2 text-right font-medium">
              {headers.vatRate}
            </Th>
          </tr>
        </thead>
        <tbody class="divide-y divide-outline-variant">
          {Arr.map(lines, (line, idx) => (
            <tr key={`${caption}-${idx}`}>
              <td class="break-words px-2.5 py-2 text-on-surface">{line.description}</td>
              <td class={cn(ui.num, "px-2.5 py-2 text-right text-on-surface-variant")}>
                {line.quantity ?? "—"}
              </td>
              <td class={cn(ui.num, "px-2.5 py-2 text-right text-on-surface")}>{line.unitPrice}</td>
              <td class={cn(ui.num, "px-2.5 py-2 text-right text-on-surface-variant")}>
                {line.ratePercent}%
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

const invoiceNumberCorrectionPanel = ({
  issue,
  draft,
  state,
  locale,
  send,
}: {
  readonly issue: Extract<InvoiceConflictIssue, { readonly _tag: "NumberTaken" }>;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importSessionCopy(locale).savedNumber;
  const fieldCopy = importSessionCopy(locale).fieldFix;
  const validation = validateImportFieldValue({
    field: "number",
    value: draft.textValue,
    locale,
    currentValue: issue.imported.number,
    takenValues: [issue.existing.number],
  });
  const serverResult = draft.checkResults[0] ?? null;
  const serverError =
    serverResult !== null && serverResult.problem !== null
      ? importSessionReasonText(serverResult.problem.reason, locale)
      : null;
  const errorText =
    !validation.valid && Str.trim(draft.textValue) !== "" ? validation.error : serverError;
  const statusHint = invoiceNumberHint({
    checking: draft.checking,
    hasResult: serverResult !== null,
    copy,
  });
  const canSave = validation.valid && !draft.checking && serverError === null && !issueBusy(state);
  return (
    <div class="grid gap-3 rounded-panel border border-outline-variant bg-surface-container-low p-4">
      <TextField
        nativeLabel
        mono
        id="kb-import-invoice-number"
        label={fieldCopy.fieldLabels.number}
        value={draft.textValue}
        disabled={state.mutating}
        error={errorText ?? undefined}
        hint={statusHint}
        onInput={(value) => send(ImportMessage.ChangeDraftText({ value }))}
      />
      <div class="flex flex-wrap gap-2">
        <Button
          variant="primary"
          label={copy.saveNewNumber}
          busy={state.mutating}
          disabled={!canSave}
          onClick={
            validation.valid
              ? send(
                  ImportMessage.SubmitResolutions({
                    action: "resolve",
                    resolutions: [
                      buildEditFieldResolution({
                        key: issue.item.key,
                        field: "number",
                        value: validation.normalized,
                      }),
                    ],
                  }),
                )
              : undefined
          }
        />
        <Button
          label={copy.cancel}
          disabled={state.mutating}
          onClick={send(ImportMessage.ToggleEditInvoiceNumber({ open: false }))}
        />
      </div>
    </div>
  );
};

const invoiceNumberHint = ({
  checking,
  hasResult,
  copy,
}: {
  readonly checking: boolean;
  readonly hasResult: boolean;
  readonly copy: ReturnType<typeof importSessionCopy>["savedNumber"];
}): string | undefined => {
  if (checking) return copy.checkingNumber;
  if (hasResult) return copy.numberAvailable;
  return undefined;
};

const viewInvoiceComparison = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: InvoiceConflictIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  const view = presentInvoiceComparison({
    issue,
    provider: session.provider,
    locale: ctx.locale,
  });
  const busy = issueBusy(state);
  const useExisting = buildUseExistingResolution(issue);
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-5">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.subtitle}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.55fr_1fr] @split:gap-7">
          <div class="grid min-w-0 content-start gap-3">
            <div class="overflow-x-auto">
              <table class="w-full border-collapse text-left text-sm">
                <caption class="sr-only">{view.heading}</caption>
                <thead>
                  <tr class="border-b border-outline-variant text-on-surface">
                    <Th
                      scope="col"
                      class="w-1/4 px-1.5 py-2.5 font-normal text-on-surface-variant @panel:px-2"
                    >
                      <span class="sr-only">{view.heading}</span>
                    </Th>
                    <Th scope="col" class="px-1.5 py-2.5 font-semibold @panel:px-2">
                      {view.importedColumnLabel}
                    </Th>
                    <Th scope="col" class="px-1.5 py-2.5 font-semibold @panel:px-2">
                      {view.existingColumnLabel}
                    </Th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-outline-variant">
                  {Arr.map(view.rows, (row) => (
                    <tr
                      key={row.field}
                      class={cn(row.isDifferent && "bg-surface-container-low font-semibold")}
                    >
                      <Th
                        scope="row"
                        class={cn(
                          "px-1.5 py-2.5 align-top font-normal break-words @panel:px-2",
                          row.isDifferent
                            ? "font-semibold text-on-surface"
                            : "text-on-surface-variant",
                        )}
                      >
                        {row.label}
                      </Th>
                      <td
                        class={cn(
                          "px-1.5 py-2.5 align-top text-on-surface @panel:px-2",
                          row.field === "total" ? "whitespace-nowrap tabular-nums" : "break-words",
                        )}
                      >
                        {row.monospace ? (
                          <code class={ui.mono}>{row.importedValue}</code>
                        ) : (
                          row.importedValue
                        )}
                      </td>
                      <td
                        class={cn(
                          "px-1.5 py-2.5 align-top text-on-surface @panel:px-2",
                          row.field === "total" ? "whitespace-nowrap tabular-nums" : "break-words",
                        )}
                      >
                        {row.monospace ? (
                          <code class={ui.mono}>{row.existingValue}</code>
                        ) : (
                          row.existingValue
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <Button
                variant="link"
                small
                label={view.compareLinesLabel}
                ariaExpanded={draft.linesExpanded}
                ariaControls="kb-import-compare-lines"
                onClick={send(ImportMessage.ToggleCompareLines())}
                trailingIcon={
                  <span
                    aria-hidden="true"
                    class={cn("inline-flex", draft.linesExpanded && "rotate-180")}
                  >
                    <Icon name="chevron" size={14} />
                  </span>
                }
                class="w-fit"
              />
              {draft.linesExpanded && (
                <div
                  id="kb-import-compare-lines"
                  class="mt-3 grid gap-4 rounded-panel border border-outline-variant bg-surface-container-low p-3.5"
                >
                  <div class="grid grid-cols-[26%_1fr_1fr] gap-2 text-sm">
                    <span class="text-on-surface-variant">{view.vatLabel}</span>
                    <span class={cn(ui.num, "font-medium text-on-surface")}>
                      {view.importedVat.text}
                    </span>
                    <span class={cn(ui.num, "font-medium text-on-surface")}>
                      {view.existingVat.text}
                    </span>
                  </div>
                  {lineItemsTable({
                    caption: view.importedColumnLabel,
                    headers: view.lineHeaders,
                    lines: view.importedLines,
                  })}
                  {lineItemsTable({
                    caption: view.existingColumnLabel,
                    headers: view.lineHeaders,
                    lines: view.existingLines,
                  })}
                </div>
              )}
            </div>
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <h3 class="border-b border-outline-variant pb-2.5 text-base font-semibold text-on-surface">
              {view.paymentsHeading}
            </h3>
            {view.payments.length > 0 && (
              <ul class="grid divide-y divide-outline-variant border-b border-outline-variant">
                {Arr.map(view.payments, (payment) => (
                  <li
                    key={payment.key}
                    class="flex flex-wrap items-center justify-between gap-2 py-3"
                  >
                    <div>
                      <p class={cn(ui.num, "text-sm font-medium text-on-surface")}>
                        {payment.amount.text}
                      </p>
                      <p class="text-xs text-on-surface-variant">{payment.paidOn}</p>
                    </div>
                    {payment.emphasizeEffect ? (
                      <strong class="text-sm font-semibold text-on-surface">
                        {payment.effectLabel}
                      </strong>
                    ) : (
                      <span class="text-xs text-on-surface-variant">{payment.effectLabel}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p class="text-sm text-on-surface-variant">{view.outcomeText}</p>
            <Button
              class="w-full"
              variant="primary"
              label={view.confirmLabel}
              busy={state.mutating}
              disabled={!view.canConfirmExisting || useExisting === null || busy}
              onClick={
                useExisting !== null
                  ? send(
                      ImportMessage.SubmitResolutions({
                        action: "use_existing",
                        resolutions: [useExisting],
                      }),
                    )
                  : undefined
              }
            />
          </aside>
        </div>
        <div class="grid gap-3 border-t border-outline-variant pt-4">
          <div class="flex flex-wrap items-center gap-3">
            <h3 class="w-full text-base font-semibold text-on-surface @panel:mr-auto @panel:w-auto">
              {view.alternativesHeading}
            </h3>
            {view.canCorrectNumber &&
              view.correctNumberLabel !== null &&
              issue._tag === "NumberTaken" && (
                <Button
                  class="w-full @panel:w-auto"
                  label={view.correctNumberLabel}
                  disabled={state.mutating}
                  onClick={send(
                    ImportMessage.ToggleEditInvoiceNumber({ open: !draft.editingInvoiceNumber }),
                  )}
                />
              )}
            {view.canImportSeparately &&
              view.importSeparatelyLabel !== null &&
              issue._tag === "PossibleDuplicate" && (
                <Button
                  class="w-full @panel:w-auto"
                  label={view.importSeparatelyLabel}
                  disabled={busy}
                  onClick={send(
                    ImportMessage.SubmitResolutions({
                      action: "resolve",
                      resolutions: [buildImportSeparatelyResolution(issue)],
                    }),
                  )}
                />
              )}
            <Button
              class="w-full @panel:w-auto"
              label={view.skipLabel}
              disabled={busy}
              onClick={send(
                ImportMessage.SubmitResolutions({
                  action: "resolve",
                  resolutions: [buildSkipResolution(issue.item.key)],
                }),
              )}
            />
          </div>
          {issue._tag === "NumberTaken" &&
            draft.editingInvoiceNumber &&
            invoiceNumberCorrectionPanel({ issue, draft, state, locale: ctx.locale, send })}
        </div>
      </Card>
    </div>
  );
};

// --- Screen 03, 03b, 03c: Saved with different number -------------------------------------------

const savedDocCard = (
  card: SavedDocumentCardView,
  ws: NonNullable<PageContext["workspace"]>["slug"] | undefined,
): Markup => (
  <div class="grid gap-1 border-t border-outline-variant py-4">
    <h3 class="text-base font-semibold text-on-surface">{card.heading}</h3>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <code class={cn(ui.mono, "text-base font-semibold text-on-surface")}>{card.number}</code>
      {ws !== undefined && card.documentId !== null && (
        <ExternalRecordLink
          label={card.openLabel}
          targetHref={href({
            _tag: "Document",
            ws,
            id: DocumentId.make(card.documentId),
            tab: "preview",
          })}
        />
      )}
    </div>
    <p class="text-sm text-on-surface-variant">{card.summaryLine}</p>
    <p class="text-sm text-on-surface-variant">{card.issuedLine}</p>
  </div>
);

const savedNumberAside = ({
  issue,
  view,
  state,
  send,
}: {
  readonly issue: SavedNumberIssue;
  readonly view: ImportSavedNumberView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  if (view.mode === "possible_duplicate" && view.possibleDuplicate !== null) {
    const dup = view.possibleDuplicate;
    return (
      <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
        <h3 class="text-base font-semibold text-on-surface">{dup.heading}</h3>
        <p class="text-sm text-on-surface-variant">{dup.body}</p>
        <p class="text-xs text-on-surface-variant">{dup.note}</p>
        <Button
          class="w-full"
          variant="primary"
          label={dup.reviewLabel}
          onClick={send(ImportMessage.ExpandPossibleDuplicate())}
        />
        <Button class="w-full" label={dup.laterLabel} onClick={send(ImportMessage.CloseIssue())} />
      </aside>
    );
  }
  if (view.mode === "edit") {
    return savedNumberEditAside({ issue, view, state, send });
  }
  const busy = issueBusy(state);
  return (
    <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
      <h3 class="text-base font-semibold text-on-surface">{view.choice.heading}</h3>
      <p class="text-sm text-on-surface-variant">{view.choice.body}</p>
      <Button
        class="w-full"
        variant="primary"
        label={view.choice.keepLabel}
        busy={state.mutating}
        disabled={busy}
        onClick={send(
          ImportMessage.SubmitResolutions({
            action: "resolve",
            resolutions: [buildKeepSavedNumberResolution(issue)],
          }),
        )}
      />
      {view.choice.canChangeNumber && (
        <Button
          class="w-full"
          label={view.choice.changeLabel}
          disabled={state.mutating}
          onClick={send(ImportMessage.ToggleSavedNumberEdit({ open: true }))}
        />
      )}
      {view.dependentsNextHint !== null && (
        <p class="text-xs text-on-surface-variant">{view.dependentsNextHint}</p>
      )}
    </aside>
  );
};

const savedNumberEditAside = ({
  issue,
  view,
  state,
  send,
}: {
  readonly issue: SavedNumberIssue;
  readonly view: ImportSavedNumberView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const edit = view.edit;
  const resolution = buildChangeSavedNumberResolution({ issue, number: edit.value });
  const editError = edit.statusTone === "error" ? (edit.statusText ?? undefined) : undefined;
  const editHint = edit.statusTone !== "error" ? (edit.statusText ?? undefined) : undefined;
  return (
    <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
      <div class="grid gap-1.5">
        <TextField
          nativeLabel
          mono
          id="kb-import-saved-number"
          label={edit.label}
          value={edit.value}
          disabled={state.mutating}
          error={editError}
          hint={editHint}
          onInput={(value) => send(ImportMessage.ChangeDraftText({ value }))}
        />
        <p class="text-xs text-on-surface-variant">{edit.reservedNote}</p>
      </div>
      <Button
        class="w-full"
        variant="primary"
        label={edit.saveLabel}
        busy={state.mutating}
        disabled={!edit.canSave || resolution === null || issueBusy(state)}
        onClick={
          resolution !== null
            ? send(
                ImportMessage.SubmitResolutions({
                  action: "resolve",
                  resolutions: [resolution],
                }),
              )
            : undefined
        }
      />
      <Button
        class="w-full"
        label={edit.cancelLabel}
        disabled={state.mutating}
        onClick={send(ImportMessage.ToggleSavedNumberEdit({ open: false }))}
      />
      {view.dependentsNextHint !== null && (
        <p class="text-xs text-on-surface-variant">{view.dependentsNextHint}</p>
      )}
    </aside>
  );
};

const viewSavedNumber = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: SavedNumberIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  const view = presentSavedNumberIssue({
    issue,
    provider: session.provider,
    locale: ctx.locale,
    editing: draft.savedNumberEditing,
    reviewDuplicateExpanded: draft.reviewDuplicateExpanded,
    draftNumber: draft.textValue,
    checking: draft.checking,
    checkResult: draft.checkResults[0] ?? null,
  });
  const ws = ctx.workspace?.slug;
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}:${view.mode}`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.subtitle}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
          <div class="grid content-start">
            {savedDocCard(view.savedCard, ws)}
            {view.holderCard !== null && savedDocCard(view.holderCard, ws)}
          </div>
          {savedNumberAside({ issue, view, state, send })}
        </div>
      </Card>
    </div>
  );
};

// --- Screen 04, 04b, 04c: Ambiguous payment -----------------------------------------------------

const viewAmbiguousPayment = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: AmbiguousPaymentIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  const view = presentAmbiguousPayment({
    issue,
    provider: session.provider,
    locale: ctx.locale,
    selectedChoice: draft.paymentChoice,
  });
  const ws = ctx.workspace?.slug;
  const resolution = buildAmbiguousPaymentResolution({ issue, choice: draft.paymentChoice });
  const busy = issueBusy(state);
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.subtitle}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.2fr_1fr] @split:gap-8">
          <div class="grid min-w-0 content-start gap-4">
            <div class="grid gap-1">
              <h3 class="text-base font-semibold text-on-surface">
                {view.documentCustomer} · <code class={ui.mono}>{view.documentNumber}</code>
              </h3>
              <p class="text-sm text-on-surface-variant">{view.balanceLine}</p>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full table-fixed border-collapse text-left text-sm">
                <caption class="sr-only">{view.heading}</caption>
                <thead>
                  <tr class="border-b border-outline-variant text-on-surface">
                    <Th scope="col" class="w-[27%] px-2 py-2.5 font-normal text-on-surface-variant">
                      <span class="sr-only">{view.heading}</span>
                    </Th>
                    <Th scope="col" class="px-2 py-2.5 font-semibold">
                      {view.importedColumnLabel}
                    </Th>
                    {view.hasExistingMatch && (
                      <Th scope="col" class="px-2 py-2.5 font-semibold">
                        {view.existingColumnLabel}
                      </Th>
                    )}
                  </tr>
                </thead>
                <tbody class="divide-y divide-outline-variant">
                  {Arr.map(view.rows, (row) => (
                    <tr
                      key={row.field}
                      class={cn(row.isDifferent && "bg-surface-container-low font-semibold")}
                    >
                      <Th
                        scope="row"
                        class={cn(
                          "px-2 py-2.5 align-top font-normal break-words",
                          row.isDifferent
                            ? "font-semibold text-on-surface"
                            : "text-on-surface-variant",
                        )}
                      >
                        {row.label}
                      </Th>
                      <td class="px-2 py-2.5 align-top break-words text-on-surface">
                        {row.importedValue}
                      </td>
                      {view.hasExistingMatch && (
                        <td class="px-2 py-2.5 align-top break-words text-on-surface">
                          {row.existingValue ?? "—"}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {ws !== undefined && (
              <ExternalRecordLink
                label={view.viewAllPaymentsLabel}
                targetHref={href({
                  _tag: "Document",
                  ws,
                  id: DocumentId.make(view.documentId),
                  tab: "payments",
                })}
              />
            )}
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <fieldset class="m-0 border-0 p-0">
              <legend class="w-full border-b border-outline-variant pb-2.5 text-base font-semibold text-on-surface">
                {view.choiceHeading}
              </legend>
              <div class="grid divide-y divide-outline-variant border-b border-outline-variant">
                {Arr.map(view.choices, (choice) => {
                  const id = `kb-import-payment-${choice.value}`;
                  return (
                    <label
                      key={choice.value}
                      for={id}
                      class="flex min-h-11 cursor-pointer items-start gap-3 py-3.5"
                    >
                      <input
                        id={id}
                        type="radio"
                        name="kb-import-payment-choice"
                        value={choice.value}
                        checked={choice.selected}
                        disabled={state.mutating}
                        onChange={() =>
                          send(ImportMessage.SelectPaymentChoice({ choice: choice.value }))
                        }
                        class="mt-0.5 size-4.5 shrink-0 cursor-pointer accent-primary"
                      />
                      <span class="min-w-0 flex-1">
                        <strong class="block text-sm font-semibold text-on-surface">
                          {choice.title}
                        </strong>
                        <span class="mt-0.5 block text-xs text-on-surface-variant">
                          {choice.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            {view.overpaymentWarning !== null && (
              <p role="alert" class="text-sm font-medium text-error">
                {view.overpaymentWarning}
              </p>
            )}
            <Button
              class="w-full"
              variant="primary"
              label={view.confirmLabel}
              busy={state.mutating}
              disabled={view.confirmDisabled || resolution === null || busy}
              onClick={
                resolution !== null
                  ? send(
                      ImportMessage.SubmitResolutions({
                        action: "resolve",
                        resolutions: [resolution],
                      }),
                    )
                  : undefined
              }
            />
            <Button
              class="w-full"
              variant="ghost"
              label={view.laterLabel}
              disabled={state.mutating}
              onClick={send(ImportMessage.CloseIssue())}
            />
          </aside>
        </div>
      </Card>
    </div>
  );
};

// --- Screen 05, 05b, 05c: Invalid field fix & bulk preview --------------------------------------

const viewBulkPreview = ({
  issue,
  view,
  normalizedValue,
  selectedKeys,
  state,
  send,
}: {
  readonly issue: InvalidFieldIssue;
  readonly view: ImportBulkFixPreviewView;
  readonly normalizedValue: string;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const busy = issueBusy(state);
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}:bulk`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.subtitle}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
          <div class="grid content-start divide-y divide-outline-variant border-t border-outline-variant">
            {Arr.map(view.rows, (row) => {
              const id = `kb-import-bulk-${row.key}`;
              const checkboxLabel = row.number ?? row.subtitle;
              const checkboxHint = row.number !== null ? row.subtitle : undefined;
              return (
                <div
                  key={row.key}
                  class="flex min-h-11 flex-wrap items-center justify-between gap-3 py-3.5"
                >
                  <div class="min-w-0 flex-1">
                    <Checkbox
                      native
                      id={id}
                      label={checkboxLabel}
                      hint={checkboxHint}
                      checked={row.selected}
                      disabled={state.mutating}
                      onToggle={() => send(ImportMessage.ToggleBulkKey({ key: row.key }))}
                    />
                    {row.problemText !== null && (
                      <p role="alert" class="mt-0.5 pl-6.5 text-xs text-error">
                        {row.problemText}
                      </p>
                    )}
                  </div>
                  {row.total !== null && (
                    <span class={cn(ui.num, "text-sm text-on-surface-variant")}>
                      {row.total.text}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <h3 class="text-base font-semibold text-on-surface">{view.asideHeading}</h3>
            <p class="flex flex-wrap items-baseline gap-2 text-base font-semibold text-on-surface">
              <span class="whitespace-nowrap text-on-surface-variant">{view.beforeValue}</span>
              <span aria-hidden="true">→</span>
              <span class="whitespace-nowrap">{view.afterValue}</span>
            </p>
            <p class="text-sm text-on-surface-variant">{view.summaryText}</p>
            <Button
              class="w-full"
              variant="primary"
              label={view.submitLabel}
              busy={state.mutating}
              disabled={!view.canSubmit || busy}
              onClick={send(
                ImportMessage.SubmitResolutions({
                  action: "resolve",
                  resolutions: buildBulkEditResolutions({
                    keys: selectedKeys,
                    field: issue.field,
                    value: normalizedValue,
                  }),
                }),
              )}
            />
            <Button
              class="w-full"
              variant="ghost"
              label={view.changeLabel}
              disabled={state.mutating}
              onClick={send(ImportMessage.CloseBulkPreview())}
            />
          </aside>
        </div>
      </Card>
    </div>
  );
};

const singleFieldAside = ({
  issue,
  view,
  state,
  send,
}: {
  readonly issue: InvalidFieldIssue;
  readonly view: ImportInvalidFieldView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const busy = issueBusy(state);
  const inputId = "kb-import-field-value";
  return (
    <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
      <TextField
        nativeLabel
        id={inputId}
        label={view.inputLabel}
        value={view.value}
        mono={view.inputKind === "number"}
        type={view.inputKind === "date" ? "date" : "text"}
        disabled={state.mutating}
        error={view.errorText ?? undefined}
        hint={view.hintText ?? undefined}
        onInput={(value) => send(ImportMessage.ChangeDraftText({ value }))}
      />
      <Button
        class="w-full"
        variant="primary"
        label={view.submitLabel}
        busy={state.mutating}
        disabled={!view.canSubmit || view.normalizedValue === null || busy}
        onClick={
          view.normalizedValue !== null
            ? send(
                ImportMessage.SubmitResolutions({
                  action: "resolve",
                  resolutions: [
                    buildEditFieldResolution({
                      key: issue.item.key,
                      field: issue.field,
                      value: view.normalizedValue,
                    }),
                  ],
                }),
              )
            : undefined
        }
      />
      <Button
        class="w-full"
        label={view.skipLabel}
        disabled={busy}
        onClick={send(
          ImportMessage.SubmitResolutions({
            action: "resolve",
            resolutions: [buildSkipResolution(issue.item.key)],
          }),
        )}
      />
      {view.bulkOffer !== null && (
        <div class="mt-2 grid gap-2 border-t border-outline-variant pt-4">
          <p class="text-sm text-on-surface-variant">{view.bulkOffer.text}</p>
          <Button
            variant="link"
            small
            label={`${view.bulkOffer.actionLabel} →`}
            disabled={view.bulkOffer.disabled || state.mutating}
            onClick={send(ImportMessage.OpenBulkPreview())}
            class="w-fit"
          />
        </div>
      )}
    </aside>
  );
};

const viewInvalidField = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: InvalidFieldIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  const currentValue = draft.textDirty ? draft.textValue : (issue.sourceValue ?? "");
  const serverProblem = Arr.findFirst(draft.checkResults, (r) => r.key === issue.item.key).pipe(
    Option.flatMap((r) => Option.fromNullOr(r.problem)),
    Option.map((p) => p.reason),
    Option.getOrNull,
  );
  const single = presentInvalidFieldFix({
    issue,
    provider: session.provider,
    locale: ctx.locale,
    value: currentValue,
    serverProblem,
  });
  if (draft.bulkPreview && single.normalizedValue !== null) {
    const bulk = presentBulkFieldPreview({
      issue,
      locale: ctx.locale,
      newValue: single.normalizedValue,
      selectedKeys: draft.bulkSelectedKeys,
      checkResults: draft.checkResults,
    });
    return viewBulkPreview({
      issue,
      view: bulk,
      normalizedValue: single.normalizedValue,
      selectedKeys: draft.bulkSelectedKeys,
      state,
      send,
    });
  }
  return (
    <div class="grid gap-3">
      <BackLinkBar label={single.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={single.heading} screenKey={`issue:${single.issueId}:single`} />
          <p class="mt-1 text-sm text-on-surface-variant">{single.reasonText}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.1fr_1fr] @split:gap-8">
          <div class="grid content-start">
            <div class="grid gap-1 border-t border-outline-variant py-4">
              <h3 class="flex flex-wrap items-baseline gap-1.5 text-base font-semibold text-on-surface">
                <span>{single.itemHeading}</span>
                {single.itemNumber !== null && single.itemNumber !== single.itemHeading && (
                  <span class="inline-flex items-baseline gap-1.5">
                    <span aria-hidden="true">·</span>
                    <code class={ui.mono}>{single.itemNumber}</code>
                  </span>
                )}
              </h3>
              {single.itemSubtitle !== "" && (
                <p class="text-sm text-on-surface-variant">{single.itemSubtitle}</p>
              )}
            </div>
          </div>
          {singleFieldAside({ issue, view: single, state, send })}
        </div>
      </Card>
    </div>
  );
};

// --- Screen 06, 06b, 06c: File replacement ------------------------------------------------------

const filePickerButton = ({
  label,
  variant,
  pickerKey,
  disabled,
  send,
}: {
  readonly label: string;
  readonly variant: "primary" | "ghost";
  readonly pickerKey: number;
  readonly disabled: boolean;
  readonly send: (message: ImportMessage) => Action;
}): Markup => (
  <label
    class={cn(
      buttonVariants({ variant, block: true }),
      "relative focus-within:outline-2 focus-within:outline-primary",
      variant === "ghost" && "underline underline-offset-3",
      disabled && "pointer-events-none opacity-45",
    )}
  >
    <span>{label}</span>
    <input
      class="sr-only"
      type="file"
      disabled={disabled}
      use={(builder) =>
        builder.key(`replace-${pickerKey}`).attr("accept", ".xml,.isdoc,.csv,.vcf,.vcard")
      }
      onChange={({ files }) => {
        const picked = Arr.fromIterable(files)[0];
        return picked === undefined
          ? undefined
          : send(ImportMessage.ChooseReplacementFile({ file: picked }));
      }}
    />
  </label>
);

const fileReplaceBody = ({
  view,
  draft,
  state,
  send,
}: {
  readonly view: ImportFileReplacementView;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const busy = issueBusy(state) || draft.replacePreviewing;
  if (view.mode === "preview" && view.preview !== null) {
    const preview = view.preview;
    return (
      <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
        <div class="grid content-start divide-y divide-outline-variant border-t border-outline-variant">
          {Arr.map(preview.groups, (group) => {
            const expanded = Arr.contains(draft.expandedPreviewGroups, group.kind);
            return (
              <div key={group.kind} class="grid gap-2 py-3.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <p class="text-base font-semibold text-on-surface">{group.title}</p>
                    <p class="text-sm text-on-surface-variant">{group.description}</p>
                  </div>
                  <Button
                    variant="link"
                    small
                    label={group.viewItemsLabel}
                    ariaExpanded={expanded}
                    onClick={send(ImportMessage.TogglePreviewGroup({ kind: group.kind }))}
                    trailingIcon={
                      <span aria-hidden="true" class={cn("inline-flex", expanded && "rotate-180")}>
                        <Icon name="chevron" size={14} />
                      </span>
                    }
                    class="w-fit"
                  />
                </div>
                {expanded && (
                  <ul class="grid gap-1.5 rounded-panel border border-outline-variant bg-surface-container-low p-3 text-sm">
                    {Arr.map(group.items, (item) => (
                      <li key={item.key}>
                        <MonospaceSubtitle text={item.line} number={item.number} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
        <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
          <h3 class="text-base font-semibold text-on-surface">{preview.asideHeading}</h3>
          <p class="text-sm text-on-surface-variant">{preview.asideBody}</p>
          <Button
            class="w-full"
            variant="primary"
            label={preview.confirmLabel}
            busy={state.mutating}
            disabled={busy}
            onClick={send(ImportMessage.ConfirmReplaceFile())}
          />
          {filePickerButton({
            label: view.chooseFileLabel,
            variant: "ghost",
            pickerKey: draft.replaceFilePicker,
            disabled: busy,
            send,
          })}
        </aside>
      </div>
    );
  }
  return (
    <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
      <div class="grid content-start gap-3">
        {view.mode === "wrong_file" && view.wrongFile !== null ? (
          <div class="grid gap-3">
            <div class="flex items-start gap-3 border-y border-outline-variant py-3.5">
              <span class="mt-0.5 text-on-surface-variant">
                <Icon name="documents" size={20} />
              </span>
              <div class="min-w-0 flex-1">
                <p class="break-all text-base font-semibold text-on-surface">
                  {view.wrongFile.selectedFileName}
                </p>
                <p role="alert" class="mt-0.5 text-sm text-error">
                  {view.wrongFile.errorText}
                </p>
              </div>
            </div>
            <p class="text-sm text-on-surface-variant">{view.hintText}</p>
          </div>
        ) : (
          <ul class="grid divide-y divide-outline-variant border-y border-outline-variant">
            {Arr.map(view.files, (file) => (
              <li key={file.id} class="flex items-start gap-3 py-3.5">
                <span class="mt-0.5 text-on-surface-variant">
                  <Icon name="documents" size={20} />
                </span>
                <div class="min-w-0 flex-1">
                  <p class="break-all text-base font-semibold text-on-surface">{file.name}</p>
                  <p
                    class={cn(
                      "mt-0.5 text-sm",
                      file.isError ? "text-error" : "text-on-surface-variant",
                    )}
                  >
                    {file.statusText}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
        <h3 class="text-base font-semibold text-on-surface">{view.instructionsHeading}</h3>
        <p class="text-sm text-on-surface-variant">{view.instructionsText}</p>
        {filePickerButton({
          label: view.chooseFileLabel,
          variant: "primary",
          pickerKey: draft.replaceFilePicker,
          disabled: busy,
          send,
        })}
        {view.mode === "pick" && <p class="text-xs text-on-surface-variant">{view.hintText}</p>}
      </aside>
    </div>
  );
};

const viewFileReplacement = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: UnreadableFileIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  const view = presentFileReplacement({
    issue,
    session,
    locale: ctx.locale,
    selectedFileName: draft.replaceFile?.name ?? null,
    preview: draft.replacePreview,
  });
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}:${view.mode}`} />
          <p class="mt-1 break-words text-sm text-on-surface-variant">{view.subtitle}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        {fileReplaceBody({ view, draft, state, send })}
      </Card>
    </div>
  );
};

// --- Unsupported item ---------------------------------------------------------------------------

const viewUnsupported = ({
  issue,
  draft,
  state,
  ctx,
  send,
}: {
  readonly issue: UnsupportedIssue;
  readonly draft: IssueDraft;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const session = state.session;
  if (session === null) return <div />;
  if (draft.replaceFileId !== null) {
    const file = Option.getOrUndefined(
      Arr.findFirst(session.files, (f) => f.id === draft.replaceFileId),
    );
    const syntheticIssue: UnreadableFileIssue = {
      _tag: "UnreadableFile",
      fileId: draft.replaceFileId,
      fileName: file?.name ?? draft.replaceFileId,
      reason: "unrecognized",
      contents: file?.contents ?? "unknown",
    };
    return viewFileReplacement({ issue: syntheticIssue, draft, state, ctx, send });
  }
  const view = presentUnsupportedIssue({ issue, locale: ctx.locale });
  const busy = issueBusy(state);
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CloseIssue())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={view.heading} screenKey={`issue:${view.issueId}`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.reasonText}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
          <div class="grid content-start">
            <div class="grid gap-1 border-t border-outline-variant py-4">
              <MonospaceSubtitle text={view.item.line} number={view.item.number} />
              {view.dependentsText !== null && (
                <p class="text-xs text-on-surface-variant">{view.dependentsText}</p>
              )}
            </div>
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <p class="text-sm text-on-surface-variant">{view.body}</p>
            <Button
              class="w-full"
              variant="primary"
              label={view.skipLabel}
              busy={state.mutating}
              disabled={busy}
              onClick={send(
                ImportMessage.SubmitResolutions({
                  action: "resolve",
                  resolutions: [buildSkipResolution(issue.item.key)],
                }),
              )}
            />
            {view.canReplaceFile && view.fileId !== null && (
              <Button
                class="w-full"
                label={view.replaceFileLabel}
                disabled={state.mutating}
                onClick={send(ImportMessage.OpenUnsupportedFileReplace({ fileId: view.fileId }))}
              />
            )}
            <Button
              class="w-full"
              variant="ghost"
              label={view.laterLabel}
              disabled={state.mutating}
              onClick={send(ImportMessage.CloseIssue())}
            />
          </aside>
        </div>
      </Card>
    </div>
  );
};

// --- Dispatcher over every ImportIssue tag ------------------------------------------------------

export const viewActiveIssue = ({
  issue,
  state,
  ctx,
  send,
}: {
  readonly issue: ImportSessionIssue;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const draft =
    state.draft !== null && state.activeIssueId === state.draft.issueId
      ? state.draft
      : emptyIssueDraft(state.activeIssueId ?? "");
  switch (issue._tag) {
    case "NumberTaken":
    case "PossibleDuplicate":
      return viewInvoiceComparison({ issue, draft, state, ctx, send });
    case "SavedWithDifferentNumber":
      return viewSavedNumber({ issue, draft, state, ctx, send });
    case "AmbiguousPayment":
      return viewAmbiguousPayment({ issue, draft, state, ctx, send });
    case "InvalidField":
      return viewInvalidField({ issue, draft, state, ctx, send });
    case "Unsupported":
      return viewUnsupported({ issue, draft, state, ctx, send });
    case "UnreadableFile":
      return viewFileReplacement({ issue, draft, state, ctx, send });
  }
};
