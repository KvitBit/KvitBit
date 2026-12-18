/**
 * Material 3 theme wire types (agreement AG-HTTP-THEME, http-mcp-contracts section 3.5.2).
 * Hex, ThemePresetId, ThemeSource and ThemePreference are core's and re-exported unchanged;
 * this module adds the preset table, the resolved schemes and the account preferences.
 */

import {
  CANONICAL_THEME_PRESET_SEEDS,
  Hex,
  Locale,
  normalizeThemePresetId,
  ThemeContrast,
  ThemePreference,
  ThemePreferenceInput,
  type ThemePresetId,
  ThemeSource,
  ThemeSourceInput,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";

export {
  CANONICAL_THEME_PRESET_IDS,
  CANONICAL_THEME_PRESET_SEEDS,
  CanonicalThemePresetId,
  CanonicalThemePresetIdFromInput,
  DEFAULT_THEME_PRESET,
  DEFAULT_THEME_STYLE,
  Hex,
  LEGACY_THEME_PRESET_ALIASES,
  normalizeThemePresetId,
  ThemeContrast,
  ThemeMode,
  ThemePreference,
  ThemePreferenceInput,
  ThemePresetId,
  ThemePresetIdFromInput,
  ThemePresetIdInput,
  ThemeSource,
  ThemeSourceInput,
  ThemeStyle,
  toLegacyThemePresetId,
} from "@kvitbit/domain/contract";

const presetSeedEntry = (
  id: ThemePresetId,
): { readonly seed: Hex; readonly contrast?: ThemeContrast } => ({
  seed: CANONICAL_THEME_PRESET_SEEDS[normalizeThemePresetId(id)],
});

/**
 * Seed per built-in preset, derived directly from `CANONICAL_THEME_PRESET_SEEDS` in
 * `@kvitbit/domain` (`"sand"` aliases canonical `"cobalt"` / Prague Ledger `#1D4ED8` under
 * ADR-0013 until Wave 4 contraction).
 */
export const ThemePresets: Readonly<
  Record<ThemePresetId, { readonly seed: Hex; readonly contrast?: ThemeContrast }>
> = {
  graphite_atelier: presetSeedEntry("graphite_atelier"),
  forest: presetSeedEntry("forest"),
  ocean: presetSeedEntry("ocean"),
  plum: presetSeedEntry("plum"),
  sand: presetSeedEntry("sand"),
  graphite: presetSeedEntry("graphite"),
};

/** The full Material 3 colour role set (material-color-utilities DynamicScheme roles). */
export const M3_COLOR_ROLES = [
  "primary",
  "onPrimary",
  "primaryContainer",
  "onPrimaryContainer",
  "primaryFixed",
  "primaryFixedDim",
  "onPrimaryFixed",
  "onPrimaryFixedVariant",
  "inversePrimary",
  "secondary",
  "onSecondary",
  "secondaryContainer",
  "onSecondaryContainer",
  "secondaryFixed",
  "secondaryFixedDim",
  "onSecondaryFixed",
  "onSecondaryFixedVariant",
  "tertiary",
  "onTertiary",
  "tertiaryContainer",
  "onTertiaryContainer",
  "tertiaryFixed",
  "tertiaryFixedDim",
  "onTertiaryFixed",
  "onTertiaryFixedVariant",
  "error",
  "onError",
  "errorContainer",
  "onErrorContainer",
  "background",
  "onBackground",
  "surface",
  "onSurface",
  "surfaceVariant",
  "onSurfaceVariant",
  "surfaceDim",
  "surfaceBright",
  "surfaceContainerLowest",
  "surfaceContainerLow",
  "surfaceContainer",
  "surfaceContainerHigh",
  "surfaceContainerHighest",
  "surfaceTint",
  "inverseSurface",
  "inverseOnSurface",
  "outline",
  "outlineVariant",
  "shadow",
  "scrim",
] as const;
export const M3ColorRole = Schema.Literals(M3_COLOR_ROLES);
export type M3ColorRole = typeof M3ColorRole.Type;

export const EXTENDED_ROLES = ["paid", "proforma", "overdue", "draft"] as const;
export const ExtendedRole = Schema.Literals(EXTENDED_ROLES);
export type ExtendedRole = typeof ExtendedRole.Type;

export const ExtendedColor = Schema.Struct({
  color: Hex,
  onColor: Hex,
  colorContainer: Hex,
  onColorContainer: Hex,
});
export type ExtendedColor = typeof ExtendedColor.Type;

export const ResolvedScheme = Schema.Struct({
  roles: Schema.Record(M3ColorRole, Hex),
  extended: Schema.Struct({
    paid: ExtendedColor,
    proforma: ExtendedColor,
    overdue: ExtendedColor,
    draft: ExtendedColor,
  }),
});
export type ResolvedScheme = typeof ResolvedScheme.Type;

/** Warnings travel in the resolved view, never as rejections (rule T2). */
export const ThemeWarning = Schema.Literals(["theme.low_contrast"]);
export type ThemeWarning = typeof ThemeWarning.Type;

export const ResolvedTheme = Schema.Struct({
  source: ThemeSource,
  schemes: Schema.Struct({
    light: ResolvedScheme,
    dark: ResolvedScheme,
    lightMedium: ResolvedScheme,
    lightHigh: ResolvedScheme,
    darkMedium: ResolvedScheme,
    darkHigh: ResolvedScheme,
  }),
  warnings: ThemeWarning.pipe(Schema.Array, Schema.optional),
});
export type ResolvedTheme = typeof ResolvedTheme.Type;

/** `POST /api/v1/themes/resolve` body. Accepts both canonical `"cobalt"` and legacy `"sand"`. */
export const ThemeResolveRequest = Schema.Struct({
  source: ThemeSourceInput,
  contrast: Schema.optional(ThemeContrast),
});
export type ThemeResolveRequest = typeof ThemeResolveRequest.Type;

export const AccountPreferences = Schema.Struct({
  locale: Schema.NullOr(Locale),
  theme: ThemePreference,
  resolvedTheme: Schema.NullOr(ResolvedTheme), // null when source is null
  revision: Schema.Int,
});
export type AccountPreferences = typeof AccountPreferences.Type;

/** `PATCH /api/v1/me/preferences` body; `locale: null` falls back to Accept-Language. */
export const AccountPreferencesPatch = Schema.Struct({
  locale: Locale.pipe(Schema.NullOr, Schema.optional),
  theme: Schema.optional(ThemePreferenceInput),
});
export type AccountPreferencesPatch = typeof AccountPreferencesPatch.Type;
