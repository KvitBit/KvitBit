import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { RemotePushEvent } from "../../local/ports";
import { toUiError, UiError } from "../errors";
import type { KvitbitApiClient } from "./client";

const events = {
  change: "Nudge",
  heartbeat: "Heartbeat",
  reconnect: "Reconnect",
  unauthorized: "Unauthorized",
  access_lost: "AccessLost",
} as const;

/** A fresh request for each subscription. The generated client owns authentication and SSE framing. */
export const subscribeChangesWith =
  (api: KvitbitApiClient) =>
  (workspaceId: string, cursor: string | null): Stream.Stream<RemotePushEvent, UiError> =>
    Schema.decodeEffect(WorkspaceId)(workspaceId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Change feed workspace id did not decode", error).pipe(
          Effect.andThen(Effect.fail(UiError.unexpected())),
        ),
      ),
      Effect.flatMap((id) =>
        api.sync
          .subscribeChanges({
            params: { workspaceId: id },
            query: cursor === null ? {} : { cursor },
          })
          .pipe(Effect.mapError(toUiError)),
      ),
      Effect.map((stream) =>
        stream.pipe(
          Stream.map(({ event }) => ({ _tag: events[event] })),
          Stream.mapError(toUiError),
        ),
      ),
      Stream.unwrap,
    );
