/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  correctionPredecessorOf,
  describeImportOutcome,
  importCopy,
  importGuide,
  importOutcomeCopy,
  importProviders,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { copy as copyTable } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Dialog,
  LinkButton,
} from "../../ui/kit";
import { buttonVariants, cn } from "../../ui/styles";
import { canOpenImport } from "./access";
import {
  CopyableReference,
  diagnosticDetails,
  OutcomeGuidance,
  outcomeCountsList,
  viewOutcome,
  warningsDownload,
  webBadgeTone,
} from "./outcome";
import { viewPreview } from "./preview";
import { ImportMessage, type Wizard } from "./state";
import { hasImportSelection } from "./update";

type Copy = ReturnType<typeof importCopy>;
type Upload = Extract<Wizard, { _tag: "Upload" | "Lossy" }>;
type Provider = (typeof importProviders)[number];

const providerName = (provider: Provider, copy: Copy) =>
  provider.id === "other" ? copy.other : provider.name;

const providerIcon = (provider: Provider): Markup =>
  provider.monogram === null ? (
    <span class="grid size-9 shrink-0 place-items-center rounded-control bg-surface-container-high text-on-surface-variant">
      <Icon name="documents" />
    </span>
  ) : (
    <span
      aria-hidden="true"
      class="grid size-9 shrink-0 place-items-center rounded-control bg-surface-container-high font-semibold text-on-surface text-xs"
    >
      {provider.monogram}
    </span>
  );

const chooseProvider = (copy: Copy, send: (message: ImportMessage) => Action): Markup => (
  <Card>
    <CardTitle title={copy.choose} />
    <div class="grid grid-cols-2 gap-2 lg:grid-cols-3">
      {Arr.map(importProviders, (provider) => (
        <div class={provider.id === "other" ? "col-span-full" : ""}>
          <Button
            small
            class={cn(
              "min-h-17 w-full justify-start gap-2.5",
              provider.id !== "other" && "max-sm:flex-col max-sm:items-start",
            )}
            icon={providerIcon(provider)}
            label={providerName(provider, copy)}
            onClick={send(ImportMessage.Choose({ provider: provider.id }))}
          />
        </div>
      ))}
    </div>
  </Card>
);

const lossyDialog = (
  state: Extract<Upload, { _tag: "Lossy" }>,
  copy: Copy,
  send: (message: ImportMessage) => Action,
) => (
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
      ...(hasImportSelection(state.include)
        ? [<Button label={copy.continueLossy} onClick={send(ImportMessage.AcceptLossy())} />]
        : []),
      <Button label={copy.useXml} onClick={send(ImportMessage.ReplaceLossy())} variant="primary" />,
    ]}
    onClose={send(ImportMessage.Back())}
  />
);

const uploadFiles = (
  state: Upload,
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
      <Card>
        <CardTitle title={title} />
        <ol class="grid list-decimal gap-2 pl-5">
          {Arr.map(importGuide(locale, state.provider), (text) => (
            <li>{text}</li>
          ))}
        </ol>
      </Card>
      <Card>
        <CardTitle title={copy.upload} />
        <ul class="grid gap-2">
          {Arr.map(state.files, (file, index) => (
            <li class="flex items-center justify-between gap-2 rounded-panel border border-outline-variant px-3 py-1.5">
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
          disabled={state.files.length === 0}
          variant="primary"
          onClick={send(ImportMessage.Inspect())}
        />
      </CardActions>
      {state._tag === "Lossy" && lossyDialog(state, copy, send)}
    </div>
  );
};

type DoneState = Extract<Wizard, { _tag: "Done" }>;

const canonicalDone = (
  state: DoneState,
  outcome: NonNullable<DoneState["result"]["outcome"]>,
  ctx: PageContext,
  send: (message: ImportMessage) => Action,
): Markup => {
  const copy = importCopy(ctx.locale);
  const outcomeCopy = importOutcomeCopy(ctx.locale);
  const view = describeImportOutcome(
    {
      status: outcome,
      handle: state.handle ?? null,
      requestId: null,
      delivery: null,
      statusLookupError: null,
      fallbackReason: null,
      recovered: false,
    },
    ctx.locale,
  );
  const warnings = outcome.warnings ?? state.result.warnings;
  const slug = ctx.workspace?.slug;
  const hasIssues =
    warnings.length > 0 || outcome.skipped > 0 || outcome.blocked > 0 || outcome.stopped > 0;
  const canCorrect = hasIssues && correctionPredecessorOf(outcome) !== null;
  return (
    <Card>
      <CardTitle
        title={view.title}
        actions={[<Badge label={view.badgeLabel} tone={webBadgeTone(view.badgeTone)} />]}
      />
      {outcomeCountsList(view.counts)}
      {diagnosticDetails({ view, locale: ctx.locale })}
      <OutcomeGuidance view={view} locale={ctx.locale} />
      {view.reference !== null && (
        <CopyableReference
          reference={view.reference}
          attemptId={view.attemptId}
          copyFeedback={state.copyFeedback ?? "idle"}
          locale={ctx.locale}
          send={send}
        />
      )}
      {warningsDownload({ warnings, locale: ctx.locale })}
      <CardActions>
        {canCorrect && (
          <Button
            label={outcomeCopy.startCorrection}
            onClick={send(ImportMessage.StartCorrection())}
          />
        )}
        <Button label={copy.restart} onClick={send(ImportMessage.Restart())} />
        {slug !== undefined && (
          <LinkButton
            label={copy.invoices}
            variant="primary"
            href={href({ _tag: "Documents", ws: slug, query: {} })}
          />
        )}
      </CardActions>
    </Card>
  );
};

const legacyDone = (
  result: DoneState["result"],
  ctx: PageContext,
  send: (message: ImportMessage) => Action,
): Markup => {
  const copy = importCopy(ctx.locale);
  const slug = ctx.workspace?.slug;
  const counts = [
    [copy.contacts, result.contactsImported],
    [copy.documents, result.documentsImported],
    [copy.payments, result.paymentsImported],
    [copy.expenses, result.expensesImported],
  ] as const;
  return (
    <Card>
      <CardTitle title={copy.complete} actions={[<Badge label={copy.done} tone="paid" />]} />
      <dl class="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {Arr.map(counts, ([label, count]) => (
          <div class="flex flex-col-reverse gap-1 rounded-panel border border-outline-variant p-3">
            <dt class="text-sm text-on-surface-variant">{label}</dt>
            <dd class="text-xl font-semibold tabular-nums">{count}</dd>
          </div>
        ))}
      </dl>
      {warningsDownload({ warnings: result.warnings, locale: ctx.locale })}
      <CardActions>
        <Button label={copy.restart} onClick={send(ImportMessage.Restart())} />
        {slug !== undefined && (
          <LinkButton
            label={copy.invoices}
            variant="primary"
            href={href({ _tag: "Documents", ws: slug, query: {} })}
          />
        )}
      </CardActions>
    </Card>
  );
};

const done = (
  state: DoneState,
  ctx: PageContext,
  send: (message: ImportMessage) => Action,
): Markup =>
  state.result.outcome !== undefined
    ? canonicalDone(state, state.result.outcome, ctx, send)
    : legacyDone(state.result, ctx, send);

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
  Running: 3,
  Outcome: 3,
  Done: 3,
} as const;

const stepper = (state: Wizard, copy: Copy, locale: PageContext["locale"]): Markup => {
  const steps = Arr.map(STEP_KEYS, (key) => tSteps(locale, key));
  const active = stepOf[state._tag];
  return (
    <ol aria-label={copy.title} class="grid grid-cols-4 gap-2 text-sm text-on-surface-variant">
      {Arr.map(steps, (label, index) => (
        <li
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

const running = (state: Extract<Wizard, { _tag: "Running" }>, copy: Copy): Markup => {
  const categories = ["contacts", "documents", "payments", "expenses"] as const;
  const phases = Arr.filter(categories, (category) => state.include[category]);
  return (
    <Card>
      <p role="status" class="font-semibold">
        {copy.importing}
      </p>
      <progress aria-label={copy.importing} class="w-full accent-primary" />
      <ul class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-on-surface-variant">
        {Arr.map(phases, (category) => (
          <li>{copy[category]}</li>
        ))}
      </ul>
    </Card>
  );
};

const renderStep = (
  state: Wizard,
  ctx: PageContext,
  copy: Copy,
  send: (message: ImportMessage) => Action,
): Markup => {
  switch (state._tag) {
    case "Choose":
      return chooseProvider(copy, send);
    case "Upload":
    case "Lossy":
      return uploadFiles(state, ctx.locale, send);
    case "Preview":
      return viewPreview({ state, locale: ctx.locale, send });
    case "Running":
      return running(state, copy);
    case "Outcome":
      return viewOutcome({ state, ctx, send });
    case "Done":
      return done(state, ctx, send);
  }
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
  return (
    <section aria-label={copy.title} class="grid gap-4">
      {stepper(state, copy, ctx.locale)}
      {renderStep(state, ctx, copy, send)}
    </section>
  );
};
