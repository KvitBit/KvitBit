import * as Effect from "effect/Effect";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Pressable,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { forkMobileEffect } from "../runtime/request-intent";
import { useTheme } from "../theme/theme-provider";
import {
  MOTION_SPEC,
  type MotionPhase,
  motionEasing,
  nativeMotionDriver,
  SheetMeasureContext,
  type SheetMeasureHandler,
  useReducedMotion,
} from "./motion";
import { FULL_WINDOW_MODAL } from "./safe-area";
import { cn } from "./styles";

export interface BackdropModalProps {
  readonly visible?: boolean;
  readonly animationType?: "none" | "slide" | "fade";
  readonly onClose: () => void;
  /** Fires after the exit animation finishes and the native Modal unmounts. */
  readonly onDismissed?: (() => void) | undefined;
  readonly dismissible?: boolean;
  /** `none` hosts anchored popovers: no dimming, and a fade without scale or lift. */
  readonly scrim?: "dim" | "none";
  readonly backdropClassName?: string;
  readonly backdropStyle?: ViewStyle;
  readonly backdropTestID?: string;
  readonly scrimTestID?: string;
  readonly children: ReactNode;
}

type ModalKind = "none" | "slide" | "fade";

/** Extra travel below the measured sheet so bottom-padded sheets start off-screen. */
const SHEET_OFFSCREEN_BUFFER = 24;
/** Upper bound to wait for a sheet's initial `onLayout` before falling back. */
const SHEET_MEASURE_FALLBACK_MS = 32;

export function BackdropModal(props: BackdropModalProps) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  const visible = props.visible ?? true;
  const kind: ModalKind = props.animationType ?? "fade";
  const dimmed = props.scrim !== "none";
  const canDismiss = (props.dismissible ?? true) && visible;
  const { measuredHeight, measureSheet, awaitingMeasure } = useSheetMeasure({
    visible,
    kind,
    reducedMotion,
  });

  const fallbackDistance = Math.min(Math.round(Math.max(windowHeight, 320) * 0.45), 360);
  const desiredDistance =
    measuredHeight > 0 ? measuredHeight + SHEET_OFFSCREEN_BUFFER : fallbackDistance;

  const { mounted, scrimOpacity, surfaceProgress, slideDistance } = useModalTransition({
    visible,
    kind,
    reducedMotion,
    awaitingMeasure,
    desiredDistance,
    offscreenHeight: Math.max(windowHeight, fallbackDistance),
    onDismissed: props.onDismissed,
  });

  const surfaceStyle = buildSurfaceStyle({
    kind,
    fadeOnly: reducedMotion || !dimmed,
    progress: surfaceProgress,
    slideDistance,
  });

  return (
    <Modal
      {...FULL_WINDOW_MODAL}
      transparent
      visible={mounted}
      animationType="none"
      onRequestClose={canDismiss ? props.onClose : undefined}
    >
      <View
        className="flex-1"
        style={props.backdropStyle}
        onAccessibilityEscape={canDismiss ? props.onClose : undefined}
      >
        {dimmed && (
          <Animated.View
            testID={props.scrimTestID ?? "modal-scrim"}
            pointerEvents="none"
            className="absolute inset-0"
            style={{ backgroundColor: `${theme.colors.scrim}66`, opacity: scrimOpacity }}
          />
        )}
        <Pressable
          testID={props.backdropTestID ?? "modal-backdrop"}
          accessible={false}
          importantForAccessibility="no"
          className="absolute inset-0"
          disabled={!canDismiss}
          onPress={canDismiss ? props.onClose : undefined}
        />
        <SheetMeasureContext.Provider value={measureSheet}>
          <Animated.View
            testID="modal-surface"
            pointerEvents={visible ? "box-none" : "none"}
            className={cn("flex-1", props.backdropClassName ?? "items-center justify-center")}
            style={surfaceStyle}
          >
            {props.children}
          </Animated.View>
        </SheetMeasureContext.Provider>
      </View>
    </Modal>
  );
}

export interface FullScreenModalProps {
  readonly visible?: boolean | undefined;
  readonly animationType?: "none" | "slide" | "fade" | undefined;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function FullScreenModal(props: FullScreenModalProps) {
  return (
    <Modal
      {...FULL_WINDOW_MODAL}
      visible={props.visible ?? true}
      animationType={props.animationType ?? "slide"}
      onRequestClose={props.onClose}
    >
      {props.children}
    </Modal>
  );
}

const useSheetMeasure = (input: {
  readonly visible: boolean;
  readonly kind: ModalKind;
  readonly reducedMotion: boolean;
}) => {
  const { visible, kind, reducedMotion } = input;
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [measureTimedOut, setMeasureTimedOut] = useState<boolean>(false);

  const measureSheet = useCallback<SheetMeasureHandler>((event) => {
    const next = Math.ceil(event.nativeEvent.layout.height);
    if (next <= 0) return;
    setMeasuredHeight((current) => (Math.abs(current - next) >= 1 ? next : current));
  }, []);

  const needsMeasure = visible && kind === "slide" && !reducedMotion && measuredHeight === 0;
  useEffect(() => {
    if (!needsMeasure || measureTimedOut === true) return;
    let live = true;
    forkMobileEffect(
      Effect.sleep(SHEET_MEASURE_FALLBACK_MS).pipe(
        Effect.andThen(Effect.sync(() => (live ? setMeasureTimedOut(true) : undefined))),
      ),
    );
    return () => {
      live = false;
    };
  }, [needsMeasure, measureTimedOut]);

  return {
    measuredHeight,
    measureSheet,
    awaitingMeasure: needsMeasure && measureTimedOut === false,
  };
};

const useLatchedDistance = (
  targetDistance: number,
  lockedRef: { readonly current: boolean },
): number => {
  const [distance, setDistance] = useState<number>(targetDistance);
  if (!lockedRef.current && distance !== targetDistance) {
    setDistance(targetDistance);
  }
  return distance;
};

const useMountedWhileVisible = (visible: boolean) => {
  const [mounted, setMounted] = useState<boolean>(visible);
  if (visible && mounted === false) setMounted(true);
  const unmount = useCallback(() => setMounted(false), []);
  return { mounted, unmount };
};

const useModalTransition = (input: {
  readonly visible: boolean;
  readonly kind: ModalKind;
  readonly reducedMotion: boolean;
  readonly awaitingMeasure: boolean;
  readonly desiredDistance: number;
  readonly offscreenHeight: number;
  readonly onDismissed: (() => void) | undefined;
}) => {
  const { visible, kind, reducedMotion, awaitingMeasure, desiredDistance, offscreenHeight } = input;
  const { mounted, unmount } = useMountedWhileVisible(visible);
  const initialValue = kind === "none" && visible ? 1 : 0;
  const scrimOpacity = useRef(new Animated.Value(initialValue)).current;
  const surfaceProgress = useRef(new Animated.Value(initialValue)).current;
  const animatingRef = useRef(false);
  const slideDistance = useLatchedDistance(
    awaitingMeasure ? offscreenHeight : desiredDistance,
    animatingRef,
  );
  const onDismissedRef = useRef(input.onDismissed);
  onDismissedRef.current = input.onDismissed;

  const finishExit = useCallback(() => {
    unmount();
    onDismissedRef.current?.();
  }, [unmount]);

  useEffect(
    () =>
      driveModalTransition({
        kind,
        visible,
        mounted,
        awaitingMeasure,
        reducedMotion,
        scrimOpacity,
        surfaceProgress,
        animatingRef,
        finishExit,
      }),
    [
      visible,
      mounted,
      awaitingMeasure,
      kind,
      reducedMotion,
      scrimOpacity,
      surfaceProgress,
      finishExit,
    ],
  );

  return { mounted, scrimOpacity, surfaceProgress, slideDistance };
};

const driveModalTransition = (input: {
  readonly kind: ModalKind;
  readonly visible: boolean;
  readonly mounted: boolean;
  readonly awaitingMeasure: boolean;
  readonly reducedMotion: boolean;
  readonly scrimOpacity: Animated.Value;
  readonly surfaceProgress: Animated.Value;
  readonly animatingRef: { current: boolean };
  readonly finishExit: () => void;
}) => {
  if (input.kind === "none") {
    applyInstantVisibility(input);
    return;
  }
  if (input.mounted === false || input.awaitingMeasure) return;
  input.animatingRef.current = true;
  const stop = runModalAnimation({
    kind: input.kind,
    visible: input.visible,
    reducedMotion: input.reducedMotion,
    scrimOpacity: input.scrimOpacity,
    surfaceProgress: input.surfaceProgress,
    onComplete: (finished) => {
      input.animatingRef.current = false;
      if (finished && !input.visible) input.finishExit();
    },
  });
  return () => {
    input.animatingRef.current = false;
    stop();
  };
};

const applyInstantVisibility = (input: {
  readonly visible: boolean;
  readonly mounted: boolean;
  readonly scrimOpacity: Animated.Value;
  readonly surfaceProgress: Animated.Value;
  readonly finishExit: () => void;
}) => {
  const value = input.visible ? 1 : 0;
  input.scrimOpacity.setValue(value);
  input.surfaceProgress.setValue(value);
  if (!input.visible && input.mounted) input.finishExit();
};

const runModalAnimation = (input: {
  readonly kind: "slide" | "fade";
  readonly visible: boolean;
  readonly reducedMotion: boolean;
  readonly scrimOpacity: Animated.Value;
  readonly surfaceProgress: Animated.Value;
  readonly onComplete: (finished: boolean) => void;
}) => {
  const toValue = input.visible ? 1 : 0;
  const scrimPhase = pickPhase(input.kind, "scrim", input.visible, input.reducedMotion);
  const surfacePhase = pickPhase(input.kind, "surface", input.visible, input.reducedMotion);
  const run = Animated.parallel([
    timing(input.scrimOpacity, toValue, scrimPhase),
    timing(input.surfaceProgress, toValue, surfacePhase),
  ]);
  run.start(({ finished }) => {
    input.onComplete(finished);
  });
  return () => run.stop();
};

const specFor = (kind: "slide" | "fade", part: "surface" | "scrim") => {
  if (kind === "slide") {
    return part === "surface" ? MOTION_SPEC.sheet : MOTION_SPEC.sheetScrim;
  }
  return part === "surface" ? MOTION_SPEC.dialog : MOTION_SPEC.dialogScrim;
};

const pickPhase = (
  kind: "slide" | "fade",
  part: "surface" | "scrim",
  opening: boolean,
  reducedMotion: boolean,
): MotionPhase => {
  const spec = specFor(kind, part);
  if (reducedMotion) return opening ? spec.reducedEnter : spec.reducedExit;
  return opening ? spec.enter : spec.exit;
};

const timing = (value: Animated.Value, toValue: number, phase: MotionPhase) =>
  Animated.timing(value, {
    toValue,
    duration: phase.durationMs,
    easing: motionEasing[phase.easing],
    useNativeDriver: nativeMotionDriver(),
  });

const buildSurfaceStyle = (input: {
  readonly kind: ModalKind;
  readonly fadeOnly: boolean;
  readonly progress: Animated.Value;
  readonly slideDistance: number;
}) => {
  const { kind, fadeOnly, progress, slideDistance } = input;
  if (kind === "none") return;
  if (fadeOnly) return { opacity: progress };
  if (kind === "slide") {
    const translateY = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [slideDistance, 0],
    });
    return { transform: [{ translateY }] };
  }
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] });
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  return { opacity: progress, transform: [{ translateY }, { scale }] };
};
