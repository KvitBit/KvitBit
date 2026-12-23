/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import {
  type ImportInspection,
  type ImportSelection,
  type ImportWarning,
  importCopy,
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
import { ImportMessage, type PreviewWizard } from "./state";
import { hasImportSelection } from "./update";

type Copy = ReturnType<typeof importCopy>;

const tPreview = copyTable({
  cs: { newContacts: "Nové kontakty: {count}" },
  en: { newContacts: "New contacts: {count}" },
  pl: { newContacts: "Nowe kontakty: {count}" },
  sk: { newContacts: "Nové kontakty: {count}" },
  uk: { newContacts: "Нові контакти: {count}" },
  vi: { newContacts: "Liên hệ mới: {count}" },
});

export const viewPreview = ({
  state,
  locale,
  send,
  focusHeading,
}: {
  readonly state: PreviewWizard;
  readonly locale: PageContext["locale"];
  readonly send: (message: ImportMessage) => Action;
  readonly focusHeading?: Markup | undefined;
}): Markup => {
  const copy = importCopy(locale);
  const { preview } = state.inspection;
  const counts = categoryCounts(preview);
  return (
    <Card padding="responsive">
      {focusHeading ?? <CardTitle title={copy.preview} />}
      <div class="grid gap-2 @form:grid-cols-2">
        {Arr.map(counts, ([category, count]) =>
          categoryOption({
            category,
            count,
            include: state.include,
            preview,
            locale,
            disabled: state.starting,
            send,
          }),
        )}
      </div>
      {Arr.every(counts, ([, count]) => count === 0) && <Banner text={copy.noData} />}
      {reviewWarnings(state, locale, copy, send)}
      {state.startError !== null && <Banner tone="error" text={state.startError.message} />}
      <CardActions>
        <Button label={copy.back} disabled={state.starting} onClick={send(ImportMessage.Back())} />
        <Button
          label={state.starting ? copy.importing : copy.start}
          variant="primary"
          busy={state.starting}
          disabled={!hasImportSelection(state.include) || state.starting}
          onClick={send(ImportMessage.StartSession())}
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
  disabled,
  send,
}: {
  readonly category: keyof ImportSelection;
  readonly count: number;
  readonly include: ImportSelection;
  readonly preview: ImportInspection["preview"];
  readonly locale: PageContext["locale"];
  readonly disabled: boolean;
  readonly send: (message: ImportMessage) => Action;
}): Markup => {
  const copy = importCopy(locale);
  const dependency = categoryDependency(category, include, copy);
  return (
    <div class="grid gap-1 rounded-panel border border-outline-variant p-3">
      <Checkbox
        native
        id={`kb-import-${category}`}
        label={`${copy[category]} · ${count}`}
        checked={include[category]}
        disabled={disabled || count === 0 || dependency !== undefined}
        onToggle={() => send(ImportMessage.Include({ category }))}
      />
      {category === "contacts" && (
        <p class="text-sm text-on-surface-variant">
          {`${tPreview(locale, "newContacts", { count: preview.contactsNew })} · ${copy.matches(preview.contactsMatchedByIco)}`}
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
  state: PreviewWizard,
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
