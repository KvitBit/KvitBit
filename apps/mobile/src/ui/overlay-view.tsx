/**
 * Shell overlay (ui-port-contracts 2.5): snackbar toasts and confirmation dialogs, hosted once in
 * the root layout and reached through `useOverlay`.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { forkMobileEffect, runMobileEffect } from "../runtime/request-intent";
import { useTheme } from "../theme/theme-provider";
import { Button } from "./button";
import {
  type ConfirmRequest,
  ObstructionContext,
  type Overlay,
  OverlayContext,
  type OverlayObstruction,
  ReportObstructionContext,
  useBottomOverlayPlacement,
} from "./overlay-context";
import { FULL_WINDOW_MODAL, insetPadding, useWindowInsets } from "./safe-area";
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
          {toast !== null && <ToastView toast={toast} onDismiss={() => setToast(null)} />}
          <ConfirmDialog dialog={dialog} onClose={close} />
        </ObstructionContext.Provider>
      </ReportObstructionContext.Provider>
    </OverlayContext.Provider>
  );
}

function ToastView(props: { readonly toast: ToastState; readonly onDismiss: () => void }) {
  const { action } = props.toast;
  return (
    <View
      accessibilityLiveRegion="polite"
      className="absolute flex-row items-center gap-3 rounded-control bg-inverse-surface p-4"
      style={useBottomOverlayPlacement()}
    >
      <Text variant="bodyMedium" color="inverseOnSurface" className="flex-1">
        {props.toast.text}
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
  return (
    <Modal
      {...FULL_WINDOW_MODAL}
      transparent
      visible={dialog !== null}
      animationType="fade"
      onRequestClose={() => onClose(false)}
    >
      <View
        className="flex-1 items-center justify-center"
        style={{
          ...insetPadding({ insets, base: 24 }),
          backgroundColor: `${theme.colors.scrim}66`,
        }}
      >
        <View
          accessibilityRole="alert"
          className="w-full max-w-xl gap-4 bg-surface-container-high p-6"
          style={{ borderRadius: theme.shape.panel + 12 }}
        >
          <Text variant="headlineSmall">{dialog?.title ?? ""}</Text>
          {dialog?.body !== undefined && (
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {dialog.body}
            </Text>
          )}
          <View className="flex-row justify-end gap-2">
            <Button kind="text" label={dialog?.cancelLabel ?? ""} onPress={() => onClose(false)} />
            <Button
              kind={dialog?.destructive === true ? "danger" : "filled"}
              label={dialog?.confirmLabel ?? ""}
              onPress={() => onClose(true)}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}
