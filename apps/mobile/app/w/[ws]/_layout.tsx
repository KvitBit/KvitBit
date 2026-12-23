import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import type { OnlineClient, SyncStatus } from "@kvitbit/ui-port/local";
import { MOBILE_NAV, type NavSection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  Redirect,
  router,
  Tabs,
  useLocalSearchParams,
  usePathname,
  useUnstableGlobalHref,
} from "expo-router";
import FileText from "lucide-react-native/icons/file-text";
import House from "lucide-react-native/icons/house";
import Menu from "lucide-react-native/icons/menu";
import Receipt from "lucide-react-native/icons/receipt";
import { useEffect, useMemo, useState } from "react";
import { Keyboard, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ExpenseCaptureRuntime } from "../../../src/features/expenses/expense-capture-runtime";
import { useCaptureQueueSummary } from "../../../src/features/expenses/use-expense-capture";
import { forkFeatureEffect } from "../../../src/features/shared/ui-effect";
import { SyncAttentionAnnouncer } from "../../../src/features/sync/sync-announcer";
import { syncBadge } from "../../../src/features/sync/sync-model";
import { useSyncStatus } from "../../../src/features/sync/use-sync-status";
import { useI18n } from "../../../src/i18n/i18n-provider";
import { safeReturnTo } from "../../../src/navigation/return-to";
import { hrefOf, param } from "../../../src/navigation/routes";
import { useViewerPreferences } from "../../../src/preferences/viewer-preferences-context";
import { useApi, useRemote } from "../../../src/runtime/api-runtime";
import { useSession } from "../../../src/session/session-provider";
import { AdaptiveWorkspaceNav } from "../../../src/shell/adaptive-nav";
import { type DockTab, FloatingTabBar } from "../../../src/shell/floating-tab-bar";
import {
  DOCK_ROUTE,
  dockBadge,
  dockGeometry,
  dockLabelKey,
  isTopLevelDockRoute,
} from "../../../src/shell/floating-tab-bar-model";
import { useTheme } from "../../../src/theme/theme-provider";
import type { IconComponent } from "../../../src/ui/icon";
import { useWindowSizeClass } from "../../../src/ui/layout";
import { RemoteView } from "../../../src/ui/remote-view";
import { Screen } from "../../../src/ui/screen";
import { ScreenSkeleton } from "../../../src/ui/skeleton";
import { EmptyState } from "../../../src/ui/surface";
import { NO_TAB_BAR, TabBarClearance } from "../../../src/ui/tab-bar-clearance";
import { useWorkspace, WorkspaceProvider } from "../../../src/workspace/workspace-provider";

const DOCK_ICON: Readonly<Partial<Record<NavSection, IconComponent>>> = {
  dashboard: House,
  documents: FileText,
  expenses: Receipt,
  more: Menu,
};
// Routes without a dock button, reached from More, deep links or other screens.
const HIDDEN = [
  "bank-movements",
  "contacts",
  "templates",
  "price-list",
  "reports",
  "settings",
  "account",
  "sync",
] as const;

/** True while the software keyboard is up; the dock hides so it never rides on the keyboard. */
function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setVisible(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

function useDockTabs(status: SyncStatus | null): ReadonlyArray<DockTab> {
  const { t } = useI18n();
  const captureSummary = useCaptureQueueSummary();
  const sync = syncBadge(status);
  const syncCount = sync?.count ?? 0;
  const syncBlocked = sync?.blocked ?? false;
  return useMemo(
    () =>
      Arr.filterMap(MOBILE_NAV, (section) => {
        const route = DOCK_ROUTE[section];
        const icon = DOCK_ICON[section];
        if (route === undefined || icon === undefined) return Result.failVoid;
        const badge = dockBadge({
          section,
          capture: { count: captureSummary.pendingCount, blocked: captureSummary.hasBlocked },
          sync: syncCount > 0 ? { count: syncCount, blocked: syncBlocked } : undefined,
          syncLabel: t("mobile.sync.title"),
        });
        return Result.succeed({ route, icon, label: t(dockLabelKey(section)), badge });
      }),
    [t, captureSummary.pendingCount, captureSummary.hasBlocked, syncCount, syncBlocked],
  );
}

const hideTabBar = () => null;

export function WorkspaceTabs() {
  const theme = useTheme();
  const { workspace } = useWorkspace();
  const pathname = usePathname();
  const { isWide, isExpanded } = useWindowSizeClass();
  const keyboardVisible = useKeyboardVisible();
  const geometry = dockGeometry(useSafeAreaInsets());
  const syncStatus = useSyncStatus();
  const tabs = useDockTabs(syncStatus);
  const docked =
    !(isWide || keyboardVisible) && isTopLevelDockRoute({ pathname, ws: workspace.slug });
  return (
    <View className={isWide ? "flex-1 flex-row bg-surface" : "flex-1 bg-surface"}>
      <ExpenseCaptureRuntime />
      <SyncAttentionAnnouncer status={syncStatus} />
      {isWide && (
        <AdaptiveWorkspaceNav mode={isExpanded ? "drawer" : "rail"} syncStatus={syncStatus} />
      )}
      <TabBarClearance.Provider
        value={docked ? { dockTop: geometry.top, content: geometry.clearance } : NO_TAB_BAR}
      >
        <View className="min-w-0 flex-1">
          <Tabs
            backBehavior="history"
            tabBar={
              docked
                ? (props) => <FloatingTabBar {...props} tabs={tabs} geometry={geometry} />
                : hideTabBar
            }
            screenOptions={{
              headerShown: false,
              sceneStyle: { backgroundColor: theme.colors.surface },
            }}
          >
            {Arr.map(tabs, (tab) => (
              <Tabs.Screen key={tab.route} name={tab.route} options={{ title: tab.label }} />
            ))}
            {Arr.map(HIDDEN, (name) => (
              <Tabs.Screen
                key={name}
                name={name}
                options={{
                  // Expo Router redirects away from routes with href: null.
                  tabBarButton: () => null,
                  tabBarItemStyle: { display: "none" },
                }}
              />
            ))}
          </Tabs>
        </View>
      </TabBarClearance.Provider>
    </View>
  );
}

function useRememberAndPreloadWorkspace(slug: string, workspaceId: WorkspaceSummary["id"] | null) {
  const api = useApi();
  const { saveLastWorkspace } = useViewerPreferences();
  useEffect(() => {
    if (workspaceId === null) return;
    forkFeatureEffect(Effect.promise(() => saveLastWorkspace(slug)));
    forkFeatureEffect(Effect.promise(() => api.session((s) => s.sync(workspaceId))));
  }, [api, saveLastWorkspace, slug, workspaceId]);
}

export default function WorkspaceLayout() {
  const session = useSession();
  const { t } = useI18n();
  const slug = param(useLocalSearchParams<{ ws: string }>().ws) ?? "";
  const returnTo = safeReturnTo(useUnstableGlobalHref());
  const signedIn = session.state.status === "signed-in";
  const workspaces = useRemote(
    useMemo(
      () => (signedIn ? (api: OnlineClient) => api.myWorkspaces.listMine() : null),
      [signedIn],
    ),
  );
  const activeWorkspace =
    signedIn && workspaces.state._tag === "Ready"
      ? Option.getOrNull(Arr.findFirst(workspaces.state.value, (w) => w.slug === slug))
      : null;
  useRememberAndPreloadWorkspace(slug, activeWorkspace?.id ?? null);
  if (!signedIn) {
    const signInHref = hrefOf(
      returnTo === null ? { _tag: "SignIn" } : { _tag: "SignIn", returnTo },
    );
    return <Redirect href={signInHref} />;
  }
  return (
    <RemoteView
      state={workspaces.state}
      onRetry={workspaces.reload}
      loading={<ScreenSkeleton label={t("common.state.loading")} />}
    >
      {(all) => {
        const workspace = Option.getOrUndefined(Arr.findFirst(all, (w) => w.slug === slug));
        if (workspace === undefined)
          return (
            <Screen title={t("app.name")}>
              <EmptyState
                title={t("mobile.app.workspaceNotFound")}
                action={{ label: t("common.action.back"), onPress: () => router.replace("/") }}
              />
            </Screen>
          );
        return (
          <WorkspaceProvider workspace={workspace} workspaces={all} reload={workspaces.reload}>
            <WorkspaceTabs />
          </WorkspaceProvider>
        );
      }}
    </RemoteView>
  );
}
