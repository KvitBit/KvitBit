import { createContext, useContext } from "react";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";

export { type SafeAreaSurface, SafeAreaView, type SafeAreaViewProps } from "./safe-area-view";

export type InsetEdge = keyof EdgeInsets;

export interface InsetPadding {
  readonly paddingTop: number;
  readonly paddingRight: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
}

const ALL_EDGES: ReadonlyArray<InsetEdge> = ["top", "right", "bottom", "left"];

export interface InsetPaddingSpec {
  /** Padding on every side, in dp. */
  readonly base: number;
  /** Edges that also clear the window's safe-area inset; all four by default. */
  readonly edges?: ReadonlyArray<InsetEdge>;
}

/** Replaces a `p-*` class on surfaces that reach a window edge (modals, sheets, overlays). */
export const insetPadding = ({
  insets,
  base,
  edges = ALL_EDGES,
}: InsetPaddingSpec & { readonly insets: EdgeInsets }): InsetPadding => {
  const pad = (edge: InsetEdge) => (edges.includes(edge) ? insets[edge] + base : base);
  return {
    paddingTop: pad("top"),
    paddingRight: pad("right"),
    paddingBottom: pad("bottom"),
    paddingLeft: pad("left"),
  };
};

const WindowInsetsContext = createContext<EdgeInsets | null>(null);

/** Set by a frame that narrows `useSafeAreaInsets` for its children (SystemNoticeFrame zeroes top). */
export const WindowInsetsProvider = WindowInsetsContext.Provider;

/** The whole window's insets, for surfaces that cover it (modals) even inside a narrowing frame. */
export const useWindowInsets = (): EdgeInsets => {
  const local = useSafeAreaInsets();
  return useContext(WindowInsetsContext) ?? local;
};

export const useInsetPadding = (spec: InsetPaddingSpec): InsetPadding =>
  insetPadding({ ...spec, insets: useWindowInsets() });

/**
 * Spread on every RN `Modal`. Android draws the modal under the system bars as iOS does (RN 0.88
 * forces this when edge-to-edge is on), so `useWindowInsets` padding applies on both. iOS Modals
 * default to portrait only, which would rotate a modal opened in landscape.
 */
export const FULL_WINDOW_MODAL = {
  statusBarTranslucent: true,
  navigationBarTranslucent: true,
  supportedOrientations: ["portrait", "portrait-upside-down", "landscape-left", "landscape-right"],
} as const;
