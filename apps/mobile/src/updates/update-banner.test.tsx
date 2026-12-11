import { describe, expect, mock, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import { translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { readAndroidAppInfo } from "./app-info";
import { expoUpdatesStandIn } from "./expo-updates-stand-in";
import type { NativeReleaseCheck } from "./native-release";
import type { ReadyUpdate } from "./ota-update";

mock.module("expo-updates", () => expoUpdatesStandIn);

// Imported after the mock, so they link the stand-in in place of expo-updates.
const { allText, findAll, hostTree } = await import("../testing/element-tree");
const { TestProviders } = await import("../testing/providers");
const { UpdateBannerView } = await import("./update-banner");
const { ObstructionContext } = await import("../ui/overlay-context");
const { updateCopy } = await import("./update-copy");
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

  test("sits above the system bar and the reported chrome with half inline margins", () => {
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      (node) =>
        within(
          <SafeAreaInsetsContext.Provider value={{ top: 47, right: 59, bottom: 34, left: 44 }}>
            <ObstructionContext.Provider value={{ bottom: 106, left: 124 }}>
              {node}
            </ObstructionContext.Provider>
          </SafeAreaInsetsContext.Provider>,
        ),
    );
    const banner = findAll<{ style?: unknown }>(tree, "View")[0];
    expect(banner?.props.style).toEqual({ bottom: 122, left: 132, right: 67 });
  });

  test("renders its copy in every Locale", () => {
    for (const locale of LOCALES) {
      const text = allText(
        hostTree(
          <UpdateBannerView
            prompt={{ kind: "ota-update", updateId: "a" }}
            onAccept={() => undefined}
            onDismiss={() => undefined}
          />,
          (node) => <TestProviders locale={locale}>{node}</TestProviders>,
        ),
      );
      expect(text).toContain(updateCopy.accept[locale]);
      expect(text).toContain(translator(locale).t("shell.updateAvailable"));
    }
  });

  test("offers update and dismiss for a downloaded OTA update", () => {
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
    expect(allText(tree)).toContain("Update");
    const buttons = findAll<{ accessibilityLabel?: string; onPress: () => void }>(
      tree,
      "Pressable",
    );
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.props.accessibilityLabel).toBe("Later");
    buttons[0]?.props.onPress();
    buttons[1]?.props.onPress();
    buttons[2]?.props.onPress();
    expect(dismissed).toBe(2);
    expect(accepted).toBe(1);
  });

  test("offers update in English and Czech for a native release", () => {
    const enTree = hostTree(
      <UpdateBannerView
        prompt={{
          kind: "native-release",
          version: "0.2.0",
          versionCode: 2000,
          apkUrl: "/api/mobile/releases/0.2.0/apk",
          apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          sizeBytes: 12345,
        }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(enTree)).toContain("A new version is available.");
    expect(allText(enTree)).toContain("Update");

    const csTree = hostTree(
      <UpdateBannerView
        prompt={{
          kind: "native-release",
          version: "0.2.0",
          versionCode: 2000,
          apkUrl: "/api/mobile/releases/0.2.0/apk",
          apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          sizeBytes: 12345,
        }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      (node) => <TestProviders locale="cs">{node}</TestProviders>,
    );
    expect(allText(csTree)).toContain("Je k dispozici nová verze.");
    expect(allText(csTree)).toContain("Aktualizovat");
    expect(allText(csTree)).toContain("Později");
  });
  test("shows indeterminate progress and hides actions while working", () => {
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        activity={{ kind: "working" }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Preparing update…");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
    const progress = Arr.findFirst(
      findAll<{ accessibilityRole?: string; accessibilityLabel?: string }>(tree, "View"),
      (node) => node.props.accessibilityRole === "progressbar",
    );
    expect(Option.getOrUndefined(progress)?.props.accessibilityLabel).toBe("Preparing update…");
  });

  test("shows download progress, percentage readout, and hides actions while downloading", () => {
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        activity={{ kind: "downloading", fraction: 0.42 }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Downloading update…");
    expect(allText(tree)).toContain("42%");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
    const progress = Arr.findFirst(
      findAll<{ accessibilityRole?: string; accessibilityValue?: unknown }>(tree, "View"),
      (node) => node.props.accessibilityRole === "progressbar",
    );
    expect(Option.getOrUndefined(progress)?.props.accessibilityValue).toEqual({
      min: 0,
      max: 100,
      now: 42,
    });
  });

  test("offers settings action without dismissal when install permission is required", () => {
    const onAccept = mock(() => undefined);
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        activity={{ kind: "permission" }}
        onAccept={onAccept}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Allow Kvitbit to install apps in Android settings.");
    expect(allText(tree)).toContain("Open settings");
    expect(allText(tree)).not.toContain("Later");
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    expect(buttons).toHaveLength(1);
    buttons[0]?.props.onPress();
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  test("offers retry, dismissal and a browser download after a native update fails", () => {
    const onAccept = mock(() => undefined);
    const onFallback = mock(() => undefined);
    const onDismiss = mock(() => undefined);
    const tree = hostTree(
      <UpdateBannerView
        prompt={{
          kind: "native-release",
          version: "0.2.0",
          versionCode: 2000,
          apkUrl: "/api/mobile/releases/0.2.0/apk",
          apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          sizeBytes: 12345,
        }}
        activity={{ kind: "error" }}
        onAccept={onAccept}
        onDismiss={onDismiss}
        onFallback={onFallback}
      />,
      within,
    );
    expect(allText(tree)).toContain("The update failed.");
    expect(allText(tree)).toContain("Try again");
    expect(allText(tree)).toContain("Download in browser");
    expect(allText(tree)).toContain("Later");
    for (const button of findAll<{ onPress: () => void }>(tree, "Pressable")) {
      button.props.onPress();
    }
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
  test("preserves dismissal without browser fallback after OTA reload fails", () => {
    const tree = hostTree(
      <UpdateBannerView
        prompt={{ kind: "ota-update", updateId: "a" }}
        activity={{ kind: "error" }}
        onAccept={() => undefined}
        onDismiss={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Later");
    expect(allText(tree)).toContain("Try again");
    expect(allText(tree)).not.toContain("Download in browser");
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
            apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sizeBytes: 12345,
          }),
        });
        return Effect.sync(stop);
      }),
    );

    expect(nativeResult).toEqual({
      kind: "newer",
      offer: {
        version: "0.2.0",
        versionCode: 2000,
        apkUrl: "/api/mobile/releases/0.2.0/apk",
        apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sizeBytes: 12345,
      },
    });
    expect(calls.check).toBe(0);

    const otaResult = await Effect.runPromise(
      Effect.callback<ReadyUpdate | undefined>((resolve) => {
        const stop = startUpdateChecks({
          platform: "android",
          updates: availableUpdates(calls),
          dev: false,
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
