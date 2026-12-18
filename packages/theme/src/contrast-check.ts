/**
 * WCAG 2.x contrast audit over the role pairs that carry text or UI meaning. A failing theme is
 * still accepted (an imported theme is the user's choice); the result feeds
 * `ResolvedTheme.warnings` and the Appearance screen's list of failing pairs.
 */

import type {
  ExtendedRole,
  M3ColorRole,
  ResolvedScheme,
  ResolvedTheme,
  ThemeContrast,
} from "@kvitbit/api-contract";
import { EXTENDED_ROLES, M3_COLOR_ROLES } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { contrastRatio, relativeLuminance } from "./color/contrast";
import { Hct } from "./color/hct";
import {
  blueOf,
  clamp,
  greenOf,
  hexFromRgb,
  linearized,
  lstarFromRgb,
  lstarFromY,
  redOf,
  rgbFromComponents,
  rgbFromHex,
} from "./color/utils";
import { SCHEME_VARIANTS, type SchemeVariant, variantOf } from "./scheme";

/** WCAG 2.x AA: 4.5:1 for body text, 3:1 for large text and UI components (1.4.11). */
export const AA_TEXT = 4.5;
export const AA_UI = 3;

export interface RolePair {
  readonly foreground: M3ColorRole;
  readonly background: M3ColorRole;
  readonly required: number;
}

const text45 = (foreground: M3ColorRole, background: M3ColorRole): RolePair => ({
  foreground,
  background,
  required: AA_TEXT,
});

const SURFACES: ReadonlyArray<M3ColorRole> = [
  "surface",
  "surfaceDim",
  "surfaceBright",
  "surfaceContainerLowest",
  "surfaceContainerLow",
  "surfaceContainer",
  "surfaceContainerHigh",
  "surfaceContainerHighest",
];

/**
 * Pairs checked per scheme. `outline` is left out on purpose: DESIGN.md fixes Graphite Atelier's
 * hairline outline below 3:1, and borders never carry meaning alone in Kvitbit components.
 */
export const CHECKED_ROLE_PAIRS: ReadonlyArray<RolePair> = [
  text45("onPrimary", "primary"),
  text45("onPrimaryContainer", "primaryContainer"),
  text45("onSecondary", "secondary"),
  text45("onSecondaryContainer", "secondaryContainer"),
  text45("onTertiary", "tertiary"),
  text45("onTertiaryContainer", "tertiaryContainer"),
  text45("onError", "error"),
  text45("onErrorContainer", "errorContainer"),
  text45("onBackground", "background"),
  ...Arr.map(SURFACES, (s) => text45("onSurface", s)),
  ...Arr.map(SURFACES, (s) => text45("onSurfaceVariant", s)),
  text45("onSurfaceVariant", "surfaceVariant"),
  text45("inverseOnSurface", "inverseSurface"),
  text45("inversePrimary", "inverseSurface"),
  text45("onPrimaryFixed", "primaryFixed"),
  text45("onPrimaryFixedVariant", "primaryFixed"),
  text45("onSecondaryFixed", "secondaryFixed"),
  text45("onSecondaryFixedVariant", "secondaryFixed"),
  text45("onTertiaryFixed", "tertiaryFixed"),
  text45("onTertiaryFixedVariant", "tertiaryFixed"),
  text45("onPrimaryFixed", "primaryFixedDim"),
  text45("onPrimaryFixedVariant", "primaryFixedDim"),
  text45("onSecondaryFixed", "secondaryFixedDim"),
  text45("onSecondaryFixedVariant", "secondaryFixedDim"),
  text45("onTertiaryFixed", "tertiaryFixedDim"),
  text45("onTertiaryFixedVariant", "tertiaryFixedDim"),
  { foreground: "primary", background: "surface", required: AA_UI },
  { foreground: "error", background: "surface", required: AA_UI },
];

export interface ContrastIssue {
  readonly variant: SchemeVariant;
  /** An `M3ColorRole`, or `<extendedRole>.<field>` for extended colours, e.g. `paid.onColor`. */
  readonly foreground: string;
  readonly background: string;
  readonly ratio: number;
  readonly required: number;
}

const ratioOf = (fg: string, bg: string) => contrastRatio(rgbFromHex(fg), rgbFromHex(bg));

/** Failing pairs of one scheme, extended colours included. */
export const auditScheme: {
  (variant: SchemeVariant): (scheme: ResolvedScheme) => ContrastIssue[];
  (scheme: ResolvedScheme, variant: SchemeVariant): ContrastIssue[];
} = Fn.dual(2, (scheme: ResolvedScheme, variant: SchemeVariant): ContrastIssue[] => {
  const issues: ContrastIssue[] = [];
  for (const pair of CHECKED_ROLE_PAIRS) {
    const ratio = ratioOf(scheme.roles[pair.foreground], scheme.roles[pair.background]);
    if (ratio < pair.required) issues.push({ variant, ...pair, ratio });
  }
  const ext = (role: ExtendedRole, fg: string, bg: string, a: string, b: string) => {
    const ratio = ratioOf(a, b);
    if (ratio < AA_TEXT)
      issues.push({
        variant,
        foreground: `${role}.${fg}`,
        background: `${role}.${bg}`,
        ratio,
        required: AA_TEXT,
      });
  };
  for (const role of EXTENDED_ROLES) {
    const e = scheme.extended[role];
    ext(role, "onColor", "color", e.onColor, e.color);
    ext(role, "onColorContainer", "colorContainer", e.onColorContainer, e.colorContainer);
  }
  return issues;
});

/** Failing pairs across all six schemes, or only the light/dark variants for `contrast`. */
export const auditTheme: {
  (contrast?: ThemeContrast): (schemes: ResolvedTheme["schemes"]) => ContrastIssue[];
  (schemes: ResolvedTheme["schemes"], contrast?: ThemeContrast): ContrastIssue[];
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]),
  (schemes: ResolvedTheme["schemes"], contrast?: ThemeContrast): ContrastIssue[] => {
    const variants: ReadonlyArray<SchemeVariant> =
      contrast === undefined
        ? SCHEME_VARIANTS
        : [variantOf("light", contrast), variantOf("dark", contrast)];
    return Arr.flatMap(variants, (v) => auditScheme(schemes[v], v));
  },
);

/**
 * The colour of `color`'s hue and chroma (any tone 0..100, or black / white) closest in tone to
 * `color` that reaches each requirement against its partner. When no candidate satisfies all of
 * them, the one with the best worst-case margin.
 */
export const nearestPassing: {
  (
    partners: ReadonlyArray<{ readonly color: string; readonly required: number }>,
  ): (color: string) => string;
  (
    color: string,
    partners: ReadonlyArray<{ readonly color: string; readonly required: number }>,
  ): string;
} = Fn.dual(
  2,
  (
    color: string,
    partners: ReadonlyArray<{ readonly color: string; readonly required: number }>,
  ): string => {
    const margin = (c: string) =>
      Math.min(...Arr.map(partners, (p) => ratioOf(c, p.color) / p.required));
    if (partners.length === 0 || margin(color) >= 1) return color;
    const own = Hct.fromRgb(rgbFromHex(color));
    const candidates: Array<{ hex: string; distance: number }> = [
      { hex: "#000000", distance: own.tone },
      { hex: "#FFFFFF", distance: 100 - own.tone },
    ];
    for (let tone = 0; tone <= 100; tone++)
      candidates.push({
        hex: hexFromRgb(Hct.from(own.hue, own.chroma, tone).rgb),
        distance: Math.abs(tone - own.tone),
      });
    let best: { hex: string; distance: number; margin: number } | undefined;
    for (const c of candidates) {
      const m = margin(c.hex);
      const better =
        best === undefined ||
        (m >= 1 && (best.margin < 1 || c.distance < best.distance)) ||
        (m < 1 && best.margin < 1 && m > best.margin);
      if (better) best = { ...c, margin: m };
    }
    if (best !== undefined && best.margin >= 1) return best.hex;
    return feasibleColor(own, partners) ?? best?.hex ?? color;
  },
);

type Interval = readonly [number, number];

interface ContrastPartner {
  readonly color: string;
  readonly required: number;
}

interface ColorCandidate {
  readonly rgb: number;
  readonly distance: number;
}

/**
 * WCAG luminance ranges (0..1) a colour may take to reach every partner's requirement: each
 * partner allows "dark enough" or "light enough", and the ranges intersect.
 */
export const feasibleLuminance = (partners: ReadonlyArray<ContrastPartner>): Interval[] => {
  let ranges: Interval[] = [[0, 1]];
  for (const p of partners) {
    const l = relativeLuminance(rgbFromHex(p.color));
    const allowed: Interval[] = [
      [0, (l + 0.05) / p.required - 0.05],
      [p.required * (l + 0.05) - 0.05, 1],
    ];
    ranges = Arr.flatMap(ranges, ([a, b]) => {
      const intersections = Arr.map(
        allowed,
        ([c, d]): Interval => [Math.max(a, c), Math.min(b, d)],
      );
      return Arr.filter(intersections, ([c, d]) => c <= d);
    });
  }
  return ranges;
};

const contrastTest = (partners: ReadonlyArray<ContrastPartner>) => (rgb: number) =>
  Arr.every(partners, (p) => contrastRatio(rgb, rgbFromHex(p.color)) >= p.required);

const closestNearbyColor = (
  base: number,
  ownTone: number,
  passes: (rgb: number) => boolean,
  best: ColorCandidate | undefined,
): ColorCandidate | undefined => {
  const r = redOf(base);
  const g = greenOf(base);
  const b = blueOf(base);
  let closest = best;
  for (let dr = -4; dr <= 4; dr++)
    for (let dg = -2; dg <= 2; dg++)
      for (let db = -4; db <= 4; db++) {
        const rgb = rgbFromComponents(
          clamp(0, 255, r + dr),
          clamp(0, 255, g + dg),
          clamp(0, 255, b + db),
        );
        if (!passes(rgb)) continue;
        const distance = Math.abs(lstarFromRgb(rgb) - ownTone);
        if (closest === undefined || distance < closest.distance) closest = { rgb, distance };
      }
  return closest;
};

/**
 * Exact fallback when tone sampling misses a narrow feasible band: aim at the middle of each
 * feasible luminance range, then nudge 8-bit channels until one candidate passes. Prefers the
 * candidate closest in tone to `own`.
 */
const feasibleColor = (own: Hct, partners: ReadonlyArray<ContrastPartner>): string | undefined => {
  const ranges = feasibleLuminance(partners);
  if (ranges.length === 0) return undefined;
  const passes = contrastTest(partners);
  let best: ColorCandidate | undefined;
  for (const [lo, hi] of ranges) {
    const tone = lstarFromY(((lo + hi) / 2) * 100);
    for (const base of [Hct.from(own.hue, own.chroma, tone).rgb, Hct.from(0, 0, tone).rgb])
      best = closestNearbyColor(base, own.tone, passes, best);
  }
  if (best !== undefined) return hexFromRgb(best.rgb);
  return exhaustiveColor(own, partners);
};

/** Linear sRGB channel (0..1) per 8-bit value, for the exhaustive search. */
const LINEAR = Array.from({ length: 256 }, (_, v) => linearized(v) / 100);

const firstBlueAtLuminance = (need: number): number => {
  let low = 0;
  let high = 255;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((LINEAR[mid] ?? 0) < need) low = mid + 1;
    else high = mid;
  }
  return low;
};

const closestWithBlue = (
  r: number,
  g: number,
  ranges: ReadonlyArray<Interval>,
  ownTone: number,
  passes: (rgb: number) => boolean,
  best: ColorCandidate | undefined,
): ColorCandidate | undefined => {
  let closest = best;
  const base = 0.2126 * (LINEAR[r] ?? 0) + 0.7152 * (LINEAR[g] ?? 0);
  for (const [lo, hi] of ranges) {
    const need = (lo - base) / 0.0722;
    if ((hi - base) / 0.0722 < 0 || need > 1) continue;
    const first = firstBlueAtLuminance(need);
    const last = Math.min(first + 1, 255);
    for (let b = first; b <= last; b++) {
      const rgb = rgbFromComponents(r, g, b);
      if (!passes(rgb)) continue;
      const y = base + 0.0722 * (LINEAR[b] ?? 0);
      const distance = Math.abs(lstarFromY(y * 100) - ownTone);
      if (closest === undefined || distance < closest.distance) closest = { rgb, distance };
    }
  }
  return closest;
};

/**
 * Complete fallback: every red / green pair, with the blue channel binary-searched into each
 * feasible luminance range (luminance grows with blue). Finds a passing 8-bit colour whenever one
 * exists; returns the one closest in tone to `own`.
 */
export const exhaustiveColor: {
  (
    partners: ReadonlyArray<ContrastPartner>,
    probe?: { visited: number },
  ): (own: Hct) => string | undefined;
  (
    own: Hct,
    partners: ReadonlyArray<ContrastPartner>,
    probe?: { visited: number },
  ): string | undefined;
} = Fn.dual(
  (args) => args.length > 0 && !Arr.isArray(args[0]),
  (
    own: Hct,
    partners: ReadonlyArray<ContrastPartner>,
    /** Test probe: counts the red / green pairs visited. */
    probe?: { visited: number },
  ): string | undefined => {
    const ranges = feasibleLuminance(partners);
    // No luminance can satisfy every partner: nothing to search.
    if (ranges.length === 0) return undefined;
    const passes = contrastTest(partners);
    let best: ColorCandidate | undefined;
    for (let r = 0; r < 256; r++)
      for (let g = 0; g < 256; g++) {
        if (probe !== undefined) probe.visited++;
        best = closestWithBlue(r, g, ranges, own.tone, passes, best);
      }
    return best === undefined ? undefined : hexFromRgb(best.rgb);
  },
);

const indexPairsByRole = () => {
  const pairsByRole = new Map<M3ColorRole, RolePair[]>();
  for (const pair of CHECKED_ROLE_PAIRS)
    for (const role of [pair.foreground, pair.background])
      pairsByRole.set(role, [...(pairsByRole.get(role) ?? []), pair]);
  return pairsByRole;
};

const otherRole = (p: RolePair, role: M3ColorRole) =>
  p.foreground === role ? p.background : p.foreground;

const repairPair = (
  roles: Readonly<Record<M3ColorRole, string>>,
  fixed: ReadonlySet<M3ColorRole>,
  pairsByRole: ReadonlyMap<M3ColorRole, ReadonlyArray<RolePair>>,
  pair: RolePair,
) => {
  const partners = (role: M3ColorRole, onlyFixed: boolean) =>
    Arr.map(
      Arr.filter(pairsByRole.get(role) ?? [], (p) => !onlyFixed || fixed.has(otherRole(p, role))),
      (p) => ({ color: roles[otherRole(p, role)], required: p.required }),
    );
  const movable = Arr.filter([pair.foreground, pair.background], (role) => !fixed.has(role));
  const candidates = Arr.map(movable, (role) => ({
    role,
    color: nearestPassing(roles[role], partners(role, false)),
  }));
  const full = Arr.findFirst(candidates, ({ role, color }) =>
    Arr.every(partners(role, false), (p) => ratioOf(color, p.color) >= p.required),
  );
  if (Option.isSome(full)) return full.value;
  const [fallbackRole] = movable;
  if (fallbackRole === undefined) return;
  const fallbackColor = nearestPassing(roles[fallbackRole], [
    ...partners(fallbackRole, true),
    { color: roles[otherRole(pair, fallbackRole)], required: pair.required },
  ]);
  return { role: fallbackRole, color: fallbackColor };
};

/**
 * Constraint propagation pass of `repairContrast`, changing only roles outside `fixed` (colours the
 * platform supplied). Contrast is symmetric, so a role is solved against every pair it takes part
 * in, as foreground or background. Constraint propagation: failing pairs touching an already
 * settled role go first; a moved role is solved against all its partners when possible, else
 * against its settled partners, and is then settled itself. Each role moves at most once, so the
 * loop ends; a pair whose two roles are both supplied stays as the platform gave it.
 */
const propagate = (
  roles: Readonly<Record<M3ColorRole, string>>,
  fixed: ReadonlySet<M3ColorRole> = new Set(),
): Record<M3ColorRole, string> => {
  const out = { ...roles };
  const settled = new Set<M3ColorRole>(fixed);
  const pairsByRole = indexPairsByRole();
  while (settled.size < M3_COLOR_ROLES.length) {
    const open = repairable(out, settled);
    const pair =
      Option.getOrUndefined(
        Arr.findFirst(open, (p) => settled.has(p.foreground) || settled.has(p.background)),
      ) ?? open[0];
    if (pair === undefined) return out;
    const repair = repairPair(out, settled, pairsByRole, pair);
    if (repair === undefined) return out;
    out[repair.role] = repair.color;
    settled.add(repair.role);
  }
  return out;
};

/**
 * Relaxation: generated roles may move again on every pass. Each failing pair moves the first of
 * its adjustable roles that can satisfy all its pairs, else the adjustable role solved against its
 * fixed partners and this pair. Returns the best map seen.
 */
const relax = (
  roles: Readonly<Record<M3ColorRole, string>>,
  fixed: ReadonlySet<M3ColorRole>,
): Record<M3ColorRole, string> => {
  const out = { ...roles };
  const pairsByRole = indexPairsByRole();
  const open = () => repairable(out, fixed);
  let best = { ...out };
  let bestCount = open().length;
  for (let pass = 0; pass < 24 && bestCount > 0; pass++) {
    for (const pair of open()) {
      if (ratioOf(out[pair.foreground], out[pair.background]) >= pair.required) continue;
      const repair = repairPair(out, fixed, pairsByRole, pair);
      if (repair !== undefined) out[repair.role] = repair.color;
    }
    const count = open().length;
    if (count < bestCount) {
      best = { ...out };
      bestCount = count;
    }
  }
  return best;
};

/** Failing pairs with at least one role outside `fixed`. */
const repairable = (
  roles: Readonly<Record<M3ColorRole, string>>,
  fixed: ReadonlySet<M3ColorRole>,
): RolePair[] =>
  Arr.filter(failingPairs(roles), (p) => !(fixed.has(p.foreground) && fixed.has(p.background)));

/**
 * Make every checked pair of a role map pass, changing only roles outside `fixed` (colours the
 * platform supplied). Runs constraint propagation (each role moves once), then relaxation from
 * both the input and the propagated map (roles may move repeatedly), and returns the map with the
 * fewest repairable failures; a pair whose two roles are both supplied stays as supplied.
 */
export const repairContrast: {
  (
    fixed?: ReadonlySet<M3ColorRole>,
  ): (roles: Readonly<Record<M3ColorRole, string>>) => Record<M3ColorRole, string>;
  (
    roles: Readonly<Record<M3ColorRole, string>>,
    fixed?: ReadonlySet<M3ColorRole>,
  ): Record<M3ColorRole, string>;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]) && "primary" in args[0],
  (
    roles: Readonly<Record<M3ColorRole, string>>,
    fixed: ReadonlySet<M3ColorRole> = new Set(),
  ): Record<M3ColorRole, string> => {
    if (repairable(roles, fixed).length === 0) return { ...roles };
    const propagated = propagate(roles, fixed);
    if (repairable(propagated, fixed).length === 0) return propagated;
    const candidates = [propagated, relax(propagated, fixed), relax(roles, fixed)];
    let best = propagated;
    for (const c of candidates)
      if (repairable(c, fixed).length < repairable(best, fixed).length) best = c;
    return best;
  },
);

/** Checked pairs of a role map below their requirement. */
export const failingPairs = (roles: Readonly<Record<M3ColorRole, string>>): RolePair[] =>
  Arr.filter(
    CHECKED_ROLE_PAIRS,
    (p) => ratioOf(roles[p.foreground], roles[p.background]) < p.required,
  );

/** Finds a foreground colour that contrasts with one background. */
export const withContrast: {
  (background: string, required: number): (foreground: string) => string;
  (foreground: string, background: string, required: number): string;
} = Fn.dual(3, (foreground: string, background: string, required: number): string =>
  nearestPassing(foreground, [{ color: background, required }]),
);
