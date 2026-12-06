import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import { forkMobileEffect } from "../runtime/request-intent";
import type { NativeReleaseCheck } from "./native-release";
import type { OtaUpdateSource, ReadyUpdate } from "./ota-update";
import {
  planUpdateCheck,
  runUpdateCheck,
  scheduleUpdateChecks,
  type UpdateCheckPlan,
} from "./update-check";
/**
 * Starts the update checks this app session runs: a native APK release check
 * on launch, and both OTA and native release checks on each return to the
 * foreground once the interval has passed. Returns the function that stops
 * the checks.
 */
export const startUpdateChecks = ({
  platform,
  updates,
  dev,
  installedBuildVersion,
  latestReleaseUrl,
  appState,
  now,
  onReadyUpdate,
  onNativeRelease,
  httpClientLayer,
}: {
  readonly platform: string;
  readonly updates: OtaUpdateSource & { readonly isEnabled: boolean };
  readonly dev: boolean;
  readonly installedBuildVersion: string | null;
  readonly latestReleaseUrl: string;
  readonly appState: Parameters<typeof scheduleUpdateChecks>[0]["appState"];
  readonly now: () => number;
  readonly onReadyUpdate: (found: ReadyUpdate | undefined) => void;
  readonly onNativeRelease: (check: NativeReleaseCheck) => void;
  readonly httpClientLayer?: typeof FetchHttpClient.layer;
}): (() => void) => {
  const plan = planUpdateCheck({
    platform,
    otaUpdatesEnabled: updates.isEnabled,
    dev,
  });
  if (!(plan.otaUpdate || plan.nativeRelease)) {
    return () => undefined;
  }
  return scheduleUpdateChecks({
    plan,
    appState,
    now,
    check: (checks: UpdateCheckPlan) =>
      runInBackground(
        runUpdateCheck({
          plan: checks,
          updates,
          installedBuildVersion,
          latestReleaseUrl,
          onReadyUpdate,
          onNativeRelease,
        }),
        httpClientLayer,
      ),
  });
};

// The one runtime edge for update work: it runs in the background and never
// reports a failure to the user.
function runInBackground<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  httpClientLayer = FetchHttpClient.layer,
): void {
  forkMobileEffect(
    effect.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Update work failed", cause)),
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(httpClientLayer),
    ),
  );
}
