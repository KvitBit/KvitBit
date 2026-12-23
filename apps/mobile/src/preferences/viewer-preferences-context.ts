import type { Locale } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { createContext, useContext } from "react";
import { runMobileEffect } from "../runtime/request-intent";
import type { ThemePreference } from "../theme/theme-state";
import { defaultViewerPrefs, type ViewerPrefs, type ViewerPrefsPatch } from "./viewer-preferences";

export interface ViewerPreferencesContextValue {
  readonly prefs: ViewerPrefs;
  readonly setLocale: (locale: Locale) => void;
  readonly setThemePreference: (theme: ThemePreference) => void;
  readonly patchPrefs: (patch: ViewerPrefsPatch) => void;
  readonly loadLastWorkspace: () => Promise<string | null>;
  readonly saveLastWorkspace: (slug: string) => Promise<void>;
}

const fallbackContext: ViewerPreferencesContextValue = {
  prefs: defaultViewerPrefs(),
  setLocale: () => undefined,
  setThemePreference: () => undefined,
  patchPrefs: () => undefined,
  loadLastWorkspace: () => runMobileEffect(Effect.succeed(null)),
  saveLastWorkspace: () => runMobileEffect(Effect.void),
};

export const ViewerPreferencesContext = createContext<ViewerPreferencesContextValue | null>(null);

export const useOptionalViewerPreferences = (): ViewerPreferencesContextValue | null =>
  useContext(ViewerPreferencesContext);

export const useViewerPreferences = (): ViewerPreferencesContextValue =>
  useContext(ViewerPreferencesContext) ?? fallbackContext;
