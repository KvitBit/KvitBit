/**
 * Pure source resolution, Android dynamic-colour completion, harmonized extended-colour pairs,
 * and the content-hash cached Effect `resolveTheme` (http-mcp-contracts 3.5.2, rules T1–T3).
 */

import {
  type Hex,
  M3_COLOR_ROLES,
  type M3ColorRole,
  type ResolvedTheme,
  type ThemeContrast,
  type ThemeSource,
} from "@kvitbit/api-contract";
import { Invalid, type Issue } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { isHex } from "./color/utils";
import { failingPairs, repairContrast } from "./contrast-check";
import { type ExtendedScheme, extendedScheme } from "./extended";
import { resolveMaterialTheme } from "./material-theme-json";
import { KvitbitDefaultTheme, resolvePreset, resolveSeed, seedRecipe } from "./resolve";
import {
  contrastLevelOf,
  type RoleMap,
  type SchemeVariant,
  schemeRoles,
  variantOf,
} from "./scheme";

const seedInvalid = () =>
  Invalid.make({ issues: [{ path: ["seed"], code: "theme.seed_invalid" }] });

/** Any source to a `ResolvedTheme`; a malformed seed or Theme Builder file fails with `Invalid`. */
export const resolveSource: {
  (contrast?: ThemeContrast): (source: ThemeSource) => Result.Result<ResolvedTheme, Invalid>;
  (source: ThemeSource, contrast?: ThemeContrast): Result.Result<ResolvedTheme, Invalid>;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]) && "_tag" in args[0],
  (source: ThemeSource, contrast?: ThemeContrast): Result.Result<ResolvedTheme, Invalid> => {
    switch (source._tag) {
      case "Preset":
        return Result.succeed(resolvePreset(source.id, contrast));
      case "Seed":
        return isHex(source.seed)
          ? Result.succeed(resolveSeed(source.seed, contrast))
          : Result.fail(seedInvalid());
      case "MaterialThemeBuilder":
        return resolveMaterialTheme({ json: source.json, contrast });
    }
  },
);

export interface ExtendedPair {
  readonly light: ExtendedScheme;
  readonly dark: ExtendedScheme;
}

/** Extended colours harmonized toward an arbitrary primary pair, e.g. the dynamic system primary. */
export const harmonizeExtended: {
  (contrast: ThemeContrast): (primary: { readonly light: Hex; readonly dark: Hex }) => ExtendedPair;
  (primary: { readonly light: Hex; readonly dark: Hex }, contrast: ThemeContrast): ExtendedPair;
} = Fn.dual(
  2,
  (
    primary: { readonly light: Hex; readonly dark: Hex },
    contrast: ThemeContrast,
  ): ExtendedPair => ({
    light: extendedScheme(primary.light, variantOf("light", contrast)),
    dark: extendedScheme(primary.dark, variantOf("dark", contrast)),
  }),
);

// Android dynamic colour -----------------------------------------------------------------------

/**
 * What the `SystemTheme` port reads on Android 12+: the system's role maps (any subset; libraries
 * differ in which roles they expose) or just its seed / accent colour.
 */
export type DynamicColorInput =
  | {
      readonly _tag: "Roles";
      readonly light: Partial<Record<M3ColorRole, string>>;
      readonly dark: Partial<Record<M3ColorRole, string>>;
    }
  | { readonly _tag: "Seed"; readonly seed: Hex };

export interface DynamicRoles {
  readonly light: RoleMap;
  readonly dark: RoleMap;
}

const pickValid = (m: Partial<Record<M3ColorRole, string>>): Partial<Record<M3ColorRole, Hex>> => {
  const out: Partial<Record<M3ColorRole, Hex>> = {};
  for (const role of M3_COLOR_ROLES) {
    const v = m[role];
    if (v !== undefined && isHex(v)) out[role] = Str.toUpperCase(v);
  }
  return out;
};

/**
 * Complete dynamic role maps. System roles win; roles the platform omits come from a scheme
 * generated from the system primary (or seed), so the palette stays coherent. A generated
 * foreground whose system background was supplied is moved until it reaches AA against it.
 * A malformed seed fails with `theme.seed_invalid`.
 */
export const dynamicRoles = (input: DynamicColorInput): Result.Result<DynamicRoles, Invalid> => {
  if (input._tag === "Seed") {
    if (!isHex(input.seed)) return Result.fail(seedInvalid());
    const recipe = seedRecipe(input.seed);
    return Result.succeed({
      light: schemeRoles(recipe, "light"),
      dark: schemeRoles(recipe, "dark"),
    });
  }
  const light = pickValid(input.light);
  const dark = pickValid(input.dark);
  const seed = light.primary ?? dark.primary ?? KvitbitDefaultTheme.schemes.light.roles.primary;
  const recipe = seedRecipe(seed);
  // Completion starts from the generated scheme of the same mode, and also from the opposite
  // mode's: a platform map whose supplied backgrounds sit on the other side of the lightness
  // scale (dark surfaces in a light map) is only satisfiable that way. The repaired map with the
  // fewest failures wins, the same mode on ties.
  const complete = (variant: "light" | "dark", system: Partial<Record<M3ColorRole, Hex>>) => {
    const fixed = new Set(Arr.filter(M3_COLOR_ROLES, (role) => system[role] !== undefined));
    const from = (mode: "light" | "dark") =>
      repairContrast({ ...schemeRoles(recipe, mode), ...system }, fixed);
    const same = from(variant);
    const open = (m: RoleMap) =>
      Arr.filter(failingPairs(m), (p) => !(fixed.has(p.foreground) && fixed.has(p.background)))
        .length;
    if (open(same) === 0) return same;
    const flipped = from(variant === "light" ? "dark" : "light");
    return open(flipped) < open(same) ? flipped : same;
  };
  return Result.succeed({ light: complete("light", light), dark: complete("dark", dark) });
};

/**
 * Roles for any variant of a dynamic scheme. The system supplies only standard light and dark;
 * medium and high move each colour by the tone step the generated scheme takes, keeping its hue
 * and chroma, then repair any pair the shift left below AA. Standard variants are the system's own
 * (completed) maps: a pair whose colours the platform supplied both stays as supplied.
 */
export const dynamicSchemeRoles: {
  (variant: SchemeVariant): (dynamic: DynamicRoles) => RoleMap;
  (dynamic: DynamicRoles, variant: SchemeVariant): RoleMap;
} = Fn.dual(2, (dynamic: DynamicRoles, variant: SchemeVariant): RoleMap => {
  const roles = schemeRoles(
    { seed: dynamic.light.primary, overrides: { light: dynamic.light, dark: dynamic.dark } },
    variant,
  );
  if (contrastLevelOf(variant) === 0) return roles;
  const repaired = repairContrast(roles);
  // A contrast variant must never read worse than its generated counterpart: if the system's
  // colours cannot be shifted into a passing map, use the scheme generated from its primary.
  return failingPairs(repaired).length === 0
    ? repaired
    : schemeRoles(seedRecipe(dynamic.light.primary), variant);
});

// Content-hash LRU cached Effect resolver (rules T1–T3) ----------------------------------------

const CACHE_MAX_ENTRIES = 256;
const resolvedCache = new Map<string, ResolvedTheme>();
const encodeJson = Schema.encodeUnknownExit(Schema.fromJsonString(Schema.Unknown));

const cacheKey = Effect.fn("ThemeResolver.cacheKey")(
  function* (source: ThemeSource, contrast?: ThemeContrast) {
    const encoded = encodeJson(contrast === undefined ? source : { source, contrast });
    if (Exit.isFailure(encoded)) return;
    const digest = yield* Digest.Digest;
    return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(encoded.value));
  },
  Effect.catchDefect(() => Effect.undefined),
);

const cacheGet = (key: string): ResolvedTheme | undefined => {
  const hit = resolvedCache.get(key);
  if (hit === undefined) return undefined;
  // Refresh LRU order.
  resolvedCache.delete(key);
  resolvedCache.set(key, hit);
  return hit;
};

const cacheSet = (key: string, value: ResolvedTheme): void => {
  if (resolvedCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = resolvedCache.keys().next().value;
    if (oldest !== undefined) resolvedCache.delete(oldest);
  }
  resolvedCache.set(key, value);
};

const prefixIssues = (error: Invalid, prefix: readonly string[]): Invalid => {
  const [first, ...rest] = Arr.map(
    error.issues,
    (i): Issue => ({ ...i, path: [...prefix, ...i.path] }),
  );
  return first === undefined ? error : Invalid.make({ issues: [first, ...rest] });
};

/**
 * Resolves any `ThemeSource` into a six-scheme `ResolvedTheme`, cached by content hash (T1–T3).
 * When `contrast` is supplied, `theme.low_contrast` warnings audit that contrast tier's light and
 * dark schemes; otherwise all six schemes are audited.
 */
export const resolveTheme = Effect.fn("ThemeResolver.resolveTheme")(function* (
  source: ThemeSource,
  contrast?: ThemeContrast,
) {
  const key = yield* cacheKey(source, contrast);
  if (key !== undefined) {
    const hit = cacheGet(key);
    if (hit !== undefined) return hit;
  }
  const result = resolveSource(source, contrast);
  if (Result.isFailure(result)) {
    const prefix = source._tag === "MaterialThemeBuilder" ? ["source", "json"] : ["source"];
    return yield* prefixIssues(result.failure, prefix);
  }
  if (key !== undefined) cacheSet(key, result.success);
  return result.success;
});
