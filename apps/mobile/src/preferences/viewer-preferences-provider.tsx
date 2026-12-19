import type { Locale } from "@kvitbit/domain/contract";
import { DEFAULT_LOCALE, negotiateLocale } from "@kvitbit/ui-port/i18n";
import type { KeyValueService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { getLocales } from "expo-localization";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { forkMobileEffect, runMobileEffect, runMobileSync } from "../runtime/request-intent";
import type { ThemePreference } from "../theme/theme-state";
import {
  defaultViewerPrefs,
  makeViewerPreferences,
  patchViewerPrefs,
  type ViewerPrefs,
  type ViewerPrefsPatch,
} from "./viewer-preferences";
import {
  ViewerPreferencesContext,
  type ViewerPreferencesContextValue,
} from "./viewer-preferences-context";

const deviceLocale = (): Locale =>
  runMobileSync(
    Effect.try({
      try: () => negotiateLocale(Arr.map(getLocales(), (locale) => locale.languageTag)),
      catch: () => "DeviceLocaleUnavailable" as const,
    }).pipe(Effect.orElseSucceed(() => DEFAULT_LOCALE)),
  );

export function ViewerPreferencesProvider(props: {
  readonly children: ReactNode;
  readonly keyValue: KeyValueService;
}) {
  const { keyValue } = props;
  const service = useMemo(() => makeViewerPreferences(keyValue), [keyValue]);
  const [prefs, setPrefs] = useState<ViewerPrefs>(() => defaultViewerPrefs(deviceLocale()));
  const dirtyRef = useRef(false);

  useEffect(() => {
    let live = true;
    const fallback = deviceLocale();
    service.loadPrefs(fallback).pipe(
      Effect.tap((loaded) =>
        Effect.sync(() => {
          if (live && !dirtyRef.current) setPrefs(loaded);
        }),
      ),
      Effect.ignore,
      forkMobileEffect,
    );
    return () => {
      live = false;
    };
  }, [service]);

  const applyPatch = useCallback(
    (patch: ViewerPrefsPatch) => {
      dirtyRef.current = true;
      setPrefs((previous) => {
        const next = patchViewerPrefs(previous, patch);
        service.savePrefs(next).pipe(Effect.ignore, forkMobileEffect);
        return next;
      });
    },
    [service],
  );

  const loadLastWorkspace = useCallback(
    () => runMobileEffect(service.loadLastWorkspace),
    [service],
  );

  const saveLastWorkspace = useCallback(
    (slug: string) => runMobileEffect(service.saveLastWorkspace(slug)),
    [service],
  );

  const value = useMemo<ViewerPreferencesContextValue>(
    () => ({
      prefs,
      setLocale: (locale) => applyPatch({ locale }),
      setThemePreference: (theme: ThemePreference) => applyPatch(theme),
      patchPrefs: applyPatch,
      loadLastWorkspace,
      saveLastWorkspace,
    }),
    [prefs, applyPatch, loadLastWorkspace, saveLastWorkspace],
  );

  return (
    <ViewerPreferencesContext.Provider value={value}>
      {props.children}
    </ViewerPreferencesContext.Provider>
  );
}
