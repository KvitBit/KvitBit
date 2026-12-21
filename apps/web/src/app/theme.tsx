/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Live Material 3 theme injection. The resolved HCT tonal schemes (light, dark, medium and high
 * contrast) are serialized by @kvitbit/ui-port into `--md-sys-color-*`, `--kb-color-*` and the
 * style variables, scoped to `.kb-root`; the view renders the stylesheet inline, so a server
 * render and the hydrated client paint the same theme with no DOM command.
 */
import { Theme } from "@kvitbit/ui-port";
import * as Fn from "effect/Function";
import type { Markup } from "../ui/html";

import type { Prefs, ThemeChoice } from "./prefs";

export const THEME_ROOT = ".kb-root";

// Google's fixed sign-in colors follow the active color scheme.
const googleButtonTokens = `
${THEME_ROOT} {
  --kb-google-button-background: light-dark(#fff, #131314);
  --kb-google-button-foreground: light-dark(#1f1f1f, #e3e3e3);
  --kb-google-button-border: light-dark(#747775, #8e918f);
}`;

export const resolveChoice = (choice: ThemeChoice) =>
  choice._tag === "Preset" ? Theme.resolvePreset(choice.id) : Theme.resolveSeed(choice.hex);

const themeKey = (choice: ThemeChoice, style: Prefs["style"]) =>
  `${choice._tag === "Preset" ? choice.id : choice.hex}|${style}`;

const buildThemeCss = (choice: ThemeChoice, style: Prefs["style"]): string =>
  Theme.themeStylesheet(resolveChoice(choice), style, THEME_ROOT) + googleButtonTokens;

// Built-in presets are a closed finite set (6 presets × 2 styles = 12 deterministic stylesheets).
const presetCss = new Map<string, string>();

const presetThemeCss = (
  choice: Extract<ThemeChoice, { readonly _tag: "Preset" }>,
  style: Prefs["style"],
) => {
  const key = themeKey(choice, style);
  const hit = presetCss.get(key);
  if (hit !== undefined) return hit;
  const css = buildThemeCss(choice, style);
  presetCss.set(key, css);
  return css;
};

/** Bounded per-session/per-request LRU cache for resolved and hydration-adopted theme CSS. */
export interface ThemeCssCache {
  readonly get: (choice: ThemeChoice, style: Prefs["style"]) => string;
  readonly adopt: (prefs: Prefs, css: string) => void;
}

const DEFAULT_THEME_CACHE_CAPACITY = 32;

export const createThemeCssCache = (maxEntries = DEFAULT_THEME_CACHE_CAPACITY): ThemeCssCache => {
  const capacity = Math.max(1, Math.floor(maxEntries));
  const entries = new Map<string, string>();

  const remember = (key: string, css: string): string => {
    entries.delete(key);
    entries.set(key, css);
    while (entries.size > capacity) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    return css;
  };

  return {
    get: (choice, style) => {
      const key = themeKey(choice, style);
      const hit = entries.get(key);
      if (hit !== undefined) return remember(key, hit);
      if (choice._tag === "Preset") return presetThemeCss(choice, style);
      return remember(key, buildThemeCss(choice, style));
    },
    adopt: (prefs, css) => {
      remember(themeKey(prefs.theme, prefs.style), css);
    },
  };
};

/** The full stylesheet for a theme choice and style (reuses the fixed built-in preset table). */
const themeCssImpl = (choice: ThemeChoice, style: Prefs["style"]): string =>
  choice._tag === "Preset" ? presetThemeCss(choice, style) : buildThemeCss(choice, style);

export const themeCss: {
  (style: Prefs["style"]): (choice: ThemeChoice) => string;
  (choice: ThemeChoice, style: Prefs["style"]): string;
} = Fn.dual(2, themeCssImpl);

export const ThemeStyle = ({
  prefs,
  cache,
}: {
  readonly prefs: Prefs;
  readonly cache?: ThemeCssCache | undefined;
}): Markup => (
  <style id="kb-theme-vars">
    {cache === undefined ? themeCss(prefs.theme, prefs.style) : cache.get(prefs.theme, prefs.style)}
  </style>
);
