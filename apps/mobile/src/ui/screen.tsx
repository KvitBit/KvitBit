import { router } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import type { ReactNode } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView as RNSafeAreaView } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { useI18n } from "../i18n/i18n-provider";
import { IconButton } from "./button";
import { cn } from "./styles";
import { useTabBarClearance } from "./tab-bar-clearance";
import { Text } from "./text";

const SafeAreaView = withUniwind(RNSafeAreaView);

export interface ScreenProps {
  readonly title?: string;
  /** Shows a back arrow: `true` uses router.back(), a function overrides it. */
  readonly back?: boolean | (() => void);
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  /** Pull to refresh; scroll screens only. */
  readonly onRefresh?: () => void;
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

export function AppBar(props: {
  readonly title?: string | undefined;
  readonly back?: ScreenProps["back"] | undefined;
  readonly actions?: ReactNode;
}) {
  const { t } = useI18n();
  const onBack =
    props.back === undefined || props.back === false
      ? undefined
      : props.back === true
        ? () => (router.canGoBack() ? router.back() : router.replace("/"))
        : props.back;
  return (
    <View className="min-h-16 flex-row items-center bg-surface px-1">
      {onBack !== undefined && (
        <IconButton icon={ArrowLeft} label={t("common.action.back")} onPress={onBack} />
      )}
      <Text
        variant="titleLarge"
        accessibilityRole="header"
        numberOfLines={1}
        className="mx-3 flex-1"
      >
        {props.title ?? ""}
      </Text>
      <View className="flex-row items-center">{props.actions}</View>
    </View>
  );
}

export function Screen(props: ScreenProps) {
  const verticalAlign = props.verticalAlign ?? "top";
  // The floating tab dock covers the bottom: the footer, else the content, makes room for it.
  const clearance = useTabBarClearance();
  const dockPad = clearance > 0 ? { paddingBottom: clearance } : undefined;
  const contentPad = props.footer === undefined ? dockPad : undefined;
  // The dock's clearance already covers the bottom inset.
  const edges =
    verticalAlign === "top" || clearance > 0
      ? (["top", "left", "right"] as const)
      : (["top", "bottom", "left", "right"] as const);
  const body =
    props.scroll === false ? (
      <View className="flex-1" style={contentPad}>
        {props.children}
      </View>
    ) : (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName={SCROLL_CONTENT_CLASS[verticalAlign]}
        contentContainerStyle={contentPad}
        refreshControl={
          props.onRefresh === undefined ? undefined : (
            <RefreshControl refreshing={props.refreshing === true} onRefresh={props.onRefresh} />
          )
        }
      >
        <View
          className={cn(
            "w-full gap-4",
            MAX_WIDTH_CLASS[props.maxWidth ?? "wide"],
            verticalAlign === "fill" && "grow",
          )}
        >
          {props.children}
        </View>
      </ScrollView>
    );
  return (
    <SafeAreaView edges={edges} className="relative flex-1 bg-surface">
      {props.background ?? null}
      {!(props.title === undefined && props.back === undefined) && (
        <AppBar title={props.title} back={props.back} actions={props.actions} />
      )}
      {body}
      {props.footer !== undefined && (
        <View
          className="flex-row justify-end gap-2 border-t border-outline-variant bg-surface p-3"
          style={dockPad}
        >
          {props.footer}
        </View>
      )}
    </SafeAreaView>
  );
}
