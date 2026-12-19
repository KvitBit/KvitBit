import type { DashboardView, ReportKind, WorkspaceSummary } from "@kvitbit/domain/contract";
import { inWorkspace, type Remote, Remote as RemoteOps } from "@kvitbit/ui-port/api";
import type { LocalStoreService, OnlineClient } from "@kvitbit/ui-port/local";
import {
  canManageInvitations,
  canWriteWorkspace,
  type Period,
  type Route,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useFocusEffect } from "expo-router";
import FilePlus2 from "lucide-react-native/icons/file-plus-corner";
import MailPlus from "lucide-react-native/icons/mail-plus";
import UserPlus from "lucide-react-native/icons/user-plus";
import Users from "lucide-react-native/icons/users";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Card,
  type Choice,
  DashboardOverviewSkeleton,
  FilterChipRow,
  IconButton,
  ListRow,
  Screen,
  Section,
  SegmentedChoice,
  SplitRow,
  useWindowSizeClass,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { EditReminders } from "../shared/edit-reminders";
import {
  OverdueDocuments,
  RecentActivity,
  RecentDocuments,
  type RenderDashboardDocumentActions,
} from "./dashboard-feeds";
import { DashboardOverview } from "./dashboard-overview";
import { loadRecentDocuments } from "./data";
import {
  type DashboardPeriodPreset,
  type DashboardPeriodRange,
  dashboardViewMode,
  periodRange,
  pragueToday,
  projectRemote,
  type RecentDashboardDocuments,
} from "./model";

export interface DashboardContentProps {
  readonly workspace: WorkspaceSummary;
  readonly preset: DashboardPeriodPreset;
  readonly reportPeriod: Period;
  readonly onSelectPreset: (preset: DashboardPeriodPreset) => void;
  readonly dashboard: Remote<DashboardView>;
  readonly onRetryDashboard: () => void;
  readonly recentDocs: Remote<RecentDashboardDocuments>;
  readonly onRetryRecent: () => void;
  readonly hasExpenses: Remote<boolean>;
  readonly onNavigate: (route: Route) => void;
  readonly renderDocumentActions?: RenderDashboardDocumentActions | undefined;
}

function DashboardReadyBody(props: DashboardContentProps & { readonly isWide: boolean }) {
  const { t } = useI18n();
  const { workspace, isWide, onNavigate } = props;
  const ws = workspace.slug;
  const refreshAfterDocumentAction = useCallback(() => {
    props.onRetryDashboard();
    props.onRetryRecent();
  }, [props.onRetryDashboard, props.onRetryRecent]);
  const openReport = (report: ReportKind) =>
    onNavigate({ _tag: "Reports", ws, report, period: props.reportPeriod });
  const periodChoices: ReadonlyArray<Choice<DashboardPeriodPreset>> = useMemo(
    () => [
      { value: "this_month", label: t("common.time.thisMonth") },
      { value: "last_month", label: t("common.time.lastMonth") },
      { value: "this_quarter", label: t("common.time.thisQuarter") },
      { value: "this_year", label: t("common.time.thisYear") },
    ],
    [t],
  );
  const overdue = (
    <OverdueDocuments
      ws={ws}
      workspace={workspace}
      canWrite={canWriteWorkspace(workspace)}
      onNavigate={onNavigate}
      state={projectRemote(props.dashboard, (data) => data.overdueDocuments)}
      onRetry={props.onRetryDashboard}
      openReceivables={() => openReport("receivables")}
      onActionComplete={refreshAfterDocumentAction}
      renderDocumentActions={props.renderDocumentActions}
    />
  );
  const recentDocs = (
    <RecentDocuments
      ws={ws}
      workspace={workspace}
      onNavigate={onNavigate}
      state={props.recentDocs}
      onRetry={props.onRetryRecent}
      onActionComplete={refreshAfterDocumentAction}
      renderDocumentActions={props.renderDocumentActions}
    />
  );
  const recentActivity = (
    <RecentActivity
      ws={ws}
      onNavigate={onNavigate}
      state={projectRemote(props.dashboard, (data) => data.recentActivity)}
      onRetry={props.onRetryDashboard}
    />
  );
  return (
    <>
      <FilterChipRow testID="dashboard-periods">
        <SegmentedChoice
          label={t("reports.suite.period")}
          value={props.preset}
          choices={periodChoices}
          onChange={props.onSelectPreset}
        />
      </FilterChipRow>
      <DashboardOverview
        state={props.dashboard}
        onRetry={props.onRetryDashboard}
        onOpenReport={openReport}
        onOpenIncompleteExpenses={() =>
          onNavigate({ _tag: "Expenses", ws, query: { incomplete: true } })
        }
        sideContent={isWide ? overdue : undefined}
      />
      {isWide ? (
        <SplitRow leftSpan={4} rightSpan={4} left={recentDocs} right={recentActivity} />
      ) : (
        <>
          {overdue}
          {recentActivity}
          {recentDocs}
        </>
      )}
    </>
  );
}

export function DashboardContent(props: DashboardContentProps) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const { workspace, onNavigate } = props;
  const mode = dashboardViewMode({
    workspace,
    documents: props.recentDocs,
    hasExpenses: props.hasExpenses,
  });

  let body = <DashboardReadyBody {...props} isWide={isWide} />;
  if (mode === "empty") {
    body = <GettingStarted workspace={workspace} onNavigate={onNavigate} />;
  } else if (mode === "loading") {
    body = <DashboardOverviewSkeleton label={t("common.state.loading")} />;
  }

  return <View className="gap-4">{body}</View>;
}

function GettingStarted({
  workspace,
  onNavigate,
}: {
  readonly workspace: WorkspaceSummary;
  readonly onNavigate: (route: Route) => void;
}) {
  const { t } = useI18n();
  const ws = workspace.slug;
  return (
    <Section title={t("dashboard.quick.title")}>
      <Card density="list">
        <ListRow
          leading={UserPlus}
          title={t("dashboard.quick.addContact")}
          onPress={() => onNavigate({ _tag: "Contact", ws, id: "new", mode: "edit" })}
        />
        <ListRow
          leading={FilePlus2}
          title={t("dashboard.quick.firstInvoice")}
          onPress={() => onNavigate({ _tag: "DocumentNew", ws, kind: "invoice" })}
        />
        {canManageInvitations(workspace.role, workspace.closed) && (
          <ListRow
            leading={MailPlus}
            title={t("mobile.dashboard.inviteYourAccountant")}
            onPress={() => onNavigate({ _tag: "Settings", ws, section: "team" })}
          />
        )}
      </Card>
    </Section>
  );
}

export interface DashboardScreenProps {
  readonly headerAction?: ReactNode | undefined;
  readonly renderDocumentActions?: RenderDashboardDocumentActions | undefined;
}

export function DashboardScreen(props: DashboardScreenProps = {}) {
  const { workspace } = useWorkspace();
  return (
    <WorkspaceDashboard
      key={workspace.id}
      workspace={workspace}
      headerAction={props.headerAction}
      renderDocumentActions={props.renderDocumentActions}
    />
  );
}

function WorkspaceDashboard({
  workspace,
  headerAction,
  renderDocumentActions,
}: DashboardScreenProps & { readonly workspace: WorkspaceSummary }) {
  const [preset, setPreset] = useState<DashboardPeriodPreset>("this_month");
  return (
    <DashboardPeriod
      workspace={workspace}
      preset={preset}
      onSelectPreset={setPreset}
      headerAction={headerAction}
      renderDocumentActions={renderDocumentActions}
    />
  );
}

export function DashboardPeriod({
  workspace,
  preset,
  onSelectPreset,
  headerAction,
  renderDocumentActions,
}: Pick<DashboardContentProps, "workspace" | "preset" | "onSelectPreset"> & DashboardScreenProps) {
  const today = useMemo(() => pragueToday(), []);
  const range = useMemo(() => periodRange(preset, today), [preset, today]);
  const queryKey = `${workspace.id}:${range.from}:${range.to}`;

  return (
    <WorkspaceDashboardQuery
      key={queryKey}
      workspace={workspace}
      preset={preset}
      range={range}
      onSelectPreset={onSelectPreset}
      headerAction={headerAction}
      renderDocumentActions={renderDocumentActions}
    />
  );
}

function WorkspaceDashboardQuery({
  workspace,
  preset,
  range,
  onSelectPreset,
  headerAction,
  renderDocumentActions,
}: {
  readonly workspace: WorkspaceSummary;
  readonly preset: DashboardPeriodPreset;
  readonly range: DashboardPeriodRange;
  readonly onSelectPreset: (preset: DashboardPeriodPreset) => void;
} & DashboardScreenProps) {
  const visited = useRef<boolean>(false);
  const dashboard = useRemote({
    call: useCallback(
      (api: OnlineClient) =>
        api.reports.dashboard({
          params: inWorkspace(workspace.id),
          query: { from: range.from, to: range.to },
        }),
      [workspace.id, range.from, range.to],
    ),
    workspaceId: workspace.id,
    collections: ["contacts", "documents", "expenses", "priceListItems"],
  });

  const recentDocs = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => loadRecentDocuments({ store, workspaceId: workspace.id }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: ["documents"],
  });

  const hasExpenses = useExpensePresence(workspace);

  const refreshing = Arr.some([dashboard.state, recentDocs.state, hasExpenses.state], (state) =>
    RemoteOps.isBusy<unknown, unknown>(state),
  );

  const reloadDashboard = dashboard.reload;
  const reloadRecent = recentDocs.reload;
  const reloadExpenses = hasExpenses.reload;
  const onRefresh = useCallback(() => {
    reloadDashboard();
    reloadRecent();
    reloadExpenses();
  }, [reloadDashboard, reloadRecent, reloadExpenses]);

  useFocusEffect(
    useCallback(() => {
      if (visited.current) onRefresh();
      visited.current = true;
    }, [onRefresh]),
  );

  const { t } = useI18n();
  const { isExpanded, isWide } = useWindowSizeClass();

  return (
    <Screen
      title={dashboardScreenTitle(isExpanded, workspace.name, t("dashboard.title"))}
      onRefresh={onRefresh}
      refreshing={refreshing}
      actions={
        <>
          {!isWide && (
            <IconButton
              icon={Users}
              label={t("shell.nav.contacts")}
              className="mr-2"
              onPress={() => navigate({ _tag: "Contacts", ws: workspace.slug, query: {} })}
            />
          )}
          {headerAction}
        </>
      }
    >
      <EditReminders workspace={workspace} />
      <DashboardContent
        workspace={workspace}
        preset={preset}
        reportPeriod={range.reportPeriod}
        onSelectPreset={onSelectPreset}
        dashboard={dashboard.state}
        onRetryDashboard={reloadDashboard}
        recentDocs={recentDocs.state}
        onRetryRecent={reloadRecent}
        hasExpenses={hasExpenses.state}
        onNavigate={(route) => navigate(route)}
        renderDocumentActions={renderDocumentActions}
      />
    </Screen>
  );
}

function dashboardScreenTitle(
  isExpanded: boolean,
  workspaceName: string,
  fallback: string,
): string {
  return isExpanded || workspaceName === "" ? fallback : workspaceName;
}

function useExpensePresence(workspace: WorkspaceSummary) {
  const canWrite = canWriteWorkspace(workspace);
  return useScopedStoreRemote({
    call: useMemo(
      () =>
        canWrite
          ? (store: LocalStoreService) =>
              Effect.map(
                store.list({
                  collection: "expenses",
                  workspaceId: workspace.id,
                  query: { limit: 1 },
                }),
                (listed) => listed.value.items.length > 0 || listed.value.nextCursor !== null,
              )
          : null,
      [workspace.id, canWrite],
    ),
    workspaceId: workspace.id,
    collections: ["expenses"],
  });
}
