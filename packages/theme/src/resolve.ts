/**
 * Pure theme resolution: preset, custom seed or Material Theme Builder file to a complete
 * `ResolvedTheme` (six schemes with harmonized extended colours), plus the contrast warnings.
 */

import type {
  ExtendedRole,
  Hex,
  ResolvedScheme,
  ResolvedTheme,
  ThemeContrast,
  ThemeSource,
  ThemeWarning,
} from "@kvitbit/api-contract";
import { type ThemePresetIdInput, toLegacyThemePresetId } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { auditTheme } from "./contrast-check";
import { DEFAULT_THEME_DATA } from "./default-theme.data";
import { type ExtendedInput, extendedScheme } from "./extended";
import { presetDefinitionOf } from "./presets";
import {
  palettesOf,
  type RoleMap,
  type SchemeVariant,
  schemeRoles,
  type ThemeRecipe,
} from "./scheme";

export type ResolvedSchemes = ResolvedTheme["schemes"];

/** Attach `theme.low_contrast` when any checked pair fails AA (scoped to `contrast` if supplied). */
export const withContrastWarnings: {
  (schemes: ResolvedSchemes, contrast?: ThemeContrast): (source: ThemeSource) => ResolvedTheme;
  (source: ThemeSource, schemes: ResolvedSchemes, contrast?: ThemeContrast): ResolvedTheme;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]) && "_tag" in args[0],
  (source: ThemeSource, schemes: ResolvedSchemes, contrast?: ThemeContrast): ResolvedTheme => {
    const warnings: ThemeWarning[] =
      auditTheme(schemes, contrast).length > 0 ? ["theme.low_contrast"] : [];
    return warnings.length > 0 ? { source, schemes, warnings } : { source, schemes };
  },
);

/**
 * All six schemes for a recipe; `rolesFor` lets a file supply its own role maps. Each scheme's
 * extended colours harmonize toward that scheme's own `primary` (DESIGN.md: "harmonized against
 * the active scheme's primary").
 */
export const schemesOf: {
  (options?: {
    readonly rolesFor?: (variant: SchemeVariant) => RoleMap | undefined;
    readonly extended?: Partial<Record<ExtendedRole, ExtendedInput>>;
  }): (recipe: ThemeRecipe) => ResolvedSchemes;
  (
    recipe: ThemeRecipe,
    options?: {
      readonly rolesFor?: (variant: SchemeVariant) => RoleMap | undefined;
      readonly extended?: Partial<Record<ExtendedRole, ExtendedInput>>;
    },
  ): ResolvedSchemes;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]) && "seed" in args[0],
  (
    recipe: ThemeRecipe,
    options: {
      readonly rolesFor?: (variant: SchemeVariant) => RoleMap | undefined;
      readonly extended?: Partial<Record<ExtendedRole, ExtendedInput>>;
    } = {},
  ): ResolvedSchemes => {
    const palettes = palettesOf(recipe);
    const scheme = (variant: SchemeVariant): ResolvedScheme => {
      const roles = options.rolesFor?.(variant) ?? schemeRoles(recipe, variant, palettes);
      return { roles, extended: extendedScheme(roles.primary, variant, options.extended) };
    };
    return {
      light: scheme("light"),
      dark: scheme("dark"),
      lightMedium: scheme("lightMedium"),
      lightHigh: scheme("lightHigh"),
      darkMedium: scheme("darkMedium"),
      darkHigh: scheme("darkHigh"),
    };
  },
);

export const resolveRecipe: {
  (source: ThemeSource, contrast?: ThemeContrast): (recipe: ThemeRecipe) => ResolvedTheme;
  (recipe: ThemeRecipe, source: ThemeSource, contrast?: ThemeContrast): ResolvedTheme;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]) && "seed" in args[0],
  (recipe: ThemeRecipe, source: ThemeSource, contrast?: ThemeContrast): ResolvedTheme =>
    withContrastWarnings(source, schemesOf(recipe), contrast),
);

/** Default recipe for a user's custom seed (tonal-spot-like with seed fidelity). */
export const seedRecipe = (seed: Hex): ThemeRecipe => ({ seed: Str.toUpperCase(seed) });

/** Resolve any canonical (`"cobalt"`) or legacy (`"sand"`) preset id to a `ResolvedTheme`. */
export const resolvePreset: {
  (contrast?: ThemeContrast): (id: ThemePresetIdInput) => ResolvedTheme;
  (id: ThemePresetIdInput, contrast?: ThemeContrast): ResolvedTheme;
} = Fn.dual(
  (args) =>
    Predicate.isString(args[0]) &&
    (args.length > 1 || (args[0] !== "standard" && args[0] !== "medium" && args[0] !== "high")),
  (id: ThemePresetIdInput, contrast?: ThemeContrast): ResolvedTheme =>
    resolveRecipe(
      presetDefinitionOf(id),
      { _tag: "Preset", id: toLegacyThemePresetId(id) },
      contrast,
    ),
);

export const resolveSeed: {
  (contrast?: ThemeContrast): (seed: Hex) => ResolvedTheme;
  (seed: Hex, contrast?: ThemeContrast): ResolvedTheme;
} = Fn.dual(
  (args) => Predicate.isString(args[0]) && Str.startsWith("#")(args[0]),
  (seed: Hex, contrast?: ThemeContrast): ResolvedTheme =>
    resolveRecipe(seedRecipe(seed), { _tag: "Seed", seed }, contrast),
);

/**
 * Kvitbit's default app theme: Graphite Atelier (spec 4.1 precedence step 4). Checked in as
 * generated data (spec 4.5) so first paint does no colour maths; a test re-resolves the preset
 * and requires an exact match. Regenerate with
 * `bun packages/ui-port/test/theme/generate-default-theme.ts`.
 */
export const KvitbitDefaultTheme: ResolvedTheme = DEFAULT_THEME_DATA;
