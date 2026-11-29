import { uniwindThemeVariables } from "@kvitbit/ui-port/style";
import { Uniwind } from "uniwind";
import type { AppTheme } from "./theme-state";

export const syncUniwindTheme = (theme: AppTheme): void => {
  const themeName = theme.native.dark ? "dark" : "light";
  Uniwind.setTheme(themeName);
  Uniwind.updateCSSVariables(themeName, uniwindThemeVariables(theme.effective));
  const doc = globalThis.document;
  if (doc !== undefined) {
    doc.documentElement.style.backgroundColor = theme.native.colors.surface;
    doc.documentElement.style.colorScheme = themeName;
    if (doc.body !== null) {
      doc.body.style.backgroundColor = theme.native.colors.surface;
    }
  }
};
