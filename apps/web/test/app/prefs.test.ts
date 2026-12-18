import { describe, expect, it as test } from "bun:test";
import { TaxOfficeCode, WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { defaultPrefs, type Prefs, prefsFrom, serializePrefs } from "../../src/app/prefs";
import {
  pickWorkspace,
  taxExportPrefsKey,
  ViewerPreferences,
} from "../../src/app/viewer-preferences";
import { signedIn, testLocalStore } from "../support";

const dark: Prefs = { ...defaultPrefs("en"), mode: "dark" };
const contrast: Prefs = { ...defaultPrefs("cs"), contrast: "high" };

const testViewerPrefs = () => ViewerPreferences.layer.pipe(Layer.provide(testLocalStore()));

describe("browser prefs & ViewerPreferences", () => {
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

  test("ViewerPreferences persists and loads prefs, last workspace, and tax export choices", async () => {
    const taxKey = taxExportPrefsKey({
      session: signedIn,
      workspaceId: WorkspaceId.make("01936a1a-0000-7000-8000-000000000001"),
    });
    const taxChoice = {
      office: TaxOfficeCode.make("451"),
      workplace: "2001",
      subjectType: "F" as const,
    };

    const actual = await Effect.runPromise(
      Effect.gen(function* () {
        const vp = yield* ViewerPreferences;
        yield* vp.savePrefs(dark);
        yield* vp.saveLastWorkspace("novak-design");
        yield* vp.writeTaxExport({ key: taxKey, prefs: taxChoice });
        return {
          prefs: yield* vp.loadPrefs,
          lastWorkspace: yield* vp.loadLastWorkspace,
          taxExport: yield* vp.readTaxExport(taxKey),
          missingTaxExport: yield* vp.readTaxExport("kvitbit:tax-export:missing"),
        };
      }).pipe(Effect.provide(testViewerPrefs())),
    );
    expect(actual).toEqual({
      prefs: dark,
      lastWorkspace: "novak-design",
      taxExport: taxChoice,
      missingTaxExport: null,
    });
  });

  test("pickWorkspace selects remembered, then first open, then first", () => {
    const open = { slug: "open", closed: false };
    const closed = { slug: "closed", closed: true };
    expect(pickWorkspace([closed, open], "closed")).toMatchObject({ value: closed });
    expect(pickWorkspace([closed, open], "gone")).toMatchObject({ value: open });
    expect(pickWorkspace([closed], null)).toMatchObject({ value: closed });
  });
});
