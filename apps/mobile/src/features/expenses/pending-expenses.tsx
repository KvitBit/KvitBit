import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { router } from "expo-router";
import Receipt from "lucide-react-native/icons/receipt";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf } from "../../navigation/routes";
import { ListRow } from "../../ui";
import { PendingRecordRow, PendingRow } from "../shared/pending-records";
import { SyncGlyph } from "../shared/sync-glyph";
import type { OverlaidRow, PendingRecord } from "../shared/use-pending-records";
import { pendingExpenseForm } from "./model";
import { useWorkspaceCaptureJobs } from "./use-expense-capture";

const pendingExpenseTitle = (
  form: ReturnType<typeof pendingExpenseForm>,
  t: ReturnType<typeof useI18n>["t"],
): string =>
  Option.getOrElse(
    Arr.findFirst(
      form === null ? [] : [form.supplierName, form.supplierDocumentNumber],
      (part) => part !== "",
    ),
    () => t("expenses.editor.title"),
  );

export function PendingExpense({
  record,
  workspace,
  writable,
}: {
  readonly record: PendingRecord;
  readonly workspace: WorkspaceSummary;
  readonly writable: boolean;
}) {
  const { t } = useI18n();
  const form = pendingExpenseForm(record.latest.payload);
  const title =
    form === null
      ? t("expenses.editor.title")
      : Arr.join([pendingExpenseTitle(form, t), form.total, form.currency, form.note], " ");
  const open = () => {
    const href = hrefOf({ _tag: "ExpenseNew", ws: workspace.slug });
    router.push(`${href}?pending=${encodeURIComponent(record.head.id)}`);
  };
  return (
    <PendingRecordRow
      record={record}
      title={title}
      onOpen={writable && form !== null ? open : undefined}
    />
  );
}

/** An offline create as a row of the list, keyed by its permanent UUIDv7 id (ADR-0018 L2). */
export function PendingExpenseRow({
  row,
  workspace,
  writable,
}: {
  readonly row: OverlaidRow<unknown>;
  readonly workspace: WorkspaceSummary;
  readonly writable: boolean;
}) {
  const { t } = useI18n();
  const record = row.pendingRecord;
  const form = record === null ? null : pendingExpenseForm(record.latest.payload);
  const open = () => {
    if (record === null) return;
    const href = hrefOf({ _tag: "ExpenseNew", ws: workspace.slug });
    router.push(`${href}?pending=${encodeURIComponent(record.head.id)}`);
  };
  return (
    <ListRow
      testID={`expense-row-${row.id}`}
      leading={Receipt}
      title={pendingExpenseTitle(form, t)}
      {...(form === null ? {} : { trailing: Arr.join([form.total, form.currency], " ") })}
      action={<SyncGlyph state={row.sync} testID={`expense-sync-${row.id}`} />}
      {...(writable && form !== null ? { onPress: open } : {})}
    />
  );
}

export function PendingCaptures() {
  const jobs = useWorkspaceCaptureJobs();
  const { t } = useI18n();
  return (
    <>
      {Arr.map(jobs, (job) => {
        if (job.done === true) return null;
        const href = hrefOf({ _tag: "ExpenseCapture", ws: job.scope.workspaceSlug });
        const target =
          job.targetExpenseId === null
            ? ""
            : `&expenseId=${encodeURIComponent(job.targetExpenseId)}`;
        const failure = job.submission?.failure;
        const state = failure === undefined || failure.kind === "retry" ? "queued" : "blocked";
        return (
          <PendingRow
            key={job.key}
            title={
              job.submission?.fields.supplierName ||
              job.files[0]?.file.name ||
              t("expenses.capture.title")
            }
            subtitle={`${t(`enum.captureJob.${state}`)} · ${t("expenses.capture.pages", { count: job.files.length })}`}
            onOpen={() => router.push(`${href}?captureId=${encodeURIComponent(job.key)}${target}`)}
          />
        );
      })}
    </>
  );
}
