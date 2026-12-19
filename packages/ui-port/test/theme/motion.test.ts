import { describe, expect, test } from "bun:test";
import * as Rec from "effect/Record";
import {
  cubicBezierCss,
  MOTION_CSS_VARIABLES,
  MOTION_DURATION_MS,
  MOTION_EASING,
  MOTION_EASING_CSS,
  MOTION_SPEC,
} from "../../src/theme";

describe("motion tokens", () => {
  test("easing curves match Material Design 3 cubic-bezier ramps", () => {
    expect(MOTION_EASING.standard).toEqual([0.2, 0, 0, 1]);
    expect(MOTION_EASING.standardDecelerate).toEqual([0, 0, 0, 1]);
    expect(MOTION_EASING.standardAccelerate).toEqual([0.3, 0, 1, 1]);
    expect(MOTION_EASING.emphasizedDecelerate).toEqual([0.05, 0.7, 0.1, 1]);
    expect(MOTION_EASING.emphasizedAccelerate).toEqual([0.3, 0, 0.8, 0.15]);

    for (const [name, tuple] of Rec.toEntries(MOTION_EASING)) {
      expect(MOTION_EASING_CSS[name]).toBe(cubicBezierCss(tuple));
    }
  });

  test("overlay exit durations are strictly faster than or equal to enter durations", () => {
    for (const spec of Rec.values(MOTION_SPEC)) {
      expect(spec.exit.durationMs).toBeLessThanOrEqual(spec.enter.durationMs);
      expect(spec.reducedExit.durationMs).toBeLessThanOrEqual(spec.reducedEnter.durationMs);
      expect(spec.reducedEnter.durationMs).toBeLessThanOrEqual(spec.enter.durationMs);
    }
  });

  test("bottom sheet and scrim coordinate enter/exit without outlasting each other awkwardly", () => {
    expect(MOTION_SPEC.sheet.enter.durationMs).toBe(350);
    expect(MOTION_SPEC.sheet.exit.durationMs).toBe(200);
    expect(MOTION_SPEC.sheetScrim.enter.durationMs).toBe(250);
    expect(MOTION_SPEC.sheetScrim.exit.durationMs).toBe(200);
    expect(MOTION_SPEC.sheet.enter.easing).toBe("emphasizedDecelerate");
    expect(MOTION_SPEC.sheet.exit.easing).toBe("emphasizedAccelerate");
    expect(MOTION_SPEC.sheetScrim.enter.easing).toBe("standardDecelerate");
    expect(MOTION_SPEC.sheetScrim.exit.easing).toBe("standardAccelerate");
  });

  test("CSS motion variables reflect the token tables", () => {
    expect(MOTION_CSS_VARIABLES["--kb-motion-duration-micro"]).toBe(
      `${MOTION_DURATION_MS.micro}ms`,
    );
    expect(MOTION_CSS_VARIABLES["--kb-motion-duration-dialog-enter"]).toBe(
      `${MOTION_DURATION_MS.dialogEnter}ms`,
    );
    expect(MOTION_CSS_VARIABLES["--kb-motion-ease-emphasized-decelerate"]).toBe(
      "cubic-bezier(0.05, 0.7, 0.1, 1)",
    );
  });
});
