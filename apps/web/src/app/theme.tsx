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

const cache = new Map<string, string>();

const themeKey = (choice: ThemeChoice, style: Prefs["style"]) =>
  `${choice._tag === "Preset" ? choice.id : choice.hex}|${style}`;

/** The full stylesheet for a theme choice and style (memoized: the view runs on every Message). */
const themeCssImpl = (choice: ThemeChoice, style: Prefs["style"]): string => {
  const key = themeKey(choice, style);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const css = Theme.themeStylesheet(resolveChoice(choice), style, THEME_ROOT) + googleButtonTokens;
  if (cache.size > 32) cache.clear();
  cache.set(key, css);
  return css;
};

/**
 * Seeds the memo with the stylesheet the server rendered for `prefs`, so hydration reuses it
 * instead of resolving every tonal scheme again on the main thread.
 */
const adoptThemeCssImpl = (prefs: Prefs, css: string): void => {
  cache.set(themeKey(prefs.theme, prefs.style), css);
};

export const adoptThemeCss: {
  (css: string): (prefs: Prefs) => void;
  (prefs: Prefs, css: string): void;
} = Fn.dual(2, adoptThemeCssImpl);

export const themeCss: {
  (style: Prefs["style"]): (choice: ThemeChoice) => string;
  (choice: ThemeChoice, style: Prefs["style"]): string;
} = Fn.dual(2, themeCssImpl);

export const ThemeStyle = ({ prefs }: { readonly prefs: Prefs }): Markup => (
  <style id="kb-theme-vars">{themeCss(prefs.theme, prefs.style)}</style>
);
