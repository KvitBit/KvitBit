import { uniwindThemeVariables } from "@kvitbit/ui-port/style";
import { Uniwind } from "uniwind";
import type { AppTheme } from "./theme-state";

const syncHeadMeta = (doc: Document, name: string, content: string): void => {
  const head = doc.head;
  if (head === null) return;
  const existing = [...head.querySelectorAll(`meta[name="${name}"]`)];
  const primary = existing[0] ?? doc.createElement("meta");
  if (existing.length === 0) {
    primary.setAttribute("name", name);
    head.appendChild(primary);
  }
  primary.removeAttribute("media");
  primary.setAttribute("content", content);
  for (const duplicate of existing.slice(1)) {
    duplicate.remove();
  }
};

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
    syncHeadMeta(doc, "theme-color", theme.native.colors.surface);
    syncHeadMeta(doc, "color-scheme", themeName);
  }
};
