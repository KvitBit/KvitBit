import { brandColors } from "@kvitbit/brand";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Appearance } from "react-native";
import { fromMobilePromise } from "../runtime/request-intent";

/** The update information the foreground check uses. */
export interface OtaUpdateSource {
  readonly checkForUpdateAsync: () => Promise<{
    readonly isAvailable: boolean;
    readonly isRollBackToEmbedded: boolean;
  }>;
  readonly fetchUpdateAsync: () => Promise<
    | { readonly isNew: false; readonly isRollBackToEmbedded: boolean }
    | {
        readonly isNew: true;
        readonly isRollBackToEmbedded: false;
        readonly manifest: { readonly id: string };
      }
  >;
}

/**
 * What a restart launches once a check has fetched it: a downloaded update,
 * or the build's embedded update after the server published a rollback.
 */
export type ReadyUpdate =
  | { readonly kind: "update"; readonly updateId: string }
  | { readonly kind: "embedded" };

/** Options passed to `expo-updates` to suppress its default white/blue-spinner reload screen. */
export interface OtaReloadScreenOptions {
  readonly backgroundColor?: string;
  readonly fade?: boolean;
  readonly spinner?: {
    readonly enabled?: boolean;
  };
}

/** The reload handle `expo-updates` exposes once an update is fetched. */
export interface OtaUpdateReloadSource {
  readonly reloadAsync: (options?: {
    readonly reloadScreenOptions?: OtaReloadScreenOptions;
  }) => Promise<void>;
}

export type OtaFetchResult = Awaited<ReturnType<OtaUpdateSource["fetchUpdateAsync"]>>;

/** Maps `fetchUpdateAsync`'s result to the `ReadyUpdate` a restart would launch. */
export const readyUpdateFromFetch = (fetched: OtaFetchResult): ReadyUpdate | undefined => {
  if (fetched.isRollBackToEmbedded) {
    return { kind: "embedded" } as const;
  }
  return fetched.isNew ? ({ kind: "update", updateId: fetched.manifest.id } as const) : undefined;
};

/** Brand-matched reload screen options with Expo's default spinner disabled. */
export const otaReloadScreenOptions = (
  scheme: "light" | "dark" = Appearance.getColorScheme() === "dark" ? "dark" : "light",
): OtaReloadScreenOptions => ({
  backgroundColor: scheme === "dark" ? brandColors.iconTile : brandColors.splashBackground,
  spinner: { enabled: false },
  fade: false,
});

/** Reloads the app into the fetched update without flashing Expo's default spinner screen. */
export const reloadIntoUpdate = (updates: OtaUpdateReloadSource) =>
  fromMobilePromise(() => updates.reloadAsync({ reloadScreenOptions: otaReloadScreenOptions() }));

/**
 * Asks the update server for a JS update and downloads it. Resolves what a
 * restart would launch once a new update is ready, and `undefined`
 * otherwise. `expo-updates` reports a rollback as no update available with
 * `isRollBackToEmbedded`; fetching it records the rollback, so the embedded
 * update launches on the next start instead of any downloaded one. An
 * offline device, a rejected signature or a disabled updates module only
 * skips this check.
 */
export const findReadyUpdate = (updates: OtaUpdateSource): Effect.Effect<ReadyUpdate | undefined> =>
  Effect.gen(function* () {
    const check = yield* fromMobilePromise(() => updates.checkForUpdateAsync());
    if (!(check.isAvailable || check.isRollBackToEmbedded)) {
      return;
    }
    const fetched = yield* fromMobilePromise(() => updates.fetchUpdateAsync());
    return readyUpdateFromFetch(fetched);
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Over-the-air update check failed", error).pipe(Effect.as(undefined)),
    ),
  );

export class RequiredOtaUnavailable extends Schema.TaggedError<
  RequiredOtaUnavailable,
  { readonly brand: unique symbol }
>()("RequiredOtaUnavailable", {}) {}

/**
 * Unlike `findReadyUpdate`, a failed check or download fails here. `undefined`
 * means the check and download succeeded but brought no update to launch
 * (nothing newer for this runtime, a rollback, or nothing new downloaded).
 */
const requiredReadyUpdate = Effect.fnUntraced(function* (
  updates: OtaUpdateSource,
  ready: ReadyUpdate | undefined,
) {
  if (ready?.kind === "update") return ready;
  const check = yield* fromMobilePromise(() => updates.checkForUpdateAsync());
  if (!check.isAvailable) return;
  const fetched = yield* fromMobilePromise(() => updates.fetchUpdateAsync());
  return readyUpdateFromFetch(fetched);
});

/**
 * Reloads into the update a JS requirement needs. Fails with
 * `RequiredOtaUnavailable` when a successful check and download bring no
 * update to launch; a failed check or download fails with its own error.
 */
export const reloadRequiredUpdate = Effect.fn("reloadRequiredUpdate")(function* (
  updates: OtaUpdateSource & OtaUpdateReloadSource,
  ready: ReadyUpdate | undefined,
) {
  const update = yield* requiredReadyUpdate(updates, ready);
  if (update?.kind !== "update") return yield* RequiredOtaUnavailable.make();
  yield* reloadIntoUpdate(updates);
});
