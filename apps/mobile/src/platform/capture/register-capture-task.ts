import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { runBackgroundCaptureDrain } from "../../features/expenses/background-drain";
import { credentialsFor, makeApiRunner } from "../../runtime/api-client-runtime";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { legacyMarker } from "../legacy-storage";
import { BACKGROUND_CAPTURE_DRAIN_TASK } from "./background-drain";
import { currentBinding } from "./capture-binding";

export const registerCaptureTask = <E>(open: Effect.Effect<unknown, E, Scope.Scope>) => {
  // A cold Expo task has no React provider. Only reopen an already upgraded
  // runtime, leaving first activation to the LocalStore release gate.
  const drain = Effect.fn("Capture.background")(function* () {
    if (currentBinding() === undefined && (yield* legacyMarker) === "sealed") {
      yield* open;
    }
    return yield* fromMobilePromise(() =>
      runBackgroundCaptureDrain({
        createApi: (origin, token) => makeApiRunner(origin, credentialsFor(token), () => "en"),
      }),
    );
  });

  if (Platform.OS === "android" && !TaskManager.isTaskDefined(BACKGROUND_CAPTURE_DRAIN_TASK)) {
    TaskManager.defineTask(BACKGROUND_CAPTURE_DRAIN_TASK, () =>
      runMobileEffect(
        drain().pipe(
          Effect.scoped,
          Effect.map((outcome) =>
            outcome.status === "error"
              ? BackgroundTask.BackgroundTaskResult.Failed
              : BackgroundTask.BackgroundTaskResult.Success,
          ),
          Effect.orElseSucceed(() => BackgroundTask.BackgroundTaskResult.Failed),
        ),
      ),
    );
  }
};
