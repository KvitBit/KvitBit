import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import { MOBILE_NAV, type NavSection, navLabelKey } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Redirect, router, Tabs, useLocalSearchParams, useUnstableGlobalHref } from "expo-router";
import { FileText, House, Menu, Receipt, Users } from "lucide-react-native";
import { useEffect, useMemo } from "react";
import { View } from "react-native";
import { ExpenseCaptureRuntime } from "../../../src/features/expenses/expense-capture-runtime";
import { useCaptureQueueSummary } from "../../../src/features/expenses/use-expense-capture";
import { AdaptiveWorkspaceNav } from "../../../src/features/shell/adaptive-nav";
import { TabBarIcon, TabBarLabel } from "../../../src/features/shell/tab-bar-item";
import { forkFeatureEffect } from "../../../src/features/ui-effect";
import { useI18n } from "../../../src/i18n/i18n-provider";
import { safeReturnTo } from "../../../src/navigation/return-to";
import { hrefOf, param } from "../../../src/navigation/routes";
import { useRemote } from "../../../src/runtime/api-runtime";
import { useSession } from "../../../src/session/session-provider";
import { useTheme } from "../../../src/theme/theme-provider";
import type { IconComponent } from "../../../src/ui/icon";
import { useWindowSizeClass } from "../../../src/ui/layout";
import { RemoteView } from "../../../src/ui/remote-view";
import { Screen } from "../../../src/ui/screen";
import { ScreenSkeleton } from "../../../src/ui/skeleton";
import { EmptyState } from "../../../src/ui/surface";
import { lastWorkspace } from "../../../src/workspace/last-workspace";
import { WorkspaceProvider } from "../../../src/workspace/workspace-provider";

/** Tab route per mobile navigation section (screen 06); the rest are hidden tab routes. */
const TAB_ROUTE: Readonly<Partial<Record<NavSection, string>>> = {
  dashboard: "index",
  documents: "documents",
  expenses: "expenses",
  contacts: "contacts",
  more: "more",
};
const TAB_ICON: Readonly<Partial<Record<NavSection, IconComponent>>> = {
  dashboard: House,
  documents: FileText,
  expenses: Receipt,
  contacts: Users,
  more: Menu,
};
const HIDDEN = ["templates", "price-list", "reports", "settings", "account"] as const;

export function WorkspaceTabs() {
  const theme = useTheme();
  const { t } = useI18n();
  const captureSummary = useCaptureQueueSummary();
  const { isWide, isExpanded } = useWindowSizeClass();
  return (
    <View className={isWide ? "flex-1 flex-row bg-surface" : "flex-1 bg-surface"}>
      <ExpenseCaptureRuntime />
      {isWide && <AdaptiveWorkspaceNav mode={isExpanded ? "drawer" : "rail"} />}
      <View className="min-w-0 flex-1">
        <Tabs
          backBehavior="history"
          screenOptions={{
            headerShown: false,
            sceneStyle: { backgroundColor: theme.colors.surface },
            tabBarActiveTintColor: theme.colors.onSurface,
            tabBarInactiveTintColor: theme.colors.onSurfaceVariant,
            tabBarStyle: isWide
              ? { display: "none" }
              : {
                  backgroundColor: theme.colors.surfaceContainer,
                  borderTopColor: theme.colors.outlineVariant,
                  minHeight: 68,
                  paddingTop: 6,
                },
          }}
        >
          {Arr.map(MOBILE_NAV, (section) => {
            const name = TAB_ROUTE[section];
            const Glyph = TAB_ICON[section];
            if (name === undefined || Glyph === undefined) return null;
            const badge =
              section === "expenses" && captureSummary.pendingCount > 0
                ? {
                    tabBarBadge: captureSummary.pendingCount,
                    tabBarBadgeStyle: {
                      backgroundColor: captureSummary.hasBlocked
                        ? theme.colors.error
                        : theme.colors.primary,
                      color: captureSummary.hasBlocked
                        ? theme.colors.onError
                        : theme.colors.onPrimary,
                    },
                  }
                : {};
            const label = t(navLabelKey(section));
            return (
              <Tabs.Screen
                key={section}
                name={name}
                options={{
                  title: label,
                  tabBarIcon: ({ focused, size }) => (
                    <TabBarIcon icon={Glyph} focused={focused} size={size} theme={theme} />
                  ),
                  tabBarLabel: ({ focused }) => (
                    <TabBarLabel label={label} focused={focused} theme={theme} />
                  ),
                  ...badge,
                }}
              />
            );
          })}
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
    </View>
  );
}

export default function WorkspaceLayout() {
  const session = useSession();
  const { t, local } = useI18n();
  const slug = param(useLocalSearchParams<{ ws: string }>().ws) ?? "";
  const returnTo = safeReturnTo(useUnstableGlobalHref());
  const signedIn = session.state.status === "signed-in";
  const workspaces = useRemote(
    useMemo(
      () => (signedIn ? (api: KvitbitApiClient) => api.myWorkspaces.listMine() : null),
      [signedIn],
    ),
  );
  const isMember =
    signedIn &&
    workspaces.state._tag === "Ready" &&
    Arr.some(workspaces.state.value, (w) => w.slug === slug);
  useEffect(() => {
    if (isMember) forkFeatureEffect(Effect.promise(() => lastWorkspace.write(slug)));
  }, [isMember, slug]);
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
                title={local({
                  cs: "Workspace nenalezen",
                  en: "Workspace not found",
                  pl: "Nie znaleziono przestrzeni roboczej",
                  sk: "Pracovný priestor sa nenašiel",
                  uk: "Робочий простір не знайдено",
                  vi: "Không tìm thấy không gian làm việc",
                })}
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
