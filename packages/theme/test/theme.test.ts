import { describe, expect, test } from "bun:test";
import { ThemePresets } from "@kvitbit/api-contract";
import {
  CANONICAL_THEME_PRESET_IDS,
  CANONICAL_THEME_PRESET_SEEDS,
  LEGACY_THEME_PRESET_ALIASES,
  normalizeThemePresetId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import {
  auditTheme,
  CANONICAL_PRESET_IDS,
  CanonicalPresetDefinitions,
  KvitbitDefaultTheme,
  PRESET_IDS,
  PresetDefinitions,
  presetDefinitionOf,
  resolvePreset,
  resolveSeed,
  resolveSource,
  resolveTheme,
} from "../src/index";

describe("@kvitbit/theme canonical presets and ADR-0013 legacy alias", () => {
  test("canonical preset list uses cobalt for Prague Ledger (#1D4ED8) and shares seeds with domain/api-contract", () => {
    expect(CANONICAL_PRESET_IDS).toEqual(CANONICAL_THEME_PRESET_IDS);
    expect(CANONICAL_PRESET_IDS).toContain("cobalt");
    expect(CanonicalPresetDefinitions.cobalt.name).toBe("Prague Ledger");
    expect(CanonicalPresetDefinitions.cobalt.seed).toBe("#1D4ED8");
    expect(CanonicalPresetDefinitions.cobalt.seed).toBe(CANONICAL_THEME_PRESET_SEEDS.cobalt);
    expect(LEGACY_THEME_PRESET_ALIASES.sand).toBe("cobalt");

    for (const id of PRESET_IDS) {
      expect(PresetDefinitions[id].seed).toBe(ThemePresets[id].seed);
      expect(PresetDefinitions[id].seed).toBe(
        CanonicalPresetDefinitions[normalizeThemePresetId(id)].seed,
      );
    }
  });

  test("resolving canonical cobalt and legacy sand produce identical schemes", () => {
    expect(presetDefinitionOf("sand")).toEqual(CanonicalPresetDefinitions.cobalt);
    expect(presetDefinitionOf("cobalt")).toEqual(CanonicalPresetDefinitions.cobalt);
    const cobalt = resolvePreset("cobalt");
    const sand = resolvePreset("sand");
    expect(cobalt).toEqual(sand);
    expect(cobalt.warnings).toBeUndefined();
    expect(auditTheme(cobalt.schemes)).toEqual([]);
  });

  test("checked-in KvitbitDefaultTheme equals a fresh resolve of graphite_atelier", () => {
    expect(KvitbitDefaultTheme).toEqual(resolvePreset("graphite_atelier"));
  });
});

describe("@kvitbit/theme resolveTheme and contrast scoping", () => {
  const runResolve = (...args: Parameters<typeof resolveTheme>) =>
    resolveTheme(...args).pipe(Effect.provide(Digest.layerWebCrypto), Effect.runPromise);

  const runResolveError = (...args: Parameters<typeof resolveTheme>) =>
    resolveTheme(...args).pipe(
      Effect.flip,
      Effect.provide(Digest.layerWebCrypto),
      Effect.runPromise,
    );

  test("resolves presets and custom seeds with all six variants and caches identical requests", async () => {
    const first = await runResolve({ _tag: "Preset", id: "sand" });
    const second = await runResolve({ _tag: "Preset", id: "sand" });
    expect(first).toBe(second);
    expect(first).toEqual(resolvePreset("cobalt"));

    const seeded = await runResolve({ _tag: "Seed", seed: "#1D4ED8" }, "high");
    expect(Arr.sort(Rec.keys(seeded.schemes), Order.String)).toEqual([
      "dark",
      "darkHigh",
      "darkMedium",
      "light",
      "lightHigh",
      "lightMedium",
    ]);
    expect(seeded.warnings).toBeUndefined();
  });

  test("scopes theme.low_contrast warnings to the requested contrast tier", async () => {
    const base = resolveSeed("#0F5D42");
    const lowStandardMtb = {
      seed: "#0F5D42",
      coreColors: { primary: "#0F5D42" },
      schemes: {
        light: { ...base.schemes.light.roles, primary: "#FFFFFF", onPrimary: "#FEFEFE" },
        dark: base.schemes.dark.roles,
      },
    };
    const source = { _tag: "MaterialThemeBuilder", json: lowStandardMtb } as const;

    const allVariants = await runResolve(source);
    const standardOnly = await runResolve(source, "standard");
    const highOnly = await runResolve(source, "high");

    expect(allVariants.warnings).toEqual(["theme.low_contrast"]);
    expect(standardOnly.warnings).toEqual(["theme.low_contrast"]);
    expect(highOnly.warnings).toBeUndefined();

    // Pure resolveSource matches resolveTheme on contrast scoping.
    expect(Result.getOrThrow(resolveSource(source, "high")).warnings).toBeUndefined();
    expect(Result.getOrThrow(resolveSource(source, "standard")).warnings).toEqual([
      "theme.low_contrast",
    ]);
  });

  test("prefixes validation issue paths with source / source.json", async () => {
    const badSeed = await runResolveError({ _tag: "Seed", seed: "not-hex" });
    expect(badSeed.issues[0]?.code).toBe("theme.seed_invalid");
    expect(badSeed.issues[0]?.path).toEqual(["source", "seed"]);

    const badMtb = await runResolveError({
      _tag: "MaterialThemeBuilder",
      json: { seed: "bad" },
    });
    expect(badMtb.issues[0]?.code).toBe("theme.seed_invalid");
    expect(badMtb.issues[0]?.path).toEqual(["source", "json", "seed"]);
  });
});
