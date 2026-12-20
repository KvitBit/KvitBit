/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  describeImportOutcome,
  type ImportInspection,
  type ImportSelection,
  type ImportWarning,
  importCopy,
  importOutcomeCopy,
  importWarningReason,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { copy as copyTable } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import type { Markup } from "../../ui/html";
import {
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  Table,
} from "../../ui/kit";
import { CopyableReference } from "./outcome";
import { ImportMessage, type Wizard } from "./state";
import { hasImportSelection } from "./update";

type Copy = ReturnType<typeof importCopy>;

const tPreview = copyTable({
  cs: {
    newContacts: "Nové kontakty: {count}",
  },
  en: {
    newContacts: "New contacts: {count}",
  },
  pl: {
    newContacts: "Nowe kontakty: {count}",
  },
  sk: {
    newContacts: "Nové kontakty: {count}",
  },
  uk: {
    newContacts: "Нові контакти: {count}",
  },
  vi: {
    newContacts: "Liên hệ mới: {count}",
  },
});
type Preview = Extract<Wizard, { _tag: "Preview" }>;

export const viewPreview = ({
  state,
  locale,
  send,
}: {
  readonly state: Preview;
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importCopy(locale);
  const { preview } = state.inspection;
  const counts = categoryCounts(preview);
  return (
    <Card>
      <CardTitle title={copy.preview} />
      <div class="grid gap-2 sm:grid-cols-2">
        {Arr.map(counts, ([category, count]) =>
          categoryOption({ category, count, include: state.include, preview, locale, send }),
        )}
      </div>
      {Arr.every(counts, ([, count]) => count === 0) && <Banner text={copy.noData} />}
      {state.predecessor !== undefined && state.predecessor !== null && (
        <Banner text={importOutcomeCopy(locale).correctionNotice} tone="info" />
      )}
      {reviewWarnings(state, locale, copy, send)}
      {preAdmissionFailure(state, locale, send)}
      <CardActions>
        <Button label={copy.back} onClick={send(ImportMessage.Back())} />
        <Button
          label={copy.start}
          variant="primary"
          disabled={!hasImportSelection(state.include)}
          onClick={send(ImportMessage.Execute())}
        />
      </CardActions>
    </Card>
  );
};

const categoryOption = ({
  category,
  count,
  include,
  preview,
  locale,
  send,
}: {
  readonly category: keyof ImportSelection;
  readonly count: number;
  readonly include: ImportSelection;
  readonly preview: ImportInspection["preview"];
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importCopy(locale);
  const dependency = categoryDependency(category, include, copy);
  return (
    <div class="grid gap-1 rounded-panel border border-outline-variant p-3">
      <Checkbox
        id={`kb-import-${category}`}
        label={`${copy[category]} · ${count}`}
        checked={include[category]}
        disabled={count === 0 || dependency !== undefined}
        onToggle={() => send(ImportMessage.Include({ category }))}
      />
      {category === "contacts" && (
        <p class="text-sm text-on-surface-variant">
          {tPreview(locale, "newContacts", { count: preview.contactsNew })}
          {" · "}
          {copy.matches(preview.contactsMatchedByIco)}
        </p>
      )}
      {count > 0 && dependency !== undefined && (
        <p class="text-sm text-on-surface-variant">{dependency}</p>
      )}
    </div>
  );
};

const warningTable = (
  warnings: readonly ImportWarning[],
  locale: PageContext["locale"],
  copy: Copy,
): Markup => (
  <Table<ImportWarning & { index: number }>
    caption={copy.details}
    rows={Arr.map(warnings, (warning, index) => ({ ...warning, index }))}
    rowKey={(warning) => String(warning.index)}
    columns={[
      { header: copy.number, cell: (warning) => warning.documentNumber ?? warning.externalId },
      { header: copy.customer, cell: (warning) => warning.contactName ?? "" },
      { header: copy.date, cell: (warning) => warning.date ?? "" },
      { header: copy.total, cell: (warning) => warning.total ?? "" },
      { header: copy.reason, cell: importWarningReason(locale) },
    ]}
  />
);

const warningSheet = (
  warnings: readonly ImportWarning[],
  locale: PageContext["locale"],
  copy: Copy,
  send: (message: ImportMessage) => Action,
) => (
  <Dialog
    id="kb-import-details"
    title={copy.details}
    contentClass="max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:w-full max-sm:max-h-[min(85dvh,calc(100dvh-16px-var(--kb-inset-top)))] max-sm:pr-[calc(1.25rem+var(--kb-inset-right))] max-sm:pb-[calc(1.25rem+var(--kb-inset-bottom))] max-sm:pl-[calc(1.25rem+var(--kb-inset-left))]"
    body={[
      ...(Arr.some(warnings, isSkippedImportItem) ? [<Banner text={copy.skipNotice} />] : []),
      <ul class="grid gap-3">
        {Arr.map(warnings, (warning) => (
          <li class="rounded-panel border border-outline-variant p-3">
            <p class="font-semibold">{warning.documentNumber ?? warning.externalId}</p>
            <p>
              {Arr.join(
                Arr.filter(
                  [warning.contactName, warning.date, warning.total],
                  (value) => value !== undefined,
                ),
                " · ",
              )}
            </p>
            <p class="text-on-surface-variant">{importWarningReason(warning, locale)}</p>
          </li>
        ))}
      </ul>,
    ]}
    actions={[
      <Button label={copy.close} onClick={send(ImportMessage.SetDetails({ details: "closed" }))} />,
    ]}
    onClose={send(ImportMessage.SetDetails({ details: "closed" }))}
  />
);

const reviewWarnings = (
  state: Preview,
  locale: PageContext["locale"],
  copy: Copy,
  send: (message: ImportMessage) => Action,
): Markup | null => {
  const { warnings } = state.inspection.preview;
  if (warnings.length === 0) return null;
  const inline = state.details === "inline";
  const skipped = Arr.filter(warnings, isSkippedImportItem).length;
  return (
    <div class="grid gap-3 rounded-panel border border-overdue-container bg-overdue-container/40 p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="font-semibold">{skipped > 0 ? copy.skipped(skipped) : copy.details}</p>
        <Button
          class="max-sm:hidden"
          label={inline ? copy.hideDetails : copy.showDetails}
          small
          onClick={send(ImportMessage.SetDetails({ details: inline ? "closed" : "inline" }))}
        />
        <Button
          class="sm:hidden"
          label={copy.showDetails}
          small
          onClick={send(ImportMessage.SetDetails({ details: "sheet" }))}
        />
      </div>
      {skipped > 0 && <p>{copy.skipNotice}</p>}
      {inline && <div class="hidden sm:block">{warningTable(warnings, locale, copy)}</div>}
      {state.details === "sheet" && warningSheet(warnings, locale, copy, send)}
    </div>
  );
};

const categoryCounts = (
  preview: ImportInspection["preview"],
): ReadonlyArray<readonly [keyof ImportSelection, number]> => [
  ["contacts", preview.contactsTotal],
  ["documents", preview.invoicesCount + preview.proformasCount],
  ["payments", preview.paymentsCount],
  ["expenses", preview.expensesCount],
];

const categoryDependency = (
  category: keyof ImportSelection,
  include: ImportSelection,
  copy: Copy,
): string | undefined => {
  if (category === "documents" && !include.contacts) {
    return copy.documentsNeedContacts;
  }
  if (category === "payments" && !include.documents && !include.expenses) {
    return copy.paymentsNeedRecords;
  }
  return undefined;
};

const preAdmissionFailure = (
  state: Preview,
  locale: PageContext["locale"],
  send: (message: ImportMessage) => Action,
): Markup | null => {
  if (state.failure === null) return null;
  const view = describeImportOutcome(
    {
      status: null,
      handle: null,
      requestId: state.failure.requestId,
      delivery: state.failure.delivery ?? null,
      statusLookupError: null,
      fallbackReason: state.failureReason ?? null,
      recovered: false,
    },
    locale,
  );
  const summary = Arr.join(
    Arr.filter(
      [view.title, view.reasonText, view.deliveryText, view.actionText],
      (text): text is string => text !== null,
    ),
    " · ",
  );
  return (
    <div class="grid gap-2">
      <Banner tone="error" text={summary} />
      {view.reference !== null && (
        <CopyableReference
          reference={view.reference}
          copyFeedback={state.copyFeedback ?? "idle"}
          locale={locale}
          send={send}
        />
      )}
    </div>
  );
};
