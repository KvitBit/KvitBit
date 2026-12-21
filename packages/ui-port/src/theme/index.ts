/**
 * `@kvitbit/ui-port/theme`: Re-exports the Material 3 theme resolution and audit surface from
 * `@kvitbit/theme`, plus theme copy descriptors, precedence, Elegant / Cozy style tokens, and
 * CSS / React Native serializers.
 */
export {
  auditScheme,
  auditTheme,
  CHECKED_ROLE_PAIRS,
  contrastRatio,
  isHex,
  KvitbitDefaultTheme,
  PRESET_IDS,
  PresetDefinitions,
  resolvePreset,
  resolveSeed,
  rgbFromHex,
  SCHEME_VARIANTS,
  type SchemeVariant,
} from "@kvitbit/theme";
export {
  contrastNameText,
  modeNameText,
  presetNameText,
  styleNameText,
} from "./copy";
export {
  type DynamicColorInput,
  type DynamicRoles,
  dynamicRoles,
  type EffectiveTheme,
  effectiveTheme,
  initialThemeState,
  resolveSource,
  type ThemeState,
} from "./engine";
export {
  type CubicBezierTuple,
  cubicBezierCss,
  MOTION_CSS_VARIABLES,
  MOTION_DURATION_MS,
  MOTION_EASING,
  MOTION_EASING_CSS,
  MOTION_SPEC,
  type MotionEasingName,
  type MotionPhase,
} from "./motion";
export {
  type NativeTextStyle,
  type NativeTheme,
  nativeTheme,
  themeStylesheet,
} from "./serialize";
export {
  OPERATE_SCALE_NAMES,
  type OperateScaleName,
  type TypeScaleName,
} from "./style-tokens";
