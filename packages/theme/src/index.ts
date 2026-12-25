/**
 * `@kvitbit/theme`: Zero-DOM Material 3 theme engine (pure HCT / CAM16, tonal palettes, scheme
 * generation, harmonized financial colours), canonical preset definitions, Material Theme Builder
 * import, WCAG contrast audit & repair, dynamic colour completion, and content-hash cached
 * resolution.
 */
export { harmonize } from "./color/blend";
export { contrastRatio } from "./color/contrast";
export { cam16FromRgb, Hct } from "./color/hct";
export { TonalPalette } from "./color/palette";
export {
  hexFromRgb,
  isHex,
  labFromRgb,
  lstarFromRgb,
  rgbFromHex,
} from "./color/utils";
export {
  auditScheme,
  auditTheme,
  CHECKED_ROLE_PAIRS,
  exhaustiveColor,
  failingPairs,
  feasibleLuminance,
} from "./contrast-check";
export {
  EXTENDED_SOURCE_COLORS,
  type ExtendedScheme,
  extendedScheme,
} from "./extended";
export {
  decodeMaterialTheme,
  type MaterialThemeFileWarning,
  type ParsedThemeFile,
  parseMaterialThemeFile,
  resolveMaterialTheme,
} from "./material-theme-json";
export {
  CANONICAL_PRESET_IDS,
  CanonicalPresetDefinitions,
  PRESET_IDS,
  PresetDefinitions,
  presetDefinitionOf,
} from "./presets";
export {
  KvitbitDefaultTheme,
  resolvePreset,
  resolveSeed,
} from "./resolve";
export {
  type DynamicColorInput,
  type DynamicRoles,
  dynamicRoles,
  dynamicSchemeRoles,
  resolveSource,
  resolveTheme,
} from "./resolver";
export {
  type RoleMap,
  SCHEME_VARIANTS,
  type SchemeVariant,
  variantOf,
} from "./scheme";
