import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import { type NavSection, navLabelKey, type Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { usePathname } from "expo-router";
import {
  BarChart3,
  FileSpreadsheet,
  FileText,
  House,
  Receipt,
  Settings,
  Tag,
  User,
  Users,
} from "lucide-react-native";
import { Pressable, View } from "react-native";
import { SafeAreaView as RNSafeAreaView } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useTheme } from "../../theme/theme-provider";
import { Badge, type IconComponent, Text } from "../../ui";
import { cn } from "../../ui/styles";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useCaptureQueueSummary } from "../expenses/use-expense-capture";

const SafeAreaView = withUniwind(RNSafeAreaView);

interface NavEntry {
  readonly id: string;
  readonly section: NavSection;
  readonly icon: IconComponent;
  readonly pathSegment: string;
  readonly route: (ws: WorkspaceSlug) => Route;
}

const PRIMARY_ENTRIES: ReadonlyArray<NavEntry> = [
  {
    id: "dashboard",
    section: "dashboard",
    icon: House,
    pathSegment: "",
    route: (ws) => ({ _tag: "Dashboard", ws }),
  },
  {
    id: "documents",
    section: "documents",
    icon: FileText,
    pathSegment: "documents",
    route: (ws) => ({ _tag: "Documents", ws, query: {} }),
  },
  {
    id: "expenses",
    section: "expenses",
    icon: Receipt,
    pathSegment: "expenses",
    route: (ws) => ({ _tag: "Expenses", ws, query: {} }),
  },
  {
    id: "contacts",
    section: "contacts",
    icon: Users,
    pathSegment: "contacts",
    route: (ws) => ({ _tag: "Contacts", ws, query: {} }),
  },
];

const SECONDARY_ENTRIES: ReadonlyArray<NavEntry> = [
  {
    id: "templates",
    section: "templates",
    icon: FileSpreadsheet,
    pathSegment: "templates",
    route: (ws) => ({ _tag: "Templates", ws }),
  },
  {
    id: "price-list",
    section: "priceList",
    icon: Tag,
    pathSegment: "price-list",
    route: (ws) => ({ _tag: "PriceList", ws }),
  },
  {
    id: "reports",
    section: "reports",
    icon: BarChart3,
    pathSegment: "reports",
    route: (ws) => ({ _tag: "Reports", ws, report: "cashflow", period: "this_month" }),
  },
];

const SETTINGS_ENTRY: NavEntry = {
  id: "settings",
  section: "settings",
  icon: Settings,
  pathSegment: "settings",
  route: (ws) => ({ _tag: "Settings", ws, section: "issuingEntity" }),
};

const isActiveEntry = (pathname: string, ws: WorkspaceSlug, segment: string): boolean => {
  const base = `/w/${ws}`;
  if (segment === "") return pathname === base || pathname === `${base}/`;
  return pathname === `${base}/${segment}` || Str.startsWith(`${base}/${segment}/`)(pathname);
};

function RailItem({
  entry,
  active,
  badgeCount,
  hasBlocked,
  onPress,
}: {
  readonly entry: NavEntry;
  readonly active: boolean;
  readonly badgeCount?: number;
  readonly hasBlocked?: boolean;
  readonly onPress: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const Glyph = entry.icon;
  const label = t(navLabelKey(entry.section));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={cn(
        "min-h-12 w-full items-center justify-center gap-0.5 rounded-[4px] px-1 py-1.5",
        active ? "bg-primary-container" : "bg-transparent",
      )}
    >
      <View className="relative">
        <Glyph
          size={18}
          color={active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant}
        />
        {badgeCount !== undefined && badgeCount > 0 ? (
          <View className="absolute -top-1.5 -right-2.5">
            <Badge tone={hasBlocked === true ? "warning" : "info"} label={String(badgeCount)} />
          </View>
        ) : null}
      </View>
      <Text
        variant="labelSmall"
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
  badgeCount,
  hasBlocked,
  onPress,
}: {
  readonly entry: NavEntry;
  readonly active: boolean;
  readonly badgeCount?: number;
  readonly hasBlocked?: boolean;
  readonly onPress: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const Glyph = entry.icon;
  const label = t(navLabelKey(entry.section));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={cn(
        "min-h-10 w-full flex-row items-center gap-2.5 rounded-[4px] px-2.5 py-2",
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
      {badgeCount !== undefined && badgeCount > 0 ? (
        <Badge tone={hasBlocked === true ? "warning" : "info"} label={String(badgeCount)} />
      ) : null}
    </Pressable>
  );
}

interface NavPaneProps {
  readonly ws: WorkspaceSlug;
  readonly workspaceName: string;
  readonly pathname: string;
  readonly pendingCount: number;
  readonly hasBlocked: boolean;
}

const expensesBadge = (id: string, pendingCount: number, hasBlocked: boolean) =>
  id === "expenses" && pendingCount > 0 ? { badgeCount: pendingCount, hasBlocked } : {};

function NavigationRail({ ws, pathname, pendingCount, hasBlocked }: NavPaneProps) {
  return (
    <SafeAreaView
      edges={["top", "left", "bottom"]}
      className="w-20 border-r border-outline-variant bg-surface-container-low px-1.5 py-3"
    >
      <View className="flex-1 gap-1">
        {Arr.map([...PRIMARY_ENTRIES, ...SECONDARY_ENTRIES], (entry) => (
          <RailItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => navigate(entry.route(ws))}
            {...expensesBadge(entry.id, pendingCount, hasBlocked)}
          />
        ))}
      </View>
      <RailItem
        entry={SETTINGS_ENTRY}
        active={isActiveEntry(pathname, ws, SETTINGS_ENTRY.pathSegment)}
        onPress={() => navigate(SETTINGS_ENTRY.route(ws))}
      />
    </SafeAreaView>
  );
}

function NavigationDrawer({ ws, workspaceName, pathname, pendingCount, hasBlocked }: NavPaneProps) {
  const { local } = useI18n();
  const theme = useTheme();
  return (
    <SafeAreaView
      edges={["top", "left", "bottom"]}
      className="w-[220px] border-r border-outline-variant bg-surface-container-low px-3 py-3"
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => navigate({ _tag: "More", ws })}
        className="mb-3 rounded-[4px] border border-outline-variant bg-surface-container px-2.5 py-2"
      >
        <Text variant="titleSmall" numberOfLines={1}>
          {workspaceName}
        </Text>
      </Pressable>
      <View className="flex-1 gap-0.5">
        {Arr.map(PRIMARY_ENTRIES, (entry) => (
          <DrawerItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => navigate(entry.route(ws))}
            {...expensesBadge(entry.id, pendingCount, hasBlocked)}
          />
        ))}
        <View className="my-2 border-t border-outline-variant" />
        {Arr.map(SECONDARY_ENTRIES, (entry) => (
          <DrawerItem
            key={entry.id}
            entry={entry}
            active={isActiveEntry(pathname, ws, entry.pathSegment)}
            onPress={() => navigate(entry.route(ws))}
          />
        ))}
      </View>
      <View className="gap-0.5 border-t border-outline-variant pt-2">
        <DrawerItem
          entry={SETTINGS_ENTRY}
          active={isActiveEntry(pathname, ws, SETTINGS_ENTRY.pathSegment)}
          onPress={() => navigate(SETTINGS_ENTRY.route(ws))}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => navigate({ _tag: "Account", tab: "profile" })}
          className="min-h-10 w-full flex-row items-center gap-2.5 rounded-[4px] px-2.5 py-2"
        >
          <User size={17} color={theme.colors.onSurfaceVariant} />
          <Text variant="labelMedium" color="onSurfaceVariant" numberOfLines={1}>
            {local({ cs: "Účet", en: "Account" })}
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

export function AdaptiveWorkspaceNav({ mode }: { readonly mode: "rail" | "drawer" }) {
  const { workspace } = useWorkspace();
  const pathname = usePathname();
  const captureSummary = useCaptureQueueSummary();
  const paneProps: NavPaneProps = {
    ws: workspace.slug,
    workspaceName: workspace.name,
    pathname,
    pendingCount: captureSummary.pendingCount,
    hasBlocked: captureSummary.hasBlocked,
  };
  return mode === "rail" ? <NavigationRail {...paneProps} /> : <NavigationDrawer {...paneProps} />;
}
