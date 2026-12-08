import { router, useFocusEffect } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { type ReactNode, useCallback, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView as RNSafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { useI18n } from "../i18n/i18n-provider";
import { IconButton } from "./button";
import { useReportObstruction } from "./overlay-context";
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

// Base bottom padding: the footer's p-3, and the scroll content's pb-8 or p-4 per alignment.
const FOOTER_PAD = 12;
const CONTENT_PAD = { top: 32, center: 16, fill: 16 } as const;

/**
 * Docked, the dock's clearance already covers the system bar. Undocked (wide layout, keyboard up,
 * outside the workspace tabs), content ends `base` dp above the system bar and may scroll under it.
 */
const bottomPad = (clearance: number, inset: number, base: number) => ({
  paddingBottom: clearance > 0 ? clearance : inset + base,
});

export function Screen(props: ScreenProps) {
  const verticalAlign = props.verticalAlign ?? "top";
  const clearance = useTabBarClearance();
  const inset = useSafeAreaInsets().bottom;
  const contentBase = props.scroll === false ? 0 : CONTENT_PAD[verticalAlign];
  return (
    <SafeAreaView edges={["top", "left", "right"]} className="relative flex-1 bg-surface">
      {props.background ?? null}
      {!(props.title === undefined && props.back === undefined) && (
        <AppBar title={props.title} back={props.back} actions={props.actions} />
      )}
      <ScreenBody
        {...props}
        verticalAlign={verticalAlign}
        pad={props.footer === undefined ? bottomPad(clearance, inset, contentBase) : undefined}
      />
      {props.footer !== undefined && (
        <ScreenFooter pad={bottomPad(clearance, inset, FOOTER_PAD)}>{props.footer}</ScreenFooter>
      )}
    </SafeAreaView>
  );
}

function ScreenBody(
  props: ScreenProps & {
    readonly verticalAlign: NonNullable<ScreenProps["verticalAlign"]>;
    readonly pad: { readonly paddingBottom: number } | undefined;
  },
) {
  if (props.scroll === false) {
    return (
      <View className="flex-1" style={props.pad}>
        {props.children}
      </View>
    );
  }
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerClassName={SCROLL_CONTENT_CLASS[props.verticalAlign]}
      contentContainerStyle={props.pad}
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
          props.verticalAlign === "fill" && "grow",
        )}
      >
        {props.children}
      </View>
    </ScrollView>
  );
}

/** Pinned form actions. While its screen is focused, bottom toasts and banners stay above it. */
function ScreenFooter(props: {
  readonly children: ReactNode;
  readonly pad: { readonly paddingBottom: number };
}) {
  const report = useReportObstruction();
  const [height, setHeight] = useState(0);
  // The screen ends at the window bottom, so the footer reaches up by its own height.
  useFocusEffect(
    useCallback(() => {
      report({ bottom: height, left: 0 });
      return () => report(undefined);
    }, [report, height]),
  );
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
