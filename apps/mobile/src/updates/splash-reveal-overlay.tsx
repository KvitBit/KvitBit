import {
  brandColors,
  type MarkMaster,
  markMasters,
  planSplashReveal,
  SPLASH_REVEAL_DURATION_MS,
  SPLASH_REVEAL_U,
  type SplashRevealFrame,
  type SplashRevealLayout,
  sampleSplashReveal,
} from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  type LayoutChangeEvent,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { ClipPath, Defs, G, Path, Rect } from "react-native-svg";
import { useI18n } from "../i18n/i18n-provider";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";
import { useAppTheme } from "../theme/theme-context";
import { startFrameClock } from "../ui/frame-clock";
import type { RevealEntry } from "./launch-reveal";
import { LaunchStatusCaption } from "./launch-update-screen";
import {
  applyRevealPaint,
  createRevealNodes,
  HIDDEN_MATRIX,
  paintUpdates,
  REVEAL_FADE_MS,
  type RevealNodes,
  type RevealPaint,
  revealPaint,
  toMatrix,
} from "./splash-reveal-paint";
import { launchUpdateSurface, SPLASH_MARK_HEIGHT } from "./splash-surface";

export interface SplashRevealOverlayProps {
  readonly entry: RevealEntry;
  /** The app's root scale, eased from slightly zoomed in to 1 as the strips fly off. */
  readonly appScale?: Animated.Value | undefined;
  /** Called once the overlay's first frame is on screen, to drop the native splash under it. */
  readonly onFirstFrame?: (() => void) | undefined;
  readonly onDone: () => void;
}

type RevealMode =
  | { readonly kind: "measuring" }
  | { readonly kind: "fade" }
  | { readonly kind: "kinetic"; readonly width: number; readonly height: number };

/**
 * R2·03 v4 splash-to-app reveal over the live app. Its first frame is the native splash (or the
 * settled "Updating…" loader), so the hand-off never jumps. Transforms are driven with
 * `setNativeProps` from one frame clock, without React re-renders per frame.
 */
export function SplashRevealOverlay(props: SplashRevealOverlayProps) {
  const { t } = useI18n();
  const { effective, native } = useAppTheme();
  const surface = launchUpdateSurface(effective.scheme);
  const tinted = props.entry === "updating";
  const bitTint = native.extended.paid.color;
  const staticBitFill = tinted ? bitTint : surface.textColor;
  const [mode, setMode] = useState<RevealMode>({ kind: "measuring" });
  const opacity = useRef(new Animated.Value(1)).current;
  const staticOpacity = useRef(new Animated.Value(1)).current;
  const caption = useCaptionMotion();
  const nodesRef = useRef<RevealNodes>(createRevealNodes());
  const callbacks = useLatest(props);
  const choosingRef = useRef<boolean>(false);

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // A zero-size first layout would plan a degenerate reveal; one mode pick per mount.
    if (choosingRef.current === true || width <= 0 || height <= 0) return;
    choosingRef.current = true;
    chooseRevealMode((kinetic) =>
      setMode(kinetic ? { kind: "kinetic", width, height } : { kind: "fade" }),
    );
  };

  const layout = useMemo(
    () =>
      mode.kind === "kinetic"
        ? planSplashReveal({
            master: surface.master,
            width: mode.width,
            height: mode.height,
            markSize: SPLASH_MARK_HEIGHT,
          })
        : undefined,
    [mode, surface.master],
  );
  useFadeReveal(mode.kind === "fade", opacity, callbacks);
  const startKinetic = useKineticReveal({
    layout,
    tinted,
    nodesRef,
    staticOpacity,
    caption,
    callbacks,
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity }]} onLayout={onLayout}>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.center,
          { backgroundColor: surface.backgroundColor, opacity: staticOpacity },
        ]}
      >
        <StaticMark master={surface.master} fill={surface.textColor} bitFill={staticBitFill} />
      </Animated.View>
      {layout !== undefined && (
        <RevealScene
          layout={layout}
          ink={surface.textColor}
          bitTint={bitTint}
          tinted={tinted}
          bg={surface.backgroundColor}
          nodes={nodesRef.current}
          onLayout={startKinetic}
        />
      )}
      {props.entry === "updating" && (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { opacity: caption.opacity, transform: [{ translateY: caption.dy }] },
          ]}
        >
          <LaunchStatusCaption message={t("shell.updating")} color={surface.textColor} />
        </Animated.View>
      )}
    </Animated.View>
  );
}

const REDUCE_MOTION_QUERY_MS = 400;

const chooseRevealMode = (decide: (kinetic: boolean) => void): void => {
  if (Platform.OS === "web") {
    decide(false);
    return;
  }
  // A query that never settles must not hold the app behind the splash.
  fromMobilePromise(() => AccessibilityInfo.isReduceMotionEnabled()).pipe(
    Effect.timeout(REDUCE_MOTION_QUERY_MS),
    Effect.orElseSucceed(() => false),
    Effect.tap((reduced) => Effect.sync(() => decide(!reduced))),
    forkMobileEffect,
  );
};

const useLatest = <A,>(value: A): RefObject<A> => {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
};

interface CaptionMotion {
  readonly opacity: Animated.Value;
  readonly dy: Animated.Value;
}

const useCaptionMotion = (): CaptionMotion => {
  const opacity = useRef(new Animated.Value(1)).current;
  const dy = useRef(new Animated.Value(0)).current;
  return useMemo(() => ({ opacity, dy }), [opacity, dy]);
};

const useFadeReveal = (
  active: boolean,
  opacity: Animated.Value,
  callbacks: RefObject<SplashRevealOverlayProps>,
): void => {
  useEffect(() => {
    if (!active) return;
    callbacks.current.onFirstFrame?.();
    const fade = Animated.timing(opacity, {
      toValue: 0,
      duration: REVEAL_FADE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== "web",
    });
    fade.start(({ finished }) => {
      if (finished) callbacks.current.onDone();
    });
    return () => fade.stop();
  }, [active, opacity, callbacks]);
};

interface KineticInput {
  readonly layout: SplashRevealLayout | undefined;
  readonly tinted: boolean;
  readonly nodesRef: RefObject<RevealNodes>;
  readonly staticOpacity: Animated.Value;
  readonly caption: CaptionMotion;
  readonly callbacks: RefObject<SplashRevealOverlayProps>;
}

/** Starts the 950ms clock once the scene has laid out; returns the scene's `onLayout`. */
const useKineticReveal = (input: KineticInput): (() => void) => {
  const { layout, tinted, nodesRef, staticOpacity, caption, callbacks } = input;
  const [laidOut, setLaidOut] = useState<boolean>(false);
  useEffect(() => {
    if (layout === undefined || laidOut === false) return;
    callbacks.current.onFirstFrame?.();
    staticOpacity.setValue(0);
    let last = sampleSplashReveal({ layout, progress: 0 });
    let previous = revealPaint({ layout, frame: last, tinted });
    // A theme change can restart the scene with the previous caption still mounted.
    if (tinted) updateCaption(caption, last);
    callbacks.current.appScale?.setValue(last.appScale);
    const apply = (progress: number) => {
      const frame = sampleSplashReveal({ layout, progress });
      const paint = revealPaint({ layout, frame, tinted });
      applyRevealPaint({ nodes: nodesRef.current, updates: paintUpdates({ previous, paint }) });
      if (tinted) updateCaption(caption, frame, last);
      if (frame.appScale !== last.appScale) callbacks.current.appScale?.setValue(frame.appScale);
      last = frame;
      previous = paint;
    };
    // Frame 0 matches the splash, so waiting for the app underneath to finish mounting is invisible.
    const stop = startFrameClock({
      durationMs: SPLASH_REVEAL_DURATION_MS,
      steadyFrames: 3,
      maxWaitMs: 600,
      onFrame: apply,
      onDone: () => callbacks.current.onDone(),
    });
    return () => {
      stop();
      callbacks.current.appScale?.setValue(1);
    };
  }, [layout, tinted, laidOut, nodesRef, staticOpacity, caption, callbacks]);
  // Stable, so the memoized scene does not re-render when the overlay does.
  return useCallback(() => setLaidOut(true), []);
};

const updateCaption = (
  caption: CaptionMotion,
  frame: SplashRevealFrame,
  last?: SplashRevealFrame,
) => {
  if (frame.captionOpacity !== last?.captionOpacity) caption.opacity.setValue(frame.captionOpacity);
  if (frame.captionDy !== last?.captionDy) caption.dy.setValue(frame.captionDy);
};

const StaticMark = (props: {
  readonly master: MarkMaster;
  readonly fill: string;
  readonly bitFill: string;
}) => {
  const [stem, chevron, bit] = markMasters[props.master].paths;
  return (
    <Svg viewBox="0 0 256 256" width={SPLASH_MARK_HEIGHT} height={SPLASH_MARK_HEIGHT}>
      <G fill={props.fill}>
        <Path d={stem} />
        <Path d={chevron} />
        <Path d={bit} fill={props.bitFill} />
      </G>
    </Svg>
  );
};

interface SceneProps {
  readonly layout: SplashRevealLayout;
  readonly ink: string;
  readonly bitTint: string;
  readonly tinted: boolean;
  readonly bg: string;
  readonly nodes: RevealNodes;
  readonly onLayout: () => void;
}

const SceneMark = (
  props: SceneProps & { readonly paint: RevealPaint; readonly clipId: string },
) => {
  const [stemD, chevronD] = markMasters[props.layout.master].paths;
  const { nodes, paint } = props;
  return (
    <>
      <Rect
        ref={(n) => {
          nodes.bg = n;
        }}
        x={0}
        y={0}
        width={props.layout.width}
        height={props.layout.height}
        fill={props.bg}
        transform={paint.bg}
      />
      <Path
        ref={(n) => {
          nodes.stem = n;
        }}
        d={stemD}
        fill={props.ink}
        transform={paint.stem}
      />
      <Path
        ref={(n) => {
          nodes.chevron = n;
        }}
        d={chevronD}
        fill={props.ink}
        transform={paint.chevron}
      />
      <Rect
        ref={(n) => {
          nodes.bit = n;
        }}
        x={-22}
        y={-22}
        width={44}
        height={44}
        fill={props.ink}
        transform={paint.bit}
      />
      <Rect
        ref={(n) => {
          nodes.bitTint = n;
        }}
        x={-22}
        y={-22}
        width={44}
        height={44}
        fill={props.bitTint}
        opacity={paint.bitTintOpacity}
        transform={paint.bitTint}
      />
      <G<Record<never, never>>
        ref={(n) => {
          nodes.negative = n;
        }}
        clipPath={`url(#${props.clipId})`}
        transform={paint.negative}
        fill={props.bg}
      >
        <Path
          ref={(n) => {
            nodes.negativeStem = n;
          }}
          d={stemD}
          transform={paint.negativeStem}
        />
        <Path
          ref={(n) => {
            nodes.negativeChevron = n;
          }}
          d={chevronD}
          transform={paint.negativeChevron}
        />
      </G>
    </>
  );
};

const SceneSlash = (props: SceneProps & { readonly paint: RevealPaint }) => {
  const [stemD, chevronD] = markMasters[props.layout.master].paths;
  const { nodes, paint, layout } = props;
  const half = layout.sMax / 2;
  // The K finishes deforming before the split. Only its parent strips move after that.
  const split = sampleSplashReveal({ layout, progress: SPLASH_REVEAL_U.slash });
  return (
    <>
      <Rect
        ref={(n) => {
          nodes.flood = n;
        }}
        x={-half}
        y={-half}
        width={layout.sMax}
        height={layout.sMax}
        fill={props.ink}
        transform={paint.flood}
      />
      <G<Record<never, never>> fill={props.bg}>
        <Path
          ref={(n) => {
            nodes.holdStem = n;
          }}
          d={stemD}
          transform={paint.holdStem}
        />
        <Path
          ref={(n) => {
            nodes.holdChevron = n;
          }}
          d={chevronD}
          transform={paint.holdChevron}
        />
      </G>
      {Arr.map(layout.strips, (k, index) => (
        <G<Record<never, never>>
          key={k}
          ref={(n) => {
            nodes.strips[index] = { group: n };
          }}
          transform={paint.strips[index] ?? HIDDEN_MATRIX}
        >
          <Rect
            x={layout.stemRightX + k * layout.stripWidth - 0.6}
            y={-half}
            width={layout.stripWidth + 1.2}
            height={layout.sMax}
            fill={props.ink}
          />
          {k === -1 && <Path d={stemD} fill={props.bg} transform={toMatrix(split.stripStem)} />}
          {k === 0 && (
            <Path d={chevronD} fill={props.bg} transform={toMatrix(split.stripChevron)} />
          )}
        </G>
      ))}
      <SceneSeams {...props} />
    </>
  );
};

const SceneSeams = (props: SceneProps & { readonly paint: RevealPaint }) => {
  const { nodes, layout } = props;
  const half = layout.sMax / 2;
  const seamXs = Arr.map(
    Arr.filter(layout.strips, (k) => k > layout.kMin && k !== 0),
    (k) => layout.stemRightX + k * layout.stripWidth,
  );
  const seam = (x: number) => `M${x} ${-half} V${half}`;
  // Android RNSVG allocates a full-screen bitmap per translucent G, even at opacity 0.
  // Each set of parallel strokes can fade as a single path without a compositing layer.
  return (
    <G<Record<never, never>> transform={toMatrix(layout.frame)} stroke={props.bg} fill="none">
      <Path
        ref={(n) => {
          nodes.seamCut = n;
        }}
        opacity={0}
        transform={HIDDEN_MATRIX}
        d={seam(layout.stemRightX)}
      />
      <Path
        ref={(n) => {
          nodes.seams = n;
        }}
        opacity={0}
        transform={HIDDEN_MATRIX}
        d={Arr.join(Arr.map(seamXs, seam), " ")}
      />
    </G>
  );
};

// Android RNSVG rasterizes its entire view into a new bitmap on every redraw.
// Target 1.5 pixels per dp for the moving surface. Equal whole-pixel insets keep
// the centered bitmap aligned when Yoga rounds its edges to physical pixels.
const rasterSize = (size: number, density: number) => {
  if (Platform.OS !== "android" || density <= 1.5) return size;
  const inset = Math.floor((size * (density - 1.5)) / 2);
  return size - (2 * inset) / density;
};

const RevealScene = memo((props: SceneProps) => {
  const { scale } = useWindowDimensions();
  const { width, height } = props.layout;
  const bitmapWidth = rasterSize(width, scale);
  const bitmapHeight = rasterSize(height, scale);
  const transform = [{ scaleX: width / bitmapWidth }, { scaleY: height / bitmapHeight }];
  const clipId = `kv-reveal-bit-${Str.replaceAll(":", "")(useId())}`;
  const paint = revealPaint({
    layout: props.layout,
    frame: sampleSplashReveal({ layout: props.layout, progress: 0 }),
    tinted: props.tinted,
  });
  return (
    // RNSVG's Svg does not report onLayout on Fabric, so a plain View tells us the scene is mounted.
    <View style={[StyleSheet.absoluteFill, styles.center, { transform }]} onLayout={props.onLayout}>
      <Svg
        // RNSVG truncates numeric dimensions to integer dp. Percentages reach Yoga intact.
        width={`${(bitmapWidth / width) * 100}%`}
        height={`${(bitmapHeight / height) * 100}%`}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        <Defs>
          <ClipPath id={clipId}>
            <Rect
              ref={(n) => {
                props.nodes.clipBit = n;
              }}
              x={-22}
              y={-22}
              width={44}
              height={44}
              transform={paint.clipBit}
            />
          </ClipPath>
        </Defs>
        <Rect
          ref={(n) => {
            props.nodes.dim = n;
          }}
          x={0}
          y={0}
          width={props.layout.width}
          height={props.layout.height}
          fill={brandColors.black}
          opacity={paint.dimOpacity}
        />
        <SceneMark {...props} paint={paint} clipId={clipId} />
        <SceneSlash {...props} paint={paint} />
      </Svg>
    </View>
  );
});

const styles = StyleSheet.create({
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
});
