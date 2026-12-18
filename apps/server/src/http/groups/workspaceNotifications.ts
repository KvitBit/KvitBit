/** `workspaceNotifications` group handlers (ADR-0011): own per-Workspace overrides. */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { WorkspaceAlertPreferences } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

export const WorkspaceNotificationsGroupLive = HttpApiBuilder.group(
  Api,
  "workspaceNotifications",
  Effect.fnUntraced(function* (handlers) {
    const prefs = yield* WorkspaceAlertPreferences;
    return handlers
      .handle("getPreferences", () =>
        RequestCaller.pipe(
          Effect.flatMap(prefs.get),
          Effect.map((preferences) => ({ preferences })),
        ),
      )
      .handle("updatePreferences", ({ payload }) =>
        RequestCaller.pipe(
          Effect.flatMap((caller) => prefs.set(caller, payload.preferences)),
          Effect.map((preferences) => ({ preferences })),
        ),
      );
  }),
);
