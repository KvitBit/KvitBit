import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  type Affine,
  applyAffine,
  invertAffine,
  type MarkMaster,
  markMasters,
  planSplashReveal,
  SPLASH_REVEAL_DURATION_MS,
  SPLASH_REVEAL_K_GROW,
  SPLASH_REVEAL_TUNING,
  SPLASH_REVEAL_U,
  sampleSplashReveal,
} from "../src/index";

const MARK_SIZE = 160;
const sizes = [
  { name: "Small Phone", width: 360, height: 740 },
  { name: "Large Phone", width: 412, height: 915 },
  { name: "Foldable", width: 674, height: 841 },
  { name: "Tablet", width: 1024, height: 768 },
] as const;
const masters: readonly MarkMaster[] = ["light", "dark"];
const layouts = Arr.flatMap(masters, (master) =>
  Arr.map(sizes, (size) => planSplashReveal({ master, markSize: MARK_SIZE, ...size })),
);

const affineError = (actual: Affine, expected: Affine): number =>
  Math.max(...Arr.map(actual, (value, i) => Math.abs(value - (expected[i] ?? Number.NaN))));

const PATH_LETTER = /[MLHVZ]/g;
const SPACES = /\s+/;

/** Vertices of an absolute `M/L/H/V/Z` path. */
const pathPoints = (d: string): readonly (readonly [number, number])[] => {
  const tokens = Arr.filter(
    Str.split(SPACES)(Str.trim(Str.replaceAll(PATH_LETTER, " $& ")(d))),
    Str.isNonEmpty,
  );
  const points: (readonly [number, number])[] = [];
  let command = "M";
  let x = 0;
  let y = 0;
  let pending: number[] = [];
  for (const token of tokens) {
    if (PATH_LETTER.test(token)) command = token;
    else if (command === "H") {
      x = Number(token);
      points.push([x, y]);
    } else if (command === "V") {
      y = Number(token);
      points.push([x, y]);
    } else {
      pending = [...pending, Number(token)];
      if (pending.length === 2) {
        x = pending[0] ?? x;
        y = pending[1] ?? y;
        points.push([x, y]);
        pending = [];
      }
    }
  }
  return points;
};

const NO_MATRIX: Affine = [0, 0, 0, 0, Number.NaN, Number.NaN];

const stripOrigin = (frame: ReturnType<typeof sampleSplashReveal>, k: number) =>
  applyAffine(
    Option.getOrThrow(Arr.findFirst(frame.strips, (strip) => strip.k === k)).matrix ?? NO_MATRIX,
  )(0, 0);

describe("splash reveal (R2·03 v4 34.5° True-Axis Lock)", () => {
  test("locks the approved timing and tuning", () => {
    expect(SPLASH_REVEAL_DURATION_MS).toBe(950);
    expect(SPLASH_REVEAL_TUNING).toEqual({ sq: 1.35, ant: 2, bnc: 1.3, cut: 1.65 });
    expect(SPLASH_REVEAL_K_GROW).toBe(2);
  });

  test("frame u = 0 is the native splash: canonical 160dp mark centered on screen", () => {
    for (const layout of layouts) {
      const frame = sampleSplashReveal({ layout, progress: 0 });
      const s = MARK_SIZE / 256;
      const mark: Affine = [s, 0, 0, s, layout.width / 2 - 128 * s, layout.height / 2 - 128 * s];
      expect(frame.phase).toBe("mark");
      expect(affineError(frame.stem, mark)).toBeLessThan(1e-9);
      expect(affineError(frame.chevron, mark)).toBeLessThan(1e-9);
      const [bx0, by0] = applyAffine(frame.bit)(-22, -22);
      const [bx1, by1] = applyAffine(frame.bit)(22, 22);
      const bitPath = pathPoints(markMasters[layout.master].paths[2]);
      expect(bx0).toBeCloseTo(mark[4] + (bitPath[0]?.[0] ?? 0) * s, 9);
      expect(by0).toBeCloseTo(mark[5] + 106 * s, 9);
      expect(bx1).toBeCloseTo(mark[4] + (bitPath[1]?.[0] ?? 0) * s, 9);
      expect(by1).toBeCloseTo(mark[5] + 150 * s, 9);
      expect(frame.flood).toBe(false);
      expect(frame.captionOpacity).toBe(1);
      expect(frame.captionDy).toBe(0);
      expect(Arr.every(frame.strips, (strip) => strip.matrix === undefined)).toBe(true);
    }
  });

  test("the flood square covers the whole screen from u = 0.594", () => {
    for (const layout of layouts) {
      const frame = sampleSplashReveal({ layout, progress: SPLASH_REVEAL_U.flood });
      expect(frame.flood).toBe(true);
      const local = invertAffine(layout.frame);
      for (const [x, y] of [
        [0, 0],
        [layout.width, 0],
        [0, layout.height],
        [layout.width, layout.height],
      ] as const) {
        const [fx, fy] = applyAffine(local)(x, y);
        expect(Math.abs(fx)).toBeLessThanOrEqual(layout.sMax / 2);
        expect(Math.abs(fy)).toBeLessThanOrEqual(layout.sMax / 2);
      }
    }
  });

  test("the negative hold is one unsplit flood and one unsplit K with no seams", () => {
    for (const layout of layouts) {
      for (let u = SPLASH_REVEAL_U.flood; u < SPLASH_REVEAL_U.slash; u += 0.004) {
        const frame = sampleSplashReveal({ layout, progress: u });
        expect(frame.phase).toBe("negative");
        expect(frame.flood).toBe(true);
        expect(frame.flash).toBe(0);
        expect(Arr.every(frame.strips, (strip) => strip.matrix === undefined)).toBe(true);
      }
    }
  });

  test("the slash seam sits on the 2× stem's right edge and strip 0 holds the whole chevron", () => {
    for (const layout of layouts) {
      const [stemPath, chevronPath] = markMasters[layout.master].paths;
      expect(layout.chevSpan).toBeCloseTo((114 - 22 * (66 / 96)) * 2 * 0.625, 9);
      expect(layout.stripWidth).toBeGreaterThanOrEqual(Math.ceil(layout.chevSpan + 12.5));
      expect(layout.strips.slice(-2)).toEqual([-1, 0]);
      for (const u of [SPLASH_REVEAL_U.slash, 0.75, 0.85, 0.99]) {
        const frame = sampleSplashReveal({ layout, progress: u });
        expect(frame.phase).toBe("slash");
        for (const y of [32, 106, 150, 224]) {
          const [x] = applyAffine(frame.stripStem)(layout.stemX + 48, y);
          expect(x).toBeCloseTo(layout.stemRightX, 6);
        }
        for (const [x, y] of pathPoints(stemPath)) {
          const [fx] = applyAffine(frame.stripStem)(x, y);
          expect(fx).toBeGreaterThanOrEqual(layout.stemRightX - layout.stripWidth - 1e-6);
          expect(fx).toBeLessThanOrEqual(layout.stemRightX + 1e-6);
        }
        const chevronX = Arr.map(
          pathPoints(chevronPath),
          ([x, y]) => applyAffine(frame.stripChevron)(x, y)[0],
        );
        expect(Math.max(...chevronX)).toBeCloseTo(layout.stemRightX + layout.chevSpan, 6);
        expect(Math.max(...chevronX)).toBeLessThanOrEqual(
          layout.stemRightX + layout.stripWidth - 12,
        );
      }
    }
  });

  test("stem strip flies up-right and chevron strip down-left", () => {
    for (const layout of layouts) {
      const frame = sampleSplashReveal({ layout, progress: 0.85 });
      const [sx, sy] = stripOrigin(frame, -1);
      const [cx, cy] = stripOrigin(frame, 0);
      const [ox, oy] = applyAffine(layout.frame)(0, 0);
      expect(sx).toBeGreaterThan(ox);
      expect(sy).toBeLessThan(oy);
      expect(cx).toBeLessThan(ox);
      expect(cy).toBeGreaterThan(oy);
    }
  });

  test("u = 1 has every strip gone and the app settled", () => {
    for (const layout of layouts) {
      const frame = sampleSplashReveal({ layout, progress: 1 });
      expect(Arr.every(frame.strips, (strip) => strip.matrix === undefined)).toBe(true);
      expect(frame.flood).toBe(false);
      expect(frame.appScale).toBeCloseTo(1, 12);
      expect(frame.appDim).toBe(0);
      expect(frame.flash).toBe(0);
      expect(frame.captionOpacity).toBe(0);
      expect(sampleSplashReveal({ layout, progress: 2 })).toEqual(frame);
    }
  });
});
