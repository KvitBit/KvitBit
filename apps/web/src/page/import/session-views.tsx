/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Component, Mount } from "@effect/ui";
import { ContactId, DocumentId, ExpenseId } from "@kvitbit/domain";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  type ImportAbandonConfirmView,
  type ImportClosedSessionView,
  type ImportRecordLinkTarget,
  type ImportSessionDetailsView,
  type ImportSessionOverviewView,
  type ImportSessionProgressView,
  type ImportSummaryView,
  importSessionCopy,
  presentAbandonConfirmation,
  presentAmbiguousPayment,
  presentImportSessionScreen,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Banner, Button, Card, LinkButton, Skeleton } from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { ImportMessage, type SessionError, type SessionWizard } from "./state";

const focusScreenHeading = Mount.make("FocusImportHeading", { args: {} }, (node: HTMLElement) =>
  Effect.sync(() => {
    node.focus({ preventScroll: true });
    return Component.noop;
  }),
);

export const ScreenHeading = ({
  text,
  screenKey,
  autoFocus = true,
  class: headingClass,
}: {
  readonly text: string;
  readonly screenKey: string;
  readonly autoFocus?: boolean | undefined;
  readonly class?: string | undefined;
}): Markup => (
  <h2
    key={screenKey}
    tabIndex={-1}
    onMount={autoFocus ? focusScreenHeading({}) : undefined}
    class={cn(
      "font-display text-2xl leading-tight font-semibold tracking-tight text-on-surface focus:outline-none focus-visible:outline-2 focus-visible:outline-primary @panel:text-3xl",
      headingClass,
    )}
  >
    {text}
  </h2>
);

export const BackLinkBar = ({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: Action;
}): Markup => (
  <Button
    variant="link"
    label={label}
    icon={<Icon name="arrowLeft" size={18} />}
    onClick={onClick}
    class="w-fit"
  />
);

export const SessionErrorBanner = ({
  error,
  refetching,
  send,
}: {
  readonly error: SessionError | null;
  readonly refetching: boolean;
  readonly send: (message: ImportMessage) => Action;
}): Markup | null => {
  if (error === null) return null;
  return (
    <Banner
      tone="error"
      text={error.message}
      action={
        error.shouldReload && error.reloadLabel !== null ? (
          <Button
            small
            label={error.reloadLabel}
            busy={refetching}
            disabled={refetching}
            onClick={send(ImportMessage.RefetchSession())}
          />
        ) : undefined
      }
    />
  );
};

const decodeDocumentId = Schema.decodeUnknownOption(DocumentId);
const decodeContactId = Schema.decodeUnknownOption(ContactId);
const decodeExpenseId = Schema.decodeUnknownOption(ExpenseId);

const recordTargetHref = (
  ws: NonNullable<PageContext["workspace"]>["slug"] | undefined,
  target: ImportRecordLinkTarget | null,
): string | null => {
  if (ws === undefined || target === null) return null;
  switch (target.kind) {
    case "document":
      return Option.match(decodeDocumentId(target.id), {
        onNone: () => null,
        onSome: (id) => href({ _tag: "Document", ws, id, tab: "preview" }),
      });
    case "document_payments":
      return Option.match(decodeDocumentId(target.id), {
        onNone: () => null,
        onSome: (id) => href({ _tag: "Document", ws, id, tab: "payments" }),
      });
    case "contact":
      return Option.match(decodeContactId(target.id), {
        onNone: () => null,
        onSome: (id) => href({ _tag: "Contact", ws, id, mode: "view" }),
      });
    case "expense":
      return Option.match(decodeExpenseId(target.id), {
        onNone: () => null,
        onSome: (id) => href({ _tag: "Expense", ws, id, mode: "view" }),
      });
  }
};

export const ExternalRecordLink = ({
  label,
  targetHref,
}: {
  readonly label: string;
  readonly targetHref: string | null;
}): Markup | null => {
  if (targetHref === null) return null;
  return (
    <a
      href={targetHref}
      {...{ target: "_blank", rel: "noopener noreferrer" }}
      class="inline-flex min-h-10 w-fit items-center gap-1 text-sm font-semibold text-on-surface underline underline-offset-3 hover:text-primary"
    >
      <span>{label}</span>
      <Icon name="externalLink" size={14} />
    </a>
  );
};

/** Renders a subtitle string with any matching document number wrapped in `<code>`. */
export const MonospaceSubtitle = ({
  text,
  number,
  class: textClass,
}: {
  readonly text: string;
  readonly number: string | null;
  readonly class?: string | undefined;
}): Markup => {
  if (number === null || number === "" || !Str.includes(number)(text)) {
    return <p class={cn("break-words text-sm text-on-surface-variant", textClass)}>{text}</p>;
  }
  const parts = Str.split(text, number);
  return (
    <p class={cn("break-words text-sm text-on-surface-variant", textClass)}>
      {parts[0]}
      <code class={cn(ui.mono, "font-medium text-on-surface")}>{number}</code>
      {Arr.join(Arr.drop(parts, 1), number)}
    </p>
  );
};

const ImportDetailsDisclosure = ({
  details,
  open,
  copyFeedback,
  send,
  borderTop = true,
}: {
  readonly details: ImportSessionDetailsView;
  readonly open: boolean;
  readonly copyFeedback: SessionWizard["copyFeedback"];
  readonly send: (message: ImportMessage) => Action;
  readonly borderTop?: boolean | undefined;
}): Markup => (
  <div class={cn(borderTop && "border-t border-outline-variant pt-3")}>
    <Button
      variant="link"
      label={details.toggleLabel}
      ariaExpanded={open}
      ariaControls="kb-import-session-details"
      onClick={send(ImportMessage.ToggleDetails())}
      trailingIcon={
        <span
          aria-hidden="true"
          class={cn(
            "inline-flex transition-transform duration-[var(--kb-motion-duration-micro)] motion-reduce:transition-none",
            open && "rotate-180",
          )}
        >
          <Icon name="chevron" size={15} />
        </span>
      }
      class="w-fit"
    />
    {open && (
      <div
        id="kb-import-session-details"
        class="mt-3 grid gap-4 rounded-panel border border-outline-variant bg-surface-container-low p-4"
      >
        {details.files.length > 0 && (
          <ul class="grid divide-y divide-outline-variant">
            {Arr.map(details.files, (file) => (
              <li key={file.id} class="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0">
                <span class="mt-0.5 text-on-surface-variant">
                  <Icon name="documents" size={18} />
                </span>
                <div class="min-w-0 flex-1">
                  <p class="break-all text-sm font-semibold text-on-surface">{file.name}</p>
                  <p class={cn("text-xs", file.isError ? "text-error" : "text-on-surface-variant")}>
                    {file.statusText}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div
          class={cn(
            "grid gap-1.5",
            details.files.length > 0 && "border-t border-outline-variant pt-3",
          )}
        >
          <p class="text-xs font-semibold text-on-surface">{details.referenceLabel}</p>
          <div class="flex flex-wrap items-center gap-2">
            <code class={cn(ui.mono, "break-all text-on-surface")}>{details.reference}</code>
            <Button
              small
              label={copyFeedback === "copied" ? details.copiedLabel : details.copyLabel}
              onClick={send(ImportMessage.CopyReference({ reference: details.reference }))}
            />
          </div>
          <p class="text-xs text-on-surface-variant">{details.referenceNote}</p>
        </div>
        {details.canAbandon && details.abandonLabel !== null && (
          <div class="border-t border-outline-variant pt-3">
            <Button
              small
              label={details.abandonLabel}
              variant="danger"
              onClick={send(ImportMessage.OpenAbandon())}
            />
          </div>
        )}
      </div>
    )}
  </div>
);

// --- Top-level Session dispatcher ---------------------------------------------------------------

export const viewSessionTopLevel = ({
  state,
  ctx,
  send,
  stepper,
}: {
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
  readonly stepper: Markup;
}): Markup => {
  if (state.session === null) {
    return viewSessionMissing({ state, locale: ctx.locale, send });
  }
  if (state.confirmingAbandon) {
    return viewAbandon({
      view: presentAbandonConfirmation({ session: state.session, locale: ctx.locale }),
      state,
      send,
    });
  }
  const singlePayment =
    state.session.state === "review" ? viewSinglePaymentFocus({ state, ctx, send }) : null;
  if (singlePayment !== null) return singlePayment;
  const screen = presentImportSessionScreen({
    session: state.session,
    locale: ctx.locale,
    online: state.online,
    resumedItem: state.resumedItem,
  });
  switch (screen._tag) {
    case "Overview":
      return (
        <div class="grid gap-4">
          {stepper}
          {viewOverview({ view: screen.view, state, send })}
        </div>
      );
    case "Progress":
      return viewProgress({ view: screen.view, state, ctx, send });
    case "Summary":
      return viewSummary({ view: screen.view, state, ctx, send });
    case "Closed":
      return viewClosed({ view: screen.view, state, send });
  }
};

const viewSessionMissing = ({
  state,
  locale,
  send,
}: {
  readonly state: SessionWizard;
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const catalog = importSessionCopy(locale);
  if (state.loadError !== null) {
    return (
      <div class="grid gap-3">
        <BackLinkBar label={catalog.header} onClick={send(ImportMessage.BackToImports())} />
        <Card padding="responsive" class="max-w-2xl gap-4">
          <ScreenHeading text={catalog.header} screenKey={`session:${state.sessionId}:error`} />
          <Banner
            tone="error"
            text={state.loadError.message}
            action={
              state.loadError.retryable ? (
                <Button
                  small
                  label={catalog.errors.reloadImport}
                  onClick={send(ImportMessage.RefetchSession())}
                />
              ) : undefined
            }
          />
          <div>
            <Button label={catalog.backToImports} onClick={send(ImportMessage.BackToImports())} />
          </div>
        </Card>
      </div>
    );
  }
  return (
    <div class="grid gap-3" aria-busy="true">
      <BackLinkBar label={catalog.header} onClick={send(ImportMessage.BackToImports())} />
      <Card padding="responsive" class="gap-4">
        <Skeleton width="45%" height="1.75rem" />
        <Skeleton width="70%" height="1rem" />
        <Skeleton width="100%" height="4.5rem" radius="panel" />
      </Card>
    </div>
  );
};

// --- Screen 01: Issue list & overview -----------------------------------------------------------

const viewOverview = ({
  view,
  state,
  send,
}: {
  readonly view: ImportSessionOverviewView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => (
  <Card padding="responsive" class="gap-0">
    <div class="flex flex-col-reverse gap-1 @panel:flex-row @panel:items-baseline @panel:justify-between">
      <ScreenHeading text={view.heading} screenKey={`session:${view.id}:overview`} />
      <p class="text-sm text-on-surface-variant">{view.metaLine}</p>
    </div>
    <p class="mt-2 mb-5 text-sm text-on-surface-variant">{view.summaryLine}</p>
    {state.actionError !== null && (
      <div class="mb-4">
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
      </div>
    )}
    <ul class="grid divide-y divide-outline-variant border-t border-outline-variant">
      {Arr.map(view.issues, (issue) => (
        <li
          key={issue.id}
          class="flex flex-col gap-3 py-4 @panel:flex-row @panel:items-center @panel:justify-between @panel:gap-5"
        >
          <div class="min-w-0 flex-1 grid gap-1">
            <h3 class="text-base font-semibold text-on-surface">{issue.title}</h3>
            <MonospaceSubtitle text={issue.subtitle} number={issue.number} />
            {issue.detail !== null && <p class="text-xs text-on-surface-variant">{issue.detail}</p>}
          </div>
          <Button
            class="w-full shrink-0 @panel:w-auto"
            variant={issue.actionEmphasis}
            label={issue.actionLabel}
            onClick={send(ImportMessage.OpenIssue({ issueId: issue.id }))}
          />
        </li>
      ))}
    </ul>
    {view.expiryLine !== null && (
      <p class="border-t border-outline-variant pt-4 text-sm text-on-surface-variant">
        {view.expiryLine}
      </p>
    )}
    <div class="mt-4">
      <ImportDetailsDisclosure
        details={view.details}
        open={state.detailsOpen}
        copyFeedback={state.copyFeedback}
        send={send}
        borderTop={false}
      />
    </div>
  </Card>
);

// --- Screen 07-match: Single ambiguous payment focus --------------------------------------------

const viewSinglePaymentFocus = ({
  state,
  ctx,
  send,
}: {
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup | null => {
  const session = state.session;
  if (session === null || session.open.length !== 1) return null;
  const first = session.open[0];
  if (first === undefined || first._tag !== "AmbiguousPayment") return null;
  const overview = presentImportSessionScreen({ session, locale: ctx.locale });
  if (overview._tag !== "Overview") return null;
  const payment = presentAmbiguousPayment({
    issue: first,
    provider: session.provider,
    locale: ctx.locale,
    selectedChoice: null,
  });
  const focus = payment.focusSummary;
  return (
    <div class="grid gap-3">
      <BackLinkBar label={overview.view.header} onClick={send(ImportMessage.BackToImports())} />
      <Card padding="responsive" class="gap-4">
        <div>
          <ScreenHeading text={focus.heading} screenKey={`session:${session.id}:focus`} />
          <p class="mt-1 text-sm text-on-surface-variant">{overview.view.summaryLine}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
          <div class="grid content-start">
            <div class="grid gap-1 border-t border-outline-variant py-4">
              <h3 class="text-base font-semibold text-on-surface">{focus.itemHeading}</h3>
              <MonospaceSubtitle text={focus.itemSubtitle} number={first.document.number} />
            </div>
            {focus.matchHeading !== null && focus.matchBody !== null && (
              <div class="grid gap-1 border-t border-outline-variant py-4">
                <h3 class="text-base font-semibold text-on-surface">{focus.matchHeading}</h3>
                <p class="text-sm text-on-surface-variant">{focus.matchBody}</p>
              </div>
            )}
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <h3 class="text-base font-semibold text-on-surface">{focus.promptHeading}</h3>
            <p class="text-sm text-on-surface-variant">{focus.promptBody}</p>
            <Button
              class="w-full"
              variant="primary"
              label={focus.compareLabel}
              onClick={send(ImportMessage.OpenIssue({ issueId: payment.issueId }))}
            />
            <Button
              class="w-full"
              variant="ghost"
              label={focus.laterLabel}
              onClick={send(ImportMessage.BackToImports())}
            />
            <ImportDetailsDisclosure
              details={overview.view.details}
              open={state.detailsOpen}
              copyFeedback={state.copyFeedback}
              send={send}
            />
          </aside>
        </div>
      </Card>
    </div>
  );
};

// --- Screens 07, 07-check, 07c & running/paused/abandoning progress -----------------------------

const ProgressSpinner = (): Markup => (
  <span
    aria-hidden="true"
    class="inline-block size-5 shrink-0 rounded-full border-2 border-outline-variant border-t-primary border-r-primary motion-safe:animate-spin"
  />
);

const viewProgress = ({
  view,
  state,
  ctx,
  send,
}: {
  readonly view: ImportSessionProgressView;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const ws = ctx.workspace?.slug;
  const progressCard = view.progressCard;
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.header} onClick={send(ImportMessage.BackToImports())} />
      <Card padding="responsive" class="gap-4">
        <div role="status" aria-live="polite" aria-atomic="true" class="grid gap-1.5">
          <div class="flex items-center gap-3">
            {view.showSpinner && <ProgressSpinner />}
            <ScreenHeading text={view.heading} screenKey={`session:${view.id}:${view.state}`} />
          </div>
          <p class="text-sm text-on-surface-variant">{view.summary}</p>
        </div>
        <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
          <div class="grid content-start">
            {progressCard !== null && (
              <div class="grid gap-2.5 border-t border-outline-variant py-4">
                <h3 class="text-base font-semibold text-on-surface">{progressCard.heading}</h3>
                <progress
                  use={(builder) =>
                    builder
                      .class(
                        "h-1.5 w-full appearance-none overflow-hidden rounded-full bg-surface-container-high [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-container-high [&::-webkit-progress-value]:bg-primary",
                      )
                      .attr("aria-label", progressCard.heading)
                      .attr("value", String(progressCard.percent))
                      .attr("max", "100")
                  }
                />
                <p class="text-sm text-on-surface-variant tabular-nums">{progressCard.caption}</p>
              </div>
            )}
            {view.itemCard !== null && (
              <div class="grid gap-1 border-t border-outline-variant py-4">
                <h3 class="text-base font-semibold text-on-surface">{view.itemCard.heading}</h3>
                <MonospaceSubtitle text={view.itemCard.primaryLine} number={view.itemCard.number} />
                {view.itemCard.secondaryLine !== null && (
                  <p class="text-sm text-on-surface-variant">{view.itemCard.secondaryLine}</p>
                )}
                {view.itemCard.link !== null && (
                  <div class="mt-1">
                    <ExternalRecordLink
                      label={view.itemCard.link.label}
                      targetHref={recordTargetHref(ws, view.itemCard.link.target)}
                    />
                  </div>
                )}
              </div>
            )}
            {view.checkStatusCard !== null && (
              <div class="grid gap-1 border-t border-outline-variant py-4">
                <h3 class="text-base font-semibold text-on-surface">
                  {view.checkStatusCard.heading}
                </h3>
                <p class="text-sm text-on-surface-variant">{view.checkStatusCard.body}</p>
              </div>
            )}
          </div>
          <aside class="flex flex-col gap-3 border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
            <h3 class="text-base font-semibold text-on-surface">{view.asideHeading}</h3>
            <p class="text-sm text-on-surface-variant">{view.asideBody}</p>
            {view.asideNote !== null && (
              <p class="text-xs text-on-surface-variant">{view.asideNote}</p>
            )}
            <Button
              class="w-full"
              variant={view.backEmphasis}
              label={view.backLabel}
              onClick={send(ImportMessage.BackToImports())}
            />
            <ImportDetailsDisclosure
              details={view.details}
              open={state.detailsOpen}
              copyFeedback={state.copyFeedback}
              send={send}
            />
          </aside>
        </div>
      </Card>
    </div>
  );
};

// --- Screen 08b: Abandon confirmation -----------------------------------------------------------

const viewAbandon = ({
  view,
  state,
  send,
}: {
  readonly view: ImportAbandonConfirmView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => (
  <div class="grid gap-3">
    <BackLinkBar label={view.backLabel} onClick={send(ImportMessage.CancelAbandon())} />
    <Card padding="responsive" class="max-w-2xl gap-0">
      <ScreenHeading text={view.heading} screenKey={`session:${view.id}:abandon`} />
      <p class="mt-1 mb-5 text-sm text-on-surface-variant">{view.subtitle}</p>
      {state.actionError !== null && (
        <div class="mb-4">
          <SessionErrorBanner error={state.actionError} refetching={state.refetching} send={send} />
        </div>
      )}
      <div class="grid gap-1 border-t border-outline-variant py-4">
        <h3 class="text-base font-semibold text-on-surface">{view.staysHeading}</h3>
        <p class="text-sm text-on-surface-variant">{view.staysBody}</p>
      </div>
      {view.droppedHeading !== null && (
        <div class="grid gap-1 border-t border-outline-variant py-4">
          <h3 class="text-base font-semibold text-on-surface">{view.droppedHeading}</h3>
          {view.droppedBody !== null && (
            <p class="text-sm text-on-surface-variant">{view.droppedBody}</p>
          )}
        </div>
      )}
      <div class="border-t border-outline-variant py-4">
        <h3 class="text-base font-semibold text-on-surface">{view.cannotResumeHeading}</h3>
      </div>
      <div class="grid grid-cols-1 gap-2.5 border-t border-outline-variant pt-4 @panel:grid-cols-2">
        <Button
          class="w-full"
          label={view.keepOpenLabel}
          disabled={state.mutating}
          onClick={send(ImportMessage.CancelAbandon())}
        />
        <Button
          class="w-full"
          variant="danger"
          label={view.confirmLabel}
          busy={state.mutating}
          disabled={state.mutating || state.needsRefetch}
          onClick={send(ImportMessage.ConfirmAbandon())}
        />
      </div>
    </Card>
  </div>
);

// --- Screen 08c: Closed (expired or abandoned) --------------------------------------------------

const viewClosed = ({
  view,
  state,
  send,
}: {
  readonly view: ImportClosedSessionView;
  readonly state: SessionWizard;
  readonly send: (message: ImportMessage) => Action;
}): Markup => (
  <div class="grid gap-3">
    <BackLinkBar label={view.header} onClick={send(ImportMessage.BackToImports())} />
    <Card padding="responsive" class="max-w-2xl gap-0">
      <ScreenHeading text={view.heading} screenKey={`session:${view.id}:closed`} />
      <p class="mt-1 mb-5 text-sm text-on-surface-variant">{view.subtitle}</p>
      <div class="grid gap-1 border-t border-outline-variant py-4">
        <h3 class="text-base font-semibold text-on-surface">{view.importedHeading}</h3>
        {view.importedBody !== null && (
          <p class="text-sm text-on-surface-variant">{view.importedBody}</p>
        )}
      </div>
      {view.notImportedHeading !== null && (
        <div class="grid gap-1.5 border-t border-outline-variant py-4">
          <h3 class="text-base font-semibold text-on-surface">{view.notImportedHeading}</h3>
          {view.notImportedBody !== null && (
            <p class="text-sm text-on-surface-variant">{view.notImportedBody}</p>
          )}
          {view.viewNotImportedLabel !== null && view.notImportedItems.length > 0 && (
            <div class="mt-1">
              <Button
                variant="link"
                small
                label={view.viewNotImportedLabel}
                ariaExpanded={state.notImportedExpanded}
                ariaControls="kb-import-not-imported-list"
                onClick={send(ImportMessage.ToggleNotImported())}
                trailingIcon={
                  <span
                    aria-hidden="true"
                    class={cn("inline-flex", state.notImportedExpanded && "rotate-180")}
                  >
                    <Icon name="chevron" size={14} />
                  </span>
                }
                class="w-fit"
              />
              {state.notImportedExpanded && (
                <ul
                  id="kb-import-not-imported-list"
                  class="mt-2 grid gap-1.5 rounded-panel border border-outline-variant bg-surface-container-low p-3 text-sm"
                >
                  {Arr.map(view.notImportedItems, (item) => (
                    <li key={item.key}>
                      <MonospaceSubtitle text={item.line} number={item.number} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      <div class="grid grid-cols-1 gap-2.5 border-t border-outline-variant pt-4 @panel:grid-cols-2">
        <Button
          class="w-full"
          label={view.backLabel}
          onClick={send(ImportMessage.BackToImports())}
        />
        <Button
          class="w-full"
          variant="primary"
          label={view.startAnotherLabel}
          onClick={send(ImportMessage.BackToImports())}
        />
      </div>
      <div class="mt-4">
        <ImportDetailsDisclosure
          details={view.details}
          open={state.detailsOpen}
          copyFeedback={state.copyFeedback}
          send={send}
        />
      </div>
    </Card>
  </div>
);

// --- Screens 09 & 09b: Import summary -----------------------------------------------------------

const summaryCountsList = (counts: ImportSummaryView["counts"]): Markup => (
  <dl class="grid divide-y divide-outline-variant border-y border-outline-variant">
    {Arr.map(counts, (row) => (
      <div key={row.kind} class="flex items-center justify-between gap-4 py-3">
        <dt class="text-sm text-on-surface">{row.label}</dt>
        <dd class={cn(ui.num, "text-base font-semibold text-on-surface")}>{row.added}</dd>
      </div>
    ))}
  </dl>
);

const viewSummary = ({
  view,
  state,
  ctx,
  send,
}: {
  readonly view: ImportSummaryView;
  readonly state: SessionWizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const ws = ctx.workspace?.slug;
  const hasNotAdded = view.notAdded.length > 0;
  return (
    <div class="grid gap-3">
      <BackLinkBar label={view.header} onClick={send(ImportMessage.BackToImports())} />
      <Card padding="responsive" class={cn("gap-4", !hasNotAdded && "max-w-2xl")}>
        <div>
          <ScreenHeading text={view.heading} screenKey={`session:${view.id}:summary`} />
          <p class="mt-1 text-sm text-on-surface-variant">{view.summaryLine}</p>
        </div>
        {hasNotAdded ? (
          <div class="grid grid-cols-1 gap-6 @split:grid-cols-[1.15fr_1fr] @split:gap-8">
            <div class="grid content-start gap-3">
              {view.addedHeading !== null && (
                <h3 class="text-base font-semibold text-on-surface">{view.addedHeading}</h3>
              )}
              {summaryCountsList(view.counts)}
            </div>
            <aside class="flex flex-col border-t border-outline-variant pt-4 @split:border-t-0 @split:border-l @split:pt-0 @split:pl-6">
              {view.notAddedHeading !== null && (
                <h3 class="pb-3 text-base font-semibold text-on-surface">{view.notAddedHeading}</h3>
              )}
              <ul class="grid divide-y divide-outline-variant border-t border-outline-variant">
                {Arr.map(view.notAdded, (item) => (
                  <li key={item.key} class="grid gap-1 py-3">
                    <p class="text-sm font-semibold text-on-surface">{item.title}</p>
                    <MonospaceSubtitle text={item.subtitle} number={item.number} />
                    {item.linkLabel !== null && (
                      <ExternalRecordLink
                        label={item.linkLabel}
                        targetHref={recordTargetHref(ws, item.linkTarget)}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        ) : (
          summaryCountsList(view.counts)
        )}
        <div class="flex flex-col-reverse gap-2.5 pt-2 @panel:flex-row @panel:items-center">
          <div class="@panel:mr-auto">
            <ImportDetailsDisclosure
              details={view.details}
              open={state.detailsOpen}
              copyFeedback={state.copyFeedback}
              send={send}
              borderTop={false}
            />
          </div>
          <Button
            class="w-full @panel:w-auto"
            label={view.importMoreLabel}
            onClick={send(ImportMessage.BackToImports())}
          />
          {ws !== undefined && (
            <LinkButton
              class="w-full @panel:w-auto"
              variant="primary"
              label={view.goToInvoicesLabel}
              href={href({ _tag: "Documents", ws, query: {} })}
            />
          )}
        </div>
      </Card>
    </div>
  );
};
