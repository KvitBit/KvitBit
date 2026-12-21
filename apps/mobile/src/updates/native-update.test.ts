import { describe, expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { JS_API_VERSION } from "../runtime/app-version";
import { fromMobilePromise } from "../runtime/request-intent";
import type { ApkUpdater } from "./apk-updater";
import {
  compatibleApk,
  installVerifiedApk,
  prepareOptionalApk,
  releaseRequirement,
} from "./native-update";
import type { UpdateActivity } from "./update-activity";

const offer = {
  version: "2.0.0",
  versionCode: 20,
  apkUrl: "/api/mobile/releases/2.0.0/apk",
  apkSha256: "ab537bc48f50239f26d9f6ad4f55c2eb1342031de6cfb2bbc74247037c13e916",
  sizeBytes: 12345,
};

const origin = "https://kvitbit.com";
const path = "/data/cache/updates/20.apk";

function fakeUpdater({
  onUnmetered = true,
  cachedPath = null,
  permitted = false,
}: {
  readonly onUnmetered?: boolean;
  readonly cachedPath?: string | null;
  readonly permitted?: boolean;
} = {}) {
  const calls: unknown[] = [];
  let canInstall = permitted;
  const updater: ApkUpdater = {
    cachedPath: (candidate) =>
      Effect.sync(() => {
        calls.push(["verify", candidate.versionCode, candidate.apkSha256, candidate.sizeBytes]);
        return cachedPath;
      }),
    isOnUnmeteredNetwork: () =>
      Effect.sync(() => {
        calls.push("network");
        return onUnmetered;
      }),
    download: (_offer, url, onlyUnmetered) =>
      Effect.sync(() => {
        calls.push(["download", url, onlyUnmetered]);
        return path;
      }),
    canInstall: () => Effect.sync(() => canInstall),
    openPermissionSettings: () =>
      Effect.sync(() => {
        calls.push("settings");
      }),
    install: (verifiedPath) =>
      Effect.sync(() => {
        calls.push(["install", verifiedPath]);
      }),
    openInstaller: () => Effect.void,
    listen: (_version, onProgress) => {
      onProgress(0.5);
      return { remove: () => calls.push("stop progress") };
    },
  };
  return {
    updater,
    calls,
    grant: () => {
      canInstall = true;
    },
  };
}

describe("optional APK readiness", () => {
  test("waits for the unmetered download to return a verified path", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const requested = yield* Deferred.make<void>();
        const verify = yield* Deferred.make<string>();
        const { updater } = fakeUpdater();
        const worker = yield* prepareOptionalApk(
          {
            ...updater,
            download: (_offer, url, unmeteredOnly) => {
              expect(url).toBe(`${origin}${offer.apkUrl}`);
              expect(unmeteredOnly).toBe(true);
              return Deferred.succeed(requested, undefined).pipe(
                Effect.andThen(Deferred.await(verify)),
              );
            },
          },
          offer,
          origin,
        ).pipe(Effect.forkChild);
        yield* Deferred.await(requested);
        expect(worker.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(verify, path);
        const prepared = yield* Fiber.join(worker);
        expect(prepared).toEqual(offer);
      }),
    );
  });

  test("exposes a cellular offer after losing Wi-Fi during automatic download", async () => {
    const { updater } = fakeUpdater();
    let onUnmetered = true;
    const disconnectedUpdater = {
      ...updater,
      isOnUnmeteredNetwork: () => Effect.sync(() => onUnmetered),
      download: () =>
        fromMobilePromise(() => {
          onUnmetered = false;
          return Promise.reject(new Error("Wi-Fi disconnected"));
        }),
    };
    expect(await Effect.runPromise(prepareOptionalApk(disconnectedUpdater, offer, origin))).toEqual(
      offer,
    );
  });

  test("does not offer an unmetered APK that failed verification", async () => {
    const { updater } = fakeUpdater();
    const exit = await Effect.runPromiseExit(
      prepareOptionalApk(
        {
          ...updater,
          download: () => fromMobilePromise(() => Promise.reject(new Error("APK hash mismatch"))),
        },
        offer,
        origin,
      ),
    );
    expect(exit._tag).toBe("Failure");
  });

  test("uses a verified cached APK without checking the network", async () => {
    const { updater, calls } = fakeUpdater({ cachedPath: path });
    expect(await Effect.runPromise(prepareOptionalApk(updater, offer, origin))).toEqual(offer);
    expect(calls).toEqual([["verify", offer.versionCode, offer.apkSha256, offer.sizeBytes]]);
  });

  test("offers cellular updates immediately and downloads only on acceptance", async () => {
    const { updater, calls } = fakeUpdater({ onUnmetered: false, permitted: true });
    const activity: UpdateActivity[] = [];
    await Effect.runPromise(prepareOptionalApk(updater, offer, origin));
    expect(calls).toEqual([
      ["verify", offer.versionCode, offer.apkSha256, offer.sizeBytes],
      "network",
    ]);

    const result = await Effect.runPromise(
      installVerifiedApk({
        updater,
        offer,
        origin,
        reportActivity: (value) => activity.push(value),
        resume: false,
      }),
    );
    expect(result).toBe("installed");
    expect(calls.slice(3)).toEqual([
      ["download", `${origin}${offer.apkUrl}`, false],
      "stop progress",
      ["install", path],
    ]);
    expect(activity).toEqual([
      { kind: "downloading", fraction: 0 },
      { kind: "downloading", fraction: 0.5 },
      { kind: "working" },
    ]);
  });
});

describe("mandatory update decisions", () => {
  test("native floor takes precedence when both versions are below their floors", () => {
    const requirement = releaseRequirement({
      release: {
        ...offer,
        minSupportedVersionCode: 19,
        minSupportedJsApiVersion: JS_API_VERSION + 1,
      },
      installedBuildVersion: "18",
    });
    expect(requirement?.reason).toBe("native");
    if (requirement === undefined) throw new Error("Missing required update");
    expect(compatibleApk({ requirement, offer })).toEqual(offer);
    expect(compatibleApk({ requirement, offer: { ...offer, versionCode: 17 } })).toBeUndefined();
  });

  test("a current APK can still require a newer JS bundle", () => {
    expect(
      releaseRequirement({
        release: {
          ...offer,
          minSupportedVersionCode: 20,
          minSupportedJsApiVersion: JS_API_VERSION + 1,
        },
        installedBuildVersion: "20",
      })?.reason,
    ).toBe("js");
    expect(releaseRequirement({ release: offer, installedBuildVersion: "20" })).toBeUndefined();
  });
});

describe("permission return", () => {
  test("opens settings, then rechecks the verified cache and installs after permission is granted", async () => {
    const { updater, calls, grant } = fakeUpdater({ cachedPath: path });
    const attempt = { updater, offer, origin, reportActivity: () => undefined };
    expect(await Effect.runPromise(installVerifiedApk({ ...attempt, resume: false }))).toBe(
      "permission",
    );
    expect(calls).toEqual([
      ["verify", offer.versionCode, offer.apkSha256, offer.sizeBytes],
      "settings",
    ]);
    grant();
    expect(await Effect.runPromise(installVerifiedApk({ ...attempt, resume: true }))).toBe(
      "installed",
    );
    expect(calls.slice(2)).toEqual([
      ["verify", offer.versionCode, offer.apkSha256, offer.sizeBytes],
      ["install", path],
    ]);
  });

  test("rejects a verified APK if the server raises the floor during preparation", async () => {
    const { updater, calls } = fakeUpdater({ cachedPath: path, permitted: true });
    const result = await Effect.runPromise(
      installVerifiedApk({
        updater,
        offer,
        origin,
        reportActivity: () => undefined,
        resume: false,
        offerStillEligible: () => false,
      }),
    );
    expect(result).toBe("outdated");
    expect(calls).toEqual([["verify", offer.versionCode, offer.apkSha256, offer.sizeBytes]]);
  });

  test("returning without permission does not reopen settings or request install", async () => {
    const { updater, calls } = fakeUpdater({ cachedPath: path });
    expect(
      await Effect.runPromise(
        installVerifiedApk({
          updater,
          offer,
          origin,
          reportActivity: () => undefined,
          resume: true,
        }),
      ),
    ).toBe("denied");
    expect(calls).toEqual([]);
  });
});
