import * as Arr from "effect/Array";
import { router } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import * as React from "react";
import { type ReactNode, useContext, useState, useSyncExternalStore } from "react";
import { RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { WorkspaceContext } from "../workspace/workspace-context";
import { IconButton } from "./button";
import { useKeyboardInset } from "./keyboard";
import { KeyboardAwareScrollView } from "./keyboard-scroll-view";
import { useWindowSizeClass } from "./layout";
import { useOverlayObstruction } from "./overlay-obstruction";
import { SafeAreaView } from "./safe-area";
import {
  createScreenHeaderActionsSlot,
  hasActionNode,
  type ScreenHeaderActionEntry,
  ScreenHeaderActionsContext,
  type ScreenHeaderActionsSlot,
  ScreenTitleContext,
} from "./screen-title-context";
import { cn } from "./styles";
import { Banner } from "./surface";
import { useTabBarClearance } from "./tab-bar-clearance";
import { Text } from "./text";
import { space } from "./tokens";
import { usePullRefresh } from "./use-pull-refresh";

export interface ScreenProps {
  readonly title?: string;
  /**
   * Shows a back arrow: `true` uses router.back(), `"compact-only"` hides it beside the wide
   * workspace nav (for top-level index screens), and a function overrides it.
   */
  readonly back?: boolean | "compact-only" | (() => void);
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  /** Pull to refresh; scroll screens only. */
  readonly onRefresh?: () => void;
  /** Whether the read is busy, including automatic loads. Only a pull displays the spinner. */
  readonly refreshing?: boolean;
  /** Pinned under the content (form actions). */
  readonly footer?: ReactNode;
  /** false for screens that host their own FlatList. */
  readonly scroll?: boolean;
  /** Container width on wide screens: "wide" (1280dp, default), "default" (1040dp), or "narrow" (460dp for auth). */
  readonly maxWidth?: "narrow" | "default" | "wide";
  /** Vertical layout inside the scroll viewport: top-aligned (default), centered, or stretched to fill height. */
  readonly verticalAlign?: "top" | "center" | "fill";
  /** Non-interactive background layer rendered behind the screen content. */
  readonly background?: ReactNode;
}

const MAX_WIDTH_CLASS = {
  narrow: "max-w-md",
  default: "max-w-5xl",
  wide: "max-w-7xl",
} as const;

const SCROLL_CONTENT_CLASS = {
  top: "items-center p-4 pb-8",
  center: "grow items-center justify-center p-4",
  fill: "grow items-center p-4",
} as const;

const resolveBackHandler = (
  back: ScreenProps["back"] | undefined,
  isWide: boolean,
): (() => void) | undefined => {
  const resolved = back === "compact-only" ? !isWide : back;
  if (resolved === undefined || resolved === false) return undefined;
  if (resolved === true) return () => (router.canGoBack() ? router.back() : router.replace("/"));
  return resolved;
};

const EMPTY_HEADER_ACTIONS: ReadonlyArray<ScreenHeaderActionEntry> = [];
const noopSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY_HEADER_ACTIONS;

function AppBarActions(props: {
  readonly actions?: ReactNode;
  readonly slot?: ScreenHeaderActionsSlot | undefined;
}) {
  const hoisted = useSyncExternalStore(
    props.slot?.subscribe ?? noopSubscribe,
    props.slot?.getSnapshot ?? emptySnapshot,
    props.slot?.getSnapshot ?? emptySnapshot,
  );
  const hasStatic = hasActionNode(props.actions);
  const hasHoisted = hoisted.length > 0;
  if (!(hasStatic || hasHoisted)) return null;
  // Hoisted actions are labeled buttons; pr-3 (12dp) + AppBar px-1 (4dp) aligns them with ScreenBody p-4 (16dp).
  return (
    <View
      testID="app-bar-actions"
      className={cn(
        "ml-auto flex-row items-center",
        hasHoisted && (hasStatic ? "gap-1" : "gap-2 pr-3"),
      )}
    >
      {Arr.map(hoisted, (entry) => (
        <React.Fragment key={entry.id}>{entry.node}</React.Fragment>
      ))}
      {props.actions}
    </View>
  );
}

export function AppBar(props: {
  readonly title?: string | undefined;
  readonly back?: ScreenProps["back"] | undefined;
  readonly actions?: ReactNode;
  readonly slot?: ScreenHeaderActionsSlot | undefined;
}) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const onBack = resolveBackHandler(props.back, isWide);
  return (
    <View
      testID="app-bar"
      className="min-h-16 flex-row flex-wrap content-center items-center justify-between gap-x-2 gap-y-1 bg-surface px-1 py-1"
    >
      <View className="min-w-36 flex-1 flex-row items-center">
        {onBack !== undefined && (
          <IconButton icon={ArrowLeft} label={t("common.action.back")} onPress={onBack} />
        )}
        <Text
          variant="titleLarge"
          accessibilityRole="header"
          numberOfLines={1}
          className={cn("flex-1", onBack !== undefined ? "ml-1 mr-2" : "mx-3")}
        >
          {props.title ?? ""}
        </Text>
      </View>
      <AppBarActions actions={props.actions} slot={props.slot} />
    </View>
  );
}

// Base bottom padding; keep in step with the footer's p-3 and SCROLL_CONTENT_CLASS's pb-8 / p-4.
const FOOTER_PAD = space.md;
const CONTENT_PAD = { top: space.xxl, center: space.lg, fill: space.lg } as const;

/**
 * Docked, the dock's clearance already covers the system bar. Undocked (wide layout, keyboard up,
 * outside the workspace tabs), content ends `base` dp above the system bar and may scroll under it.
 */
const contentBottomPad = (clearance: number, inset: number, base: number) => ({
  paddingBottom: clearance > 0 ? clearance : inset + base,
});

/**
 * Keeps the gap below footer actions equal to the footer's top padding (`FOOTER_PAD`),
 * measured above the dock when docked or above the bottom system inset when undocked.
 */
const footerBottomPad = (dockTop: number, inset: number) => ({
  paddingBottom: (dockTop > 0 ? dockTop : inset) + FOOTER_PAD,
});

export function Screen(props: ScreenProps) {
  const { t } = useI18n();
  const workspaceCtx = useContext(WorkspaceContext);
  const closedBanner =
    workspaceCtx?.workspace.closed === true ? (
      <Banner tone="warning" text={t("shell.closedWorkspace")} />
    ) : null;
  const [headerActions] = useState(createScreenHeaderActionsSlot);
  const hasAppBar = !(props.title === undefined && props.back === undefined);
  const verticalAlign = props.verticalAlign ?? "top";
  const tabBar = useTabBarClearance();
  const inset = useSafeAreaInsets().bottom;
  const keyboardInset = useKeyboardInset();
  const contentBase = props.scroll === false ? 0 : CONTENT_PAD[verticalAlign];
  // When the keyboard is up, the outer container already ends above the keyboard and system bar.
  const effectiveInset = keyboardInset > 0 ? 0 : inset;
  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="relative flex-1 bg-surface"
      style={keyboardInset > 0 ? { paddingBottom: keyboardInset } : undefined}
    >
      {props.background ?? null}
      {hasAppBar && (
        <AppBar
          title={props.title}
          back={props.back}
          actions={props.actions}
          slot={headerActions}
        />
      )}
      <ScreenTitleContext value={props.title}>
        <ScreenHeaderActionsContext value={hasAppBar ? headerActions : undefined}>
          <ScreenBody
            {...props}
            closedBanner={closedBanner}
            verticalAlign={verticalAlign}
            keyboardInset={keyboardInset}
            pad={
              props.footer === undefined
                ? contentBottomPad(tabBar.content, effectiveInset, contentBase)
                : undefined
            }
          />
        </ScreenHeaderActionsContext>
      </ScreenTitleContext>
      {props.footer !== undefined && (
        <ScreenFooter pad={footerBottomPad(tabBar.dockTop, effectiveInset)}>
          {props.footer}
        </ScreenFooter>
      )}
    </SafeAreaView>
  );
}

function ScreenBody(
  props: ScreenProps & {
    readonly closedBanner: ReactNode;
    readonly verticalAlign: NonNullable<ScreenProps["verticalAlign"]>;
    readonly keyboardInset: number;
    readonly pad: { readonly paddingBottom: number } | undefined;
  },
) {
  const refresh = usePullRefresh(props);
  // A self-scrolling list ends above the system bar here; it does not scroll under it.
  if (props.scroll === false) {
    return (
      <View className="flex-1" style={props.pad}>
        {props.closedBanner !== null && <View className="px-4 pt-3">{props.closedBanner}</View>}
        {props.children}
      </View>
    );
  }
  return (
    <KeyboardAwareScrollView
      keyboardInset={props.keyboardInset}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName={SCROLL_CONTENT_CLASS[props.verticalAlign]}
      contentContainerStyle={props.pad}
      refreshControl={props.onRefresh === undefined ? undefined : <RefreshControl {...refresh} />}
    >
      <View
        className={cn(
          "w-full gap-4",
          MAX_WIDTH_CLASS[props.maxWidth ?? "wide"],
          props.verticalAlign === "fill" && "grow",
        )}
      >
        {props.closedBanner}
        {props.children}
      </View>
    </KeyboardAwareScrollView>
  );
}

/** Pinned form actions. While its screen is focused, bottom toasts and banners stay above it. */
function ScreenFooter(props: {
  readonly children: ReactNode;
  readonly pad: { readonly paddingBottom: number };
}) {
  const [height, setHeight] = useState(0);
  // The screen ends at the window bottom, so the footer reaches up by its own height.
  useOverlayObstruction({ bottom: height, left: 0 });
  return (
    <View
      className="flex-row justify-end gap-2 border-t border-outline-variant bg-surface p-3"
      style={props.pad}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    >
      {props.children}
    </View>
  );
}
