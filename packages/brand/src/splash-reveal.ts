import * as Arr from "effect/Array";
import { loaderMasters } from "./loader";
import { MARK_GRID_SIZE, type MarkMaster } from "./mark";

/**
 * R2·03 v4 "34.5° True-Axis Lock" splash-to-app reveal. Progress `u` runs 0..1 over
 * `SPLASH_REVEAL_DURATION_MS`: wind-up, flick, click, 2× lock + flood, negative hold, stem-edge slash.
 * Frame `u = 0` is the canonical N2 mark, so it matches the native splash and the settled loader.
 */
export const SPLASH_REVEAL_DURATION_MS = 950;

export interface SplashRevealTuning {
  /** Wind-up and click squash. */
  readonly sq: number;
  /** Turn anticipation dip. */
  readonly ant: number;
  /** 2× lock and negative bounce. */
  readonly bnc: number;
  /** Slash pull-back and shear. */
  readonly cut: number;
}

export const SPLASH_REVEAL_TUNING: SplashRevealTuning = { sq: 1.35, ant: 2, bnc: 1.3, cut: 1.65 };

/** The K settles at 2× its splash size during lock + flood. */
export const SPLASH_REVEAL_K_GROW = 2;

const K = 66 / 96;
const A_DEG = (Math.atan(K) * 180) / Math.PI;
const TH_B = A_DEG - 90;
const HALF_BIT = 22;

export const SPLASH_REVEAL_U = {
  wind: 0.112,
  click: 0.224,
  turn: 0.365,
  flood: 0.594,
  slash: 0.7,
} as const;

/** Affine matrix `[a, b, c, d, e, f]` as in SVG `matrix(a b c d e f)`. */
export type Affine = readonly [number, number, number, number, number, number];

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** Static geometry for one screen size; frames only vary transforms within it. */
export const planSplashReveal = ({
  master,
  width,
  height,
  markSize,
}: {
  readonly master: MarkMaster;
  readonly width: number;
  readonly height: number;
  /** Rendered mark size in px (the native splash image width). */
  readonly markSize: number;
}): SplashRevealLayout => {
  const g = loaderMasters[master];
  const s = markSize / MARK_GRID_SIZE;
  const apex = g.stemRight + g.gap;
  const contact = apex + 48 + HALF_BIT * K - g.bitX;
  const lockShift = apex + HALF_BIT * K - g.stemRight;
  const bEnd = contact - lockShift;
  const px = g.bitX + HALF_BIT + bEnd;
  const ox = (px - MARK_GRID_SIZE / 2) * s;
  const sMax = coverSide(width, height, ox);
  const stemRightX = (g.stemRight - px) * SPLASH_REVEAL_K_GROW * s;
  const chevSpan = (114 - HALF_BIT * K) * SPLASH_REVEAL_K_GROW * s;
  const stripWidth = Math.max(Math.ceil(chevSpan + 12.5), sMax / (width < 600 ? 7 : 10));
  const kMin = Math.floor((-sMax / 2 - stemRightX) / stripWidth);
  const kMax = Math.ceil((sMax / 2 - stemRightX) / stripWidth);
  return {
    master,
    width,
    height,
    s,
    stemX: g.stemX,
    apex,
    bitX: g.bitX,
    contact,
    lockShift,
    bEnd,
    px,
    ox,
    sMax,
    zMax: sMax / (2 * HALF_BIT * s),
    stemRightX,
    chevSpan,
    stripWidth,
    kMin,
    kMax,
    strips: stripOrder(kMin, kMax),
    frame: chain(translate(width / 2 + ox, height / 2), rotate(A_DEG)),
    mark: chain(
      translate(width / 2, height / 2),
      scale(s),
      translate(-MARK_GRID_SIZE / 2, -MARK_GRID_SIZE / 2),
    ),
  };
};

/** Every transform of the reveal at progress `u` (clamped to 0..1). */
export const sampleSplashReveal = ({
  layout,
  progress,
  tuning = SPLASH_REVEAL_TUNING,
}: {
  readonly layout: SplashRevealLayout;
  readonly progress: number;
  readonly tuning?: SplashRevealTuning | undefined;
}): SplashRevealFrame => {
  const u = clamp01(progress);
  const strike = strikeMotion(u, tuning, layout);
  const turn = turnMotion(u, tuning, layout);
  const kT = chain(
    translate(layout.px, 128),
    rotate(turn.thK),
    scale(turn.kSx, turn.kSy),
    translate(-layout.px, -128),
  );
  const stem = chain(
    layout.mark,
    kT,
    partTransform(layout.stemX + 24, strike.st, strike.stemSquash),
  );
  const chevron = chain(
    layout.mark,
    kT,
    partTransform(layout.apex + 48, strike.c, strike.chevSquash),
  );
  const bit = chain(
    layout.mark,
    translate(layout.bitX + HALF_BIT + strike.b, 128),
    rotate(turn.thB),
    scale(turn.z * (1 + strike.bk), turn.z * (1 - 0.72 * strike.bk)),
  );
  const back = invertAffine(layout.frame);
  return {
    u,
    phase: revealPhase(u),
    stem,
    chevron,
    bit,
    z: turn.z,
    flood: u >= SPLASH_REVEAL_U.flood && u < SPLASH_REVEAL_U.slash + 0.02,
    strips: stripsAt(u, tuning, layout),
    stripStem: multiplyAffine(back, stem),
    stripChevron: multiplyAffine(back, chevron),
    ...appMotion(u, tuning),
  };
};

const multiplyAffine = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export const invertAffine = (m: Affine): Affine => {
  const det = m[0] * m[3] - m[1] * m[2];
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
};

/** Maps a point through `m`. */
export const applyAffine =
  (m: Affine) =>
  (x: number, y: number): readonly [number, number] => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];

const chain = (...ms: readonly Affine[]): Affine => Arr.reduce(ms, IDENTITY, multiplyAffine);
const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
const scale = (sx: number, sy = sx): Affine => [sx, 0, 0, sy, 0, 0];
const rotate = (deg: number): Affine => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
};

// ---------- easing ----------
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const seg = (u: number, a: number, b: number): number => clamp01((u - a) / (b - a));
const inOutSine = (p: number): number => -(Math.cos(Math.PI * p) - 1) / 2;
const inQuad = (p: number): number => p * p;
const inCubic = (p: number): number => p * p * p;
const outCubic = (p: number): number => 1 - (1 - p) ** 3;
const outBack = (p: number, s = 1.70158): number => 1 + (s + 1) * (p - 1) ** 3 + s * (p - 1) ** 2;
const bezierAt = (a: number, b: number, t: number): number =>
  3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
const bezier =
  (x1: number, y1: number, x2: number, y2: number) =>
  (p: number): number => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = p;
    for (let i = 0; i < 24; i++) {
      t = (lo + hi) / 2;
      if (bezierAt(x1, x2, t) < p) lo = t;
      else hi = t;
    }
    return bezierAt(y1, y2, t);
  };
const slashEase = bezier(0.35, -0.05, 0.55, 0.9);

// ---------- layout ----------

export interface SplashRevealLayout {
  readonly master: MarkMaster;
  readonly width: number;
  readonly height: number;
  /** Screen px per mark grid unit. */
  readonly s: number;
  readonly stemX: number;
  readonly apex: number;
  readonly bitX: number;
  /** Bit travel to contact, chevron travel to lock, and the K's pivot (grid units). */
  readonly contact: number;
  readonly lockShift: number;
  readonly bEnd: number;
  readonly px: number;
  /** Rotated flood frame's center offset from the screen center (px) and its side. */
  readonly ox: number;
  readonly sMax: number;
  readonly zMax: number;
  /** Stem-right-edge seam position in the rotated frame and the strip width (px). */
  readonly stemRightX: number;
  readonly chevSpan: number;
  readonly stripWidth: number;
  readonly kMin: number;
  readonly kMax: number;
  /** Strip indices in draw order: outer strips, then the stem strip (-1), then the chevron strip (0). */
  readonly strips: readonly number[];
  readonly frame: Affine;
  readonly mark: Affine;
}

/** Side of the 34.5°-rotated square centered at `(ox, 0)` from the screen center that covers the screen. */
const coverSide = (width: number, height: number, ox: number): number => {
  const c = Math.cos((A_DEG * Math.PI) / 180);
  const sn = Math.sin((A_DEG * Math.PI) / 180);
  let h = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const dx = (sx * width) / 2 - ox;
      const dy = (sy * height) / 2;
      h = Math.max(h, Math.abs(dx * c + dy * sn), Math.abs(-dx * sn + dy * c));
    }
  }
  return 2 * h + 6;
};

const stripOrder = (kMin: number, kMax: number): readonly number[] => {
  const order: number[] = [];
  for (let k = kMin; k < kMax; k++) if (k !== -1 && k !== 0) order.push(k);
  if (kMin <= -1 && kMax > -1) order.push(-1);
  if (kMin <= 0 && kMax > 0) order.push(0);
  return order;
};

// ---------- motion (port of the prototype's `motion(u)`) ----------

interface StrikeMotion {
  /** Bit travel, bit squash, chevron travel, stem brace (grid units) and click squashes. */
  readonly b: number;
  readonly bk: number;
  readonly c: number;
  readonly st: number;
  readonly stemSquash: number;
  readonly chevSquash: number;
}

const windUp = (u: number, t: SplashRevealTuning): StrikeMotion => {
  const e = inOutSine(u / SPLASH_REVEAL_U.wind);
  return {
    b: (6 + 6 * t.sq) * e,
    bk: -0.14 * t.sq * e,
    c: 1.6 * t.sq * e,
    st: 0,
    stemSquash: 0,
    chevSquash: 0,
  };
};

const flick = (u: number, t: SplashRevealTuning, l: SplashRevealLayout): StrikeMotion => {
  const p = (u - SPLASH_REVEAL_U.wind) / (SPLASH_REVEAL_U.click - SPLASH_REVEAL_U.wind);
  const pullBack = 6 + 6 * t.sq;
  const b = pullBack + (l.bEnd - pullBack) * inCubic(p);
  const cHit = Math.min(0, Math.max(-l.lockShift, b - l.contact));
  return {
    b,
    bk: -0.14 * t.sq * (1 - p) ** 2 + 0.22 * t.sq * Math.sin(Math.PI * p) * p,
    c: cHit < 0 ? cHit : 1.6 * t.sq * (1 - p),
    st: 1.2 * t.sq * Math.sin(Math.PI * p) * p,
    stemSquash: 0,
    chevSquash: 0,
  };
};

const click = (u: number, t: SplashRevealTuning, l: SplashRevealLayout): StrikeMotion => {
  const tau = Math.min(
    (u - SPLASH_REVEAL_U.click) / (SPLASH_REVEAL_U.turn - SPLASH_REVEAL_U.click),
    1,
  );
  const env = Math.exp(-tau * 3.4) * (1 - tau);
  const r = 2.8 * t.sq * env * Math.sin(tau * Math.PI * 2.5);
  const squash = Math.exp(-tau * 4) * (1 - tau) * Math.sin(tau * Math.PI * 2.4);
  return {
    b: l.bEnd + r,
    bk: -0.2 * t.sq * env * Math.sin(tau * Math.PI * 2.6),
    c: -l.lockShift + r,
    st: -3.2 * t.sq * Math.exp(-tau * 3.8) * (1 - tau) * Math.sin(tau * Math.PI * 2.2),
    stemSquash: -0.075 * t.sq * squash,
    chevSquash: -0.055 * t.sq * squash,
  };
};

const strikeMotion = (u: number, t: SplashRevealTuning, l: SplashRevealLayout): StrikeMotion => {
  if (u < SPLASH_REVEAL_U.wind) return windUp(u, t);
  if (u < SPLASH_REVEAL_U.click) return flick(u, t, l);
  return click(u, t, l);
};

interface TurnMotion {
  readonly thK: number;
  readonly thB: number;
  readonly z: number;
  readonly kSx: number;
  readonly kSy: number;
}

const kScale = (u: number, t: SplashRevealTuning, antScale: number): readonly [number, number] => {
  const grow = 1 + (SPLASH_REVEAL_K_GROW - 1) * outBack(seg(u, 0.38, 0.585), 0.55 + 0.95 * t.bnc);
  const negP = seg(u, 0.58, 0.692);
  const negEnv = Math.sin(Math.PI * negP) * Math.exp(-negP * 2.4);
  const negSquash = 0.07 * t.bnc * negEnv * Math.cos(negP * Math.PI * 2.2);
  const negPulse = 1 + 0.035 * t.bnc * Math.sin(Math.PI * seg(u, SPLASH_REVEAL_U.flood, 0.675));
  const preSlash = Math.sin(Math.PI * seg(u, 0.665, SPLASH_REVEAL_U.slash));
  const base = grow * antScale * negPulse;
  return [
    base * (1 + negSquash) * (1 - 0.04 * t.cut * preSlash),
    base * (1 - negSquash) * (1 + 0.05 * t.cut * preSlash),
  ];
};

const turnMotion = (u: number, t: SplashRevealTuning, l: SplashRevealLayout): TurnMotion => {
  const antWave = Math.sin(Math.PI * seg(u, 0.34, 0.415));
  const antBitZ = 1 - 0.12 * t.ant * antWave;
  const zGrow = Math.exp(Math.log(l.zMax) * seg(u, 0.39, SPLASH_REVEAL_U.flood) ** 1.68);
  const [kSx, kSy] = kScale(u, t, 1 - 0.085 * t.ant * antWave);
  return {
    thK: -5.5 * t.ant * antWave + A_DEG * outBack(seg(u, 0.38, 0.578), 0.8 + 1.15 * t.bnc),
    thB: 8 * t.ant * antWave + TH_B * outCubic(seg(u, 0.375, SPLASH_REVEAL_U.flood)),
    z: Math.max(0.5, antBitZ * zGrow),
    kSx,
    kSy,
  };
};

// ---------- frame ----------

export type SplashRevealPhase = "mark" | "negative" | "slash";

export interface SplashRevealStrip {
  readonly k: number;
  /** Strip group transform (rotated frame shifted along the seam), or `undefined` once it has flown off. */
  readonly matrix: Affine | undefined;
  /** Strip rect in the rotated frame. */
  readonly x: number;
  readonly width: number;
}

export interface SplashRevealFrame {
  readonly u: number;
  readonly phase: SplashRevealPhase;
  /** Screen transforms of the K's stem and chevron paths and the bit's `-22..22` square. */
  readonly stem: Affine;
  readonly chevron: Affine;
  readonly bit: Affine;
  /** The bit's scale; the negative K inside the bit is drawn only while it exceeds 1. */
  readonly z: number;
  /** Whether the single unsplit ink flood square (side `sMax`, in `layout.frame`) is drawn. */
  readonly flood: boolean;
  readonly strips: readonly SplashRevealStrip[];
  /** Stem and chevron transforms inside the stem (-1) and chevron (0) strips. */
  readonly stripStem: Affine;
  readonly stripChevron: Affine;
  /** Seam flash opacity and stroke width scale. */
  readonly flash: number;
  readonly captionOpacity: number;
  readonly captionDy: number;
  readonly appScale: number;
  readonly appDim: number;
}

const partTransform = (cx: number, shift: number, squash: number): Affine =>
  chain(translate(cx + shift, 128), scale(1 + squash, 1 - squash * 0.65), translate(-cx, -128));

const stripMatrix = (
  u: number,
  k: number,
  t: SplashRevealTuning,
  l: SplashRevealLayout,
): Affine | undefined => {
  const maxDist = Math.max(Math.abs(l.kMin + 0.5), Math.abs(l.kMax - 0.5), 1);
  const rank = (Math.abs(k + 0.5) - 0.5) / Math.max(1, maxDist - 0.5);
  const u0 = SPLASH_REVEAL_U.slash + 0.018 + 0.072 * rank;
  const p = seg(u, u0, u0 + 0.21);
  if (p >= 1) return undefined;
  const pull =
    -8 * t.cut * Math.sin(Math.PI * seg(u, SPLASH_REVEAL_U.slash, SPLASH_REVEAL_U.slash + 0.032));
  const crack =
    (4 + 4 * t.cut) *
    outCubic(seg(u, SPLASH_REVEAL_U.slash + 0.014, SPLASH_REVEAL_U.slash + 0.042));
  const dir = ((k % 2) + 2) % 2 === 0 ? 1 : -1;
  return multiplyAffine(l.frame, translate(0, dir * (pull + crack + 1.05 * l.sMax * slashEase(p))));
};

const revealPhase = (u: number): SplashRevealPhase => {
  if (u < SPLASH_REVEAL_U.flood) return "mark";
  return u < SPLASH_REVEAL_U.slash ? "negative" : "slash";
};

const stripsAt = (
  u: number,
  t: SplashRevealTuning,
  l: SplashRevealLayout,
): readonly SplashRevealStrip[] =>
  Arr.map(l.strips, (k) => ({
    k,
    matrix: u < SPLASH_REVEAL_U.slash ? undefined : stripMatrix(u, k, t, l),
    x: l.stemRightX + k * l.stripWidth - 0.6,
    width: l.stripWidth + 1.2,
  }));

const appMotion = (u: number, t: SplashRevealTuning) => ({
  appScale:
    1.04 +
    0.03 * t.cut -
    (0.04 + 0.03 * t.cut) * outBack(seg(u, SPLASH_REVEAL_U.slash, 1), 0.9 + 0.9 * t.cut),
  appDim: 0.3 * (1 - outCubic(seg(u, SPLASH_REVEAL_U.slash, 0.97))),
  captionOpacity: 1 - outCubic(seg(u, 0, 0.16)),
  captionDy: 14 * inQuad(seg(u, 0, 0.17)),
  flash:
    seg(u, SPLASH_REVEAL_U.slash, SPLASH_REVEAL_U.slash + 0.01) *
    (1 - seg(u, SPLASH_REVEAL_U.slash + 0.014, SPLASH_REVEAL_U.slash + 0.07)),
});
