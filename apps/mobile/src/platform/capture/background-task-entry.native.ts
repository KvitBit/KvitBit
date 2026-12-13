import * as Effect from "effect/Effect";
import { fromMobilePromise } from "../../runtime/request-intent";
import { registerCaptureTask } from "./register-capture-task";

registerCaptureTask(
  fromMobilePromise(() => import("../../local/sqlite.native")).pipe(
    Effect.flatMap(({ openNativeDatabase }) => openNativeDatabase()),
  ),
);
