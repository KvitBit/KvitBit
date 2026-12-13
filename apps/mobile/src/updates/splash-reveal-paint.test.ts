import { describe, expect, test } from "bun:test";
import { planSplashReveal, SPLASH_REVEAL_U, sampleSplashReveal } from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  HIDDEN_MATRIX,
  type PaintUpdate,
  paintUpdates,
  revealPaint,
  toMatrix,
} from "./splash-reveal-paint";

const layout = planSplashReveal({ master: "dark", width: 412, height: 915, markSize: 160 });
const paintAt = (progress: number) =>
  revealPaint({ layout, frame: sampleSplashReveal({ layout, progress }) });
const allHidden = (matrices: readonly (readonly number[])[]) =>
  Arr.every(matrices, (m) => m === HIDDEN_MATRIX);

describe("revealPaint", () => {
  test("frame 0 draws only the splash: background and canonical mark", () => {
    const paint = paintAt(0);
    expect(paint.bg).toEqual([1, 0, 0, 1, 0, 0]);
    expect(paint.stem).not.toBe(HIDDEN_MATRIX);
    expect(paint.chevron).not.toBe(HIDDEN_MATRIX);
    expect(paint.bit).not.toBe(HIDDEN_MATRIX);
    expect(allHidden([paint.negative, paint.flood, paint.holdStem, paint.holdChevron])).toBe(true);
    expect(allHidden(paint.strips)).toBe(true);
    expect(paint.seamOpacity).toBe(0);
  });

  test("the growing bit carries the negative K only once it outgrows its square", () => {
    const frame = sampleSplashReveal({ layout, progress: 0.5 });
    const paint = paintAt(0.5);
    expect(paint.negative).toEqual([1, 0, 0, 1, 0, 0]);
    expect(paint.clipBit).toEqual(toMatrix(frame.bit));
    expect([paint.negativeStem, paint.negativeChevron]).toEqual([paint.stem, paint.chevron]);
    const early = paintAt(0.2);
    expect([early.negative, early.clipBit, early.negativeStem, early.negativeChevron]).toEqual([
      HIDDEN_MATRIX,
      HIDDEN_MATRIX,
      HIDDEN_MATRIX,
      HIDDEN_MATRIX,
    ]);
  });

  test("the negative hold is one flood and one K, nothing split", () => {
    const paint = paintAt(0.65);
    expect(paint.flood).toEqual(toMatrix(layout.frame));
    expect(paint.holdStem).not.toBe(HIDDEN_MATRIX);
    expect(paint.holdChevron).not.toBe(HIDDEN_MATRIX);
    expect(allHidden([paint.bg, paint.stem, paint.chevron, paint.bit, paint.negative])).toBe(true);
    expect(allHidden(paint.strips)).toBe(true);
    expect(paint.seamOpacity).toBe(0);
  });

  test("the slash swaps the hold K for the strips and flashes the seams", () => {
    const paint = paintAt(SPLASH_REVEAL_U.slash + 0.008);
    expect(allHidden([paint.holdStem, paint.holdChevron])).toBe(true);
    expect(paint.flood).toEqual(toMatrix(layout.frame));
    expect(Arr.every(paint.strips, (m) => m !== HIDDEN_MATRIX)).toBe(true);
    expect(paint.seamOpacity).toBeGreaterThan(0);
    expect(paint.seamCutWidth).toBeGreaterThan(paint.seamWidth);
  });

  test("the last frame leaves the app uncovered", () => {
    const paint = paintAt(1);
    expect(allHidden([paint.bg, paint.stem, paint.chevron, paint.bit, paint.flood])).toBe(true);
    expect(allHidden(paint.strips)).toBe(true);
    expect(paint.dimOpacity).toBe(0);
  });

  test("a tinted reveal holds full bit tint before expansion and fades to 0 before flood", () => {
    const tintedAt = (progress: number) =>
      revealPaint({ layout, frame: sampleSplashReveal({ layout, progress }), tinted: true });
    expect(tintedAt(0).bitTintOpacity).toBe(1);
    expect(tintedAt(0.2).bitTintOpacity).toBe(1);
    const mid = tintedAt(0.45);
    expect(mid.bitTintOpacity).toBeGreaterThan(0);
    expect(mid.bitTintOpacity).toBeLessThan(1);
    expect(tintedAt(0.65).bitTintOpacity).toBe(0);
    expect(tintedAt(0.65).bitTint).toBe(HIDDEN_MATRIX);
  });
});

const isHiddenUpdate = (update: PaintUpdate) => update.props.matrix === HIDDEN_MATRIX;
const positionOf = (updates: readonly PaintUpdate[], node: PaintUpdate["node"]) =>
  Option.getOrElse(
    Arr.findFirstIndex(updates, (update) => update.node === node),
    () => -1,
  );
/** True when every update that hides a node comes after every update that shows or moves one. */
const hidesLast = (updates: readonly PaintUpdate[]) => {
  const firstHide = Arr.findFirstIndex(updates, isHiddenUpdate);
  const lastShow = Arr.findLastIndex(updates, (update) => !isHiddenUpdate(update));
  return firstHide._tag === "None" || lastShow._tag === "None" || lastShow.value < firstHide.value;
};

describe("paintUpdates", () => {
  test("the first frame sets every node, visible ones before hidden ones", () => {
    const updates = paintUpdates({ previous: undefined, paint: paintAt(0) });
    expect(updates).toHaveLength(15 + layout.strips.length);
    expect(hidesLast(updates)).toBe(true);
  });

  test("a 60 Hz splash stays within the native update budget", () => {
    // 950 ms at 60 Hz. Before freezing the hidden strip artwork this sent 371 updates.
    let previous = paintAt(0);
    let writes = 0;
    for (let i = 1; i <= 57; i++) {
      const paint = paintAt(i / 57);
      writes += paintUpdates({ previous, paint }).length;
      previous = paint;
    }
    expect(writes).toBeLessThanOrEqual(300);
  });

  test("the artwork inside each moving strip stays fixed after the split", () => {
    const at = (progress: number) => sampleSplashReveal({ layout, progress });
    const split = at(SPLASH_REVEAL_U.slash);
    for (let i = 70; i <= 100; i++) {
      const frame = at(i / 100);
      expect(frame.stripStem).toEqual(split.stripStem);
      expect(frame.stripChevron).toEqual(split.stripChevron);
    }
  });

  test("an unchanged frame sends nothing", () => {
    expect(paintUpdates({ previous: paintAt(0.65), paint: paintAt(0.65) })).toEqual([]);
  });

  test("the hold K and then the flood land before the mark is hidden", () => {
    const updates = paintUpdates({ previous: paintAt(0.58), paint: paintAt(0.6) });
    expect(hidesLast(updates)).toBe(true);
    expect(Arr.map(Arr.take(updates, 3), (update) => update.node)).toEqual([
      "holdChevron",
      "holdStem",
      "flood",
    ]);
    expect(Arr.map(Arr.filter(updates, isHiddenUpdate), (update) => update.node)).toEqual(
      expect.arrayContaining(["bg", "stem", "chevron", "bit"]),
    );
  });

  test("the strips are in place before the flood and the hold K go", () => {
    const updates = paintUpdates({ previous: paintAt(0.69), paint: paintAt(0.73) });
    expect(hidesLast(updates)).toBe(true);
    const flood = positionOf(updates, "flood");
    expect(flood).toBeGreaterThan(0);
    const strips = Arr.map(layout.strips, (_, index) => positionOf(updates, index));
    expect(Arr.every(strips, (position) => position >= 0 && position < flood)).toBe(true);
  });
});
