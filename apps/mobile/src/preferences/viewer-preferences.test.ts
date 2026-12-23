import { describe, expect, test } from "bun:test";
import { LocalMemory } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  defaultViewerPrefs,
  parseViewerPrefs,
  patchViewerPrefs,
  serializeViewerPrefs,
  themePreferenceOf,
  ViewerPreferences,
  type ViewerPrefs,
} from "./viewer-preferences";

describe("mobile ViewerPreferences", () => {
  test("parses valid preferences and rejects malformed input", () => {
    const prefs: ViewerPrefs = {
      locale: "cs",
      mode: "dark",
      style: "cozy",
      contrast: "high",
      dynamicColor: false,
    };
    const serialized = serializeViewerPrefs(prefs);
    expect(parseViewerPrefs(serialized)).toEqual(Option.some(prefs));
    expect(parseViewerPrefs(null)).toEqual(Option.none());
    expect(parseViewerPrefs("")).toEqual(Option.none());
    expect(parseViewerPrefs("{not-json")).toEqual(Option.none());
    expect(parseViewerPrefs('{"locale":"xx"}')).toEqual(Option.none());
  });

  test("patches viewer preferences and projects ThemePreference", () => {
    const base = defaultViewerPrefs("en");
    const updated = patchViewerPrefs(base, {
      locale: "sk",
      mode: "dark",
      dynamicColor: false,
    });
    expect(updated).toEqual({
      locale: "sk",
      mode: "dark",
      style: "elegant",
      contrast: "standard",
      dynamicColor: false,
    });
    expect(themePreferenceOf(updated)).toEqual({
      mode: "dark",
      style: "elegant",
      contrast: "standard",
      dynamicColor: false,
    });
  });

  test("persists and reloads viewer prefs and last workspace through KeyValue", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const origin = yield* LocalMemory.makeOrigin;
        const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
        const layer = ViewerPreferences.layerFromKeyValue.pipe(Layer.provide(ports));

        const initial = yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.loadPrefs("pl")),
          Effect.provide(layer),
        );
        expect(initial).toEqual(defaultViewerPrefs("pl"));

        const initialWs = yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.loadLastWorkspace),
          Effect.provide(layer),
        );
        expect(initialWs).toBeNull();

        const saved: ViewerPrefs = {
          locale: "cs",
          mode: "dark",
          style: "cozy",
          contrast: "medium",
          dynamicColor: false,
        };
        yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.savePrefs(saved)),
          Effect.provide(layer),
        );
        yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.saveLastWorkspace("acme-cz")),
          Effect.provide(layer),
        );

        const reloaded = yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.loadPrefs("en")),
          Effect.provide(layer),
        );
        expect(reloaded).toEqual(saved);

        const reloadedWs = yield* ViewerPreferences.pipe(
          Effect.flatMap((vp) => vp.loadLastWorkspace),
          Effect.provide(layer),
        );
        expect(reloadedWs).toBe("acme-cz");
      }),
    );
  });
});
