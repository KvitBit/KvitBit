/** Text descriptors the theme area emits; the keys live in the ui-i18n catalog. */
import type {
  ThemeContrast,
  ThemeMode,
  ThemePresetId,
  ThemeStyle,
  ThemeWarning,
} from "@kvitbit/api-contract";
import type { ContrastIssue, MaterialThemeFileWarning, ParsedThemeFile } from "@kvitbit/theme";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { type Text, text } from "../text";

export const presetNameText = (id: ThemePresetId): Text => text(`enum.themePreset.${id}`);
export const styleNameText = (style: ThemeStyle): Text => text(`enum.themeStyle.${style}`);
export const modeNameText = (mode: ThemeMode): Text => text(`enum.themeMode.${mode}`);
export const contrastNameText = (contrast: ThemeContrast): Text =>
  text(`enum.themeContrast.${contrast}`);

const THEME_WARNING_PREFIX = /^theme\./;

export const themeWarningText: {
  (failingPairs: number): (warning: ThemeWarning) => Text;
  (warning: ThemeWarning, failingPairs: number): Text;
} = Fn.dual(
  2,
  (warning: ThemeWarning, failingPairs: number): Text =>
    text(`theme.warning.${Str.replace(THEME_WARNING_PREFIX, "")(warning)}`, {
      count: failingPairs,
    }),
);

/** Render-ready descriptor for a failing contrast pair. */
export const contrastIssueText = (issue: ContrastIssue): Text =>
  text("theme.warning.low_contrast_pair", {
    foreground: issue.foreground,
    background: issue.background,
    ratio: issue.ratio.toFixed(2),
    required: issue.required.toFixed(1),
  });

/** Copy for a file warning (`theme.warning.<code>`). */
export const fileWarningText: {
  (parsed?: Pick<ParsedThemeFile, "unknownRoles">): (warning: MaterialThemeFileWarning) => Text;
  (warning: MaterialThemeFileWarning, parsed?: Pick<ParsedThemeFile, "unknownRoles">): Text;
} = Fn.dual(
  (args) => Predicate.isString(args[0]),
  (warning: MaterialThemeFileWarning, parsed?: Pick<ParsedThemeFile, "unknownRoles">): Text =>
    warning === "unknown_roles_ignored"
      ? text("theme.warning.unknown_roles_ignored", { count: parsed?.unknownRoles.length ?? 0 })
      : text(`theme.warning.${warning}`),
);
