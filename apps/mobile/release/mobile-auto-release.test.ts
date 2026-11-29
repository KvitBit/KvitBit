import { describe, expect, test } from "bun:test";
import * as Fn from "effect/Function";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  evaluateMobileChange,
  isDirectMobileRuntimePath,
  isExcludedMobilePath,
  planAutoRelease,
} from "../../../scripts/release/mobile-auto-release";
import {
  nextAutoReleaseVersion,
  parseReleaseRuntimeMeta,
  releaseRuntimeObjectKey,
} from "./storage-layout";

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const sampleLock = (mobileDepIntegrity: string, webDepIntegrity: string) =>
  encodeJson({
    workspaces: {
      "": { dependencies: {} },
      "apps/mobile": {
        name: "@kvitbit/mobile",
        dependencies: { expo: "58.0.26", "@kvitbit/domain": "workspace:*" },
      },
      "packages/domain": { name: "@kvitbit/domain", dependencies: { effect: "4.1.4" } },
      "apps/web": { name: "@kvitbit/web", dependencies: { vite: "8.3.8" } },
    },
    packages: {
      "@kvitbit/domain": ["@kvitbit/domain@workspace:packages/domain", "", {}, ""],
      expo: ["expo@58.0.26", "", {}, mobileDepIntegrity],
      effect: ["effect@4.1.4", "", {}, "sha512-effect"],
      vite: ["vite@8.3.8", "", {}, webDepIntegrity],
    },
  });

describe("mobile-auto-release path & lockfile filtering", () => {
  test("recognizes mobile runtime paths and ignores docs, tests, and web-only files", () => {
    expect(isDirectMobileRuntimePath("apps/mobile/src/updates/native-release.ts")).toBe(true);
    expect(isDirectMobileRuntimePath("apps/mobile/plugins/with-android-platform-modules.cjs")).toBe(
      true,
    );
    expect(isDirectMobileRuntimePath("packages/ui-port/src/i18n/catalog/en/app.ts")).toBe(true);
    expect(isDirectMobileRuntimePath("apps/web/src/page/public/android.etsx")).toBe(false);
    expect(isDirectMobileRuntimePath("apps/mobile/src/updates/native-release.test.ts")).toBe(false);
    expect(isDirectMobileRuntimePath("apps/mobile/src/runtime/analytics-platform.web.ts")).toBe(
      false,
    );
    expect(isExcludedMobilePath("apps/mobile/README.md")).toBe(true);
  });

  test("ignores bun.lock bumps outside apps/mobile production closure and triggers inside it", () => {
    const webOnly = evaluateMobileChange({
      changedFiles: ["bun.lock"],
      beforeLockfile: sampleLock("sha512-expo-1", "sha512-vite-1"),
      afterLockfile: sampleLock("sha512-expo-1", "sha512-vite-2"),
    });
    expect(webOnly.shouldPublish).toBe(false);

    const mobileDep = evaluateMobileChange({
      changedFiles: ["bun.lock"],
      beforeLockfile: sampleLock("sha512-expo-1", "sha512-vite-1"),
      afterLockfile: sampleLock("sha512-expo-2", "sha512-vite-1"),
    });
    expect(mobileDep.shouldPublish).toBe(true);
    expect(mobileDep.reason).toContain("expo");
  });
});

describe("planAutoRelease and monotonic version bumping", () => {
  test("builds initial APK at app.json version when no release is published yet", () => {
    const plan = planAutoRelease({
      currentRuntimeVersion: "abc123fingerprint",
      appJsonVersion: "0.1.0",
      published: null,
    });
    expect(plan).toMatchObject({
      mode: "apk-and-ota",
      version: "0.1.0",
      versionCode: 1000,
      apkName: "kvitbit-0.1.0.apk",
      runtimeVersion: "abc123fingerprint",
    });
  });

  test("publishes OTA-only when native runtime fingerprint matches latest published release", () => {
    const plan = planAutoRelease({
      currentRuntimeVersion: "abc123fingerprint",
      appJsonVersion: "0.1.0",
      published: { version: "0.1.3", runtimeVersion: "abc123fingerprint" },
    });
    expect(plan).toMatchObject({
      mode: "ota-only",
      version: "0.1.3",
      versionCode: 1003,
      runtimeVersion: "abc123fingerprint",
    });
  });

  test("auto-increments version and builds APK + OTA when native runtime fingerprint changes", () => {
    const bumped = planAutoRelease({
      currentRuntimeVersion: "new999fingerprint",
      appJsonVersion: "0.1.0",
      published: { version: "0.1.3", runtimeVersion: "abc123fingerprint" },
    });
    expect(bumped).toMatchObject({
      mode: "apk-and-ota",
      version: "0.1.4",
      versionCode: 1004,
      apkName: "kvitbit-0.1.4.apk",
    });

    const manualHigher = planAutoRelease({
      currentRuntimeVersion: "new999fingerprint",
      appJsonVersion: "0.2.0",
      published: { version: "0.1.3", runtimeVersion: "abc123fingerprint" },
    });
    expect(manualHigher).toMatchObject({
      mode: "apk-and-ota",
      version: "0.2.0",
      versionCode: 2000,
    });
  });

  test("rolls over patch and minor components cleanly within Android versionCode bounds", () => {
    expect(nextAutoReleaseVersion("0.1.999", "0.1.0")).toBe("0.2.0");
    expect(nextAutoReleaseVersion("0.999.999", "0.1.0")).toBe("1.0.0");
  });

  test("formats and parses ReleaseRuntimeMeta storage records", () => {
    expect(releaseRuntimeObjectKey("0.1.4")).toBe("mobile/releases/0.1.4/runtime.json");
    expect(
      parseReleaseRuntimeMeta(
        encodeJson({
          schema: 1,
          version: "0.1.4",
          versionCode: 1004,
          runtimeVersion: "fp-1234",
        }),
      ),
    ).toEqual({
      schema: 1,
      version: "0.1.4",
      versionCode: 1004,
      runtimeVersion: "fp-1234",
    });
  });
});
