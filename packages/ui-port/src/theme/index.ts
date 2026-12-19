/**
 * `@kvitbit/ui-port/theme`: Material 3 theme resolution, WCAG audit, theme precedence,
 * Elegant / Cozy style tokens, and CSS / React Native serializers.
 */
export { contrastRatio } from "./color/contrast";
export { isHex, rgbFromHex } from "./color/utils";
export { auditScheme, auditTheme, CHECKED_ROLE_PAIRS } from "./contrast-check";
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
export { PRESET_IDS, PresetDefinitions } from "./presets";
export { KvitbitDefaultTheme, resolvePreset, resolveSeed } from "./resolve";
export { SCHEME_VARIANTS, type SchemeVariant } from "./scheme";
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
