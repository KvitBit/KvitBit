import type { Affine, SplashRevealFrame, SplashRevealLayout } from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import type { G, Line, Path, Rect } from "react-native-svg";

export type Matrix = [number, number, number, number, number, number];

/** Parks a hidden node far off-screen; keeps every node mounted so phases never re-render. */
export const HIDDEN_MATRIX: Matrix = [1, 0, 0, 1, -100_000, -100_000];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export const toMatrix = (m: Affine | undefined): Matrix =>
  m === undefined ? HIDDEN_MATRIX : [m[0], m[1], m[2], m[3], m[4], m[5]];

/** Transforms and paint values for every overlay node at one reveal frame. */
export interface RevealPaint {
  readonly dimOpacity: number;
  readonly bg: Matrix;
  readonly stem: Matrix;
  readonly chevron: Matrix;
  readonly bit: Matrix;
  /** Optional status tint over the bit (e.g. post-update green) that fades out as it expands. */
  readonly bitTint: Matrix;
  readonly bitTintOpacity: number;
  /**
   * The negative K clipped to the growing bit. The group stays in screen space and its paths
   * reuse the stem and chevron transforms, so no two updates must land together to keep its shape.
   */
  readonly negative: Matrix;
  readonly clipBit: Matrix;
  readonly negativeStem: Matrix;
  readonly negativeChevron: Matrix;
  readonly flood: Matrix;
  /** The unsplit negative K during the hold. */
  readonly holdStem: Matrix;
  readonly holdChevron: Matrix;
  /** Strip group transforms in `layout.strips` draw order. */
  readonly strips: readonly Matrix[];
  readonly stripStem: Matrix;
  readonly stripChevron: Matrix;
  /** Seam groups sit off-screen unless flashing, so no seam ever shows during the negative hold. */
  readonly seams: Matrix;
  readonly seamOpacity: number;
  /** Seam stroke widths: the stem-edge cut and the other strip seams. */
  readonly seamCutWidth: number;
  readonly seamWidth: number;
}

const when = (visible: boolean, m: Affine): Matrix => toMatrix(visible ? m : undefined);

const smoothstep = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Holds full tint while the bit is small (z = 1) and fades to 0 as it expands to flood. */
const bitTintAt = (z: number, zMax: number): number => {
  if (z <= 1.001) return 1;
  const span = Math.log(Math.max(zMax, 2));
  const t = Math.min(1, Math.max(0, (Math.log(z) / span) * 1.15));
  return 1 - smoothstep(t);
};

export const revealPaint = ({
  layout,
  frame,
  tinted = false,
}: {
  readonly layout: SplashRevealLayout;
  readonly frame: SplashRevealFrame;
  readonly tinted?: boolean | undefined;
}): RevealPaint => {
  const mark = frame.phase === "mark";
  const hold = frame.phase === "negative";
  const negative = mark && frame.z > 1.001;
  const bitTintOpacity = tinted && mark ? bitTintAt(frame.z, layout.zMax) : 0;
  const flash = frame.flash > 0.01 ? frame.flash : 0;
  return {
    dimOpacity: frame.appDim,
    bg: when(mark, IDENTITY),
    stem: when(mark, frame.stem),
    chevron: when(mark, frame.chevron),
    bit: when(mark, frame.bit),
    bitTint: when(bitTintOpacity > 0, frame.bit),
    bitTintOpacity,
    // Parked while the group is hidden, so they cost no native commits until the bit grows.
    negative: when(negative, IDENTITY),
    clipBit: when(negative, frame.bit),
    negativeStem: when(negative, frame.stem),
    negativeChevron: when(negative, frame.chevron),
    flood: when(frame.flood, layout.frame),
    holdStem: when(hold, frame.stem),
    holdChevron: when(hold, frame.chevron),
    strips: Arr.map(frame.strips, (strip) => toMatrix(strip.matrix)),
    stripStem: toMatrix(frame.stripStem),
    stripChevron: toMatrix(frame.stripChevron),
    seams: when(flash > 0, IDENTITY),
    seamOpacity: flash,
    seamCutWidth: 3.2 * flash,
    seamWidth: 1.8 * flash,
  };
};

/** Crisp fade used instead of the kinetic reveal under reduced motion and on web. */
export const REVEAL_FADE_MS = 180;

type SvgNode = G<Record<never, never>> | Rect | Path | Line;

interface StripNodes {
  group: SvgNode | null;
}

export interface RevealNodes {
  dim: SvgNode | null;
  bg: SvgNode | null;
  stem: SvgNode | null;
  chevron: SvgNode | null;
  bit: SvgNode | null;
  bitTint: SvgNode | null;
  negative: SvgNode | null;
  clipBit: SvgNode | null;
  negativeStem: SvgNode | null;
  negativeChevron: SvgNode | null;
  flood: SvgNode | null;
  holdStem: SvgNode | null;
  holdChevron: SvgNode | null;
  stripStem: SvgNode | null;
  stripChevron: SvgNode | null;
  seamCut: SvgNode | null;
  seams: SvgNode | null;
  readonly strips: StripNodes[];
}

export const createRevealNodes = (): RevealNodes => ({
  dim: null,
  bg: null,
  stem: null,
  chevron: null,
  bit: null,
  bitTint: null,
  negative: null,
  clipBit: null,
  negativeStem: null,
  negativeChevron: null,
  flood: null,
  holdStem: null,
  holdChevron: null,
  stripStem: null,
  stripChevron: null,
  seamCut: null,
  seams: null,
  strips: [],
});

interface NodeProps {
  readonly matrix?: Matrix;
  readonly opacity?: number;
  readonly strokeWidth?: number;
}

const setNode = (node: SvgNode | null, props: NodeProps) => {
  if (node === null || !(node.setNativeProps instanceof globalThis.Function)) return;
  node.setNativeProps(props);
};

const MATRIX_NODES = [
  "bg",
  "stem",
  "chevron",
  "bit",
  "clipBit",
  "negative",
  "negativeStem",
  "negativeChevron",
  "flood",
  "holdStem",
  "holdChevron",
  "stripStem",
  "stripChevron",
] as const;

type NamedNode = (typeof MATRIX_NODES)[number] | "bitTint" | "dim" | "seamCut" | "seams";

/** One native update: a named node, or a strip group by its index in `layout.strips`. */
export interface PaintUpdate {
  readonly node: NamedNode | number;
  readonly props: NodeProps;
}

/**
 * The native updates that turn `previous` into `paint`, unchanged nodes skipped.
 * Fabric commits each `setNativeProps` on its own and may draw between them, so nodes that
 * appear go first and nodes that vanish go last: a half-applied frame never uncovers the app.
 */
export const paintUpdates = ({
  previous,
  paint,
}: {
  readonly previous: RevealPaint | undefined;
  readonly paint: RevealPaint;
}): readonly PaintUpdate[] => {
  const before = previous === undefined ? [] : nodeProps(previous);
  const entries = Arr.map(nodeProps(paint), ([node, props], index) => ({
    node,
    props,
    before: before[index]?.[1],
  }));
  const keyed = Arr.map(entries, (entry, index) => ({
    entry,
    key: drawKey(visibilityRank(entry), index, entries.length),
  }));
  const ranked = Arr.filter(keyed, ({ entry }) => entry.before === undefined || !sameProps(entry));
  return Arr.map(
    Arr.sort(
      ranked,
      Order.mapInput(Order.Number, (r: { readonly key: number }) => r.key),
    ),
    ({ entry }) => ({ node: entry.node, props: entry.props }),
  );
};

export const applyRevealPaint = ({
  nodes,
  updates,
}: {
  readonly nodes: RevealNodes;
  readonly updates: readonly PaintUpdate[];
}): void => {
  for (const update of updates) {
    const node = Predicate.isNumber(update.node)
      ? (nodes.strips[update.node]?.group ?? null)
      : nodes[update.node];
    setNode(node, update.props);
  }
};

interface PaintEntry {
  readonly node: NamedNode | number;
  readonly props: NodeProps;
  readonly before: NodeProps | undefined;
}

/** Every node's native props, listed in draw order (bottom first). */
const nodeProps = (paint: RevealPaint): ReadonlyArray<readonly [NamedNode | number, NodeProps]> => {
  const seam = { matrix: paint.seams, opacity: paint.seamOpacity };
  return [
    ["dim", { opacity: paint.dimOpacity }],
    ...Arr.map(MATRIX_NODES, (name) => [name, { matrix: paint[name] }] as const),
    ["bitTint", { matrix: paint.bitTint, opacity: paint.bitTintOpacity }],
    ...Arr.map(paint.strips, (matrix, index) => [index, { matrix }] as const),
    ["seamCut", { ...seam, strokeWidth: paint.seamCutWidth }],
    ["seams", { ...seam, strokeWidth: paint.seamWidth }],
  ];
};

const sameMatrix = (a: Matrix | undefined, b: Matrix | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && Arr.every(a, (v, i) => v === b[i]));

const sameProps = ({ props, before }: PaintEntry): boolean =>
  sameMatrix(props.matrix, before?.matrix) &&
  props.opacity === before?.opacity &&
  props.strokeWidth === before?.strokeWidth;

const isHidden = (props: NodeProps | undefined): boolean =>
  props?.matrix !== undefined && sameMatrix(props.matrix, HIDDEN_MATRIX);

/**
 * Sort key: appearing nodes first and topmost first, so each lands on what the frame already
 * shows (the hold K on the identical negative K, then the flood under it); then moves and
 * vanishing nodes, bottom first.
 */
const drawKey = (rank: number, index: number, count: number): number =>
  rank * count + (rank === 0 ? count - 1 - index : index);

/** 0: the node appears, 1: it changes in place, 2: it vanishes. */
const visibilityRank = (entry: PaintEntry): number => {
  if (isHidden(entry.props)) return 2;
  return entry.before === undefined || isHidden(entry.before) ? 0 : 1;
};
