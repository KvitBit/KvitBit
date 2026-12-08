import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";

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

export const useInsetPadding = (spec: InsetPaddingSpec): InsetPadding =>
  insetPadding({ ...spec, insets: useSafeAreaInsets() });

/**
 * Spread on every RN `Modal`: Android then draws the modal window under the status and navigation
 * bars, as iOS does, so the window insets from `useSafeAreaInsets` apply inside it on both.
 */
export const EDGE_TO_EDGE_MODAL = {
  statusBarTranslucent: true,
  navigationBarTranslucent: true,
} as const;
