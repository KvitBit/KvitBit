import { type MarkFill, type MarkMaster, markDefaultFill, markFills, markMasters } from "./mark";
import { assertAllowedFill, assertPositiveSize, escapeXmlText } from "./svg";

/** Push-Fuse 2:1 brand loader canvas: N2 mark (256×256) + right conveyor runway. */
export const LOADER_GRID_WIDTH = 348;
export const LOADER_GRID_HEIGHT = 256;
export const LOADER_VIEW_BOX = "0 0 348 256" as const;

/** Duration of a single chevron punch beat in milliseconds. */
export const LOADER_BEAT_MS = 380;
export const LOADER_STEM_CYCLE_MS = LOADER_BEAT_MS * 2;
export const LOADER_UNIT_CYCLE_MS = LOADER_BEAT_MS * 6;

export interface LoaderMasterGeometry {
  readonly gap: number;
  readonly stemX: number;
  readonly stemRight: number;
  readonly notchX: number;
  readonly bitX: number;
  readonly strikeX: number;
  readonly chevron: string;
}

/** Per-master loader geometry derived from the committed N2 optical masters. */
export const loaderMasters: Readonly<Record<MarkMaster, LoaderMasterGeometry>> = {
  light: {
    gap: markMasters.light.gap,
    stemX: 36,
    stemRight: 84,
    notchX: 60,
    bitX: 176,
    strikeX: -10,
    chevron: markMasters.light.paths[1],
  },
  dark: {
    gap: markMasters.dark.gap,
    stemX: 34,
    stemRight: 82,
    notchX: 58,
    bitX: 178,
    strikeX: -14,
    chevron: markMasters.dark.paths[1],
  },
};

export interface LoaderPoint {
  readonly x: number;
  readonly y: number;
}

export interface LoaderUnitFrame {
  readonly rideX: number;
  readonly half1X: number;
  readonly half2X: number;
}

export interface LoaderFrame {
  readonly chevronX: number;
  readonly stemRecoilX: number;
  readonly divots: readonly [LoaderPoint, LoaderPoint];
  readonly notches: readonly [LoaderPoint, LoaderPoint];
  readonly units: readonly [LoaderUnitFrame, LoaderUnitFrame, LoaderUnitFrame];
}

type EaseFn = (t: number) => number;

const linear: EaseFn = (t) => t;

const bezierSample = (a: number, b: number, u: number): number =>
  ((3 * a - 3 * b + 1) * u + (3 * b - 6 * a)) * u * u + 3 * a * u;

const bezierSlope = (a: number, b: number, u: number): number =>
  (3 * (3 * a - 3 * b + 1) * u + 2 * (3 * b - 6 * a)) * u + 3 * a;

const cubicBezier =
  (x1: number, y1: number, x2: number, y2: number): EaseFn =>
  (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let u = x;
    for (let i = 0; i < 6; i++) {
      const err = bezierSample(x1, x2, u) - x;
      const slope = bezierSlope(x1, x2, u);
      if (Math.abs(slope) < 1e-6) break;
      u = Math.min(1, Math.max(0, u - err / slope));
    }
    return bezierSample(y1, y2, u);
  };

const EASE_REBOUND = cubicBezier(0.2, 0.92, 0.3, 1);
const EASE_COCK = cubicBezier(0.4, 0, 0.2, 1);
const EASE_STRIKE = cubicBezier(0.75, 0, 0.92, 0.25);
const EASE_RECOIL = cubicBezier(0.22, 1, 0.36, 1);
const EASE_IN = cubicBezier(0.42, 0, 1, 1);
const EASE_HALF1 = cubicBezier(0.22, 0.88, 0.34, 1);
const EASE_PUSH = cubicBezier(0.22, 0.72, 0.52, 1);

interface TrackSegment {
  readonly start: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
  readonly ease: EaseFn;
}

const sampleTrack = (segments: readonly TrackSegment[], progress: number): number => {
  for (const seg of segments) {
    if (progress <= seg.end) {
      const span = seg.end - seg.start;
      const local = span <= 0 ? 1 : (progress - seg.start) / span;
      return seg.from + (seg.to - seg.from) * seg.ease(local);
    }
  }
  const last = segments.at(-1);
  return last === undefined ? 0 : last.to;
};

const wrapProgress = (elapsedMs: number, cycleMs: number): number => {
  const mod = elapsedMs % cycleMs;
  return (mod < 0 ? mod + cycleMs : mod) / cycleMs;
};

const RECOIL_SEGMENTS: readonly TrackSegment[] = [
  { start: 0, end: 0.28, from: -2.5, to: 0, ease: EASE_RECOIL },
  { start: 0.28, end: 0.94, from: 0, to: 0, ease: linear },
  { start: 0.94, end: 1, from: 0, to: -2.5, ease: EASE_IN },
];

const RIDE_SEGMENTS: readonly TrackSegment[] = [
  { start: 0, end: 0.2667, from: 0, to: 0, ease: linear },
  { start: 0.2667, end: 0.9867, from: 0, to: 146.88, ease: linear },
  { start: 0.9867, end: 1, from: 0, to: 0, ease: linear },
];

const HALF1_SEGMENTS: readonly TrackSegment[] = [
  { start: 0, end: 0.115, from: -85, to: -21, ease: EASE_HALF1 },
  { start: 0.115, end: 0.1667, from: -21, to: -21, ease: linear },
  { start: 0.1667, end: 0.2667, from: -21, to: 0, ease: EASE_PUSH },
  { start: 0.2667, end: 0.9867, from: 0, to: 0, ease: linear },
  { start: 0.9867, end: 1, from: -85, to: -85, ease: linear },
];

const HALF2_SEGMENTS: readonly TrackSegment[] = [
  { start: 0, end: 0.1667, from: -68, to: -68, ease: linear },
  { start: 0.1667, end: 0.2667, from: -68, to: 0, ease: EASE_PUSH },
  { start: 0.2667, end: 0.9867, from: 0, to: 0, ease: linear },
  { start: 0.9867, end: 1, from: -68, to: -68, ease: linear },
];

const sampleChevronX = (strikeX: number, p: number): number =>
  sampleTrack(
    [
      { start: 0, end: 0.38, from: strikeX, to: 0, ease: EASE_REBOUND },
      { start: 0.38, end: 0.76, from: 0, to: 6, ease: EASE_COCK },
      { start: 0.76, end: 1, from: 6, to: strikeX, ease: EASE_STRIKE },
    ],
    p,
  );

const sampleDivot = (p: number): LoaderPoint =>
  p <= 0.51 ? { x: 0, y: -140 + (142.8 * p) / 0.51 } : { x: 40, y: -140 };

const sampleNotch = (p: number): LoaderPoint => {
  if (p < 0.46 || p >= 0.99) return { x: 34, y: -11.2 };
  if (p < 0.5) {
    const u = (p - 0.46) / 0.04;
    return { x: 34 * (1 - u), y: -11.2 * (1 - u) };
  }
  return { x: 0, y: (137.2 * (p - 0.5)) / 0.49 };
};

/** One conveyor unit's transforms at loop time `elapsedMs` (unit 0's phase). */
export const sampleLoaderUnit = (elapsedMs: number): LoaderUnitFrame => {
  const p = wrapProgress(elapsedMs, LOADER_UNIT_CYCLE_MS);
  return {
    rideX: sampleTrack(RIDE_SEGMENTS, p),
    half1X: sampleTrack(HALF1_SEGMENTS, p),
    half2X: sampleTrack(HALF2_SEGMENTS, p),
  };
};

export interface LoaderFrameOptions {
  readonly master: MarkMaster;
  readonly elapsedMs: number;
}

/** Chevron punch and stem recoil at loop time `elapsedMs`. */
export const sampleLoaderBeat = ({
  master,
  elapsedMs,
}: LoaderFrameOptions): Pick<LoaderFrame, "chevronX" | "stemRecoilX"> => {
  const beatP = wrapProgress(elapsedMs, LOADER_BEAT_MS);
  return {
    chevronX: sampleChevronX(loaderMasters[master].strikeX, beatP),
    stemRecoilX: sampleTrack(RECOIL_SEGMENTS, beatP),
  };
};

/** Stem-mask divots and notches at loop time `elapsedMs`. */
export const sampleLoaderStem = (elapsedMs: number): Pick<LoaderFrame, "divots" | "notches"> => {
  const stemP0 = wrapProgress(elapsedMs, LOADER_STEM_CYCLE_MS);
  const stemP1 = wrapProgress(elapsedMs + LOADER_BEAT_MS, LOADER_STEM_CYCLE_MS);
  return {
    divots: [sampleDivot(stemP0), sampleDivot(stemP1)],
    notches: [sampleNotch(stemP0), sampleNotch(stemP1)],
  };
};

/** Evaluate the exact Push-Fuse 2:1 loader geometry transforms at `elapsedMs`. */
export const sampleLoaderFrame = ({ master, elapsedMs }: LoaderFrameOptions): LoaderFrame => ({
  ...sampleLoaderBeat({ master, elapsedMs }),
  ...sampleLoaderStem(elapsedMs),
  units: [
    sampleLoaderUnit(elapsedMs),
    sampleLoaderUnit(elapsedMs + LOADER_BEAT_MS * 2),
    sampleLoaderUnit(elapsedMs + LOADER_BEAT_MS * 4),
  ],
});

interface LoaderSvgCommonOptions {
  /** Pixel height attribute. Width scales proportionally to the 348×256 grid. Defaults to 256. */
  readonly height?: number;
  readonly title?: string;
}

export type LoaderSvgOptions = {
  [M in MarkMaster]: LoaderSvgCommonOptions & {
    readonly master: M;
    /** One of the master's shipped inks. Defaults to the master's brand ink. */
    readonly fill?: MarkFill<M>;
  };
}[MarkMaster];

const loaderStyleBlock = (strikeX: number): string => `  <style>
    .kv-chevron { animation: kv-chevron 380ms linear infinite; }
    .kv-stem { animation: kv-recoil 380ms linear infinite; }
    .kv-divot-a { animation: kv-divot 760ms linear infinite; }
    .kv-divot-b { animation: kv-divot 760ms linear -380ms infinite; }
    .kv-notch-a { animation: kv-notch 760ms linear infinite; }
    .kv-notch-b { animation: kv-notch 760ms linear -380ms infinite; }
    .kv-u0 { --u: 0ms; animation: kv-ride 2280ms linear var(--u) infinite; }
    .kv-u1 { --u: -760ms; animation: kv-ride 2280ms linear var(--u) infinite; }
    .kv-u2 { --u: -1520ms; animation: kv-ride 2280ms linear var(--u) infinite; }
    .kv-h1 { animation: kv-h1 2280ms linear var(--u, 0ms) infinite; }
    .kv-h2 { animation: kv-h2 2280ms linear var(--u, 0ms) infinite; }
    @keyframes kv-chevron {
      0% { transform: translateX(${strikeX}px); animation-timing-function: cubic-bezier(0.2, 0.92, 0.3, 1); }
      38% { transform: translateX(0px); animation-timing-function: cubic-bezier(0.4, 0, 0.2, 1); }
      76% { transform: translateX(6px); animation-timing-function: cubic-bezier(0.75, 0, 0.92, 0.25); }
      100% { transform: translateX(${strikeX}px); }
    }
    @keyframes kv-recoil {
      0% { transform: translateX(-2.5px); animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1); }
      28%, 94% { transform: translateX(0px); animation-timing-function: ease-in; }
      100% { transform: translateX(-2.5px); }
    }
    @keyframes kv-divot {
      0% { transform: translate(0px, -140px); animation-timing-function: linear; }
      51% { transform: translate(0px, 2.8px); animation-timing-function: step-end; }
      51.2%, 100% { transform: translate(40px, -140px); }
    }
    @keyframes kv-notch {
      0%, 46% { transform: translate(34px, -11.2px); animation-timing-function: linear; }
      50% { transform: translate(0px, 0px); animation-timing-function: linear; }
      99% { transform: translate(0px, 137.2px); animation-timing-function: step-end; }
      99.2%, 100% { transform: translate(34px, -11.2px); }
    }
    @keyframes kv-ride {
      0%, 26.67% { transform: translateX(0px); animation-timing-function: linear; }
      98.67% { transform: translateX(146.88px); animation-timing-function: step-end; }
      99%, 100% { transform: translateX(0px); }
    }
    @keyframes kv-h1 {
      0% { transform: translateX(-85px); animation-timing-function: cubic-bezier(0.22, 0.88, 0.34, 1); }
      11.5% { transform: translateX(-21px); }
      16.67% { transform: translateX(-21px); animation-timing-function: cubic-bezier(0.22, 0.72, 0.52, 1); }
      26.67%, 98.67% { transform: translateX(0px); animation-timing-function: step-end; }
      99%, 100% { transform: translateX(-85px); }
    }
    @keyframes kv-h2 {
      0%, 16.67% { transform: translateX(-68px); animation-timing-function: cubic-bezier(0.22, 0.72, 0.52, 1); }
      26.67%, 98.67% { transform: translateX(0px); animation-timing-function: step-end; }
      99%, 100% { transform: translateX(-68px); }
    }
    @keyframes kv-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.42; }
    }
    @media (prefers-reduced-motion: reduce) {
      .kv-chevron, .kv-stem, .kv-u0, .kv-h1, .kv-h2 { animation: none; transform: none; }
      .kv-notch-a { animation: none; transform: translateY(14px); }
      .kv-notch-b, .kv-divot-a, .kv-divot-b { animation: none; transform: translateX(48px); }
      .kv-u1, .kv-u2 { animation: none; opacity: 0; }
      .kv-root { animation: kv-pulse 2.2s ease-in-out infinite; }
    }
  </style>`;

const unitMarkup = (bitX: number, cls: string): string =>
  `      <g class="${cls}">
        <rect class="kv-h1" x="${bitX + 21}" y="106" width="23" height="44"/>
        <rect class="kv-h2" x="${bitX}" y="106" width="23" height="44"/>
      </g>`;

/** Standalone animated Push-Fuse 2:1 loader SVG matching `assets/brand/kvitbit-loader-*.svg`. */
export const loaderSvg = (options: LoaderSvgOptions): string => {
  const fill = assertAllowedFill({
    master: options.master,
    fill: options.fill ?? markDefaultFill[options.master],
    allowed: markFills[options.master],
  });
  const height = assertPositiveSize({
    label: "loader height",
    size: options.height ?? LOADER_GRID_HEIGHT,
  });
  const width = Math.round((height * LOADER_GRID_WIDTH) / LOADER_GRID_HEIGHT);
  const title = escapeXmlText(options.title ?? "Loading");
  const m = loaderMasters[options.master];
  const divotX = m.stemRight - 7;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${LOADER_VIEW_BOX}" width="${width}" height="${height}" role="img" aria-labelledby="title">
  <title id="title">${title}</title>
${loaderStyleBlock(m.strikeX)}
  <defs>
    <linearGradient id="kv-fade" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="white" stop-opacity="1"/>
      <stop offset="65%" stop-color="white" stop-opacity="1"/>
      <stop offset="86%" stop-color="white" stop-opacity="0"/>
      <stop offset="100%" stop-color="white" stop-opacity="0"/>
    </linearGradient>
    <mask id="kv-stem-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${LOADER_GRID_WIDTH}" height="${LOADER_GRID_HEIGHT}">
      <rect x="0" y="0" width="${LOADER_GRID_WIDTH}" height="${LOADER_GRID_HEIGHT}" fill="white"/>
      <rect class="kv-divot-a" x="${divotX}" y="92" width="28" height="44" fill="black"/>
      <rect class="kv-divot-b" x="${divotX}" y="92" width="28" height="44" fill="black"/>
      <rect class="kv-notch-a" x="${m.notchX}" y="92" width="42" height="44" fill="black"/>
      <rect class="kv-notch-b" x="${m.notchX}" y="92" width="42" height="44" fill="black"/>
    </mask>
    <mask id="kv-right-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${LOADER_GRID_WIDTH}" height="${LOADER_GRID_HEIGHT}">
      <rect x="128" y="0" width="${LOADER_GRID_WIDTH - 128}" height="${LOADER_GRID_HEIGHT}" fill="url(#kv-fade)"/>
      <path class="kv-chevron" d="${m.chevron}" fill="black" stroke="black" stroke-width="${m.gap * 2}" stroke-linejoin="miter"/>
    </mask>
  </defs>
  <g class="kv-root" fill="${fill}">
    <g class="kv-stem">
      <rect x="${m.stemX}" y="32" width="48" height="192" mask="url(#kv-stem-mask)"/>
    </g>
    <path class="kv-chevron" d="${m.chevron}"/>
    <g mask="url(#kv-right-mask)">
${unitMarkup(m.bitX, "kv-u0")}
${unitMarkup(m.bitX, "kv-u1")}
${unitMarkup(m.bitX, "kv-u2")}
    </g>
  </g>
</svg>
`;
};
