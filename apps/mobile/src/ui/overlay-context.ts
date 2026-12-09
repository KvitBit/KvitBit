import * as Option from "effect/Option";
import { createContext, useCallback, useContext, useId } from "react";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";
import { space } from "./tokens";

export interface ConfirmRequest {
  readonly title: string;
  readonly body?: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly destructive?: boolean;
}

export interface Overlay {
  readonly toast: (
    text: string,
    action?: { readonly label: string; readonly onPress: () => void },
  ) => void;
  /** Resolves true when the user confirms. */
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>;
}

export const OverlayContext = createContext<Overlay | null>(null);

/** The bare context, for tests that record toasts and answer confirmations. */
export const OverlayContextProvider = OverlayContext.Provider;

export const useOverlay = (): Overlay => {
  const value = useContext(OverlayContext);
  return Option.getOrThrowWith(
    Option.fromNullOr(value),
    () => new Error("useOverlay needs an OverlayProvider"),
  );
};

/** How far app chrome (the dock, a pinned footer, the navigation pane) reaches in from the window's bottom and left edges, in dp. */
export interface OverlayObstruction {
  readonly bottom: number;
  readonly left: number;
}

/** The union of every reported obstruction; bottom toasts and banners stay clear of it. */
export const ObstructionContext = createContext<OverlayObstruction>({ bottom: 0, left: 0 });

type ReportObstruction = (id: string, obstruction: OverlayObstruction | undefined) => void;

export const ReportObstructionContext = createContext<ReportObstruction>(() => undefined);

/** Reports what the caller covers under a stable id; `undefined` withdraws the report. */
export const useReportObstruction = (): ((obstruction: OverlayObstruction | undefined) => void) => {
  const id = useId();
  const report = useContext(ReportObstructionContext);
  return useCallback((obstruction) => report(id, obstruction), [id, report]);
};

/** Places a bottom toast or banner 16 dp above the system bar or covering chrome, inside the side insets and right of the navigation pane. */
export const bottomOverlayPlacement = ({
  insets,
  covered,
  horizontalMargin = space.lg,
}: {
  readonly insets: EdgeInsets;
  readonly covered: OverlayObstruction;
  readonly horizontalMargin?: number;
}) => ({
  bottom: Math.max(insets.bottom, covered.bottom) + space.lg,
  left: Math.max(insets.left, covered.left) + horizontalMargin,
  right: insets.right + horizontalMargin,
});

export const useBottomOverlayPlacement = (horizontalMargin: number = space.lg) =>
  bottomOverlayPlacement({
    insets: useSafeAreaInsets(),
    covered: useContext(ObstructionContext),
    horizontalMargin,
  });
