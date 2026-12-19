/** Text descriptors the theme area emits; the keys live in the ui-i18n catalog. */
import type { ThemeContrast, ThemeMode, ThemePresetId, ThemeStyle } from "@kvitbit/api-contract";
import type { MaterialThemeFileWarning, ParsedThemeFile } from "@kvitbit/theme";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import { type Text, text } from "../text";

export const presetNameText = (id: ThemePresetId): Text => text(`enum.themePreset.${id}`);
export const styleNameText = (style: ThemeStyle): Text => text(`enum.themeStyle.${style}`);
export const modeNameText = (mode: ThemeMode): Text => text(`enum.themeMode.${mode}`);
export const contrastNameText = (contrast: ThemeContrast): Text =>
  text(`enum.themeContrast.${contrast}`);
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
