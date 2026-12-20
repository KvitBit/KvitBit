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

export function ViewerPreferencesProvider(props: {
  readonly children: ReactNode;
  readonly keyValue: KeyValueService;
}) {
  const { keyValue } = props;
  const service = useMemo(() => makeViewerPreferences(keyValue), [keyValue]);
  const [prefs, setPrefs] = useState<ViewerPrefs>(() => defaultViewerPrefs(deviceLocale()));
  const dirtyRef = useRef(false);
  useHydrateViewerPrefs(service, dirtyRef, setPrefs);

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

  const value = useMemo(
    () => buildContextValue(prefs, applyPatch, service),
    [prefs, applyPatch, service],
  );

  return (
    <ViewerPreferencesContext.Provider value={value}>
      {props.children}
    </ViewerPreferencesContext.Provider>
  );
}

function useHydrateViewerPrefs(
  service: ReturnType<typeof makeViewerPreferences>,
  dirtyRef: { readonly current: boolean },
  setPrefs: (next: ViewerPrefs) => void,
) {
  useEffect(() => {
    let live = true;
    const applyLoaded = (loaded: ViewerPrefs) =>
      Effect.sync(() => {
        if (live && !dirtyRef.current) setPrefs(loaded);
      });
    service
      .loadPrefs(deviceLocale())
      .pipe(Effect.tap(applyLoaded), Effect.ignore, forkMobileEffect);
    return () => {
      live = false;
    };
  }, [service, dirtyRef, setPrefs]);
}

function buildContextValue(
  prefs: ViewerPrefs,
  applyPatch: (patch: ViewerPrefsPatch) => void,
  service: ReturnType<typeof makeViewerPreferences>,
): ViewerPreferencesContextValue {
  return {
    prefs,
    setLocale: (locale) => applyPatch({ locale }),
    setThemePreference: (theme: ThemePreference) => applyPatch(theme),
    patchPrefs: applyPatch,
    loadLastWorkspace: () => runMobileEffect(service.loadLastWorkspace),
    saveLastWorkspace: (slug: string) => runMobileEffect(service.saveLastWorkspace(slug)),
  };
}

function deviceLocale(): Locale {
  return runMobileSync(
    Effect.try({
      try: () => negotiateLocale(Arr.map(getLocales(), (locale) => locale.languageTag)),
      catch: () => "DeviceLocaleUnavailable" as const,
    }).pipe(Effect.orElseSucceed(() => DEFAULT_LOCALE)),
  );
}
