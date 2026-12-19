import { describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { act } from "react";
import { AppState, type AppStateStatus, NativeModules } from "react-native";
import type { UpgradeRequired } from "../runtime/app-version";
import * as appVersion from "../runtime/app-version";
import { clientRoot, waitForRender } from "../testing/client-root";
import { expoUpdatesStandIn } from "./expo-updates-stand-in";

mock.module("expo-updates", () => expoUpdatesStandIn);
const Updates = await import("expo-updates");
const { useAppUpdate } = await import("./use-app-update");
const { useLaunchUpdate } = await import("./use-launch-update");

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
function Probe({
  requirement,
  launchSettled,
}: {
  readonly requirement?: UpgradeRequired;
  readonly launchSettled?: boolean;
}) {
  const update = useAppUpdate({
    initialReadyUpdate: undefined,
    requirement,
    launchSettled,
  });
  return (
    <div>
      <output data-state={`${update.prompt?.kind ?? "none"}:${update.activity.kind}`} />
      <button type="button" aria-label="Update" onClick={update.accept} />
      {update.fallback !== undefined && (
        <button type="button" aria-label="Download in browser" onClick={update.fallback} />
      )}
    </div>
  );
}

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function LaunchProbe({
  requirement,
  downloadTimeoutMs,
}: {
  readonly requirement?: UpgradeRequired;
  readonly downloadTimeoutMs?: number;
}) {
  const launch = useLaunchUpdate({
    blocked: requirement?.reason === "native",
    downloadTimeoutMs,
    enabled: true,
  });
  const update = useAppUpdate({
    initialReadyUpdate: launch.lateReadyUpdate,
    requirement,
    launchSettled: launch.settled,
  });
  return (
    <output
      data-launch={`${launch.phase}:${launch.settled ? "settled" : "running"}:${update.activity.kind}`}
    />
  );
}

function nativeFixture(installingPackageName: string | null, releasesAvailable = true) {
  const calls: unknown[] = [];
  let permissionGranted = false;
  let requestPermission = () => Promise.resolve(permissionGranted);
  let currentRequirement: UpgradeRequired | undefined;
  let latestRelease = releasesAvailable
    ? Response.json(release)
    : new Response(null, { status: 503 });
  const getRequirement = spyOn(appVersion, "getUpgradeRequired").mockImplementation(
    () => currentRequirement,
  );
  const reportRequirement = spyOn(appVersion, "reportUpgradeRequired").mockImplementation(
    (value) => {
      currentRequirement = value;
    },
  );
  const native = {
    isOnUnmeteredNetwork: () => Promise.resolve(false),
    getCachedApkPath: () => Promise.resolve(path),
    downloadAndVerifyApk: () => Promise.reject(new Error("The APK is already verified")),
    canRequestPackageInstalls: () => requestPermission(),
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
    return Promise.resolve(latestRelease.clone());
  };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );
  return {
    calls,
    fetch,
    setRelease: (response: Response) => {
      latestRelease = response;
    },
    setPermission: (probe: () => Promise<boolean>) => {
      requestPermission = probe;
    },
    foreground: () => {
      permissionGranted = true;
      for (const listener of listeners) listener("active");
    },
    restore: () => {
      getRequirement.mockRestore();
      reportRequirement.mockRestore();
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
  test("opens the external updater with the Android download page fallback when release metadata is unavailable", async () => {
    const fixture = nativeFixture(managedInstaller, false);
    try {
      await root.render(<Probe requirement={required} />);
      await pressUpdate();
      await waitForRender({
        check: () => fixture.calls.length > 0 && readState() === "none:idle",
        attempts: 100,
        label: "external updater fallback",
      });
      expect(fixture.calls).toEqual([
        ["external", managedInstaller, "http://10.0.2.2:8080/android"],
      ]);
      expect(root.container().querySelector('[aria-label="Download in browser"]')).toBeNull();
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
  test("autonomously fetches and reloads a required JS update without user action", async () => {
    const fixture = nativeFixture(null, false);
    const manifest = {
      id: "ota-required-1",
      createdAt: "2026-12-07T00:00:00.000Z",
      runtimeVersion: "1.0.0",
      launchAsset: {
        hash: "abc",
        key: "bundle",
        contentType: "application/javascript",
        url: "https://example.invalid/bundle.js",
      },
      assets: [],
      metadata: {},
    };
    const check = spyOn(Updates, "checkForUpdateAsync").mockResolvedValue({
      isAvailable: true,
      isRollBackToEmbedded: false,
      manifest,
      reason: undefined,
    });
    const fetchUpdate = spyOn(Updates, "fetchUpdateAsync").mockResolvedValue({
      isNew: true,
      isRollBackToEmbedded: false,
      manifest,
    });
    const reload = spyOn(Updates, "reloadAsync").mockResolvedValue(undefined);
    try {
      await root.render(
        <Probe requirement={{ ...required, reason: "js" }} launchSettled={false} />,
      );
      expect(check).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      await root.render(<Probe requirement={{ ...required, reason: "js" }} launchSettled={true} />);
      await waitForRender({
        check: () => reload.mock.calls.length === 1,
        attempts: 100,
        label: "automatic OTA reload",
      });
      expect(check).toHaveBeenCalledTimes(1);
      expect(fetchUpdate).toHaveBeenCalledTimes(1);
      expect(fixture.calls).toEqual([]);
    } finally {
      check.mockRestore();
      fetchUpdate.mockRestore();
      reload.mockRestore();
      await root.render(null);
      fixture.restore();
    }
  });
  test("waits for a slow cold-start download before applying a required JS update without duplicate fetches", async () => {
    const fixture = nativeFixture(null, false);
    const manifest = {
      id: "ota-slow-1",
      createdAt: "2026-12-07T00:00:00.000Z",
      runtimeVersion: "1.0.0",
      launchAsset: {
        hash: "abc",
        key: "bundle",
        contentType: "application/javascript",
        url: "https://example.invalid/bundle.js",
      },
      assets: [],
      metadata: {},
    };
    const pendingFetch = Promise.withResolvers<{
      readonly isNew: true;
      readonly isRollBackToEmbedded: false;
      readonly manifest: typeof manifest;
    }>();
    const check = spyOn(Updates, "checkForUpdateAsync").mockResolvedValue({
      isAvailable: true,
      isRollBackToEmbedded: false,
      manifest,
      reason: undefined,
    });
    const fetchUpdate = spyOn(Updates, "fetchUpdateAsync").mockImplementation(
      () => pendingFetch.promise,
    );
    const reload = spyOn(Updates, "reloadAsync").mockResolvedValue(undefined);
    try {
      await root.render(
        <LaunchProbe requirement={{ ...required, reason: "js" }} downloadTimeoutMs={5} />,
      );
      await waitForRender({
        check: () =>
          root.container().querySelector("output")?.getAttribute("data-launch") ===
          "done:running:idle",
        attempts: 100,
        label: "background download phase after timeout",
      });
      expect(check).toHaveBeenCalledTimes(1);
      expect(fetchUpdate).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();

      await act(() => {
        pendingFetch.resolve({ isNew: true, isRollBackToEmbedded: false, manifest });
      });
      await waitForRender({
        check: () => reload.mock.calls.length === 1,
        attempts: 100,
        label: "automatic reload after slow cold-start download",
      });
      expect(check).toHaveBeenCalledTimes(1);
      expect(fetchUpdate).toHaveBeenCalledTimes(1);
      expect(root.container().querySelector("output")?.getAttribute("data-launch")).toBe(
        "done:settled:idle",
      );
    } finally {
      check.mockRestore();
      fetchUpdate.mockRestore();
      reload.mockRestore();
      await root.render(null);
      fixture.restore();
    }
  });
  test("marks launch settled when a native requirement interrupts an in-flight launch check", async () => {
    const fixture = nativeFixture(null, false);
    const pendingCheck =
      Promise.withResolvers<Awaited<ReturnType<typeof Updates.checkForUpdateAsync>>>();
    const check = spyOn(Updates, "checkForUpdateAsync").mockImplementation(
      () => pendingCheck.promise,
    );
    try {
      await root.render(<LaunchProbe />);
      expect(root.container().querySelector("output")?.getAttribute("data-launch")).toBe(
        "checking:running:idle",
      );
      await root.render(<LaunchProbe requirement={required} />);
      await waitForRender({
        check: () =>
          root.container().querySelector("output")?.getAttribute("data-launch") ===
          "checking:settled:idle",
        attempts: 100,
        label: "settled after native requirement blocks launch",
      });
    } finally {
      pendingCheck.resolve({
        isAvailable: false,
        isRollBackToEmbedded: true,
        manifest: undefined,
        reason: undefined,
      });
      check.mockRestore();
      await root.render(null);
      fixture.restore();
    }
  });
  test("offers the Android download page if a required JS update is unavailable", async () => {
    const fixture = nativeFixture(null, false);
    try {
      await root.render(<Probe requirement={{ ...required, reason: "js" }} />);
      await waitForState("none:error");
      expect(root.container().querySelector('[aria-label="Download in browser"]')).not.toBeNull();
      expect(fixture.calls).toEqual([]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
  test("hides browser download fallback when a required JS update fails on the latest APK and retries on foreground", async () => {
    const fixture = nativeFixture(null, false);
    fixture.setRelease(Response.json({ ...release, versionCode: 10 }));
    const manifest = {
      id: "ota-after-foreground",
      createdAt: "2026-12-18T18:55:35.000Z",
      runtimeVersion: "1.0.0",
      launchAsset: {
        hash: "abc",
        key: "bundle",
        contentType: "application/javascript",
        url: "https://example.invalid/bundle.js",
      },
      assets: [],
      metadata: {},
    };
    let available = false;
    const check = spyOn(Updates, "checkForUpdateAsync").mockImplementation(
      async (): Promise<Awaited<ReturnType<typeof Updates.checkForUpdateAsync>>> =>
        available
          ? { isAvailable: true, isRollBackToEmbedded: false, manifest, reason: undefined }
          : {
              isAvailable: false,
              isRollBackToEmbedded: false,
              manifest: undefined,
              reason: Updates.UpdateCheckResultNotAvailableReason.NO_UPDATE_AVAILABLE_ON_SERVER,
            },
    );
    const fetchUpdate = spyOn(Updates, "fetchUpdateAsync").mockResolvedValue({
      isNew: true,
      isRollBackToEmbedded: false,
      manifest,
    });
    const reload = spyOn(Updates, "reloadAsync").mockResolvedValue(undefined);
    try {
      await root.render(<Probe requirement={{ ...required, reason: "js" }} />);
      await waitForState("none:error");
      expect(root.container().querySelector('[aria-label="Download in browser"]')).toBeNull();
      expect(reload).not.toHaveBeenCalled();

      available = true;
      await act(fixture.foreground);
      await waitForRender({
        check: () => reload.mock.calls.length === 1,
        attempts: 100,
        label: "foreground retry OTA reload",
      });
      expect(fetchUpdate).toHaveBeenCalledTimes(1);
    } finally {
      check.mockRestore();
      fetchUpdate.mockRestore();
      reload.mockRestore();
      await root.render(null);
      fixture.restore();
    }
  });
  test("offers the newer APK when the server has no OTA update for this native runtime", async () => {
    const fixture = nativeFixture(null);
    fixture.setPermission(() => Promise.resolve(true));
    try {
      await root.render(<Probe requirement={{ ...required, reason: "js" }} />);
      await waitForRender({
        check: () => appVersion.getUpgradeRequired()?.reason === "native",
        attempts: 100,
        label: "native requirement",
      });
      expect(appVersion.getUpgradeRequired()).toEqual({
        ...required,
        reason: "native",
        minSupportedVersionCode: release.versionCode,
      });
      await waitForState("none:idle");
      expect(fixture.calls).toEqual([]);
      await pressUpdate();
      await waitForRender({
        check: () => fixture.calls.length > 0,
        attempts: 100,
        label: "APK install",
      });
      expect(fixture.calls).toEqual([["install", path]]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });

  test("keeps a required JS update retryable when its check fails", async () => {
    const fixture = nativeFixture(null);
    const check = spyOn(Updates, "checkForUpdateAsync").mockRejectedValue(new Error("offline"));
    try {
      await root.render(<Probe requirement={{ ...required, reason: "js" }} />);
      await waitForState("none:error");
      expect(appVersion.getUpgradeRequired()).toBeUndefined();
      expect(fixture.calls).toEqual([]);
    } finally {
      check.mockRestore();
      await root.render(null);
      fixture.restore();
    }
  });

  test("applies the higher floor returned by a manual retry before selecting its APK", async () => {
    const fixture = nativeFixture(null, false);
    fixture.setPermission(() => Promise.resolve(true));
    try {
      await root.render(<Probe requirement={required} />);
      await waitForRender({
        check: () =>
          Arr.some(fixture.fetch.mock.calls, ([input]) =>
            Str.endsWith("/releases/latest")(input instanceof Request ? input.url : String(input)),
          ),
        attempts: 100,
        label: "launch release lookup",
      });
      fixture.setRelease(Response.json({ ...release, minSupportedVersionCode: 25 }));
      await pressUpdate();
      await waitForState("none:error");
      expect(appVersion.getUpgradeRequired()?.minSupportedVersionCode).toBe(25);
      expect(fixture.calls).toEqual([]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });

  test("reads the raised floor before calling Android even when permission resolves first", async () => {
    const fixture = nativeFixture(null);
    const permission = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<void>();
    fixture.setPermission(() => {
      started.resolve();
      return permission.promise;
    });
    try {
      await root.render(<Probe requirement={required} />);
      await pressUpdate();
      await started.promise;
      await act(() => {
        permission.resolve(true);
        appVersion.reportUpgradeRequired({ ...required, minSupportedVersionCode: 21 });
      });
      await waitForState("none:error");
      expect(fixture.calls).toEqual([]);
    } finally {
      await root.render(null);
      fixture.restore();
    }
  });
});
