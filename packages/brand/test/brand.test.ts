import { describe, expect, expectTypeOf, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import {
  brandAssetPaths,
  brandAssets,
  brandColors,
  LOADER_BEAT_MS,
  LOADER_GRID_HEIGHT,
  LOADER_GRID_WIDTH,
  LOADER_VIEW_BOX,
  type LoaderSvgOptions,
  loaderMasters,
  loaderSvg,
  MARK_VIEW_BOX,
  type MarkSvgOptions,
  markMasters,
  markSvg,
  PATTERN_TILE_SIZE,
  sampleLoaderFrame,
  t4PatternDef,
  t4PatternSvg,
} from "../src/index";

const repoRoot = `${import.meta.dir}/../../..`;
const assetFile = (repoPath: string) => Bun.file(`${repoRoot}/${repoPath}`);

const PATH_DATA_PATTERN = /<path d="(?<path>[^"]+)"/gu;
const VIEW_BOX_PATTERN = /viewBox="(?<viewBox>[^"]+)"/u;
const TILE_BODY_LINE_PATTERN = /^\s+<(?:path|g|rect|\/g)/u;

const pathData = (svg: string): string[] => {
  const matches = Arr.fromIterable(Str.matchAll(PATH_DATA_PATTERN)(svg));
  return Arr.map(matches, (match) => match.groups?.["path"] ?? "");
};
const viewBox = (svg: string): string | undefined =>
  VIEW_BOX_PATTERN.exec(svg)?.groups?.["viewBox"];

describe("N2 mark masters", () => {
  const files: ReadonlyArray<MarkSvgOptions & { readonly path: string }> = [
    { master: "light", fill: "#111111", path: brandAssets.mark.light },
    { master: "light", fill: "#000000", path: brandAssets.mark.black },
    { master: "light", fill: "currentColor", path: brandAssets.mark.currentLight },
    { master: "dark", fill: "#FAFAFA", path: brandAssets.mark.dark },
    { master: "dark", fill: "#FFFFFF", path: brandAssets.mark.white },
    { master: "dark", fill: "currentColor", path: brandAssets.mark.currentDark },
  ];

  test.each(files)("$path path data and viewBox match the $master master", async (file) => {
    const svg = await assetFile(file.path).text();
    expect(pathData(svg)).toEqual([...markMasters[file.master].paths]);
    expect(viewBox(svg)).toBe(MARK_VIEW_BOX);
  });

  test.each(files)("markSvg reproduces $path byte for byte", async (file) => {
    expect(markSvg(file)).toBe(await assetFile(file.path).text());
  });

  test("default fills are the brand inks", async () => {
    expect(markSvg({ master: "light" })).toBe(await assetFile(brandAssets.mark.light).text());
    expect(markSvg({ master: "dark" })).toBe(await assetFile(brandAssets.mark.dark).text());
  });

  test("masters differ only by gap: 10 units light, 14 units dark", () => {
    // Stem right edge (x=84/82) to chevron's leftmost vertex (x=94/96).
    expect(markMasters.light.gap).toBe(94 - 84);
    expect(markMasters.dark.gap).toBe(96 - 82);
  });

  test("rejects paints and sizes that would corrupt the SVG", () => {
    const attributeInjection = { master: "light", fill: '#111" onload="x' } as const;
    expectTypeOf(attributeInjection).not.toExtend<Parameters<typeof markSvg>[0]>();
    expect(() => Reflect.apply(markSvg, undefined, [attributeInjection])).toThrow(TypeError);
    const unshippedInk = { master: "light", fill: "#FF0000" } as const;
    expectTypeOf(unshippedInk).not.toExtend<Parameters<typeof markSvg>[0]>();
    expect(() => Reflect.apply(markSvg, undefined, [unshippedInk])).toThrow(TypeError);
    const darkInkOnLight = { master: "light", fill: "#FAFAFA" } as const;
    expectTypeOf(darkInkOnLight).not.toExtend<Parameters<typeof markSvg>[0]>();
    expect(() => Reflect.apply(markSvg, undefined, [darkInkOnLight])).toThrow(TypeError);
    const lightInkOnDark = { master: "dark", fill: "#111111" } as const;
    expectTypeOf(lightInkOnDark).not.toExtend<Parameters<typeof markSvg>[0]>();
    expect(() => Reflect.apply(markSvg, undefined, [lightInkOnDark])).toThrow(TypeError);
    expect(() => markSvg({ master: "light", size: 0 })).toThrow(RangeError);
    expect(markSvg({ master: "light", title: "<K&B>" })).toContain("&lt;K&amp;B&gt;");
  });
});

describe("Push-Fuse 2:1 brand loader", () => {
  const files: ReadonlyArray<LoaderSvgOptions & { readonly path: string }> = [
    { master: "light", fill: "#111111", path: brandAssets.loader.light },
    { master: "dark", fill: "#FAFAFA", path: brandAssets.loader.dark },
  ];

  test.each(files)("loaderSvg reproduces $path byte for byte", async (file) => {
    const svg = await assetFile(file.path).text();
    expect(loaderSvg(file)).toBe(svg);
    expect(viewBox(svg)).toBe(LOADER_VIEW_BOX);
    expect(svg).toContain("@media (prefers-reduced-motion: reduce)");
  });

  test("default fills match brand inks and height scales width proportionally", async () => {
    expect(loaderSvg({ master: "light" })).toBe(await assetFile(brandAssets.loader.light).text());
    expect(loaderSvg({ master: "dark" })).toBe(await assetFile(brandAssets.loader.dark).text());
    const scaled = loaderSvg({ master: "dark", height: 64, title: "Sync <1>" });
    expect(scaled).toContain(
      `width="${Math.round((64 * LOADER_GRID_WIDTH) / LOADER_GRID_HEIGHT)}" height="64"`,
    );
    expect(scaled).toContain("Sync &lt;1&gt;");
  });

  test("rejects invalid fills and non-positive heights", () => {
    const unshippedInk = { master: "light", fill: "#FF0000" } as const;
    expectTypeOf(unshippedInk).not.toExtend<Parameters<typeof loaderSvg>[0]>();
    expect(() => Reflect.apply(loaderSvg, undefined, [unshippedInk])).toThrow(TypeError);
    const darkInkOnLight = { master: "light", fill: "#FAFAFA" } as const;
    expectTypeOf(darkInkOnLight).not.toExtend<Parameters<typeof loaderSvg>[0]>();
    expect(() => Reflect.apply(loaderSvg, undefined, [darkInkOnLight])).toThrow(TypeError);
    expect(() => loaderSvg({ master: "dark", height: 0 })).toThrow(RangeError);
  });

  test("sampleLoaderFrame preserves uniform 68u pitch on outgoing cubes and exact strike contact", () => {
    for (const master of ["light", "dark"] as const) {
      const m = loaderMasters[master];
      const hit = sampleLoaderFrame({ master, elapsedMs: 0 });
      expect(hit.chevronX).toBe(m.strikeX);
      expect(hit.stemRecoilX).toBe(-2.5);

      // Right after Punch 2 finishes welding unit 0 (26.67% of 6 beats), unit 0 sits at 0u,
      // unit 1 at 68u, and unit 2 at 136u, maintaining an exact 68u pitch while advancing.
      const weldMs = LOADER_BEAT_MS * 6 * 0.2667;
      for (const offsetMs of [0, 80, 160, 240, 320]) {
        const frame = sampleLoaderFrame({ master, elapsedMs: weldMs + offsetMs });
        expect(frame.units[1].rideX - frame.units[0].rideX).toBeCloseTo(68, 3);
        expect(frame.units[0].half1X).toBe(0);
        expect(frame.units[0].half2X).toBe(0);
      }

      // Negative elapsed times wrap cleanly without NaN.
      const wrapped = sampleLoaderFrame({ master, elapsedMs: -LOADER_BEAT_MS });
      expect(wrapped.chevronX).toBe(m.strikeX);

      // Wrap window (98.67%..100%) snaps straight back behind the chevron mask without sweeping left.
      for (const p of [0.987, 0.9885, 0.99, 0.995]) {
        const wrapFrame = sampleLoaderFrame({ master, elapsedMs: LOADER_BEAT_MS * 6 * p });
        expect(wrapFrame.units[0].rideX).toBe(0);
        expect(wrapFrame.units[0].half1X).toBe(-85);
        expect(wrapFrame.units[0].half2X).toBe(-68);
      }
    }
  });

  test("loader SVGs snap wraps with step-end and define canonical reduced-motion rules", () => {
    for (const master of ["light", "dark"] as const) {
      const svg = loaderSvg({ master });
      expect(svg).toContain(
        "98.67% { transform: translateX(146.88px); animation-timing-function: step-end; }",
      );
      expect(svg).toContain(
        "26.67%, 98.67% { transform: translateX(0px); animation-timing-function: step-end; }",
      );
      expect(svg).toContain(
        "51% { transform: translate(0px, 2.8px); animation-timing-function: step-end; }",
      );
      expect(svg).toContain(
        "99% { transform: translate(0px, 137.2px); animation-timing-function: step-end; }",
      );
      expect(svg).toContain(
        ".kv-chevron, .kv-stem, .kv-u0, .kv-h1, .kv-h2 { animation: none; transform: none; }",
      );
      expect(svg).toContain(".kv-u1, .kv-u2 { animation: none; opacity: 0; }");
      expect(svg).toContain(".kv-root { animation: kv-pulse 2.2s ease-in-out infinite; }");
    }
  });
});

describe("T4 Micro-Glyph Graph pattern", () => {
  test("default output is 96x96 and equals the committed currentColor tile", async () => {
    const svg = t4PatternSvg();
    expect(PATTERN_TILE_SIZE).toBe(96);
    expect(viewBox(svg)).toBe("0 0 96 96");
    expect(svg).toContain('width="96" height="96"');
    expect(svg).toBe(await assetFile(brandAssets.pattern.current).text());
  });

  test("brand inks reproduce the light and dark tiles", async () => {
    expect(t4PatternSvg({ ink: brandColors.inkOnLight })).toBe(
      await assetFile(brandAssets.pattern.light).text(),
    );
    expect(t4PatternSvg({ ink: brandColors.inkOnDark })).toBe(
      await assetFile(brandAssets.pattern.dark).text(),
    );
  });

  test("pattern def carries the same geometry in a 96x96 userSpaceOnUse tile", async () => {
    const def = t4PatternDef({ id: "kb-t4", ink: "#123456" });
    expect(def).toStartWith(
      '<pattern id="kb-t4" patternUnits="userSpaceOnUse" width="96" height="96" viewBox="0 0 96 96">',
    );
    expect(def).toEndWith("</pattern>");
    const committedSvg = await assetFile(brandAssets.pattern.light).text();
    const committed = Str.replaceAll("#111111", "#123456")(committedSvg);
    const body = (svg: string): string =>
      Fn.pipe(
        svg,
        Str.split("\n"),
        Arr.filter((line) => TILE_BODY_LINE_PATTERN.test(line)),
        Arr.join("\n"),
      );
    const definitionBody = body(def);
    expect(definitionBody).toBe(body(committed));
    expect(definitionBody.length).toBeGreaterThan(0);
  });

  test("rejects unsafe inks and ids", () => {
    expect(() => t4PatternSvg({ ink: "red" })).toThrow(TypeError);
    expect(() => t4PatternDef({ id: 'a" x="', ink: "#fff" })).toThrow(TypeError);
  });
});

describe("brand tokens", () => {
  test("match DESIGN.md brand colors", () => {
    expect(brandColors).toEqual({
      inkOnLight: "#111111",
      inkOnDark: "#FAFAFA",
      iconTile: "#111111",
      black: "#000000",
      white: "#FFFFFF",
      splashBackground: "#F4F4F5",
    });
  });

  test("icon tile matches the committed adaptive background", async () => {
    const svg = await assetFile(brandAssets.mobile.adaptiveBackground).text();
    expect(svg).toContain(brandColors.iconTile);
  });
});

describe("asset manifest", () => {
  const pngDimensions = async (repoPath: string) => {
    const view = new DataView(await assetFile(repoPath).arrayBuffer());
    return `${view.getUint32(16)}x${view.getUint32(20)}`;
  };

  test.each([...brandAssetPaths])("%s exists", async (path) => {
    expect(Str.startsWith("assets/brand/")(path)).toBe(true);
    expect(await assetFile(path).exists()).toBe(true);
  });

  test("covers every committed mark, pattern, web and mobile file", () => {
    // Lockups are listed by path only; they may change on main independently.
    const onDisk = new Bun.Glob("assets/brand/**/*").scanSync({
      cwd: repoRoot,
      dot: true,
      followSymlinks: true,
      throwErrorOnBrokenSymlink: true,
    });
    const listed = new Set<string>(brandAssetPaths);
    const unlisted = Arr.filter(
      onDisk,
      (path) => !(Str.startsWith("assets/brand/lockup/")(path) || listed.has(path)),
    );
    expect(unlisted).toEqual([]);
  });

  test("og-image.png is a 1200x630 social card", async () => {
    expect(await pngDimensions(brandAssets.web.ogImage)).toBe("1200x630");
  });

  test("paths are unique", () => {
    expect(new Set(brandAssetPaths).size).toBe(brandAssetPaths.length);
  });

  test("site.webmanifest satisfies web PWA installability fields and icon sizes", async () => {
    const manifest = await assetFile(brandAssets.web.manifest).json();
    expect(manifest).toMatchObject({
      id: "/",
      name: "Kvitbit",
      short_name: "Kvitbit",
      start_url: "/",
      scope: "/",
      display: "standalone",
    });
    const expectedIcons = [
      {
        src: "/assets/brand/web/icon-192.png",
        sizes: await pngDimensions(brandAssets.web.icon192),
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/assets/brand/web/icon-512.png",
        sizes: await pngDimensions(brandAssets.web.icon512),
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/assets/brand/web/maskable-512.png",
        sizes: await pngDimensions(brandAssets.web.maskable512),
        type: "image/png",
        purpose: "maskable",
      },
    ];
    expect(manifest.icons).toEqual(expectedIcons);
  });
});
