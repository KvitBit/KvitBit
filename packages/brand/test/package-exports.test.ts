import { expect, test } from "bun:test";

import * as Brand from "@kvitbit/brand";

test("the package entry point exposes brand geometry, inks, and options", () => {
  const master: Brand.MarkMaster = "light";
  const geometry: Brand.MarkMasterGeometry = Brand.markMasters[master];
  const fill: Brand.MarkFill = Brand.markFills[master][0];
  const ink: Brand.BrandColor = Brand.brandColors.inkOnDark;
  const asset: Brand.BrandAssetPath = Brand.brandAssets.mark.light;
  const loaderAsset: Brand.BrandAssetPath = Brand.brandAssets.loader.dark;
  const loaderGeometry: Brand.LoaderMasterGeometry = Brand.loaderMasters[master];
  const frame: Brand.LoaderFrame = Brand.sampleLoaderFrame({ master, elapsedMs: 0 });
  const pattern: Brand.PatternOptions = { ink };
  const definition: Brand.PatternDefOptions = { ...pattern, id: "brand-test" };

  expect(Brand.MARK_GRID_SIZE).toBe(256);
  expect(Brand.LOADER_GRID_WIDTH).toBe(348);
  expect(geometry.gap).toBe(10);
  expect(loaderGeometry.strikeX).toBe(-10);
  expect(frame.chevronX).toBe(-10);
  expect(Brand.markDefaultFill[master]).toBe(fill);
  expect(Brand.brandAssetPaths).toContain(asset);
  expect(Brand.brandAssetPaths).toContain(loaderAsset);
  expect(Brand.loaderSvg({ master })).toContain(`viewBox="${Brand.LOADER_VIEW_BOX}"`);
  expect(Brand.t4PatternSvg(pattern)).toContain(`viewBox="${Brand.PATTERN_VIEW_BOX}"`);
  expect(Brand.t4PatternDef(definition)).toContain('id="brand-test"');
});
