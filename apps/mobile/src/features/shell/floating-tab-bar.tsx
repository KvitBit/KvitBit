import type { NativeTheme } from "@kvitbit/ui-port/theme";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  Banknote,
  Camera,
  Copy,
  FilePlus2,
  type LucideIcon,
  Plus,
  UserPlus,
  X,
} from "lucide-react-native";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { BackHandler, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useTheme } from "../../theme/theme-provider";
import type { IconComponent } from "../../ui/icon";
import { useOverlayObstruction } from "../../ui/overlay-obstruction";
import { cn } from "../../ui/styles";
import { Text } from "../../ui/text";
import { textStyle } from "../../ui/text-style";
import { space } from "../../ui/tokens";
import { useWorkspace } from "../../workspace/workspace-provider";
import {
  activeDockRoute,
  type CreateAction,
  type CreateActionId,
  createMenuActions,
  DOCK_GAP,
  DOCK_HEIGHT,
  type DockGeometry,
} from "./floating-tab-bar-model";
import { TabBarIcon, TabBarIndicator, TabBarLabel } from "./tab-bar-item";

/** The part of the tab navigator's `tabBar` props the dock uses. */
export interface DockNavigator {
  readonly state: {
    readonly index: number;
    readonly routes: ReadonlyArray<{ readonly key: string; readonly name: string }>;
  };
  readonly emitter: {
    readonly emit: (event: {
      readonly type: "tabPress";
      readonly target: string;
      readonly canPreventDefault: true;
    }) => { readonly defaultPrevented: boolean };
  };
  readonly navigateToTab: (routeKey: string) => void;
}

export interface DockTab {
  /** Tab route name (`index`, `documents`, …). */
  readonly route: string;
  readonly label: string;
  readonly icon: IconComponent;
  readonly badge?: { readonly count: number; readonly blocked: boolean } | undefined;
}

const CREATE_ICON: Readonly<Record<CreateActionId, LucideIcon>> = {
  newInvoice: FilePlus2,
  fromTemplate: Copy,
  snapReceipt: Camera,
  recordPayment: Banknote,
  addContact: UserPlus,
};

const CREATE_LABEL_KEY = {
  newInvoice: "shell.fab.newInvoice",
  fromTemplate: "shell.fab.fromTemplate",
  snapReceipt: "shell.fab.snapReceipt",
  recordPayment: "shell.fab.recordPayment",
  addContact: "dashboard.quick.addContact",
} as const satisfies Record<CreateActionId, string>;

/** Closes the Create menu on Android's hardware back while it is open. */
function useBackToClose(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [open, close]);
}

/**
 * Floating Split Dock: four destinations plus a Create ("+") button, drawn over
 * the tab scene. Screens reserve room for it through `TabBarClearance`.
 */
export function FloatingTabBar({
  state,
  emitter,
  navigateToTab,
  tabs,
  geometry,
}: DockNavigator & {
  readonly tabs: ReadonlyArray<DockTab>;
  readonly geometry: DockGeometry;
}) {
  const { workspace } = useWorkspace();
  useOverlayObstruction({ bottom: geometry.top, left: 0 });
  const actions = useMemo(() => createMenuActions(workspace), [workspace]);
  // The menu belongs to the tab it was opened on: any tab switch closes it for good.
  const [openOn, setOpenOn] = useState<number | null>(null);
  if (openOn !== null && openOn !== state.index) setOpenOn(null);
  const menuOpen = openOn === state.index && actions.length > 0;
  const closeMenu = useCallback(() => setOpenOn(null), []);
  useBackToClose(menuOpen, closeMenu);

  const focusedRoute = state.routes[state.index]?.name ?? "";
  const active = activeDockRoute({
    focused: focusedRoute,
    dockRoutes: Arr.map(tabs, (tab) => tab.route),
  });
  const pressTab = (route: string) => {
    setOpenOn(null);
    const target = Option.getOrUndefined(Arr.findFirst(state.routes, (r) => r.name === route));
    if (target === undefined) return;
    const event = emitter.emit({ type: "tabPress", target: target.key, canPreventDefault: true });
    if (route !== focusedRoute && !event.defaultPrevented) navigateToTab(target.key);
  };
  return (
    <FloatingTabBarView
      tabs={tabs}
      active={active}
      geometry={geometry}
      actions={actions}
      menuOpen={menuOpen}
      onPressTab={pressTab}
      onToggleMenu={() => setOpenOn(menuOpen ? null : state.index)}
      onCloseMenu={closeMenu}
      onPressAction={(action) => {
        setOpenOn(null);
        navigate(action.route);
      }}
    />
  );
}

export interface FloatingTabBarViewProps {
  readonly tabs: ReadonlyArray<DockTab>;
  /** Highlighted tab route. */
  readonly active: string;
  readonly geometry: DockGeometry;
  readonly actions: ReadonlyArray<CreateAction>;
  readonly menuOpen: boolean;
  readonly onPressTab: (route: string) => void;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onPressAction: (action: CreateAction) => void;
}

export function FloatingTabBarView(props: FloatingTabBarViewProps) {
  const theme = useTheme();
  const { t } = useI18n();
  const { geometry } = props;
  // Every layer is a direct child of the full-screen tab container: Android only
  // delivers touches inside a parent's bounds, so the menu must not overflow one.
  return (
    <>
      <DockFade height={geometry.top + space.md} color={theme.colors.surface} />
      {props.menuOpen && (
        <Pressable
          testID="create-menu-scrim"
          accessibilityRole="button"
          accessibilityLabel={t("common.action.close")}
          onPress={props.onCloseMenu}
          style={[StyleSheet.absoluteFill, { backgroundColor: `${theme.colors.scrim}66` }]}
        />
      )}
      {props.menuOpen && (
        <CreateMenu
          actions={props.actions}
          onPress={props.onPressAction}
          theme={theme}
          position={{ right: geometry.side, bottom: geometry.top + DOCK_GAP }}
        />
      )}
      <View
        testID="floating-tab-bar"
        pointerEvents="box-none"
        style={[styles.row, { left: geometry.side, right: geometry.side, bottom: geometry.bottom }]}
      >
        <View
          accessibilityRole="tablist"
          className="flex-1 flex-row rounded-panel border border-outline-variant bg-surface-container px-1 pt-1"
          style={styles.dock}
        >
          {Arr.map(props.tabs, (tab) => (
            <DockItem
              key={tab.route}
              tab={tab}
              focused={tab.route === props.active}
              theme={theme}
              onPress={() => props.onPressTab(tab.route)}
            />
          ))}
        </View>
        {props.actions.length > 0 && (
          <Pressable
            testID="create-menu-toggle"
            accessibilityRole="button"
            accessibilityLabel={props.menuOpen ? t("common.action.close") : t("shell.fab.label")}
            accessibilityState={{ expanded: props.menuOpen }}
            onPress={props.onToggleMenu}
            className="items-center justify-center rounded-panel bg-primary active:opacity-85"
            style={styles.create}
          >
            {props.menuOpen ? (
              <X size={24} color={theme.colors.onPrimary} strokeWidth={2.25} />
            ) : (
              <Plus size={24} color={theme.colors.onPrimary} strokeWidth={2.25} />
            )}
          </Pressable>
        )}
      </View>
    </>
  );
}

function DockItem({
  tab,
  focused,
  theme,
  onPress,
}: {
  readonly tab: DockTab;
  readonly focused: boolean;
  readonly theme: NativeTheme;
  readonly onPress: () => void;
}) {
  const { t } = useI18n();
  const badge = tab.badge !== undefined && tab.badge.count > 0 ? tab.badge : undefined;
  return (
    <Pressable
      testID={`dock-tab-${tab.route}`}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={
        badge === undefined
          ? tab.label
          : `${tab.label}, ${t("shell.captureQueue", { count: badge.count })}`
      }
      onPress={onPress}
      className="min-w-0 flex-1 items-center justify-center"
    >
      <View>
        <TabBarIcon icon={tab.icon} focused={focused} size={22} theme={theme} />
        {badge !== undefined && (
          <DockBadge count={badge.count} blocked={badge.blocked} theme={theme} />
        )}
      </View>
      <TabBarLabel label={tab.label} focused={focused} theme={theme} />
      <TabBarIndicator focused={focused} theme={theme} />
    </Pressable>
  );
}

function DockBadge({
  count,
  blocked,
  theme,
}: {
  readonly count: number;
  readonly blocked: boolean;
  readonly theme: NativeTheme;
}) {
  return (
    <View
      testID="dock-badge"
      className="absolute -top-1 right-1 h-4 min-w-4 items-center justify-center rounded-full px-1"
      style={{ backgroundColor: blocked ? theme.colors.error : theme.colors.primary }}
    >
      <RNText
        maxFontSizeMultiplier={1.3}
        style={[
          textStyle(theme.fonts.labelSmall),
          styles.badgeText,
          { color: blocked ? theme.colors.onError : theme.colors.onPrimary },
        ]}
      >
        {count > 99 ? "99+" : String(count)}
      </RNText>
    </View>
  );
}

function CreateMenu({
  actions,
  onPress,
  theme,
  position,
}: {
  readonly actions: ReadonlyArray<CreateAction>;
  readonly onPress: (action: CreateAction) => void;
  readonly theme: NativeTheme;
  readonly position: { readonly right: number; readonly bottom: number };
}) {
  const { t } = useI18n();
  return (
    <View
      testID="create-menu"
      accessibilityRole="menu"
      className="absolute min-w-56 max-w-xs overflow-hidden rounded-panel border border-outline-variant bg-surface-container"
      style={position}
    >
      {Arr.map(actions, (action, index) => {
        const Glyph = CREATE_ICON[action.id];
        return (
          <Pressable
            key={action.id}
            testID={`create-menu-${action.id}`}
            accessibilityRole="menuitem"
            onPress={() => onPress(action)}
            className={cn(
              "min-h-12 flex-row items-center gap-3 px-4 py-2 active:bg-surface-container-high",
              index > 0 && "border-t border-outline-variant",
            )}
          >
            <Glyph size={18} color={theme.colors.onSurfaceVariant} />
            <Text variant="bodyLarge" numberOfLines={2} className="shrink">
              {t(CREATE_LABEL_KEY[action.id])}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Fades scrolled content into the surface behind the dock instead of clipping it. */
function DockFade({ height, color }: { readonly height: number; readonly color: string }) {
  const id = useId();
  return (
    <View pointerEvents="none" style={[styles.fade, { height }]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color} stopOpacity={0} />
            <Stop offset="0.55" stopColor={color} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { position: "absolute", flexDirection: "row", gap: DOCK_GAP },
  dock: { minHeight: DOCK_HEIGHT },
  create: { width: DOCK_HEIGHT, minHeight: DOCK_HEIGHT },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  badgeText: { fontSize: 10, lineHeight: 14 },
});
