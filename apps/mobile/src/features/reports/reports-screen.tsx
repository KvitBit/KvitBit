import type { ExportFormat, ReportGroupBy } from "@kvitbit/api-contract";
import type { ReportKind, WorkspaceId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { describeError, Remote } from "@kvitbit/ui-port/api";
import { formatDate } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import type { Period } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Download from "lucide-react-native/icons/download";
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet";
import FileText from "lucide-react-native/icons/file-text";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useTransfer } from "../../platform/transfer";
import { useRemote } from "../../runtime/api-runtime";
import {
  BackdropModal,
  Banner,
  Button,
  Card,
  type Choice,
  IconButton,
  ListSkeleton,
  RemoteView,
  Screen,
  SegmentedChoice,
  Text,
  useMeasureSheet,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { runFeatureEffect } from "../shared/ui-effect";
import {
  buildReportExportRequest,
  currentMonthPeriod,
  decodeReportView,
  periodPresets,
  periodToRange,
  REPORT_TABS,
  shiftPeriod,
} from "./model";
import { ReportBody } from "./report-body";

export function ReportsScreen(props: {
  readonly report: ReportKind;
  readonly initialPeriod?: Period;
}) {
  const { workspace } = useWorkspace();
  const [period, setPeriod] = useState<Period>(() => props.initialPeriod ?? currentMonthPeriod());
  const [groupBy, setGroupBy] = useState<ReportGroupBy>("month");
  const [exportOpen, setExportOpen] = useState(false);
  const effectiveGroupBy = reportGrouping(props.report, groupBy);
  const queryKey = `${workspace.id}:${props.report}:${period}:${effectiveGroupBy ?? ""}`;

  return (
    <ReportsQueryScreen
      key={queryKey}
      workspace={workspace}
      report={props.report}
      period={period}
      effectiveGroupBy={effectiveGroupBy}
      exportOpen={exportOpen}
      onSelectPeriod={setPeriod}
      onSelectGroupBy={setGroupBy}
      onSetExportOpen={setExportOpen}
    />
  );
}

function ReportsQueryScreen({
  workspace,
  report,
  period,
  effectiveGroupBy,
  exportOpen,
  onSelectPeriod,
  onSelectGroupBy,
  onSetExportOpen,
}: {
  readonly workspace: WorkspaceSummary;
  readonly report: ReportKind;
  readonly period: Period;
  readonly effectiveGroupBy: ReportGroupBy | undefined;
  readonly exportOpen: boolean;
  readonly onSelectPeriod: (period: Period) => void;
  readonly onSelectGroupBy: (groupBy: ReportGroupBy) => void;
  readonly onSetExportOpen: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();

  const range = useMemo(() => periodToRange(period), [period]);
  const presets = useMemo(() => periodPresets(), []);
  const previousPeriod = shiftPeriod(period, -1);
  const nextPeriod = shiftPeriod(period, 1);

  const remote = useRemote({
    call: useCallback(
      (client: OnlineClient) =>
        client.reports.run({
          params: { workspaceId: workspace.id, report },
          query: {
            from: range.from,
            to: range.to,
            groupBy: effectiveGroupBy,
          },
        }),
      [workspace.id, report, range.from, range.to, effectiveGroupBy],
    ),
    workspaceId: workspace.id,
    collections: ["contacts", "documents", "expenses", "priceListItems"],
  });

  const selectReport = useCallback(
    (next: ReportKind) => {
      navigate({ _tag: "Reports", ws: workspace.slug, report: next, period }, { replace: true });
    },
    [period, workspace.slug],
  );

  const reportChoices: ReadonlyArray<Choice<ReportKind>> = useMemo(
    () => Arr.map(REPORT_TABS, (kind) => ({ value: kind, label: t(`enum.reportKind.${kind}`) })),
    [t],
  );

  const groupChoices: ReadonlyArray<Choice<ReportGroupBy>> = useMemo(() => {
    const base: Array<ReportGroupBy> = ["month", "contact", "currency"];
    if (report === "expenses") base.push("category");
    return Arr.map(base, (g) => ({ value: g, label: t(`enum.reportGroupBy.${g}`) }));
  }, [report, t]);

  const presetChoices: ReadonlyArray<Choice<Period>> = useMemo(
    () => [
      { value: presets.thisMonth, label: t("common.time.thisMonth") },
      { value: presets.lastMonth, label: t("common.time.lastMonth") },
      { value: presets.thisQuarter, label: t("common.time.thisQuarter") },
      { value: presets.thisYear, label: t("common.time.thisYear") },
    ],
    [presets, t],
  );

  return (
    <Screen
      title={t("reports.suite.title")}
      back="compact-only"
      actions={
        <IconButton
          icon={Download}
          label={t("reports.suite.export")}
          onPress={() => onSetExportOpen(true)}
          testID="report-export-open"
        />
      }
      onRefresh={remote.reload}
      refreshing={Remote.isBusy(remote.state)}
    >
      <SegmentedChoice value={report} choices={reportChoices} onChange={selectReport} />

      <Card>
        <View className="flex-row items-center justify-between">
          <IconButton
            icon={ChevronLeft}
            label={t("common.action.back")}
            disabled={previousPeriod === period}
            onPress={() => onSelectPeriod(previousPeriod)}
          />
          <View className="flex-1 items-center">
            <Text variant="titleMedium" numeric>
              {period}
            </Text>
            <Text variant="meta" color="onSurfaceVariant" numeric>
              {formatDate({ locale, date: range.from })} – {formatDate({ locale, date: range.to })}
            </Text>
          </View>
          <IconButton
            icon={ChevronRight}
            label={t("common.action.next")}
            disabled={nextPeriod === period}
            onPress={() => onSelectPeriod(nextPeriod)}
          />
        </View>
        <SegmentedChoice value={period} choices={presetChoices} onChange={onSelectPeriod} />
        {effectiveGroupBy !== undefined && (
          <SegmentedChoice
            label={t("reports.suite.groupBy")}
            value={effectiveGroupBy}
            choices={groupChoices}
            onChange={onSelectGroupBy}
          />
        )}
      </Card>

      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        cachedNotice={true}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(raw) => (
          <ReportBody data={decodeReportView(raw, report)} workspaceSlug={workspace.slug} />
        )}
      </RemoteView>

      <ReportExportModal
        visible={exportOpen}
        onClose={() => onSetExportOpen(false)}
        workspaceId={workspace.id}
        report={report}
        period={period}
        groupBy={effectiveGroupBy}
      />
    </Screen>
  );
}

function reportGrouping(report: ReportKind, groupBy: ReportGroupBy): ReportGroupBy | undefined {
  if (report === "expenses") return groupBy;
  if (report === "revenue") return groupBy === "category" ? "month" : groupBy;
  return undefined;
}

interface ReportExportModalProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly workspaceId: WorkspaceId;
  readonly report: ReportKind;
  readonly period: Period;
  readonly groupBy: ReportGroupBy | undefined;
}

function ReportExportModal(props: ReportExportModalProps) {
  const [mounted, setMounted] = useState<boolean>(props.visible);
  if (props.visible && mounted === false) setMounted(true);
  if (mounted === false) return null;
  return <ReportExportSheet {...props} onDismissed={() => setMounted(false)} />;
}

function ReportExportSheet({
  visible,
  onClose,
  onDismissed,
  workspaceId,
  report,
  period,
  groupBy: effectiveGroupBy,
}: ReportExportModalProps & { readonly onDismissed: () => void }) {
  const { t, text } = useI18n();
  const transfer = useTransfer();
  const overlay = useOverlay();
  const [exportBusy, setExportBusy] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExport = useCallback(
    (format: ExportFormat) =>
      runFeatureEffect(
        Effect.gen(function* () {
          setExportError(null);
          setExportBusy(format);
          const req = buildReportExportRequest({
            workspaceId,
            report,
            period,
            format,
            groupBy: effectiveGroupBy,
          });
          const dl = yield* Effect.promise(() => transfer.download(req));
          if (dl._tag === "Err") {
            setExportBusy(null);
            setExportError(text(describeError(dl.error).text));
            return;
          }
          const shared = yield* Effect.promise(() => transfer.share(dl.value));
          setExportBusy(null);
          if (shared._tag === "Err") {
            setExportError(text(describeError(shared.error).text));
          } else {
            onClose();
            overlay.toast(t("reports.export.ready"));
          }
        }),
      ),
    [effectiveGroupBy, onClose, overlay, period, report, t, text, transfer, workspaceId],
  );

  return (
    <BackdropModal
      visible={visible}
      animationType="slide"
      onClose={onClose}
      onDismissed={onDismissed}
      dismissible={exportBusy === null}
      backdropClassName="justify-end p-4"
    >
      <ReportExportSheetCard
        report={report}
        period={period}
        exportBusy={exportBusy}
        exportError={exportError}
        onExport={handleExport}
        onClose={onClose}
      />
    </BackdropModal>
  );
}

function ReportExportSheetCard({
  report,
  period,
  exportBusy,
  exportError,
  onExport,
  onClose,
}: {
  readonly report: ReportKind;
  readonly period: Period;
  readonly exportBusy: ExportFormat | null;
  readonly exportError: string | null;
  readonly onExport: (format: ExportFormat) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const measureSheet = useMeasureSheet();
  return (
    <View onLayout={measureSheet} className="w-full max-w-md">
      <Card className="w-full gap-3">
        <View className="gap-1">
          <Text variant="titleMedium">{t("reports.export.title")}</Text>
          <Text variant="meta" color="onSurfaceVariant">
            {t(`enum.reportKind.${report}`)} · {period}
          </Text>
        </View>

        {exportError !== null && <Banner text={exportError} tone="error" />}

        <View className="gap-2">
          <Button
            kind="tonal"
            icon={FileSpreadsheet}
            label={`${t("reports.suite.export")} ${t("enum.exportFormat.csv")}`}
            busy={exportBusy === "csv"}
            disabled={exportBusy !== null && exportBusy !== "csv"}
            onPress={() => {
              onExport("csv");
            }}
            testID="report-export-csv"
          />
          <Button
            kind="outlined"
            icon={FileText}
            label={`${t("reports.suite.export")} ${t("enum.exportFormat.pdf")}`}
            busy={exportBusy === "pdf"}
            disabled={exportBusy !== null && exportBusy !== "pdf"}
            onPress={() => {
              onExport("pdf");
            }}
            testID="report-export-pdf"
          />
          <Button
            kind="text"
            label={t("common.action.cancel")}
            disabled={exportBusy !== null}
            onPress={onClose}
            testID="report-export-cancel"
          />
        </View>
      </Card>
    </View>
  );
}
