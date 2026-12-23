import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { runBackgroundCaptureDrain } from "../../features/expenses/background-drain";
import { makeCaptureQueue } from "../../features/expenses/capture-queue";
import { credentialsFor, makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { BACKGROUND_CAPTURE_DRAIN_TASK } from "./background-drain";
import type { CaptureBinding } from "./capture-binding";
import { removeReceiptBytes, saveReceiptBytes } from "./receipt-files";

export const registerCaptureTask = <E>(
  open: Effect.Effect<{ readonly capture: CaptureBinding }, E, Scope.Scope>,
) => {
  // A cold Expo background task has no React provider, so open native SQLite directly.
  const drain = Effect.fn("Capture.background")(function* () {
    const { capture } = yield* open;
    const queue = makeCaptureQueue({
      storage: capture.storage,
      saveBytes: saveReceiptBytes,
      removeBytes: removeReceiptBytes,
    });
    return yield* fromMobilePromise(() =>
      runBackgroundCaptureDrain({
        queue,
        createApi: (origin, token, userId) =>
          makeSessionApiRunner({
            origin,
            credentials: credentialsFor(token),
            acceptLanguage: () => "en",
            userId,
          }),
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
