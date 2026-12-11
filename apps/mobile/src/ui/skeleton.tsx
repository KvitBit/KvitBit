import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  type LayoutChangeEvent,
  Platform,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { SafeAreaView as RNSafeAreaView } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";
import { useTheme } from "../theme/theme-provider";
import { useWindowSizeClass } from "./layout";
import { SplitRow } from "./responsive-grid";
import { cn, listRowVariants } from "./styles";
import { Card } from "./surface";

const SafeAreaView = withUniwind(RNSafeAreaView);

/** Viewport-synchronized left-to-right shimmer parameters (DESIGN.md). */
const SHIMMER_DURATION_MS = 1150;
const SHIMMER_BAND_RATIO = 0.18;

const shimmerProgress = new Animated.Value(0);
let shimmerSubscribers = 0;
let shimmerAnimation: Animated.CompositeAnimation | null = null;

const acquireShimmer = (): (() => void) => {
  shimmerSubscribers += 1;
  if (shimmerSubscribers === 1) {
    shimmerProgress.setValue(0);
    shimmerAnimation = Animated.loop(
      Animated.timing(shimmerProgress, {
        toValue: 1,
        duration: SHIMMER_DURATION_MS,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    shimmerAnimation.start();
  }
  return () => {
    shimmerSubscribers = Math.max(0, shimmerSubscribers - 1);
    if (shimmerSubscribers === 0 && shimmerAnimation !== null) {
      shimmerAnimation.stop();
      shimmerAnimation = null;
    }
  };
};

const initialWebReducedMotion = (): boolean =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

const useReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState(initialWebReducedMotion);
  useEffect(() => {
    let live = true;
    fromMobilePromise(() => AccessibilityInfo.isReduceMotionEnabled()).pipe(
      Effect.tap((enabled) =>
        Effect.sync(() => {
          if (live) setReduced(enabled || initialWebReducedMotion());
        }),
      ),
      Effect.ignore,
      forkMobileEffect,
    );
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      if (live) setReduced(enabled);
    });
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
};

const useShimmerActive = (active: boolean): void => {
  useEffect(() => {
    if (!active) return;
    return acquireShimmer();
  }, [active]);
};

export interface SkeletonProps {
  readonly className?: string;
  readonly style?: ViewStyle;
}

/** Single shimmering placeholder block sharing the viewport-synchronized wave. */
export function Skeleton(props: SkeletonProps) {
  const theme = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  useShimmerActive(!reducedMotion);
  const viewRef = useRef<ComponentRef<typeof View> | null>(null);
  const [originX, setOriginX] = useState(0);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const fallbackX = event.nativeEvent.layout.x;
    const node = viewRef.current;
    if (node !== null) {
      node.measureInWindow((x) => {
        setOriginX(Number.isFinite(x) ? x : fallbackX);
      });
      return;
    }
    setOriginX(fallbackX);
  }, []);

  const viewportWidth = Math.max(windowWidth, 320);
  const bandWidth = Math.max(48, Math.round(viewportWidth * SHIMMER_BAND_RATIO));
  const translateX = shimmerProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [-bandWidth - originX, viewportWidth - originX],
  });

  return (
    <View
      ref={viewRef}
      onLayout={handleLayout}
      importantForAccessibility="no-hide-descendants"
      className={cn("overflow-hidden rounded-badge bg-surface-container-high", props.className)}
      style={props.style}
    >
      {!reducedMotion && (
        <Animated.View
          pointerEvents="none"
          className="absolute inset-y-0 left-0 items-center justify-center bg-surface-container-lowest opacity-20"
          style={{
            width: bandWidth,
            backgroundColor: theme.colors.surfaceContainerLowest,
            transform: [{ translateX }],
          }}
        >
          <View
            className="h-full w-1/2 bg-surface-container-lowest opacity-45"
            style={{
              backgroundColor: theme.colors.surfaceContainerLowest,
            }}
          />
        </Animated.View>
      )}
    </View>
  );
}

const TITLE_WIDTHS = ["w-3/5", "w-1/2", "w-2/3", "w-7/12", "w-5/12"] as const;
const SUBTITLE_WIDTHS = ["w-2/5", "w-1/3", "w-5/12", "w-1/3", "w-2/5"] as const;

export interface ListSkeletonProps {
  readonly rows?: number;
  readonly label?: string;
  readonly showLeading?: boolean;
  readonly showTrailing?: boolean;
  /** Trailing shape: an amount over a badge (`value`, the default) or an inline row button. */
  readonly trailing?: "value" | "action";
}

function ListSkeletonTrailing(props: { readonly shape: "value" | "action" }) {
  if (props.shape === "action") return <Skeleton className="h-10 w-20 rounded-control" />;
  return (
    <View className="items-end gap-1.5">
      <Skeleton className="h-3.5 w-16" />
      <Skeleton className="h-5 w-14 rounded-badge" />
    </View>
  );
}

/** Zero-CLS skeleton matching a Card of `ListRow` entries (`min-h-16`). */
export function ListSkeleton(props: ListSkeletonProps) {
  const rows = props.rows ?? 5;
  const showLeading = props.showLeading ?? true;
  const showTrailing = props.showTrailing ?? true;
  const indices = Arr.makeBy(rows, (i) => i);

  return (
    <View accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Card density="list">
        {Arr.map(indices, (index) => (
          <View
            key={index}
            className={cn(
              listRowVariants({ inset: "card" }),
              index < rows - 1 ? "border-b border-outline-variant" : undefined,
            )}
          >
            {showLeading && <Skeleton className="size-5 rounded-badge" />}
            <View className="flex-1 gap-2">
              <Skeleton className={cn("h-3.5", TITLE_WIDTHS[index % TITLE_WIDTHS.length])} />
              <Skeleton className={cn("h-3", SUBTITLE_WIDTHS[index % SUBTITLE_WIDTHS.length])} />
            </View>
            {showTrailing && <ListSkeletonTrailing shape={props.trailing ?? "value"} />}
          </View>
        ))}
      </Card>
    </View>
  );
}

const CASHFLOW_BARS = [
  { id: "m1", height: "h-10" },
  { id: "m2", height: "h-16" },
  { id: "m3", height: "h-12" },
  { id: "m4", height: "h-20" },
  { id: "m5", height: "h-14" },
  { id: "m6", height: "h-18" },
] as const;

/** Zero-CLS skeleton mirroring `DashboardOverview` across compact (2x2) and wide (4x1 + 5:3 split). */
export function DashboardOverviewSkeleton(props: {
  readonly label?: string;
  readonly hasSideContent?: boolean;
}) {
  const { isWide } = useWindowSizeClass();
  const showSplit = isWide && props.hasSideContent !== false;
  const tileClass = isWide ? "min-w-0 flex-1 basis-0 gap-2" : "min-w-37 grow basis-[45%] gap-2";
  const cashflow = (
    <View className="gap-2">
      <Skeleton className="h-4 w-28" />
      <Card className="gap-3">
        <View className="h-24 flex-row items-end justify-between gap-2 pt-2">
          {Arr.map(CASHFLOW_BARS, (bar) => (
            <View key={bar.id} className="flex-1 flex-row items-end justify-center gap-1">
              <Skeleton className={cn("w-2.5", bar.height)} />
              <Skeleton className="h-8 w-2.5" />
            </View>
          ))}
        </View>
      </Card>
    </View>
  );
  return (
    <View className="gap-4" accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <View className={isWide ? "flex-row gap-3" : "flex-row flex-wrap gap-3"}>
        {Arr.makeBy(4, (tile) => (
          <Card key={`tile-${tile}`} className={tileClass}>
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-7 w-28" />
          </Card>
        ))}
      </View>
      {showSplit ? (
        <SplitRow
          leftSpan={5}
          rightSpan={3}
          left={cashflow}
          right={
            <View className="flex-1 gap-3">
              <Skeleton className="h-4 w-28" />
              <ListSkeleton rows={3} />
            </View>
          }
        />
      ) : (
        cashflow
      )}
    </View>
  );
}

function NavPaneSkeleton({ mode }: { readonly mode: "rail" | "drawer" }) {
  const isDrawer = mode === "drawer";
  return (
    <SafeAreaView
      edges={["top", "left", "bottom"]}
      className="shrink-0 border-r border-outline-variant bg-surface-container-low"
    >
      <View
        className={
          isDrawer ? "w-55 flex-1 gap-2 px-3 py-3" : "w-20 flex-1 items-center gap-2 px-1.5 py-3"
        }
      >
        {isDrawer && <Skeleton className="mb-3 h-10 w-full rounded-sm" />}
        {Arr.makeBy(4, (i) => (
          <Skeleton
            key={`nav-p-${i}`}
            className={isDrawer ? "h-10 w-full rounded-sm" : "size-11 rounded-sm"}
          />
        ))}
        <View className="my-2 w-full border-t border-outline-variant" />
        {Arr.makeBy(3, (i) => (
          <Skeleton
            key={`nav-s-${i}`}
            className={isDrawer ? "h-10 w-full rounded-sm" : "size-11 rounded-sm"}
          />
        ))}
      </View>
    </SafeAreaView>
  );
}

/** Full-screen skeleton matching `WorkspaceTabs` + `Screen` chrome across compact, medium, and expanded. */
export function ScreenSkeleton(props: { readonly label?: string }) {
  const { isWide, isExpanded } = useWindowSizeClass();
  return (
    <View className={isWide ? "flex-1 flex-row bg-surface" : "flex-1 bg-surface"}>
      {isWide && <NavPaneSkeleton mode={isExpanded ? "drawer" : "rail"} />}
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="min-w-0 flex-1 bg-surface"
        accessibilityRole="progressbar"
        accessibilityLabel={props.label}
      >
        <View className="min-h-16 flex-row items-center bg-surface px-4">
          <Skeleton className="h-5 w-36" />
        </View>
        <View className="items-center p-4 pb-8">
          <View className="w-full max-w-7xl gap-4">
            <DashboardOverviewSkeleton />
            <ListSkeleton rows={4} />
          </View>
        </View>
      </SafeAreaView>
    </View>
  );
}
