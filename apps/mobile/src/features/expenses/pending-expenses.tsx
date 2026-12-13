import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import { router } from "expo-router";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf } from "../../navigation/routes";
import { PendingRecordRow, PendingRow } from "../shared/pending-records";
import type { PendingRecord } from "../shared/use-pending-records";
import { pendingExpenseForm } from "./model";
import { useWorkspaceCaptureJobs } from "./use-expense-capture";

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
      : Arr.join(
          [
            form.supplierName || form.supplierDocumentNumber || t("expenses.editor.title"),
            form.total,
            form.currency,
            form.note,
          ],
          " ",
        );
  const open = () => {
    const href = hrefOf({ _tag: "Expense", ws: workspace.slug, id: "new", mode: "edit" });
    router.push(`${href}&pending=${encodeURIComponent(record.head.id)}`);
  };
  return (
    <PendingRecordRow
      record={record}
      title={title}
      onOpen={writable && form !== null ? open : undefined}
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
