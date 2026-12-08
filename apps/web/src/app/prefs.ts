/**
 * Viewer preferences that shape every screen: UI language, style profile, colour mode, contrast and
 * the Material 3 theme source (preset or custom seed). Persisted in localStorage and mirrored in a
 * cookie so a server render can pick the same values (DESIGN.md "Selectable Styles").
 */

import {
  DEFAULT_THEME_PRESET,
  Hex,
  ThemeContrast,
  ThemeMode,
  ThemePresetId,
  ThemeStyle,
} from "@kvitbit/domain";
import { I18n } from "@kvitbit/ui-port";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const Locale = Schema.Literals(I18n.LOCALES);
export type Locale = typeof Locale.Type;

export const ThemeChoice = Schema.Union([
  Schema.TaggedStruct("Preset", { id: ThemePresetId }),
  Schema.TaggedStruct("Seed", { hex: Hex }),
]);
export type ThemeChoice = typeof ThemeChoice.Type;

export const Prefs = Schema.Struct({
  locale: Locale,
  style: ThemeStyle,
  mode: ThemeMode,
  contrast: ThemeContrast,
  theme: ThemeChoice,
});
export type Prefs = typeof Prefs.Type;

export const defaultPrefs = (locale: Locale = I18n.DEFAULT_LOCALE): Prefs => ({
  locale,
  style: "elegant",
  mode: "system",
  contrast: "standard",
  theme: { _tag: "Preset", id: DEFAULT_THEME_PRESET },
});

const PREFS_STORAGE_KEY = "kvitbit.prefs";
export const PREFS_COOKIE = "kb_prefs";

const PrefsJson = Schema.fromJsonString(Prefs);
const decodePrefs = Schema.decodeUnknownOption(PrefsJson);
const encodePrefs = Schema.encodeOption(PrefsJson);

/** Decodes a stored or cookie value; anything malformed falls back to None. */
export const parsePrefs = (raw: string | null | undefined): Option.Option<Prefs> =>
  raw === null || raw === undefined || raw === "" ? Option.none() : decodePrefs(raw);

export const serializePrefs = (prefs: Prefs): string => Option.getOrThrow(encodePrefs(prefs));

/** Reads a cookie value from a `Cookie` header (server render) or `document.cookie`. */
const readCookieImpl = (header: string, name: string): string | undefined => {
  for (const part of Str.split(header, ";")) {
    const [k, ...v] = Str.split(Str.trim(part), "=");
    if (k === name) return decodeURIComponent(Arr.join(v, "="));
  }
  return undefined;
};

export const readCookie: {
  (name: string): (header: string) => string | undefined;
  (header: string, name: string): string | undefined;
} = Fn.dual(2, readCookieImpl);

/** Browser-only: writes a lax 1-year cookie visible to SSR requests. */
export const writeCookie = (input: { readonly name: string; readonly value: string }): void => {
  if (globalThis.document !== undefined) {
    document.cookie = `${input.name}=${encodeURIComponent(input.value)}; path=/; max-age=31536000; samesite=lax`;
  }
};

/** Browser-only: persists prefs to local storage and the cookie (SSR reads it). Never fails. */
export const persistPrefs = Effect.fn("persistPrefs")(function* (prefs: Prefs) {
  const json = serializePrefs(prefs);
  // Storage may be blocked while cookies still work; `KeyValue` ignores that failure.
  const store = yield* LocalStore;
  yield* store.keyValue.set("local", PREFS_STORAGE_KEY, json);
  writeCookie({ name: PREFS_COOKIE, value: json });
});

/** Stored prefs, else the cookie's, else defaults in the first supported browser language. */
export const prefsFrom = (input: {
  readonly stored: string | undefined;
  readonly cookie: string | undefined;
  readonly languages: ReadonlyArray<string> | undefined;
}): Prefs =>
  parsePrefs(input.stored).pipe(
    Option.orElse(() => parsePrefs(input.cookie)),
    Option.getOrElse(() =>
      defaultPrefs(
        input.languages === undefined ? I18n.DEFAULT_LOCALE : I18n.negotiateLocale(input.languages),
      ),
    ),
  );

const browserLanguages = (): ReadonlyArray<string> | undefined =>
  globalThis.navigator === undefined ? undefined : (navigator.languages ?? [navigator.language]);

/** Browser-only: stored prefs, else the cookie, else the browser language, else Czech. */
export const loadBrowserPrefs = Effect.flatMap(LocalStore, (store) =>
  store.keyValue.get("local", PREFS_STORAGE_KEY),
).pipe(
  Effect.map((stored) =>
    prefsFrom({
      stored: Option.getOrUndefined(stored),
      cookie:
        globalThis.document === undefined ? undefined : readCookie(document.cookie, PREFS_COOKIE),
      languages: browserLanguages(),
    }),
  ),
);
