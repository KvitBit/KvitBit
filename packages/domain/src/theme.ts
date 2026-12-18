/**
 * Theme types (core-ports section 1; http-mcp-contracts section 3.5.2 for the account
 * preference). Material 3 resolution lives in `@kvitbit/theme`.
 */
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export const Hex = Schema.String.pipe(Schema.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/)));
export type Hex = typeof Hex.Type;

/**
 * Canonical built-in preset ids. `"cobalt"` replaces the legacy drifted `"sand"` key for the
 * Prague Ledger cobalt-blue (`#1D4ED8`) preset; `"sand"` stays accepted on read/decode via
 * `LEGACY_THEME_PRESET_ALIASES` until Wave 4 contraction (ADR-0013).
 */
export const CANONICAL_THEME_PRESET_IDS = [
  "graphite_atelier",
  "forest",
  "ocean",
  "plum",
  "cobalt",
  "graphite",
] as const;
export const CanonicalThemePresetId = Schema.Literals(CANONICAL_THEME_PRESET_IDS);
export type CanonicalThemePresetId = typeof CanonicalThemePresetId.Type;

/** Built-in presets (v1 wire/DB compatibility union until Wave 4 contraction). Default: "graphite_atelier". */
export const ThemePresetId = Schema.Literals([
  "graphite_atelier",
  "forest",
  "ocean",
  "plum",
  "sand",
  "graphite",
]);
export type ThemePresetId = typeof ThemePresetId.Type;
export const DEFAULT_THEME_PRESET: ThemePresetId = "graphite_atelier";

/** ADR-0013 transitional alias table: legacy `"sand"` normalizes to canonical `"cobalt"`. */
export const LEGACY_THEME_PRESET_ALIASES = {
  sand: "cobalt",
} as const satisfies Readonly<Record<string, CanonicalThemePresetId>>;

/** Accepted preset ids on read/decode: every canonical id plus legacy `"sand"`. */
export const ThemePresetIdInput = Schema.Literals([
  "graphite_atelier",
  "forest",
  "ocean",
  "plum",
  "cobalt",
  "sand",
  "graphite",
]);
export type ThemePresetIdInput = typeof ThemePresetIdInput.Type;

/** Normalize a canonical or legacy preset id to its canonical key (`"sand"` -> `"cobalt"`). */
export const normalizeThemePresetId = (id: ThemePresetIdInput): CanonicalThemePresetId =>
  id === "sand" ? LEGACY_THEME_PRESET_ALIASES.sand : id;

/** Map a canonical or legacy preset id to the v1/DB compatibility key (`"cobalt"` -> `"sand"`). */
export const toLegacyThemePresetId = (id: ThemePresetIdInput): ThemePresetId =>
  id === "cobalt" ? "sand" : id;

/** Single source of truth for built-in preset seed hexes, keyed by canonical preset id. */
export const CANONICAL_THEME_PRESET_SEEDS: Readonly<Record<CanonicalThemePresetId, Hex>> = {
  graphite_atelier: "#111111",
  forest: "#0F5D42",
  ocean: "#0E6B8C",
  plum: "#6B2D5C",
  cobalt: "#1D4ED8",
  graphite: "#4B5563",
};

/** Decodes canonical or legacy preset ids (`"cobalt"` or `"sand"`) to `CanonicalThemePresetId`. */
export const CanonicalThemePresetIdFromInput = ThemePresetIdInput.pipe(
  Schema.decodeTo(
    CanonicalThemePresetId,
    SchemaTransformation.transform<CanonicalThemePresetId, ThemePresetIdInput>({
      decode: normalizeThemePresetId,
      encode: (id): ThemePresetIdInput => id,
    }),
  ),
);

/**
 * Decodes canonical or legacy preset ids (`"cobalt"` or `"sand"`) to the v1 compatibility
 * `ThemePresetId` so `/api/v1` responses and DB rows stay unchanged until Wave 4 contraction.
 */
export const ThemePresetIdFromInput = ThemePresetIdInput.pipe(
  Schema.decodeTo(
    ThemePresetId,
    SchemaTransformation.transform<ThemePresetId, ThemePresetIdInput>({
      decode: toLegacyThemePresetId,
      encode: (id): ThemePresetIdInput => id,
    }),
  ),
);

export const ThemeSource = Schema.Union([
  Schema.TaggedStruct("Preset", { id: ThemePresetId }),
  Schema.TaggedStruct("Seed", { seed: Hex }),
  /** Raw material-theme.json from Material Theme Builder, at most 64 KB encoded. */
  Schema.TaggedStruct("MaterialThemeBuilder", { json: Schema.Unknown }),
]);
export type ThemeSource = typeof ThemeSource.Type;

/** Request/decode `ThemeSource` accepting both canonical `"cobalt"` and legacy `"sand"`. */
export const ThemeSourceInput = Schema.Union([
  Schema.TaggedStruct("Preset", { id: ThemePresetIdFromInput }),
  Schema.TaggedStruct("Seed", { seed: Hex }),
  Schema.TaggedStruct("MaterialThemeBuilder", { json: Schema.Unknown }),
]);
export type ThemeSourceInput = typeof ThemeSourceInput.Type;

export const ThemeContrast = Schema.Literals(["standard", "medium", "high"]);
export type ThemeContrast = typeof ThemeContrast.Type;

export const ThemeMode = Schema.Literals(["system", "light", "dark"]);
export type ThemeMode = typeof ThemeMode.Type;

/** Typography and shape style: "elegant" (default) is sharp and serif, "cozy" is soft and rounded. */
export const ThemeStyle = Schema.Literals(["elegant", "cozy"]);
export type ThemeStyle = typeof ThemeStyle.Type;
export const DEFAULT_THEME_STYLE: ThemeStyle = "elegant";

/** The account's theme choice. The M3 colour source is independent of style. */
export const ThemePreference = Schema.Struct({
  mode: ThemeMode,
  style: ThemeStyle, // default "elegant"
  contrast: ThemeContrast,
  dynamicColor: Schema.Boolean, // default true; honoured on Android 12+ only
  source: Schema.NullOr(ThemeSource), // null follows the Workspace theme
});
export type ThemePreference = typeof ThemePreference.Type;

/** Request/decode `ThemePreference` accepting both canonical `"cobalt"` and legacy `"sand"`. */
export const ThemePreferenceInput = Schema.Struct({
  mode: ThemeMode,
  style: ThemeStyle,
  contrast: ThemeContrast,
  dynamicColor: Schema.Boolean,
  source: Schema.NullOr(ThemeSourceInput),
});
export type ThemePreferenceInput = typeof ThemePreferenceInput.Type;
