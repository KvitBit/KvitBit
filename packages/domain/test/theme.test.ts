import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  CANONICAL_THEME_PRESET_IDS,
  CanonicalThemePresetIdFromInput,
  normalizeThemePresetId,
  ThemePresetIdFromInput,
  ThemeSourceInput,
  toLegacyThemePresetId,
} from "../src/theme";

describe("theme preset normalization and codecs", () => {
  test("normalizeThemePresetId and toLegacyThemePresetId cover every preset and alias", () => {
    for (const id of CANONICAL_THEME_PRESET_IDS) {
      expect(normalizeThemePresetId(id)).toBe(id);
      const legacy = toLegacyThemePresetId(id);
      expect(legacy).toBe(id === "cobalt" ? "sand" : id);
      expect(normalizeThemePresetId(legacy)).toBe(id);
    }
    expect(normalizeThemePresetId("sand")).toBe("cobalt");
    expect(toLegacyThemePresetId("sand")).toBe("sand");
  });

  test("CanonicalThemePresetIdFromInput decodes and encodes every preset", () => {
    const decode = Schema.decodeEffect(CanonicalThemePresetIdFromInput);
    const encode = Schema.encodeEffect(CanonicalThemePresetIdFromInput);
    for (const id of CANONICAL_THEME_PRESET_IDS) {
      expect(Effect.runSync(decode(id))).toBe(id);
      expect(Effect.runSync(encode(id))).toBe(id);
    }
    expect(Effect.runSync(decode("sand"))).toBe("cobalt");
  });

  test("ThemePresetIdFromInput and ThemeSourceInput preserve v1 wire compatibility", () => {
    const decode = Schema.decodeEffect(ThemePresetIdFromInput);
    const encode = Schema.encodeEffect(ThemePresetIdFromInput);
    for (const id of ["graphite_atelier", "forest", "ocean", "plum", "sand", "graphite"] as const) {
      expect(Effect.runSync(decode(id))).toBe(id);
      expect(Effect.runSync(encode(id))).toBe(id);
    }
    expect(Effect.runSync(decode("cobalt"))).toBe("sand");
    const source = Effect.runSync(
      Schema.decodeEffect(ThemeSourceInput)({ _tag: "Preset", id: "cobalt" }),
    );
    expect(source).toEqual({ _tag: "Preset", id: "sand" });
  });
});
