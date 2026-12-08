import {
  brandColors,
  LOADER_GRID_HEIGHT,
  LOADER_GRID_WIDTH,
  LOADER_INTRO_MS,
  LOADER_REST_FRAME,
  LOADER_SETTLE_MS,
  LOADER_UNIT_CYCLE_MS,
  LOADER_VIEW_BOX,
  type LoaderFrame,
  type LoaderUnitFrame,
  loaderMasters,
  loaderRunClock,
  type MarkMaster,
  markMasters,
  planLoaderSettleFrom,
  sampleLoaderRunFrame,
  sampleLoaderSettleFrame,
} from "@kvitbit/brand";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, View } from "react-native";
import Svg, { Defs, G, LinearGradient, Mask, Path, Rect, Stop } from "react-native-svg";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";
import { useAppTheme } from "../theme/theme-context";
import { startFrameClock } from "./frame-clock";

type TranslationTransform = [{ translateX: number }, { translateY: number }];

type SvgTransformNode = G<Record<never, never>> | Rect | Path;

interface UnitNodeRefs {
  ride: SvgTransformNode | null;
  half1: SvgTransformNode | null;
  half2: SvgTransformNode | null;
}

interface LoaderNodeRefs {
  divot0: SvgTransformNode | null;
  divot1: SvgTransformNode | null;
  notch0: SvgTransformNode | null;
  notch1: SvgTransformNode | null;
  chevronMask: SvgTransformNode | null;
  stemRecoil: SvgTransformNode | null;
  chevron: SvgTransformNode | null;
  readonly units: readonly [UnitNodeRefs, UnitNodeRefs, UnitNodeRefs];
}

export interface MarkLoaderProps {
  /** Rendered height in dp; width scales proportionally to the 348×256 viewBox. Defaults to 36. */
  readonly height?: number | undefined;
  /** Override the optical master (defaults to the active theme surface scheme). */
  readonly master?: MarkMaster | undefined;
  readonly label?: string | undefined;
  /**
   * Finish the current punch and rest on the canonical N2 mark (stem notch, chevron, fused bit)
   * instead of looping, then call `onSettled`. Under reduced motion it settles at once.
   */
  readonly settling?: boolean | undefined;
  readonly onSettled?: (() => void) | undefined;
}

/** Animated N2 Push-Fuse 2:1 brand loader using both optical masters and monochrome brand ink. */
export function MarkLoader(props: MarkLoaderProps) {
  const { effective } = useAppTheme();
  const master: MarkMaster = props.master ?? effective.scheme;
  const fill = master === "dark" ? brandColors.inkOnDark : brandColors.inkOnLight;
  const height = props.height ?? 36;
  const width = Math.round((height * LOADER_GRID_WIDTH) / LOADER_GRID_HEIGHT);
  const reduced = useReducedMotion();
  const settling = props.settling === true;
  const pulseOpacity = usePulseOpacity(reduced && !settling);
  const nodesRef = useRef<LoaderNodeRefs>(createLoaderRefs());
  const onSettledRef = useRef(props.onSettled);
  useEffect(() => {
    onSettledRef.current = props.onSettled;
  });
  const runRef = useLoaderFrames(!(reduced || settling), master, nodesRef);
  useLoaderSettle({ reduced, settling, master, nodesRef, runRef, onSettledRef });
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

  return (
    <View accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <AnimatedPushFuseMark
        master={master}
        fill={fill}
        width={width}
        height={height}
        idBase={idBase}
        nodes={nodesRef.current}
      />
    </View>
  );
}

const translate = (x: number, y = 0): TranslationTransform => [
  { translateX: x },
  { translateY: y },
];

const createUnitRefs = (): UnitNodeRefs => ({ ride: null, half1: null, half2: null });

const createLoaderRefs = (): LoaderNodeRefs => ({
  divot0: null,
  divot1: null,
  notch0: null,
  notch1: null,
  chevronMask: null,
  stemRecoil: null,
  chevron: null,
  units: [createUnitRefs(), createUnitRefs(), createUnitRefs()],
});

const setNodeTranslation = (node: SvgTransformNode | null, x: number, y = 0): void => {
  if (node === null || !(node.setNativeProps instanceof globalThis.Function)) return;
  if (Platform.OS === "web") {
    // react-native-svg's WebShape.setNativeProps expects props wrapped in `style`, omitted from native d.ts.
    Reflect.apply(node.setNativeProps, node, [{ style: { transform: translate(x, y) } }]);
    return;
  }
  node.setNativeProps({ matrix: [1, 0, 0, 1, x, y] });
};

const applyUnitFrame = (nodes: UnitNodeRefs, unit: LoaderUnitFrame): void => {
  setNodeTranslation(nodes.ride, unit.rideX);
  setNodeTranslation(nodes.half1, unit.half1X);
  setNodeTranslation(nodes.half2, unit.half2X);
};

const applyLoaderFrame = (nodes: LoaderNodeRefs, frame: LoaderFrame): void => {
  setNodeTranslation(nodes.divot0, frame.divots[0].x, frame.divots[0].y);
  setNodeTranslation(nodes.divot1, frame.divots[1].x, frame.divots[1].y);
  setNodeTranslation(nodes.notch0, frame.notches[0].x, frame.notches[0].y);
  setNodeTranslation(nodes.notch1, frame.notches[1].x, frame.notches[1].y);
  setNodeTranslation(nodes.chevronMask, frame.chevronX);
  setNodeTranslation(nodes.stemRecoil, frame.stemRecoilX);
  setNodeTranslation(nodes.chevron, frame.chevronX);
  applyUnitFrame(nodes.units[0], frame.units[0]);
  applyUnitFrame(nodes.units[1], frame.units[1]);
  applyUnitFrame(nodes.units[2], frame.units[2]);
};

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

/**
 * Drives SVG node transforms directly via `setNativeProps` without React per-frame re-renders.
 * Starts on the canonical mark (the native splash logo), holds it until the JS thread is steady,
 * eases into the loop over `LOADER_INTRO_MS`, then loops. Returns the run time for the settle.
 */
const useLoaderFrames = (
  active: boolean,
  master: MarkMaster,
  nodesRef: RefObject<LoaderNodeRefs>,
): RefObject<number> => {
  const progress = useRef(new Animated.Value(0)).current;
  const runRef = useRef(0);
  useEffect(() => {
    if (!active) return;
    const show = (runMs: number) => {
      runRef.current = runMs;
      applyLoaderFrame(nodesRef.current, sampleLoaderRunFrame({ master, runMs }));
    };
    show(0);
    // After the intro, every 2280ms loop cycle repeats the frames that follow LOADER_INTRO_MS.
    progress.setValue(0);
    const id = progress.addListener(({ value }) => {
      show(LOADER_INTRO_MS + value * LOADER_UNIT_CYCLE_MS);
    });
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: LOADER_UNIT_CYCLE_MS,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );
    const stopIntro = startFrameClock({
      durationMs: LOADER_INTRO_MS,
      steadyFrames: 3,
      maxWaitMs: 600,
      onFrame: (p) => show(p * LOADER_INTRO_MS),
      onDone: () => loop.start(),
    });
    return () => {
      stopIntro();
      loop.stop();
      progress.removeListener(id);
    };
  }, [active, master, nodesRef, progress]);
  return runRef;
};

interface LoaderSettleInput {
  readonly reduced: boolean;
  readonly settling: boolean;
  readonly master: MarkMaster;
  readonly nodesRef: RefObject<LoaderNodeRefs>;
  readonly runRef: RefObject<number>;
  readonly onSettledRef: RefObject<(() => void) | undefined>;
}

/** Plays the settle from the loader's last frame and reports, once, when the canonical mark is reached. */
const useLoaderSettle = (input: LoaderSettleInput): void => {
  const { reduced, settling, master, nodesRef, runRef, onSettledRef } = input;
  const reportedRef = useRef<boolean>(false);
  useEffect(() => {
    if (!settling) {
      reportedRef.current = false;
      return;
    }
    const report = () => {
      if (reportedRef.current === true) return;
      reportedRef.current = true;
      onSettledRef.current?.();
    };
    if (reduced) {
      report();
      return;
    }
    return playSettle({ master, runMs: runRef.current, nodesRef, onSettled: report });
  }, [reduced, settling, master, nodesRef, runRef, onSettledRef]);
};

const playSettle = (input: {
  readonly master: MarkMaster;
  readonly runMs: number;
  readonly nodesRef: RefObject<LoaderNodeRefs>;
  readonly onSettled: () => void;
}): (() => void) => {
  const plan = planLoaderSettleFrom({ master: input.master, clock: loaderRunClock(input.runMs) });
  return startFrameClock({
    durationMs: LOADER_SETTLE_MS,
    onFrame: (progress) =>
      applyLoaderFrame(
        input.nodesRef.current,
        sampleLoaderSettleFrame({ plan, settleMs: progress * LOADER_SETTLE_MS }),
      ),
    onDone: input.onSettled,
  });
};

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

const CubeUnit = (props: {
  readonly unit: LoaderUnitFrame;
  readonly bitX: number;
  readonly nodes: UnitNodeRefs;
}) => (
  <G<Record<never, never>>
    ref={(node) => {
      props.nodes.ride = node;
    }}
    transform={translate(props.unit.rideX)}
  >
    <Rect
      ref={(node) => {
        props.nodes.half1 = node;
      }}
      x={props.bitX + 21}
      y={106}
      width={23}
      height={44}
      transform={translate(props.unit.half1X)}
    />
    <Rect
      ref={(node) => {
        props.nodes.half2 = node;
      }}
      x={props.bitX}
      y={106}
      width={23}
      height={44}
      transform={translate(props.unit.half2X)}
    />
  </G>
);

const AnimatedPushFuseMark = (props: {
  readonly master: MarkMaster;
  readonly fill: string;
  readonly width: number;
  readonly height: number;
  readonly idBase: string;
  readonly nodes: LoaderNodeRefs;
}) => {
  const m = loaderMasters[props.master];
  // Transforms start on LOADER_REST_FRAME: the first painted frame is the native splash logo.
  const divotX = m.stemRight - 7;
  const fadeId = `kv-fade-${props.idBase}`;
  const stemMaskId = `kv-stem-${props.idBase}`;
  const rightMaskId = `kv-right-${props.idBase}`;

  return (
    <Svg viewBox={LOADER_VIEW_BOX} width={props.width} height={props.height}>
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
            ref={(node) => {
              props.nodes.divot0 = node;
            }}
            x={divotX}
            y={92}
            width={28}
            height={44}
            fill="black"
            transform={translate(LOADER_REST_FRAME.divots[0].x, LOADER_REST_FRAME.divots[0].y)}
          />
          <Rect
            ref={(node) => {
              props.nodes.divot1 = node;
            }}
            x={divotX}
            y={92}
            width={28}
            height={44}
            fill="black"
            transform={translate(LOADER_REST_FRAME.divots[1].x, LOADER_REST_FRAME.divots[1].y)}
          />
          <Rect
            ref={(node) => {
              props.nodes.notch0 = node;
            }}
            x={m.notchX}
            y={92}
            width={42}
            height={44}
            fill="black"
            transform={translate(LOADER_REST_FRAME.notches[0].x, LOADER_REST_FRAME.notches[0].y)}
          />
          <Rect
            ref={(node) => {
              props.nodes.notch1 = node;
            }}
            x={m.notchX}
            y={92}
            width={42}
            height={44}
            fill="black"
            transform={translate(LOADER_REST_FRAME.notches[1].x, LOADER_REST_FRAME.notches[1].y)}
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
            ref={(node) => {
              props.nodes.chevronMask = node;
            }}
            d={m.chevron}
            fill="black"
            stroke="black"
            strokeWidth={m.gap * 2}
            strokeLinejoin="miter"
            transform={translate(LOADER_REST_FRAME.chevronX)}
          />
        </Mask>
      </Defs>
      <G fill={props.fill}>
        <G<Record<never, never>>
          ref={(node) => {
            props.nodes.stemRecoil = node;
          }}
          transform={translate(LOADER_REST_FRAME.stemRecoilX)}
        >
          <Rect x={m.stemX} y={32} width={48} height={192} mask={`url(#${stemMaskId})`} />
        </G>
        <Path
          ref={(node) => {
            props.nodes.chevron = node;
          }}
          d={m.chevron}
          transform={translate(LOADER_REST_FRAME.chevronX)}
        />
        <G mask={`url(#${rightMaskId})`}>
          <CubeUnit unit={LOADER_REST_FRAME.units[0]} bitX={m.bitX} nodes={props.nodes.units[0]} />
          <CubeUnit unit={LOADER_REST_FRAME.units[1]} bitX={m.bitX} nodes={props.nodes.units[1]} />
          <CubeUnit unit={LOADER_REST_FRAME.units[2]} bitX={m.bitX} nodes={props.nodes.units[2]} />
        </G>
      </G>
    </Svg>
  );
};
