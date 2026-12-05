import { describe, expect, mock, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ReactElement } from "react";
import { readAndroidAppInfo } from "./app-info";
import { expoUpdatesStandIn } from "./expo-updates-stand-in";
import type { NativeReleaseCheck } from "./native-release";
import type { ReadyUpdate } from "./ota-update";

mock.module("expo-updates", () => expoUpdatesStandIn);

// Imported after the mock, so they link the stand-in in place of expo-updates.
const { allText, findAll, hostTree } = await import("../testing/element-tree");
const { TestProviders } = await import("../testing/providers");
const { UpdateBanner } = await import("./index");
const { UpdateBannerView } = await import("./update-banner");
const { startUpdateChecks } = await import("./use-update-prompt");

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

describe("UpdateBannerView", () => {
  test("shows nothing while no update is ready", () => {
    expect(
      hostTree(
        <UpdateBannerView
          prompt={undefined}
          onAccept={() => undefined}
          onDismiss={() => undefined}
        />,
        within,
      ),
    ).toBeNull();
  });

  test("offers reload and dismiss for a downloaded OTA update", () => {
    let accepted = 0;
    let dismissed = 0;
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        onAccept={() => accepted++}
        onDismiss={() => dismissed++}
      />,
      within,
    );
    expect(allText(tree)).toContain("A new version is available.");
    expect(allText(tree)).toContain("Later");
    expect(allText(tree)).toContain("Reload");
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    buttons[0]?.props.onPress();
    buttons[1]?.props.onPress();
    expect(dismissed).toBe(1);
    expect(accepted).toBe(1);
  });

  test("offers APK download in English and Czech for a native release", () => {
    const enTree = hostTree(
      <UpdateBannerView
        prompt={{
          kind: "native-release",
          version: "0.2.0",
          versionCode: 2000,
          apkUrl: "/api/mobile/releases/0.2.0/apk",
        }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(enTree)).toContain("Kvitbit 0.2.0 for Android is available.");
    expect(allText(enTree)).toContain("Download APK");

    const csTree = hostTree(
      <UpdateBannerView
        prompt={{
          kind: "native-release",
          version: "0.2.0",
          versionCode: 2000,
          apkUrl: "/api/mobile/releases/0.2.0/apk",
        }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      (node) => <TestProviders locale="cs">{node}</TestProviders>,
    );
    expect(allText(csTree)).toContain("Je k dispozici Kvitbit 0.2.0 pro Android.");
    expect(allText(csTree)).toContain("Stáhnout APK");
    expect(allText(csTree)).toContain("Později");
  });
});

describe("UpdateBanner", () => {
  test("renders nothing before a check has found an update", () => {
    expect(hostTree(<UpdateBanner />, within)).toBeNull();
  });
});

describe("readAndroidAppInfo", () => {
  test("reads versionCode and installingPackageName on Android and returns nulls elsewhere", () => {
    expect(
      readAndroidAppInfo({
        platform: "android",
        nativeModule: {
          versionCode: "1000",
          installingPackageName: "dev.imranr.obtainium",
        },
      }),
    ).toEqual({ versionCode: "1000", installingPackageName: "dev.imranr.obtainium" });
    expect(
      readAndroidAppInfo({
        platform: "ios",
        nativeModule: { versionCode: "1000", installingPackageName: null },
      }),
    ).toEqual({ versionCode: null, installingPackageName: null });
  });
});

type Updates = Parameters<typeof startUpdateChecks>[0]["updates"];
const availableUpdates = (calls: { check: number }): Updates => ({
  isEnabled: true,
  checkForUpdateAsync: () => {
    calls.check += 1;
    return Promise.resolve({
      isAvailable: true,
      isRollBackToEmbedded: false,
    });
  },
  fetchUpdateAsync: () =>
    Promise.resolve({ isNew: true, isRollBackToEmbedded: false, manifest: { id: "a" } }),
});

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const mockReleaseClient = (body: Readonly<Record<string, string | number>>) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(encodeJson(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    ),
  );

describe("startUpdateChecks", () => {
  test("checks native release on boot and checks OTA on foreground return after 15 minutes", async () => {
    const calls = { check: 0 };
    let listener:
      | ((state: "active" | "background" | "inactive" | "unknown" | "extension") => void)
      | undefined;
    let now = 0;

    const nativeResult = await Effect.runPromise(
      Effect.callback<NativeReleaseCheck>((resolve) => {
        const stop = startUpdateChecks({
          platform: "android",
          updates: availableUpdates(calls),
          dev: false,
          installingPackageName: null,
          installedBuildVersion: "1000",
          latestReleaseUrl: "https://kvitbit.com/api/mobile/releases/latest",
          appState: {
            addEventListener: (_type, fn) => {
              listener = fn;
              return { remove: () => undefined };
            },
          },
          now: () => now,
          onReadyUpdate: () => undefined,
          onNativeRelease: (check) => resolve(Effect.succeed(check)),
          httpClientLayer: mockReleaseClient({
            version: "0.2.0",
            versionCode: 2000,
            apkUrl: "/api/mobile/releases/0.2.0/apk",
          }),
        });
        return Effect.sync(stop);
      }),
    );

    expect(nativeResult).toEqual({
      kind: "newer",
      offer: { version: "0.2.0", versionCode: 2000, apkUrl: "/api/mobile/releases/0.2.0/apk" },
    });
    expect(calls.check).toBe(0);

    const otaResult = await Effect.runPromise(
      Effect.callback<ReadyUpdate | undefined>((resolve) => {
        const stop = startUpdateChecks({
          platform: "android",
          updates: availableUpdates(calls),
          dev: false,
          installingPackageName: "dev.imranr.obtainium",
          installedBuildVersion: "1000",
          latestReleaseUrl: "https://kvitbit.com/api/mobile/releases/latest",
          appState: {
            addEventListener: (_type, fn) => {
              listener = fn;
              return { remove: () => undefined };
            },
          },
          now: () => now,
          onReadyUpdate: (found) => resolve(Effect.succeed(found)),
          onNativeRelease: () => undefined,
          httpClientLayer: mockReleaseClient({}),
        });
        now = 15 * 60 * 1000;
        listener?.("active");
        return Effect.sync(stop);
      }),
    );

    expect(otaResult).toEqual({ kind: "update", updateId: "a" });
    expect(calls.check).toBe(1);
  });
});
