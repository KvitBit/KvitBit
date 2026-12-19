/**
 * Unified typed Effect service for viewer-scoped mobile/PWA preferences (ADR-0014):
 * - UI locale + theme mode/style/contrast/dynamicColor (`kvitbit.prefs`)
 * - Last opened Workspace slug (`kvitbit.last-workspace`)
 *
 * Persisted exclusively through the `@kvitbit/ui-port/local` `KeyValue` port
 * (AsyncStorage on native, localStorage on PWA), never scattered raw AsyncStorage keys.
 */

import { Locale, ThemeContrast, ThemeMode, ThemeStyle } from "@kvitbit/domain/contract";
import { DEFAULT_LOCALE } from "@kvitbit/ui-port/i18n";
import { KeyValue, type KeyValueService, LocalStore } from "@kvitbit/ui-port/local";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DEFAULT_PREFERENCE, type ThemePreference } from "../theme/theme-state";

export const PREFS_STORAGE_KEY = "kvitbit.prefs";
export const LAST_WORKSPACE_STORAGE_KEY = "kvitbit.last-workspace";

export const ViewerPrefs = Schema.Struct({
  locale: Locale,
  mode: ThemeMode,
  style: ThemeStyle,
  contrast: ThemeContrast,
  dynamicColor: Schema.Boolean,
});
export type ViewerPrefs = typeof ViewerPrefs.Type;

export interface ViewerPrefsPatch {
  readonly locale?: Locale | undefined;
  readonly mode?: ThemeMode | undefined;
  readonly style?: ThemeStyle | undefined;
  readonly contrast?: ThemeContrast | undefined;
  readonly dynamicColor?: boolean | undefined;
}

export const defaultViewerPrefs = (locale: Locale = DEFAULT_LOCALE): ViewerPrefs => ({
  locale,
  mode: DEFAULT_PREFERENCE.mode,
  style: DEFAULT_PREFERENCE.style,
  contrast: DEFAULT_PREFERENCE.contrast,
  dynamicColor: DEFAULT_PREFERENCE.dynamicColor,
});

export const themePreferenceOf = (prefs: ViewerPrefs): ThemePreference => ({
  mode: prefs.mode,
  style: prefs.style,
  contrast: prefs.contrast,
  dynamicColor: prefs.dynamicColor,
});

export const patchViewerPrefs: {
  (patch: ViewerPrefsPatch): (prefs: ViewerPrefs) => ViewerPrefs;
  (prefs: ViewerPrefs, patch: ViewerPrefsPatch): ViewerPrefs;
} = Fn.dual(
  2,
  (prefs: ViewerPrefs, patch: ViewerPrefsPatch): ViewerPrefs => ({
    locale: patch.locale ?? prefs.locale,
    mode: patch.mode ?? prefs.mode,
    style: patch.style ?? prefs.style,
    contrast: patch.contrast ?? prefs.contrast,
    dynamicColor: patch.dynamicColor ?? prefs.dynamicColor,
  }),
);

const ViewerPrefsJson = Schema.fromJsonString(ViewerPrefs);
const decodeViewerPrefs = Schema.decodeUnknownOption(ViewerPrefsJson);
const encodeViewerPrefs = Schema.encodeOption(ViewerPrefsJson);

/** Decodes a stored preference payload; malformed or empty input yields None. */
export const parseViewerPrefs = (raw: string | null | undefined): Option.Option<ViewerPrefs> =>
  raw === null || raw === undefined || raw === "" ? Option.none() : decodeViewerPrefs(raw);

export const serializeViewerPrefs = (prefs: ViewerPrefs): string =>
  Option.getOrThrow(encodeViewerPrefs(prefs));

export interface ViewerPreferencesService {
  readonly loadPrefs: (fallbackLocale?: Locale) => Effect.Effect<ViewerPrefs>;
  readonly savePrefs: (prefs: ViewerPrefs) => Effect.Effect<void>;
  readonly loadLastWorkspace: Effect.Effect<string | null>;
  readonly saveLastWorkspace: (slug: string) => Effect.Effect<void>;
}

export const makeViewerPreferences = (kv: KeyValueService): ViewerPreferencesService => ({
  loadPrefs: (fallbackLocale = DEFAULT_LOCALE) =>
    kv.get("local", PREFS_STORAGE_KEY).pipe(
      Effect.map((stored) =>
        stored.pipe(
          Option.flatMap(parseViewerPrefs),
          Option.getOrElse(() => defaultViewerPrefs(fallbackLocale)),
        ),
      ),
    ),
  savePrefs: (prefs) => kv.set("local", PREFS_STORAGE_KEY, serializeViewerPrefs(prefs)),
  loadLastWorkspace: kv
    .get("local", LAST_WORKSPACE_STORAGE_KEY)
    .pipe(
      Effect.map((stored): string | null =>
        Option.isSome(stored) && stored.value !== "" ? stored.value : null,
      ),
    ),
  saveLastWorkspace: (slug) => kv.set("local", LAST_WORKSPACE_STORAGE_KEY, slug),
});

export class ViewerPreferences extends Context.Service<
  ViewerPreferences,
  ViewerPreferencesService
>()("@kvitbit/mobile/preferences/viewer-preferences/ViewerPreferences") {
  static readonly layerFromKeyValue: Layer.Layer<ViewerPreferences, never, KeyValue> =
    KeyValue.pipe(Effect.map(makeViewerPreferences), Layer.effect(this));

  static readonly layerFromStore: Layer.Layer<ViewerPreferences, never, LocalStore> =
    LocalStore.pipe(
      Effect.map((store) => makeViewerPreferences(store.keyValue)),
      Layer.effect(this),
    );
}
