import { describe, expect, mock, spyOn, test } from "bun:test";
import * as Str from "effect/String";
import { act } from "react";
import { AppState, type AppStateStatus, NativeModules } from "react-native";
import { clientRoot, waitForRender } from "../testing/client-root";
import type { UpgradeRequired } from "./app-version";
import { expoUpdatesStandIn } from "./expo-updates-stand-in";

mock.module("expo-updates", () => expoUpdatesStandIn);
const { useAppUpdate } = await import("./use-app-update");

const release = {
  version: "2.0.0",
  versionCode: 20,
  apkUrl: "/api/mobile/releases/2.0.0/apk",
  apkSha256: "ab537bc48f50239f26d9f6ad4f55c2eb1342031de6cfb2bbc74247037c13e916",
  sizeBytes: 12345,
  obtainiumUrl: "https://apps.obtainium.imranr.dev/redirect?r=kvitbit",
};
const path = "/data/cache/updates/20.apk";
const managedInstaller = "dev.imranr.obtainium";
const required: UpgradeRequired = {
  _tag: "UpgradeRequired",
  reason: "native",
  minSupportedVersionCode: 20,
  minSupportedJsApiVersion: 1,
};

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function Probe({ requirement }: { readonly requirement?: UpgradeRequired }) {
  const update = useAppUpdate({ initialReadyUpdate: undefined, requirement });
  return (
    <div>
      <output data-state={`${update.prompt?.kind ?? "none"}:${update.activity.kind}`} />
      <button type="button" aria-label="Update" onClick={update.accept} />
      {update.fallback === undefined ? null : (
        <button type="button" aria-label="Download in browser" onClick={update.fallback} />
      )}
    </div>
  );
}

function nativeFixture(installingPackageName: string | null, releasesAvailable = true) {
  const calls: unknown[] = [];
  let permissionGranted = false;
  const native = {
    isOnUnmeteredNetwork: () => Promise.resolve(false),
    getCachedApkPath: () => Promise.resolve(path),
    downloadAndVerifyApk: () => Promise.reject(new Error("The APK is already verified")),
    canRequestPackageInstalls: () => Promise.resolve(permissionGranted),
    openInstallPermissionSettings: () => {
      calls.push("settings");
      return Promise.resolve(true);
    },
    installApk: (apk: string) => {
      calls.push(["install", apk]);
      return Promise.resolve(true);
    },
    openInstallerApp: (installer: string, url: string | null) => {
      calls.push(["external", installer, url]);
      return Promise.resolve(true);
    },
  };
  Object.assign(NativeModules, {
    KvitbitAppInfo: { versionCode: "10", installingPackageName },
    KvitbitApkUpdater: native,
  });
  const listeners = new Set<(status: AppStateStatus) => void>();
  const appState = spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    const onChange = (status: AppStateStatus) => {
      if (_event === "change") Reflect.apply(listener, undefined, [status]);
    };
    listeners.add(onChange);
    return {
      remove: () => {
        listeners.delete(onChange);
      },
    };
  });
  const respond = (input: string | Request | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!Str.endsWith("/releases/latest")(url)) return Promise.resolve(Response.json({}));
    return Promise.resolve(
      releasesAvailable ? Response.json(release) : new Response(null, { status: 503 }),
    );
  };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );
  return {
    calls,
    foreground: () => {
      permissionGranted = true;
      for (const listener of listeners) listener("active");
    },
    restore: () => {
      fetch.mockRestore();
      appState.mockRestore();
      Reflect.deleteProperty(NativeModules, "KvitbitAppInfo");
      Reflect.deleteProperty(NativeModules, "KvitbitApkUpdater");
    },
  };
}

const root = clientRoot();
const readState = () => root.container().querySelector("output")?.getAttribute("data-state");
const waitForState = (state: string) =>
  waitForRender({ check: () => readState() === state, attempts: 100, label: state });
const pressUpdate = () => act(() => root.container().querySelector("button")?.click());

describe("mobile update controller", () => {
  test("manual APK resumes installation on foreground after Settings grants permission", async () => {
    const fixture = nativeFixture(null);
    try {
      await root.render(<Probe />);
      await waitForState("native-release:idle");
      await pressUpdate();
      await waitForState("native-release:permission");
      expect(fixture.calls).toEqual(["settings"]);
      await act(fixture.foreground);
      await waitForState("native-release:idle");
      expect(fixture.calls).toEqual(["settings", ["install", path]]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });

  test("managed installs check releases, hide optional APKs, and open the updater when required", async () => {
    const fixture = nativeFixture(managedInstaller);
    try {
      await root.render(<Probe />);
      await root.render(<Probe requirement={required} />);
      await waitForRender({
        check: () => root.container().querySelector('[aria-label="Download in browser"]') !== null,
        attempts: 100,
        label: "browser fallback",
      });
      await root.render(<Probe />);
      expect(readState()).toBe("none:idle");
      await root.render(<Probe requirement={required} />);
      await pressUpdate();
      await waitForState("none:idle");
      expect(fixture.calls).toEqual([["external", managedInstaller, release.obtainiumUrl]]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
  test("opens the external updater even when release metadata is unavailable", async () => {
    const fixture = nativeFixture(managedInstaller, false);
    try {
      await root.render(<Probe requirement={required} />);
      await pressUpdate();
      await waitForState("none:idle");
      expect(fixture.calls).toEqual([["external", managedInstaller, null]]);
      expect(root.container().querySelector('[aria-label="Download in browser"]')).toBeNull();
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
  test("offers the Android download page if a required JS update is unavailable", async () => {
    const fixture = nativeFixture(null, false);
    try {
      await root.render(<Probe requirement={{ ...required, reason: "js" }} />);
      await pressUpdate();
      await waitForState("none:error");
      expect(root.container().querySelector('[aria-label="Download in browser"]')).not.toBeNull();
      expect(fixture.calls).toEqual([]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
});
