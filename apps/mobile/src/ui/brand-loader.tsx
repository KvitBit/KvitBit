import {
  brandColors,
  LOADER_GRID_HEIGHT,
  LOADER_GRID_WIDTH,
  LOADER_UNIT_CYCLE_MS,
  LOADER_VIEW_BOX,
  type LoaderUnitFrame,
  loaderMasters,
  type MarkMaster,
  markMasters,
  sampleLoaderFrame,
} from "@kvitbit/brand";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { useEffect, useId, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, View } from "react-native";
import Svg, { Defs, G, LinearGradient, Mask, Path, Rect, Stop } from "react-native-svg";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";
import { useAppTheme } from "../theme/theme-context";

const useReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    fromMobilePromise(() => AccessibilityInfo.isReduceMotionEnabled()).pipe(
      Effect.tap((enabled) =>
        Effect.sync(() => {
          if (live) setReduced(enabled);
        }),
      ),
      Effect.ignore,
      forkMobileEffect,
    );
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
};

const usePulseOpacity = (active: boolean): Animated.Value => {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!active) {
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.42,
          duration: 1100,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 1100,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [active, opacity]);
  return opacity;
};

const useAnimationClock = (active: boolean): number => {
  const progress = useRef(new Animated.Value(0)).current;
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (!active) return;
    progress.setValue(0);
    const id = progress.addListener(({ value }) => {
      setElapsedMs(value * LOADER_UNIT_CYCLE_MS);
    });
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: LOADER_UNIT_CYCLE_MS,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      progress.removeListener(id);
    };
  }, [active, progress]);
  return elapsedMs;
};

export interface MarkLoaderProps {
  /** Rendered height in dp; width scales proportionally to the 348×256 viewBox. Defaults to 36. */
  readonly height?: number | undefined;
  /** Override the optical master (defaults to the active theme surface scheme). */
  readonly master?: MarkMaster | undefined;
  readonly label?: string | undefined;
}

const StaticCanonicalMark = (props: {
  readonly master: MarkMaster;
  readonly fill: string;
  readonly width: number;
  readonly height: number;
}) => {
  const [stem, chevron, bit] = markMasters[props.master].paths;
  return (
    <Svg viewBox={LOADER_VIEW_BOX} width={props.width} height={props.height}>
      <G fill={props.fill}>
        <Path d={stem} />
        <Path d={chevron} />
        <Path d={bit} />
      </G>
    </Svg>
  );
};

const CubeUnit = (props: { readonly unit: LoaderUnitFrame; readonly bitX: number }) => (
  <G translateX={props.unit.rideX}>
    <Rect x={props.bitX + 21} y={106} width={23} height={44} translateX={props.unit.half1X} />
    <Rect x={props.bitX} y={106} width={23} height={44} translateX={props.unit.half2X} />
  </G>
);

/** Animated N2 Push-Fuse 2:1 brand loader using both optical masters and monochrome brand ink. */
export function MarkLoader(props: MarkLoaderProps) {
  const { effective } = useAppTheme();
  const master: MarkMaster = props.master ?? effective.scheme;
  const fill = master === "dark" ? brandColors.inkOnDark : brandColors.inkOnLight;
  const height = props.height ?? 36;
  const width = Math.round((height * LOADER_GRID_WIDTH) / LOADER_GRID_HEIGHT);
  const reduced = useReducedMotion();
  const pulseOpacity = usePulseOpacity(reduced);
  const elapsedMs = useAnimationClock(!reduced);
  const idBase = Str.replaceAll(":", "")(useId());

  if (reduced) {
    return (
      <Animated.View
        accessibilityRole="progressbar"
        accessibilityLabel={props.label}
        style={{ opacity: pulseOpacity }}
      >
        <StaticCanonicalMark master={master} fill={fill} width={width} height={height} />
      </Animated.View>
    );
  }

  const m = loaderMasters[master];
  const frame = sampleLoaderFrame({ master, elapsedMs });
  const divotX = m.stemRight - 7;
  const fadeId = `kv-fade-${idBase}`;
  const stemMaskId = `kv-stem-${idBase}`;
  const rightMaskId = `kv-right-${idBase}`;

  return (
    <View accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <Svg viewBox={LOADER_VIEW_BOX} width={width} height={height}>
        <Defs>
          <LinearGradient id={fadeId} x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="white" stopOpacity={1} />
            <Stop offset="65%" stopColor="white" stopOpacity={1} />
            <Stop offset="86%" stopColor="white" stopOpacity={0} />
            <Stop offset="100%" stopColor="white" stopOpacity={0} />
          </LinearGradient>
          <Mask
            id={stemMaskId}
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={LOADER_GRID_WIDTH}
            height={LOADER_GRID_HEIGHT}
          >
            <Rect x={0} y={0} width={LOADER_GRID_WIDTH} height={LOADER_GRID_HEIGHT} fill="white" />
            <Rect
              x={divotX}
              y={92}
              width={28}
              height={44}
              fill="black"
              translateX={frame.divots[0].x}
              translateY={frame.divots[0].y}
            />
            <Rect
              x={divotX}
              y={92}
              width={28}
              height={44}
              fill="black"
              translateX={frame.divots[1].x}
              translateY={frame.divots[1].y}
            />
            <Rect
              x={m.notchX}
              y={92}
              width={42}
              height={44}
              fill="black"
              translateX={frame.notches[0].x}
              translateY={frame.notches[0].y}
            />
            <Rect
              x={m.notchX}
              y={92}
              width={42}
              height={44}
              fill="black"
              translateX={frame.notches[1].x}
              translateY={frame.notches[1].y}
            />
          </Mask>
          <Mask
            id={rightMaskId}
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={LOADER_GRID_WIDTH}
            height={LOADER_GRID_HEIGHT}
          >
            <Rect
              x={128}
              y={0}
              width={LOADER_GRID_WIDTH - 128}
              height={LOADER_GRID_HEIGHT}
              fill={`url(#${fadeId})`}
            />
            <Path
              d={m.chevron}
              fill="black"
              stroke="black"
              strokeWidth={m.gap * 2}
              strokeLinejoin="miter"
              translateX={frame.chevronX}
            />
          </Mask>
        </Defs>
        <G fill={fill}>
          <G translateX={frame.stemRecoilX}>
            <Rect x={m.stemX} y={32} width={48} height={192} mask={`url(#${stemMaskId})`} />
          </G>
          <Path d={m.chevron} translateX={frame.chevronX} />
          <G mask={`url(#${rightMaskId})`}>
            <CubeUnit unit={frame.units[0]} bitX={m.bitX} />
            <CubeUnit unit={frame.units[1]} bitX={m.bitX} />
            <CubeUnit unit={frame.units[2]} bitX={m.bitX} />
          </G>
        </G>
      </Svg>
    </View>
  );
}
