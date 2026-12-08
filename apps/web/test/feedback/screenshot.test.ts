import { afterEach, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { Window } from "happy-dom";
import {
  MIN_AREA_SIZE,
  normalizeAreaRect,
  renderScreenshot,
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

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

class RecordedImage extends EventTarget {
  static last: RecordedImage | undefined;
  decoding = "auto";
  #src = "";
  get src() {
    return this.#src;
  }
  set src(value: string) {
    this.#src = value;
    RecordedImage.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event("load")));
  }
}

const GLOBAL_KEYS = ["document", "XMLSerializer", "Image", "devicePixelRatio"] as const;
const savedGlobals = Arr.map(
  GLOBAL_KEYS,
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
    else Object.defineProperty(globalThis, key, descriptor);
  }
});

// Installs a DOM whose canvas records drawImage calls; rasterizing is the browser's job.
const installRecordingDom = (devicePixelRatio: number) => {
  const window = new Window();
  const draws: unknown[][] = [];
  const context = {
    fillStyle: "",
    fillRect: () => undefined,
    drawImage: (...args: unknown[]) => draws.push(args.slice(1)),
  };
  const createElement = window.document.createElement.bind(window.document);
  Object.assign(window.document, {
    createElement: (tag: string) =>
      tag === "canvas"
        ? { width: 0, height: 0, getContext: () => context, toDataURL: () => PNG_DATA_URL }
        : createElement(tag),
  });
  Object.assign(globalThis, {
    document: window.document,
    XMLSerializer: window.XMLSerializer,
    Image: RecordedImage,
    devicePixelRatio,
  });
  return draws;
};

const renderedSvg = () => {
  const source = RecordedImage.last?.src ?? "";
  return decodeURIComponent(Str.replace("data:image/svg+xml;charset=utf-8,", "")(source));
};

describe("feedback screenshot frame", () => {
  // Issue #413: the pinned "Drafts" tab at 1896x1212 rendered with the sidebar hidden, because
  // the SVG image (its own CSS viewport) was only as wide as the tab.
  test("renders the whole window and crops a pinned element by source rect", async () => {
    const draws = installRecordingDom(1.5);
    const draftsTab = { x: 509, y: 149, width: 69, height: 42 };
    const frame = screenshotFrame({
      rect: draftsTab,
      viewport: { width: 1896, height: 1212 },
      layout: { width: 1881, height: 1212 },
    });

    const captured = await Effect.runPromise(
      renderScreenshot(document.createElement("html"), frame, "#000"),
    );

    const svg = renderedSvg();
    expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" width="1896" height="1212">');
    expect(svg).not.toContain("viewBox");
    expect(svg).toContain('<foreignObject width="1881" height="1212">');
    expect(draws).toEqual([[509, 149, 69, 42, 0, 0, 104, 63]]);
    expect(captured.screenshot).toMatchObject({ width: 104, height: 63, rect: draftsTab });
  });

  test("keeps the crop inside the window when rounding overshoots its edge", () => {
    const frame = screenshotFrame({
      rect: { x: 1890, y: 1200, width: 7, height: 13 },
      viewport: { width: 1896, height: 1212 },
      layout: { width: 1896, height: 1212 },
    });

    expect(frame.source).toEqual({ x: 1890, y: 1200, width: 6, height: 12 });
  });
});
