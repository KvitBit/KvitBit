import { describe, expect, test } from "bun:test";
import {
  MIN_AREA_SIZE,
  normalizeAreaRect,
  screenshotFrame,
} from "../../src/runtime/feedback/screenshot";

describe("feedback screenshot area rect", () => {
  const viewport = { width: 1280, height: 720 };

  test("normalizes drag coordinates in any direction and clamps to viewport", () => {
    expect(
      normalizeAreaRect({ start: { x: 100.4, y: 80.2 }, end: { x: 420.6, y: 260.7 }, viewport }),
    ).toEqual({
      x: 100,
      y: 80,
      width: 321,
      height: 181,
    });
    expect(
      normalizeAreaRect({ start: { x: 500, y: 400 }, end: { x: -40, y: -20 }, viewport }),
    ).toEqual({
      x: 0,
      y: 0,
      width: 500,
      height: 400,
    });
    expect(
      normalizeAreaRect({ start: { x: 1200, y: 650 }, end: { x: 1500, y: 900 }, viewport }),
    ).toEqual({
      x: 1200,
      y: 650,
      width: 80,
      height: 70,
    });
  });

  test("rejects selections smaller than the minimum size or empty viewports", () => {
    expect(
      normalizeAreaRect({
        start: { x: 100, y: 100 },
        end: { x: 100 + MIN_AREA_SIZE - 1, y: 200 },
        viewport,
      }),
    ).toBeUndefined();
    expect(
      normalizeAreaRect({
        start: { x: 100, y: 100 },
        end: { x: 200, y: 100 + MIN_AREA_SIZE - 1 },
        viewport,
      }),
    ).toBeUndefined();
    expect(
      normalizeAreaRect({
        start: { x: 0, y: 0 },
        end: { x: 100, y: 100 },
        viewport: { width: 0, height: 720 },
      }),
    ).toBeUndefined();
  });
});

describe("feedback screenshot frame", () => {
  // Issue #413: the pinned "Drafts" tab at 1896x1212 rendered with the sidebar hidden, because
  // the SVG image (its own CSS viewport) was only as wide as the tab.
  test("renders the page viewport and crops a pinned element by source rect", () => {
    const viewport = { width: 1896, height: 1212 };
    const draftsTab = { x: 509, y: 149, width: 69, height: 42 };

    const frame = screenshotFrame({ rect: draftsTab, viewport });

    expect(frame.svg).toEqual(viewport);
    expect(frame.svg.width).toBeGreaterThanOrEqual(901);
    expect(frame.source).toEqual(draftsTab);
  });
});
