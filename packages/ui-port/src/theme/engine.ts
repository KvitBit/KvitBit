/**
 * Theme sources to effective app theme (spec 4.1, 4.2, 4.4): the `ThemeEngine` seam with its
 * pure local default delegating to `@kvitbit/theme`, `ThemeState`, and `effectiveTheme`.
 */

import type {
  Hex,
  ResolvedTheme,
  ThemeContrast,
  ThemeMode,
  ThemeSource,
  ThemeStyle,
} from "@kvitbit/api-contract";
import {
  type DynamicRoles,
  dynamicSchemeRoles,
  type ExtendedPair,
  type ExtendedScheme,
  extendedScheme,
  harmonizeExtended,
  KvitbitDefaultTheme,
  type RoleMap,
  resolveSource,
  variantOf,
} from "@kvitbit/theme";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { UiError } from "../api/errors";
import { StyleTokens } from "./style-tokens";

export {
  type DynamicColorInput,
  type DynamicRoles,
  dynamicRoles,
  dynamicSchemeRoles,
  type ExtendedPair,
  harmonizeExtended,
  resolveSource,
} from "@kvitbit/theme";

// ThemeEngine seam -----------------------------------------------------------------------------

/** Spec 4.4: the port fails with ui-api's `UiError`; the local engine only ever fails `Invalid`. */
export type ThemeEngineError = UiError;

/**
 * Spec 4.4 port. The default layer is the pure local engine; a server-backed layer
 * (`POST /api/v1/themes/resolve`) can replace it without touching callers.
 */
export class ThemeEngine extends Context.Service<
  ThemeEngine,
  {
    /** Seeds, presets and Theme Builder files to a full `ResolvedTheme` (all six schemes). */
    readonly resolve: (
      source: ThemeSource,
      contrast: ThemeContrast,
    ) => Effect.Effect<ResolvedTheme, ThemeEngineError>;
    /** Harmonized extended colours against an arbitrary primary (Android dynamic colour). */
    readonly harmonizeExtended: (
      primary: { readonly light: Hex; readonly dark: Hex },
      contrast: ThemeContrast,
    ) => Effect.Effect<ExtendedPair, ThemeEngineError>;
  }
>()("@kvitbit/ui-port/theme/engine/ThemeEngine") {}

/**
 * The pure engine as a layer, delegating to `@kvitbit/theme`. `resolve` produces all six schemes
 * and evaluates `theme.low_contrast` warnings against `contrast`.
 */
export const LocalThemeEngine: Layer.Layer<ThemeEngine> = Layer.succeed(ThemeEngine, {
  resolve: Effect.fn("ThemeEngine.resolve")(function* (
    source: ThemeSource,
    contrast: ThemeContrast,
  ) {
    return yield* Effect.fromResult(resolveSource(source, contrast));
  }),
  harmonizeExtended: Effect.fn("ThemeEngine.harmonizeExtended")(
    (primary: { readonly light: Hex; readonly dark: Hex }, contrast: ThemeContrast) =>
      Effect.sync(() => harmonizeExtended(primary, contrast)),
  ),
});

// ThemeState and effectiveTheme -----------------------------------------------------------------

/**
 * An editor preview. Appearance previews an account theme and/or a style; Branding previews a
 * Workspace theme and never carries a style (Workspace branding has none).
 */
export type ThemeDraft =
  | {
      readonly _tag: "Appearance";
      /** None previews only the style over the current colour source. */
      readonly theme: Option.Option<ResolvedTheme>;
      readonly style: ThemeStyle;
    }
  | { readonly _tag: "Branding"; readonly theme: ResolvedTheme };

/**
 * Spec 4.2, with one simplification: the spec's `dynamicExtended: Remote<...>` is not stored,
 * because the local engine harmonizes the dynamic primary synchronously inside `effectiveTheme`.
 */
export interface ThemeState {
  readonly preference: {
    readonly mode: ThemeMode;
    readonly style: ThemeStyle;
    readonly contrast: ThemeContrast;
    readonly dynamicColor: boolean;
    readonly source: Option.Option<ThemeSource>;
  };
  readonly system: {
    readonly scheme: "light" | "dark";
    readonly highContrast: boolean;
    readonly dynamic: Option.Option<DynamicRoles>;
  };
  readonly account: Option.Option<ResolvedTheme>;
  readonly workspace: Option.Option<ResolvedTheme>;
  readonly draft: Option.Option<ThemeDraft>;
}

export type ThemeOrigin = "dynamic" | "account" | "workspace" | "default" | "draft";

export interface EffectiveTheme {
  readonly scheme: "light" | "dark";
  readonly contrast: ThemeContrast;
  readonly origin: ThemeOrigin;
  readonly roles: RoleMap;
  readonly extended: ExtendedScheme;
  readonly style: ThemeStyle;
  readonly tokens: StyleTokens;
  /** The resolved theme behind `roles` (None for dynamic colour). */
  readonly theme: Option.Option<ResolvedTheme>;
}

const CONTRAST_RANK: Readonly<Record<ThemeContrast, number>> = { standard: 0, medium: 1, high: 2 };

/** `preference.contrast`, raised to at least `medium` when the OS asks for more contrast. */
export const effectiveContrast: {
  (systemHighContrast: boolean): (preferred: ThemeContrast) => ThemeContrast;
  (preferred: ThemeContrast, systemHighContrast: boolean): ThemeContrast;
} = Fn.dual(
  2,
  (preferred: ThemeContrast, systemHighContrast: boolean): ThemeContrast =>
    systemHighContrast && CONTRAST_RANK[preferred] < CONTRAST_RANK.medium ? "medium" : preferred,
);

const draftThemeOf = (draft: ThemeDraft | undefined): ResolvedTheme | undefined => {
  if (draft === undefined) return undefined;
  return draft._tag === "Branding" ? draft.theme : Option.getOrUndefined(draft.theme);
};

/** Which source wins: draft > dynamic colour (when on and available) > account > workspace > default. */
export const pickThemeSource = (
  state: ThemeState,
):
  | { readonly origin: "dynamic"; readonly dynamic: DynamicRoles }
  | { readonly origin: Exclude<ThemeOrigin, "dynamic">; readonly theme: ResolvedTheme } => {
  const draft = Option.getOrUndefined(state.draft);
  const draftTheme = draftThemeOf(draft);
  if (draftTheme !== undefined) return { origin: "draft", theme: draftTheme };
  const dynamic = Option.getOrUndefined(state.system.dynamic);
  if (state.preference.dynamicColor && dynamic !== undefined) return { origin: "dynamic", dynamic };
  const account = Option.getOrUndefined(state.account);
  if (account !== undefined) return { origin: "account", theme: account };
  const workspace = Option.getOrUndefined(state.workspace);
  if (workspace !== undefined) return { origin: "workspace", theme: workspace };
  return { origin: "default", theme: KvitbitDefaultTheme };
};

/** Pure. Adapters apply the result: CSS variables on web, a theme object on mobile. */
export const effectiveTheme = (state: ThemeState): EffectiveTheme => {
  const scheme = state.preference.mode === "system" ? state.system.scheme : state.preference.mode;
  const contrast = effectiveContrast(state.preference.contrast, state.system.highContrast);
  const draft = Option.getOrUndefined(state.draft);
  const style = draft?._tag === "Appearance" ? draft.style : state.preference.style;
  const tokens = StyleTokens[style];
  const picked = pickThemeSource(state);
  if (picked.origin === "dynamic") {
    const variant = variantOf(scheme, contrast);
    const roles = dynamicSchemeRoles(picked.dynamic, variant);
    return {
      scheme,
      contrast,
      origin: "dynamic",
      roles,
      extended: extendedScheme(roles.primary, variant),
      style,
      tokens,
      theme: Option.none(),
    };
  }
  const resolved = picked.theme.schemes[variantOf(scheme, contrast)];
  return {
    scheme,
    contrast,
    origin: picked.origin,
    roles: resolved.roles,
    extended: resolved.extended,
    style,
    tokens,
    theme: Option.some(picked.theme),
  };
};

/** A `ThemeState` with defaults: system mode, elegant, standard contrast, dynamic colour on. */
export const initialThemeState = (system: Partial<ThemeState["system"]> = {}): ThemeState => ({
  preference: {
    mode: "system",
    style: "elegant",
    contrast: "standard",
    dynamicColor: true,
    source: Option.none(),
  },
  system: { scheme: "light", highContrast: false, dynamic: Option.none(), ...system },
  account: Option.none(),
  workspace: Option.none(),
  draft: Option.none(),
});
