import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { checkNativeRelease, nextNativeUpdate } from "./native-release";
import { installedByUpdater } from "./updater-install";

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const mockHttp = (respond: () => Response) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, respond()))),
  );

const sampleRelease = {
  version: "0.2.0",
  versionCode: 2000,
  releasedAt: "2026-11-29T16:00:00.000Z",
  apkUrl: "/api/mobile/releases/0.2.0/apk",
  apkSha256: Str.repeat(64)("a"),
  sizeBytes: 12345,
  signingCertSha256: "AA:BB",
  minAndroidSdk: 28,
  obtainiumUrl: "https://apps.obtainium.imranr.dev/redirect?r=test",
};

const offer = {
  version: sampleRelease.version,
  versionCode: sampleRelease.versionCode,
  apkUrl: sampleRelease.apkUrl,
  apkSha256: sampleRelease.apkSha256,
  sizeBytes: sampleRelease.sizeBytes,
  obtainiumUrl: sampleRelease.obtainiumUrl,
};

const runCheck = (installedBuildVersion: string | null, respond: () => Response) =>
  Effect.runPromise(
    checkNativeRelease({
      installedBuildVersion,
      latestReleaseUrl: "https://kvitbit.com/api/mobile/releases/latest",
    }).pipe(Effect.provide(mockHttp(respond))),
  );

describe("checkNativeRelease", () => {
  test("offers a newer APK when latest versionCode exceeds installed versionCode", async () => {
    const result = await runCheck(
      "1000",
      () =>
        new Response(encodeJson(sampleRelease), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    expect(result).toEqual({
      kind: "newer",
      offer,
    });
  });

  test("returns current when installed build is up to date or no release is published (404)", async () => {
    expect(
      await runCheck(
        "2000",
        () =>
          new Response(encodeJson(sampleRelease), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    ).toEqual({ kind: "current", release: offer });

    expect(
      await runCheck(
        "1000",
        () => new Response('{"error":"No Android release published"}', { status: 404 }),
      ),
    ).toEqual({ kind: "current" });
  });

  test("returns unknown when build version is unreadable or server errors", async () => {
    expect(await runCheck(null, () => new Response("", { status: 200 }))).toEqual({
      kind: "unknown",
    });
    expect(await runCheck("1000", () => new Response("unavailable", { status: 503 }))).toEqual({
      kind: "unknown",
    });
  });
});

describe("nextNativeUpdate", () => {
  test("replaces on newer, clears on current, and keeps previous on unknown", () => {
    expect(nextNativeUpdate(undefined, { kind: "newer", offer })).toEqual(offer);
    expect(nextNativeUpdate(offer, { kind: "unknown" })).toEqual(offer);
    expect(nextNativeUpdate(offer, { kind: "current" })).toBeUndefined();
  });
});

describe("installedByUpdater", () => {
  test("detects Obtainium, F-Droid, and app stores, and allows direct browser/adb installs", () => {
    expect(installedByUpdater("dev.imranr.obtainium")).toBe(true);
    expect(installedByUpdater("dev.imranr.obtainium.fdroid")).toBe(true);
    expect(installedByUpdater("com.android.vending")).toBe(true);
    expect(installedByUpdater("org.fdroid.fdroid")).toBe(true);
    expect(installedByUpdater("com.google.android.packageinstaller")).toBe(false);
    expect(installedByUpdater(null)).toBe(false);
  });
});
