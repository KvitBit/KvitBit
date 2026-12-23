import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import type { SyncStatus } from "@kvitbit/ui-port/local";
import { type NavSection, navLabelKey } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { usePathname } from "expo-router";
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down";
import BarChart3 from "lucide-react-native/icons/chart-column";
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet";
import FileText from "lucide-react-native/icons/file-text";
import House from "lucide-react-native/icons/house";
import Receipt from "lucide-react-native/icons/receipt";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Settings from "lucide-react-native/icons/settings";
import Tag from "lucide-react-native/icons/tag";
import User from "lucide-react-native/icons/user";
import Users from "lucide-react-native/icons/users";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useCaptureQueueSummary } from "../features/expenses/use-expense-capture";
import { type SyncBadge, syncBadge } from "../features/sync/sync-model";
import { type I18n, useI18n } from "../i18n/i18n-provider";
import {
  navigate,
  openWorkspaceAccount,
  openWorkspaceSettings,
  openWorkspaceSync,
} from "../navigation/routes";
import { useTheme } from "../theme/theme-provider";
import { Badge, type BadgeTone, type IconComponent, SafeAreaView, Text } from "../ui";
import { useOverlayObstruction } from "../ui/overlay-obstruction";
import { cn } from "../ui/styles";
import { useWorkspace } from "../workspace/workspace-provider";

interface NavEntry {
  readonly id: string;
  readonly section: NavSection | "account" | "sync";
  readonly icon: IconComponent;
  readonly pathSegment: string;
  readonly onPress: (ws: WorkspaceSlug) => void;
}

const PRIMARY_ENTRIES: ReadonlyArray<NavEntry> = [
  {
    id: "dashboard",
    section: "dashboard",
    icon: House,
    pathSegment: "",
    onPress: (ws) => navigate({ _tag: "Dashboard", ws }),
  },
  {
    id: "documents",
    section: "documents",
    icon: FileText,
    pathSegment: "documents",
    onPress: (ws) => navigate({ _tag: "Documents", ws, query: {} }),
  },
  {
    id: "expenses",
    section: "expenses",
    icon: Receipt,
    pathSegment: "expenses",
    onPress: (ws) => navigate({ _tag: "Expenses", ws, query: {} }),
  },
  {
    id: "bank-movements",
    section: "bankMovements",
    icon: ArrowUpDown,
    pathSegment: "bank-movements",
    onPress: (ws) => navigate({ _tag: "BankMovements", ws, query: {} }),
  },
  {
    id: "contacts",
    section: "contacts",
    icon: Users,
    pathSegment: "contacts",
    onPress: (ws) => navigate({ _tag: "Contacts", ws, query: {} }),
  },
];

const SECONDARY_ENTRIES: ReadonlyArray<NavEntry> = [
  {
    id: "templates",
    section: "templates",
    icon: FileSpreadsheet,
    pathSegment: "templates",
    onPress: (ws) => navigate({ _tag: "Templates", ws }),
  },
  {
    id: "price-list",
    section: "priceList",
    icon: Tag,
    pathSegment: "price-list",
    onPress: (ws) => navigate({ _tag: "PriceList", ws }),
  },
  {
    id: "reports",
    section: "reports",
    icon: BarChart3,
    pathSegment: "reports",
    onPress: (ws) => navigate({ _tag: "Reports", ws, report: "cashflow", period: "this_month" }),
  },
];

const SETTINGS_ENTRY: NavEntry = {
  id: "settings",
  section: "settings",
  icon: Settings,
  pathSegment: "settings",
  onPress: (ws) => openWorkspaceSettings({ ws }),
};

const ACCOUNT_ENTRY: NavEntry = {
  id: "account",
  section: "account",
  icon: User,
  pathSegment: "account",
  onPress: (ws) => openWorkspaceAccount({ ws }),
};

const SYNC_ENTRY: NavEntry = {
  id: "sync",
  section: "sync",
  icon: RefreshCw,
  pathSegment: "sync",
  onPress: (ws) => openWorkspaceSync({ ws }),
};

const entryLabel = (section: NavEntry["section"], t: I18n["t"]): string => {
  if (section === "account") return t("account.title");
  return section === "sync" ? t("mobile.sync.title") : t(navLabelKey(section));
};

/** A count in a reserved, absolutely placed slot: showing it never moves the nav items. */
interface NavBadge {
  readonly count: number;
  readonly tone: BadgeTone;
}

const isActiveEntry = (pathname: string, ws: WorkspaceSlug, segment: string): boolean => {
  const base = `/w/${ws}`;
  if (segment === "") return pathname === base || pathname === `${base}/`;
  return pathname === `${base}/${segment}` || Str.startsWith(`${base}/${segment}/`)(pathname);
};

function RailItem({
  entry,
  active,
  badge,
  onPress,
}: {
  readonly entry: NavEntry;
  readonly active: boolean;
  readonly badge?: NavBadge | undefined;
  readonly onPress: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const Glyph = entry.icon;
  const label = entryLabel(entry.section, t);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={cn(
        "min-h-12 w-full items-center justify-center gap-0.5 rounded-sm px-1 py-1.5",
        active ? "bg-primary-container" : "bg-transparent",
      )}
    >
      <View className="relative">
        <Glyph
          size={18}
          color={active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant}
        />
        {badge !== undefined && badge.count > 0 && (
          <View className="absolute -top-1.5 -right-2.5" testID={`nav-badge-${entry.id}`}>
            <Badge tone={badge.tone} label={String(badge.count)} />
          </View>
        )}
      </View>
      <Text
        variant="labelMedium"
        color={active ? "onPrimaryContainer" : "onSurfaceVariant"}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function DrawerItem({
  entry,
  active,
  badge,
  onPress,
}: {
  readonly entry: NavEntry;
  readonly active: boolean;
  readonly badge?: NavBadge | undefined;
  readonly onPress: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const Glyph = entry.icon;
  const label = entryLabel(entry.section, t);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={cn(
        "min-h-12 w-full flex-row items-center gap-2.5 rounded-sm px-2.5 py-2",
        active ? "bg-primary-container" : "bg-transparent",
      )}
    >
      <Glyph
        size={17}
        color={active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant}
      />
      <Text
        variant="labelMedium"
        color={active ? "onPrimaryContainer" : "onSurfaceVariant"}
        numberOfLines={1}
        className="flex-1"
      >
        {label}
      </Text>
      {/* The trailing slot is always laid out, so a count never shifts the label. */}
      <View className="min-w-6 items-end" testID={`nav-badge-slot-${entry.id}`}>
        {badge !== undefined && badge.count > 0 && (
          <Badge tone={badge.tone} label={String(badge.count)} />
        )}
      </View>
    </Pressable>
  );
}

interface NavPaneProps {
  readonly ws: WorkspaceSlug;
  readonly workspaceName: string;
  readonly pathname: string;
  readonly pendingCount: number;
  readonly hasBlocked: boolean;
  readonly sync: SyncBadge | undefined;
}

const expensesBadge = (id: string, pendingCount: number, hasBlocked: boolean) =>
  id === "expenses" && pendingCount > 0
    ? { badge: { count: pendingCount, tone: hasBlocked ? "warning" : "info" } as const }
    : {};

const syncNavBadge = (sync: SyncBadge | undefined): NavBadge | undefined =>
  sync === undefined ? undefined : { count: sync.count, tone: sync.blocked ? "danger" : "info" };

function NavigationRail({ ws, pathname, pendingCount, hasBlocked, sync }: NavPaneProps) {
  return (
    <View className="w-20 flex-1 px-1.5 py-3">
      <ScrollView className="flex-1" contentContainerClassName="gap-1">
        {Arr.map([...PRIMARY_ENTRIES, ...SECONDARY_ENTRIES], (entry) => (
          <RailItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => entry.onPress(ws)}
            {...expensesBadge(entry.id, pendingCount, hasBlocked)}
          />
        ))}
      </ScrollView>
      <RailItem
        entry={SYNC_ENTRY}
        active={isActiveEntry(pathname, ws, SYNC_ENTRY.pathSegment)}
        onPress={() => SYNC_ENTRY.onPress(ws)}
        badge={syncNavBadge(sync)}
      />
      <RailItem
        entry={SETTINGS_ENTRY}
        active={isActiveEntry(pathname, ws, SETTINGS_ENTRY.pathSegment)}
        onPress={() => SETTINGS_ENTRY.onPress(ws)}
      />
      <RailItem
        entry={ACCOUNT_ENTRY}
        active={isActiveEntry(pathname, ws, ACCOUNT_ENTRY.pathSegment)}
        onPress={() => ACCOUNT_ENTRY.onPress(ws)}
      />
    </View>
  );
}

function NavigationDrawer({
  ws,
  workspaceName,
  pathname,
  pendingCount,
  hasBlocked,
  sync,
}: NavPaneProps) {
  return (
    <View className="w-55 flex-1 px-3 py-3">
      <Pressable
        accessibilityRole="button"
        onPress={() => navigate({ _tag: "More", ws })}
        className="mb-3 min-h-12 justify-center rounded-sm border border-outline-variant bg-surface-container px-2.5 py-2"
      >
        <Text variant="titleSmall" numberOfLines={1}>
          {workspaceName}
        </Text>
      </Pressable>
      <ScrollView className="flex-1" contentContainerClassName="gap-0.5">
        {Arr.map(PRIMARY_ENTRIES, (entry) => (
          <DrawerItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => entry.onPress(ws)}
            {...expensesBadge(entry.id, pendingCount, hasBlocked)}
          />
        ))}
        <View className="my-2 border-t border-outline-variant" />
        {Arr.map(SECONDARY_ENTRIES, (entry) => (
          <DrawerItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => entry.onPress(ws)}
          />
        ))}
      </ScrollView>
      <View className="gap-0.5 border-t border-outline-variant pt-2">
        <DrawerItem
          entry={SYNC_ENTRY}
          active={isActiveEntry(pathname, ws, SYNC_ENTRY.pathSegment)}
          onPress={() => SYNC_ENTRY.onPress(ws)}
          badge={syncNavBadge(sync)}
        />
        <DrawerItem
          entry={SETTINGS_ENTRY}
          active={isActiveEntry(pathname, ws, SETTINGS_ENTRY.pathSegment)}
          onPress={() => SETTINGS_ENTRY.onPress(ws)}
        />
        <DrawerItem
          entry={ACCOUNT_ENTRY}
          active={isActiveEntry(pathname, ws, ACCOUNT_ENTRY.pathSegment)}
          onPress={() => ACCOUNT_ENTRY.onPress(ws)}
        />
      </View>
    </View>
  );
}

export function AdaptiveWorkspaceNav({
  mode,
  syncStatus = null,
}: {
  readonly mode: "rail" | "drawer";
  readonly syncStatus?: SyncStatus | null;
}) {
  const { workspace } = useWorkspace();
  const pathname = usePathname();
  const captureSummary = useCaptureQueueSummary();
  const paneProps: NavPaneProps = {
    ws: workspace.slug,
    workspaceName: workspace.name,
    pathname,
    pendingCount: captureSummary.pendingCount,
    hasBlocked: captureSummary.hasBlocked,
    sync: syncBadge(syncStatus),
  };
  const [width, setWidth] = useState(0);
  useOverlayObstruction({ bottom: 0, left: width });
  // The pane grows by the left inset instead of squeezing its fixed-width content behind a cutout.
  return (
    <SafeAreaView
      edges={["top", "left", "bottom"]}
      surface="navPane"
      className="shrink-0"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {mode === "rail" ? <NavigationRail {...paneProps} /> : <NavigationDrawer {...paneProps} />}
    </SafeAreaView>
  );
}
