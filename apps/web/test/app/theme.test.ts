import { describe, expect, test } from "bun:test";
import { Hex } from "@kvitbit/domain";
import { defaultPrefs, type Prefs } from "../../src/app/prefs";
import { createThemeCssCache, themeCss } from "../../src/app/theme";

const seedPrefs = (hex: string, style: Prefs["style"] = "elegant"): Prefs => ({
  ...defaultPrefs("cs"),
  style,
  theme: { _tag: "Seed", hex: Hex.make(hex) },
});

describe("scoped ThemeCssCache", () => {
  test("adopts server-rendered CSS for hydration reuse without leaking across instances", () => {
    const cacheA = createThemeCssCache();
    const cacheB = createThemeCssCache();
    const prefs = defaultPrefs("cs");
    const adopted = "/* adopted-ssr-css */";

    cacheA.adopt(prefs, adopted);
    expect(cacheA.get(prefs.theme, prefs.style)).toBe(adopted);
    expect(cacheB.get(prefs.theme, prefs.style)).toBe(themeCss(prefs.theme, prefs.style));
    expect(cacheB.get(prefs.theme, prefs.style)).not.toBe(adopted);
  });

  test("evicts only the least recently used entry when capacity is exceeded", () => {
    const cache = createThemeCssCache(2);
    const a = seedPrefs("#112233");
    const b = seedPrefs("#445566");
    const c = seedPrefs("#778899");

    cache.adopt(a, "/* a */");
    cache.adopt(b, "/* b */");
    // Touch `a` so `b` becomes least recently used.
    expect(cache.get(a.theme, a.style)).toBe("/* a */");

    cache.adopt(c, "/* c */");
    expect(cache.get(a.theme, a.style)).toBe("/* a */");
    expect(cache.get(c.theme, c.style)).toBe("/* c */");
    // `b` was evicted, so getting it recomputes real CSS instead of returning the adopted marker.
    expect(cache.get(b.theme, b.style)).not.toBe("/* b */");
    expect(cache.get(b.theme, b.style)).toBe(themeCss(b.theme, b.style));
  });
});
