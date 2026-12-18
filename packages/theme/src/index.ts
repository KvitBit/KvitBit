/**
 * `@kvitbit/theme`: Zero-DOM Material 3 theme engine (pure HCT / CAM16, tonal palettes, scheme
 * generation, harmonized financial colours), canonical preset definitions, Material Theme Builder
 * import, WCAG contrast audit & repair, dynamic colour completion, and content-hash cached
 * resolution.
 */
export { harmonize } from "./color/blend";
export { contrastRatio, relativeLuminance } from "./color/contrast";
export { cam16FromRgb, Hct } from "./color/hct";
export { PALETTE_TONES, TonalPalette } from "./color/palette";
export {
  hexFromRgb,
  isHex,
  labFromRgb,
  lstarFromRgb,
  type Rgb,
  rgbFromHex,
} from "./color/utils";
export {
  AA_TEXT,
  AA_UI,
  auditScheme,
  auditTheme,
  CHECKED_ROLE_PAIRS,
  type ContrastIssue,
  exhaustiveColor,
  failingPairs,
  feasibleLuminance,
  nearestPassing,
  type RolePair,
  repairContrast,
  withContrast,
} from "./contrast-check";
export {
  EXTENDED_SOURCE_COLORS,
  type ExtendedInput,
  type ExtendedScheme,
  extendedScheme,
} from "./extended";
export {
  type DecodedThemeFile,
  decodeMaterialTheme,
  MATERIAL_THEME_FILE_WARNINGS,
  MATERIAL_THEME_MAX_BYTES,
  type MaterialThemeFileWarning,
  MaterialThemeJson,
  type ParsedThemeFile,
  parseMaterialThemeFile,
  resolveMaterialTheme,
} from "./material-theme-json";
export {
  CANONICAL_PRESET_IDS,
  type CanonicalPresetDefinition,
  CanonicalPresetDefinitions,
  PRESET_IDS,
  type PresetDefinition,
  PresetDefinitions,
  presetDefinitionOf,
} from "./presets";
export {
  KvitbitDefaultTheme,
  type ResolvedSchemes,
  resolvePreset,
  resolveRecipe,
  resolveSeed,
  schemesOf,
  seedRecipe,
  withContrastWarnings,
} from "./resolve";
export {
  type DynamicColorInput,
  type DynamicRoles,
  dynamicRoles,
  dynamicSchemeRoles,
  type ExtendedPair,
  harmonizeExtended,
  resolveSource,
  resolveTheme,
} from "./resolver";
export {
  ACCENT_TONES,
  contrastLevelOf,
  isDarkVariant,
  type PaletteTuning,
  palettesOf,
  type RoleMap,
  SCHEME_VARIANTS,
  type SchemePalettes,
  type SchemeVariant,
  schemeRoles,
  type ThemeRecipe,
  variantOf,
} from "./scheme";
