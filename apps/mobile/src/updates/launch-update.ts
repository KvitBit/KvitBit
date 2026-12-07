import {
  brandColors,
  LOADER_GRID_HEIGHT,
  LOADER_GRID_WIDTH,
  MARK_GRID_SIZE,
  type MarkMaster,
} from "@kvitbit/brand";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { fromMobilePromise } from "../runtime/request-intent";
import type { UpgradeRequired } from "./app-version";
import {
  type OtaUpdateReloadSource,
  type OtaUpdateSource,
  type ReadyUpdate,
  readyUpdateFromFetch,
  reloadIntoUpdate,
} from "./ota-update";
import type { UpdateActivity } from "./update-activity";

/**
 * Cold-start OTA update phases:
 * - `checking`: querying the manifest while the native splash screen stays up.
 * - `updating`: downloading an available update or applying a rollback with
 *   the animated brand loader and "Updating…" screen visible, then reloading into it.
 * - `done`: launch update work is settled and the app can show its screens.
 */
export type LaunchUpdatePhase = "checking" | "updating" | "done";

/** Which top-level launch surface the root navigator should render. */
export type LaunchGate = "required" | "updating" | "checking" | "restoring" | "ready";

export const resolveLaunchGate = ({
  requirement,
  activityKind,
  launchPhase,
  restoring,
}: {
  readonly requirement: UpgradeRequired | undefined;
  readonly activityKind: UpdateActivity["kind"];
  readonly launchPhase: LaunchUpdatePhase;
  readonly restoring: boolean;
}): LaunchGate => {
  if (requirement?.reason === "native") return "required";
  if (requirement?.reason === "js") {
    return activityKind === "error" ? "required" : "updating";
  }
  if (launchPhase === "updating") return "updating";
  if (launchPhase === "checking") return "checking";
  return restoring ? "restoring" : "ready";
};

/**
 * Matches `expo-splash-screen`'s `imageWidth: 160` in `app.json`, keeping the
 * 256×256 canonical mark's ink (120dp tall, 84dp corner radius) inside Android
 * 12+'s 192dp circular splash mask without clipping.
 */
export const SPLASH_MARK_HEIGHT = 160;

/**
 * Horizontal offset in dp that pins `MarkLoader`'s canonical K mark (centered at
 * x=128 inside the 348×256 loader viewBox) to the exact native splash center.
 */
export const SPLASH_LOADER_OFFSET_X =
  ((LOADER_GRID_WIDTH - MARK_GRID_SIZE) / 2) * (SPLASH_MARK_HEIGHT / LOADER_GRID_HEIGHT);

/**
 * Surface palette for the full-screen launch update screen, matching the native
 * splash screen's light (`#F4F4F5`) and dark (`#111111`) backgrounds and picking
 * the matching optical master and ink color.
 */
export const launchUpdateSurface = (
  scheme: MarkMaster,
): {
  readonly master: MarkMaster;
  readonly backgroundColor: string;
  readonly textColor: string;
  readonly statusBarStyle: "light" | "dark";
} =>
  scheme === "dark"
    ? {
        master: "dark",
        backgroundColor: brandColors.iconTile,
        textColor: brandColors.inkOnDark,
        statusBarStyle: "light",
      }
    : {
        master: "light",
        backgroundColor: brandColors.splashBackground,
        textColor: brandColors.inkOnLight,
        statusBarStyle: "dark",
      };

/** The part of `expo-updates` the cold-start update check uses. */
export interface LaunchUpdateSource extends OtaUpdateSource, OtaUpdateReloadSource {
  readonly isEmbeddedLaunch: boolean;
}

/** How long a cold start waits for the manifest check before opening the cached bundle. */
export const launchCheckTimeoutMs = 5000;

/**
 * How long a cold start waits for a confirmed update to finish downloading
 * before opening the cached bundle and letting the download finish in the background.
 */
export const launchDownloadTimeoutMs = 15_000;

/**
 * Whether this mount should run the cold-start OTA update check. Web is served
 * fresh, development builds load from Metro, and a launch that just restarted
 * via `Updates.reloadAsync` (`restartCount > 0`) is already running the applied update.
 */
export const shouldCheckLaunchUpdate = ({
  platform,
  otaUpdatesEnabled,
  restartCount,
}: {
  readonly platform: string;
  readonly otaUpdatesEnabled: boolean;
  readonly restartCount: number;
}): boolean => platform !== "web" && otaUpdatesEnabled && restartCount === 0;

const fetchReadyUpdate = (
  updates: Pick<OtaUpdateSource, "fetchUpdateAsync">,
): Effect.Effect<ReadyUpdate | undefined> =>
  fromMobilePromise(() => updates.fetchUpdateAsync()).pipe(
    Effect.map(readyUpdateFromFetch),
    Effect.catch((error) =>
      Effect.logWarning("Over-the-air launch update download failed", error).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const checkLaunchManifest = (
  updates: Pick<OtaUpdateSource, "checkForUpdateAsync">,
  timeoutMs: number,
) =>
  fromMobilePromise(() => updates.checkForUpdateAsync()).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Over-the-air launch update check failed", error).pipe(
        Effect.as(undefined),
      ),
    ),
    Effect.timeoutOption(timeoutMs),
    Effect.map(Option.getOrUndefined),
  );

const isActionableReadyUpdate = (
  ready: ReadyUpdate | undefined,
  isEmbeddedLaunch: boolean,
): ready is ReadyUpdate => ready !== undefined && !(ready.kind === "embedded" && isEmbeddedLaunch);

const finishInBackground = ({
  fetchFiber,
  isEmbeddedLaunch,
  onPhase,
  onLateReadyUpdate,
}: {
  readonly fetchFiber: Fiber.Fiber<ReadyUpdate | undefined>;
  readonly isEmbeddedLaunch: boolean;
  readonly onPhase: (phase: LaunchUpdatePhase) => void;
  readonly onLateReadyUpdate: (update: ReadyUpdate) => void;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => onPhase("done"));
    const lateReady = yield* Fiber.join(fetchFiber);
    if (isActionableReadyUpdate(lateReady, isEmbeddedLaunch)) {
      yield* Effect.sync(() => onLateReadyUpdate(lateReady));
    }
  });

const applyReadyUpdate = ({
  updates,
  ready,
  onPhase,
  onLateReadyUpdate,
}: {
  readonly updates: OtaUpdateReloadSource;
  readonly ready: ReadyUpdate;
  readonly onPhase: (phase: LaunchUpdatePhase) => void;
  readonly onLateReadyUpdate: (update: ReadyUpdate) => void;
}): Effect.Effect<void> =>
  reloadIntoUpdate(updates).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Over-the-air launch reload failed", error).pipe(
        Effect.andThen(
          Effect.sync(() => {
            onLateReadyUpdate(ready);
            onPhase("done");
          }),
        ),
      ),
    ),
  );

/**
 * Checks for an OTA update or rollback on cold start and applies it before
 * showing the app. Keeps `phase` at `"checking"` while asking the server so
 * the static splash stays up when nothing is available, switches to
 * `"updating"` only once an update or rollback needs to be fetched and
 * reloaded, and falls back to `"done"` on offline, error, or timeout.
 */
export const runLaunchUpdate = ({
  updates,
  onPhase,
  onLateReadyUpdate,
  checkTimeoutMs = launchCheckTimeoutMs,
  downloadTimeoutMs = launchDownloadTimeoutMs,
}: {
  readonly updates: LaunchUpdateSource;
  readonly onPhase: (phase: LaunchUpdatePhase) => void;
  readonly onLateReadyUpdate: (update: ReadyUpdate) => void;
  readonly checkTimeoutMs?: number | undefined;
  readonly downloadTimeoutMs?: number | undefined;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const check = yield* checkLaunchManifest(updates, checkTimeoutMs);
    if (check === undefined || !(check.isAvailable || check.isRollBackToEmbedded)) {
      yield* Effect.sync(() => onPhase("done"));
      return;
    }

    if (check.isRollBackToEmbedded && updates.isEmbeddedLaunch) {
      yield* Effect.sync(() => onPhase("done"));
      const fetched = yield* fetchReadyUpdate(updates);
      if (fetched !== undefined && fetched.kind === "update") {
        yield* Effect.sync(() => onLateReadyUpdate(fetched));
      }
      return;
    }

    yield* Effect.sync(() => onPhase("updating"));
    const fetchFiber = yield* Effect.forkChild(fetchReadyUpdate(updates));
    const fetchedOption = yield* Fiber.join(fetchFiber).pipe(
      Effect.timeoutOption(downloadTimeoutMs),
    );

    if (Option.isNone(fetchedOption)) {
      yield* finishInBackground({
        fetchFiber,
        isEmbeddedLaunch: updates.isEmbeddedLaunch,
        onPhase,
        onLateReadyUpdate,
      });
      return;
    }

    const ready = fetchedOption.value;
    if (!isActionableReadyUpdate(ready, updates.isEmbeddedLaunch)) {
      yield* Effect.sync(() => onPhase("done"));
      return;
    }

    yield* applyReadyUpdate({ updates, ready, onPhase, onLateReadyUpdate });
  });
