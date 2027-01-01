/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  findImportIssue,
  hasSelectedImportItems,
  importCopy,
  importGuide,
  importProviders,
  importSessionCopy,
  presentImportSessionListRow,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { copy as copyTable } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Banner, Button, Card, CardActions, CardTitle, Dialog } from "../../ui/kit";
import { buttonVariants, cn } from "../../ui/styles";
import { canOpenImport } from "./access";
import { viewActiveIssue } from "./issue-views";
import { viewPreview } from "./preview";
import { ScreenHeading, viewSessionTopLevel } from "./session-views";
import {
  type ChooseWizard,
  ImportMessage,
  type LossyWizard,
  type SessionWizard,
  type UploadWizard,
  type Wizard,
} from "./state";

type Copy = ReturnType<typeof importCopy>;
type UploadOrLossy = UploadWizard | LossyWizard;
type Provider = (typeof importProviders)[number];

const providerName = (provider: Provider, copy: Copy) =>
  provider.id === "other" ? copy.other : provider.name;

const providerIcon = (monogram: string | null): Markup =>
  monogram === null ? (
    <span class="grid size-9 shrink-0 place-items-center rounded-control bg-surface-container-high text-on-surface-variant">
      <Icon name="documents" />
    </span>
  ) : (
    <span
      aria-hidden="true"
      class="grid size-9 shrink-0 place-items-center rounded-control bg-surface-container-high font-semibold text-on-surface text-xs"
    >
      {monogram}
    </span>
  );

const providerPickerGrid = (copy: Copy, send: (message: ImportMessage) => Action): Markup => (
  <div class="grid grid-cols-1 gap-2 @form:grid-cols-2 @split:grid-cols-3">
    {Arr.map(importProviders, (provider) => (
      <div key={provider.id} class={provider.id === "other" ? "col-span-full" : ""}>
        <Button
          small
          class={cn(
            "min-h-14 w-full justify-start gap-2.5",
            provider.id !== "other" && "max-sm:min-h-12",
          )}
          icon={providerIcon(provider.monogram)}
          label={providerName(provider, copy)}
          onClick={send(ImportMessage.Choose({ provider: provider.id }))}
        />
      </div>
    ))}
  </div>
);

const chooseProvider = (
  state: ChooseWizard,
  ctx: PageContext,
  copy: Copy,
  send: (message: ImportMessage) => Action,
): Markup => {
  const catalog = importSessionCopy(ctx.locale);
  const hasOpen = state.sessions.length > 0;
  return (
    <div class="grid gap-4">
      {state.sessionsError !== null && (
        <Banner
          tone="error"
          text={state.sessionsError.message}
          action={
            state.sessionsError.retryable ? (
              <Button
                small
                label={catalog.errors.reloadImport}
                onClick={send(ImportMessage.ReloadSessions())}
              />
            ) : undefined
          }
        />
      )}
      {hasOpen && (
        <Card padding="responsive" class="gap-0">
          <h2 class="mb-3.5 text-base font-semibold text-on-surface">
            {catalog.openImportsHeading}
          </h2>
          <ul class="grid divide-y divide-outline-variant border-t border-outline-variant">
            {Arr.map(state.sessions, (summary) => {
              const row = presentImportSessionListRow({
                summary,
                locale: ctx.locale,
                now: `${ctx.today}T12:00:00Z`,
              });
              return (
                <li
                  key={row.id}
                  class="flex flex-col gap-3 py-4 last:pb-0 @panel:flex-row @panel:items-center @panel:gap-5"
                >
                  <div class="flex min-w-0 flex-1 items-center gap-3">
                    {providerIcon(row.providerMonogram)}
                    <div class="min-w-0 flex-1">
                      <h3 class="text-base font-semibold text-on-surface">{row.title}</h3>
                      <p class="mt-0.5 text-sm text-on-surface-variant">{row.progressText}</p>
                      <p class="mt-0.5 text-xs text-on-surface-variant">{row.metaLine}</p>
                    </div>
                  </div>
                  <Button
                    class="w-full shrink-0 @panel:w-auto @panel:min-w-38"
                    variant={row.actionEmphasis}
                    label={row.actionLabel}
                    onClick={send(ImportMessage.OpenSession({ sessionId: row.id }))}
                  />
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Card padding="responsive">
        <CardTitle title={hasOpen ? catalog.startAnotherHeading : copy.choose} />
        {providerPickerGrid(copy, send)}
      </Card>
    </div>
  );
};

const lossyDialog = (state: LossyWizard, copy: Copy, send: (message: ImportMessage) => Action) => (
  <Dialog
    id="kb-import-lossy"
    title={copy.incomplete}
    body={[
      <p>{copy.incompleteDetails}</p>,
      <ul class="list-disc break-all pl-5">
        {Arr.map(state.inspection.lossyWarnings, (warning) => (
          <li>{warning.fileName}</li>
        ))}
      </ul>,
    ]}
    actions={[
      ...(hasSelectedImportItems({ preview: state.inspection.preview, include: state.include })
        ? [<Button label={copy.continueLossy} onClick={send(ImportMessage.AcceptLossy())} />]
        : []),
      <Button label={copy.useXml} onClick={send(ImportMessage.ReplaceLossy())} variant="primary" />,
    ]}
    onClose={send(ImportMessage.Back())}
  />
);

const uploadFiles = (
  state: UploadOrLossy,
  locale: PageContext["locale"],
  send: (message: ImportMessage) => Action,
): Markup => {
  const copy = importCopy(locale);
  const provider = Option.getOrUndefined(
    Arr.findFirst(importProviders, ({ id }) => id === state.provider),
  );
  const title =
    provider === undefined || provider.id === "other"
      ? copy.export
      : copy.exportFrom(provider.name);
  const inspecting = state._tag === "Upload" && state.phase === "inspecting";
  const busy = state._tag === "Lossy" || inspecting;

  return (
    <div class="grid gap-4">
      <Card padding="responsive">
        <ScreenHeading
          text={title}
          screenKey={`upload:${state.provider}`}
          class="text-base @panel:text-lg"
        />
        <ol class="grid list-decimal gap-2 pl-5">
          {Arr.map(importGuide(locale, state.provider), (text) => (
            <li>{text}</li>
          ))}
        </ol>
      </Card>
      <Card padding="responsive">
        <CardTitle title={copy.upload} />
        {state.files.length > 0 && (
          <ul class="grid gap-2">
            {Arr.map(state.files, (file, index) => (
              <li
                key={`${file.name}-${index}`}
                class="flex items-center justify-between gap-2 rounded-panel border border-outline-variant px-3 py-1.5"
              >
                <span class="min-w-0 break-all">{file.name}</span>
                <Button
                  small
                  label={copy.remove}
                  ariaLabel={`${copy.remove} ${file.name}`}
                  disabled={busy}
                  onClick={send(ImportMessage.RemoveFile({ index }))}
                />
              </li>
            ))}
          </ul>
        )}
        <label class="relative grid min-h-24 place-items-center rounded-panel border border-dashed border-outline-variant bg-surface-container-low p-3 focus-within:outline-2 focus-within:outline-primary">
          <span class={buttonVariants()}>
            <Icon name="upload" />
            {copy.chooseFiles}
          </span>
          <input
            class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
            aria-label={copy.chooseFiles}
            type="file"
            disabled={busy}
            use={(builder) =>
              builder
                .key(String(state.picker))
                .attr("multiple", "")
                .attr("accept", ".xml,.isdoc,.csv,.vcf,.vcard")
            }
            onChange={({ files }) =>
              send(ImportMessage.AddFiles({ files: Arr.fromIterable(files) }))
            }
          />
        </label>
        {state._tag === "Upload" && state.failure !== null && (
          <Banner text={copy.inspectError} tone="error" />
        )}
      </Card>
      <CardActions>
        <Button label={copy.back} disabled={busy} onClick={send(ImportMessage.Back())} />
        <Button
          label={inspecting ? copy.inspecting : copy.continue}
          busy={inspecting}
          disabled={state.files.length === 0 || busy}
          variant="primary"
          onClick={send(ImportMessage.Inspect())}
        />
      </CardActions>
      {state._tag === "Lossy" && lossyDialog(state, copy, send)}
    </div>
  );
};

const tSteps = copyTable({
  cs: {
    stepCurrentApp: "Původní aplikace",
    stepExport: "Export a nahrání",
    stepPreview: "Náhled",
    stepImport: "Import",
  },
  en: {
    stepCurrentApp: "Current app",
    stepExport: "Export and upload",
    stepPreview: "Preview",
    stepImport: "Import",
  },
  pl: {
    stepCurrentApp: "Obecna aplikacja",
    stepExport: "Eksport i przesłanie",
    stepPreview: "Podgląd",
    stepImport: "Import",
  },
  sk: {
    stepCurrentApp: "Pôvodná aplikácia",
    stepExport: "Export a nahratie",
    stepPreview: "Náhľad",
    stepImport: "Import",
  },
  uk: {
    stepCurrentApp: "Поточний застосунок",
    stepExport: "Експорт і вивантаження",
    stepPreview: "Попередній перегляд",
    stepImport: "Імпорт",
  },
  vi: {
    stepCurrentApp: "Ứng dụng hiện tại",
    stepExport: "Xuất và tải lên",
    stepPreview: "Xem trước",
    stepImport: "Nhập",
  },
});

const STEP_KEYS = ["stepCurrentApp", "stepExport", "stepPreview", "stepImport"] as const;

const stepOf = {
  Choose: 0,
  Upload: 1,
  Lossy: 1,
  Preview: 2,
  Session: 3,
} as const;

const stepper = (active: number, copy: Copy, locale: PageContext["locale"]): Markup => {
  const steps = Arr.map(STEP_KEYS, (key) => tSteps(locale, key));
  return (
    <ol
      aria-label={copy.title}
      class="hidden @panel:grid grid-cols-4 gap-3 text-sm text-on-surface-variant"
    >
      {Arr.map(steps, (label, index) => (
        <li
          key={label}
          aria-current={index === active ? "step" : undefined}
          class={cn(
            "border-t-2 border-outline-variant pt-2",
            index <= active && "border-primary",
            index === active && "font-semibold text-on-surface",
          )}
        >
          {label}
        </li>
      ))}
    </ol>
  );
};

const renderSession = (
  state: SessionWizard,
  ctx: PageContext,
  copy: Copy,
  send: (message: ImportMessage) => Action,
): Markup => {
  if (state.session !== null && state.activeIssueId !== null && !state.confirmingAbandon) {
    const issue = findImportIssue({ session: state.session, issueId: state.activeIssueId });
    if (issue !== null) {
      return viewActiveIssue({ issue, state, ctx, send });
    }
  }
  return viewSessionTopLevel({
    state,
    ctx,
    send,
    stepper: stepper(stepOf.Session, copy, ctx.locale),
  });
};

export const viewImport = ({
  state,
  ctx,
  send,
}: {
  readonly state: Wizard;
  readonly ctx: PageContext;
  readonly send: (message: ImportMessage) => Action;
}): Markup | null => {
  if (!canOpenImport(ctx)) return null;
  const copy = importCopy(ctx.locale);
  if (state._tag === "Session") {
    return (
      <section aria-label={copy.title} class="@container grid gap-4">
        {renderSession(state, ctx, copy, send)}
      </section>
    );
  }
  const showStepper = state._tag !== "Choose" || state.sessions.length === 0;
  return (
    <section aria-label={copy.title} class="@container grid gap-4">
      {showStepper && stepper(stepOf[state._tag], copy, ctx.locale)}
      {state._tag === "Choose" && chooseProvider(state, ctx, copy, send)}
      {(state._tag === "Upload" || state._tag === "Lossy") && uploadFiles(state, ctx.locale, send)}
      {state._tag === "Preview" &&
        viewPreview({
          state,
          locale: ctx.locale,
          send,
          focusHeading: (
            <ScreenHeading
              text={copy.preview}
              screenKey="preview"
              class="text-base @panel:text-lg"
            />
          ),
        })}
    </section>
  );
};
