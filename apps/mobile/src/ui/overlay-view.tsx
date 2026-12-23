/**
 * Shell overlay (ui-port-contracts 2.5): snackbar toasts and confirmation dialogs, hosted once in
 * the root layout and reached through `useOverlay`.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Pressable, View } from "react-native";
import { forkMobileEffect, runMobileEffect } from "../runtime/request-intent";
import { useTheme } from "../theme/theme-provider";
import { BackdropModal } from "./backdrop-modal";
import { Button } from "./button";
import { MOTION_SPEC, motionEasing, nativeMotionDriver, useReducedMotion } from "./motion";
import {
  type ConfirmRequest,
  ObstructionContext,
  type Overlay,
  OverlayContext,
  type OverlayObstruction,
  ReportObstructionContext,
  useBottomOverlayPlacement,
} from "./overlay-context";
import { insetPadding, useWindowInsets } from "./safe-area";
import { Text } from "./text";

interface ToastState {
  readonly id: number;
  readonly text: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}

type DialogState = ConfirmRequest & { readonly resolve: (ok: boolean) => void };

const withReport = (
  reports: ReadonlyMap<string, OverlayObstruction>,
  id: string,
  obstruction: OverlayObstruction | undefined,
): ReadonlyMap<string, OverlayObstruction> => {
  const current = reports.get(id);
  const same =
    obstruction === undefined
      ? current === undefined
      : current?.bottom === obstruction.bottom && current.left === obstruction.left;
  if (same) return reports;
  const next = new Map(reports);
  if (obstruction === undefined) next.delete(id);
  else next.set(id, obstruction);
  return next;
};

/** Collects what the dock, pinned footers and the navigation pane cover, for bottom overlays. */
function useObstructions() {
  const [reports, setReports] = useState<ReadonlyMap<string, OverlayObstruction>>(new Map());
  const report = useCallback(
    (id: string, obstruction: OverlayObstruction | undefined) =>
      setReports((current) => withReport(current, id, obstruction)),
    [],
  );
  const all = Arr.fromIterable(reports.values());
  const bottom = Math.max(0, ...Arr.map(all, (o) => o.bottom));
  const left = Math.max(0, ...Arr.map(all, (o) => o.left));
  const covered = useMemo(() => ({ bottom, left }), [bottom, left]);
  return { report, covered };
}

export function OverlayProvider(props: { readonly children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const obstructions = useObstructions();
  const seq = useRef(0);
  const showToast = useCallback<Overlay["toast"]>((text, action) => {
    const id = ++seq.current;
    setToast(action === undefined ? { id, text } : { id, text, action });
    forkMobileEffect(
      Effect.sleep("5 seconds").pipe(
        Effect.andThen(
          Effect.sync(() => setToast((current) => (current?.id === id ? null : current))),
        ),
      ),
    );
  }, []);
  const confirm = useCallback<Overlay["confirm"]>(
    (request) =>
      runMobileEffect(
        Effect.callback<boolean>((resume) =>
          setDialog({ ...request, resolve: (ok) => resume(Effect.succeed(ok)) }),
        ),
      ),
    [],
  );
  const value = useMemo(() => ({ toast: showToast, confirm }), [showToast, confirm]);
  const close = (ok: boolean) => {
    dialog?.resolve(ok);
    setDialog(null);
  };
  return (
    <OverlayContext.Provider value={value}>
      <ReportObstructionContext.Provider value={obstructions.report}>
        <ObstructionContext.Provider value={obstructions.covered}>
          {props.children}
          <ToastView toast={toast} onDismiss={() => setToast(null)} />
          <ConfirmDialog dialog={dialog} onClose={close} />
        </ObstructionContext.Provider>
      </ReportObstructionContext.Provider>
    </OverlayContext.Provider>
  );
}

const pickToastPhase = (visible: boolean, reducedMotion: boolean) => {
  if (reducedMotion)
    return visible ? MOTION_SPEC.toast.reducedEnter : MOTION_SPEC.toast.reducedExit;
  return visible ? MOTION_SPEC.toast.enter : MOTION_SPEC.toast.exit;
};

function ToastView(props: { readonly toast: ToastState | null; readonly onDismiss: () => void }) {
  const placement = useBottomOverlayPlacement();
  const reducedMotion = useReducedMotion();
  const [rendered, setRendered] = useState<ToastState | null>(props.toast);
  const progress = useRef(new Animated.Value(0)).current;

  if (props.toast !== null && props.toast !== rendered) {
    setRendered(props.toast);
  }

  useEffect(() => {
    const visible = props.toast !== null;
    if (!visible && rendered === null) return;
    const phase = pickToastPhase(visible, reducedMotion);
    const anim = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: phase.durationMs,
      easing: motionEasing[phase.easing],
      useNativeDriver: nativeMotionDriver(),
    });
    anim.start(({ finished }) => {
      if (finished && !visible) setRendered(null);
    });
    return () => anim.stop();
  }, [props.toast, rendered, reducedMotion, progress]);

  if (rendered === null) return null;
  const { action } = rendered;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] });
  const animatedStyle = reducedMotion
    ? { opacity: progress }
    : { opacity: progress, transform: [{ translateY }] };

  return (
    <View accessibilityLiveRegion="polite" className="absolute" style={placement}>
      <Animated.View
        className="flex-row items-center gap-3 rounded-control bg-inverse-surface p-4"
        style={animatedStyle}
      >
        <Text variant="bodyMedium" color="inverseOnSurface" className="flex-1">
          {rendered.text}
        </Text>
        {action !== undefined && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              action.onPress();
              props.onDismiss();
            }}
          >
            <Text variant="labelLarge" color="inversePrimary">
              {action.label}
            </Text>
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

function ConfirmDialog(props: {
  readonly dialog: DialogState | null;
  readonly onClose: (ok: boolean) => void;
}) {
  const theme = useTheme();
  const insets = useWindowInsets();
  const { dialog, onClose } = props;
  const [rendered, setRendered] = useState<DialogState | null>(dialog);
  if (dialog !== null && dialog !== rendered) {
    setRendered(dialog);
  }
  const shown = dialog ?? rendered;
  return (
    <BackdropModal
      visible={dialog !== null}
      onClose={() => onClose(false)}
      onDismissed={() => setRendered(null)}
      backdropStyle={insetPadding({ insets, base: 24 })}
    >
      <View
        accessibilityRole="alert"
        className="w-full max-w-xl gap-4 bg-surface-container-high p-6"
        style={{ borderRadius: theme.shape.panel + 12 }}
      >
        <Text variant="headlineSmall">{shown?.title ?? ""}</Text>
        {shown?.body !== undefined && (
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {shown.body}
          </Text>
        )}
        <View className="flex-row justify-end gap-2">
          <Button kind="text" label={shown?.cancelLabel ?? ""} onPress={() => onClose(false)} />
          <Button
            kind={shown?.destructive === true ? "danger" : "filled"}
            label={shown?.confirmLabel ?? ""}
            onPress={() => onClose(true)}
          />
        </View>
      </View>
    </BackdropModal>
  );
}
