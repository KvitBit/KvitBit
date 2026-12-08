import { describe, expect, it as test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  defaultPrefs,
  loadBrowserPrefs,
  type Prefs,
  persistPrefs,
  prefsFrom,
  serializePrefs,
} from "../../src/app/prefs";
import { testLocalStore } from "../support";

const dark: Prefs = { ...defaultPrefs("en"), mode: "dark" };
const contrast: Prefs = { ...defaultPrefs("cs"), contrast: "high" };

describe("browser prefs", () => {
  test("stored prefs win over the cookie and the browser language", () => {
    expect(
      prefsFrom({
        stored: serializePrefs(dark),
        cookie: serializePrefs(contrast),
        languages: ["cs"],
      }),
    ).toEqual(dark);
  });

  test("malformed or missing stored prefs fall back to the cookie", () => {
    const cookie = serializePrefs(contrast);
    expect(prefsFrom({ stored: "{not json", cookie, languages: ["en"] })).toEqual(contrast);
    expect(prefsFrom({ stored: undefined, cookie, languages: ["en"] })).toEqual(contrast);
  });

  test("without stored prefs or cookie the browser language picks the locale, else Czech", () => {
    expect(prefsFrom({ stored: "", cookie: undefined, languages: ["en-GB", "cs"] })).toEqual(
      defaultPrefs("en"),
    );
    expect(prefsFrom({ stored: undefined, cookie: undefined, languages: undefined })).toEqual(
      defaultPrefs("cs"),
    );
  });

  test("persisted prefs are read back from the local key-value area", async () => {
    const loaded = await Effect.runPromise(
      persistPrefs(dark).pipe(Effect.andThen(loadBrowserPrefs), Effect.provide(testLocalStore())),
    );
    expect(loaded).toEqual(dark);
  });
});
