import { CurrentPrincipal, RequestCaller, type SyncEvent } from "@kvitbit/api-contract";
import { Sync, type WorkspaceId, Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Stream from "effect/Stream";
import { PrincipalResolver } from "../../auth/PrincipalResolver";
import type { Subscription } from "../../runtime/syncBroadcaster";
import { HttpConfig } from "../config";
import { enterWorkspace, principalCaller } from "../edge/middleware";
import { headersRequest } from "../edge/request";

type EventName = typeof SyncEvent.Type.event;

export const recheckFactory = Effect.gen(function* () {
  const config = yield* HttpConfig;
  const resolver = yield* PrincipalResolver;
  const workspaces = yield* Workspaces;
  const sync = yield* Sync;
  return Effect.fnUntraced(function* (workspace: WorkspaceId) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const initial = yield* CurrentPrincipal;
    const caller = yield* RequestCaller;
    const check: Effect.Effect<EventName> = Effect.gen(function* () {
      const principal = yield* resolver.fromApiRequest(headersRequest(request, config.appOrigin));
      if (principal.userId !== initial.userId) return "unauthorized" as const;
      const member = yield* enterWorkspace(
        workspaces,
        principalCaller(principal),
        principal,
        workspace,
      );
      yield* sync.changes(member, { limit: 0 });
      // A new collection mask invalidates the client's cursor even without a data write.
      if (
        caller._tag !== "Member" ||
        caller.role !== member.role ||
        !Equal.equals(caller.scopes, member.scopes)
      ) {
        return "reconnect" as const;
      }
      return "heartbeat" as const;
    }).pipe(
      Effect.catchTags({
        Unauthorized: () => Effect.succeed("unauthorized" as const),
        NotFound: () => Effect.succeed("access_lost" as const),
        Forbidden: () => Effect.succeed("access_lost" as const),
        Invalid: () => Effect.succeed("reconnect" as const),
        Unavailable: () => Effect.succeed("reconnect" as const),
      }),
    );
    return { check };
  });
});

export const changeStream = ({
  subscription,
  catchUp,
  check,
}: {
  subscription: Subscription;
  catchUp: boolean;
  check: Effect.Effect<EventName>;
}) => {
  const ticks = Stream.tick("20 seconds").pipe(
    Stream.zipWithIndex,
    Stream.mapEffect(
      Effect.fnUntraced(function* ([, index]): Effect.fn.Return<EventName> {
        if (!(yield* subscription.connected)) return "reconnect";
        if (index === 0) return catchUp ? "change" : "heartbeat";
        if (index % 3 === 0) return yield* check;
        return "heartbeat";
      }),
    ),
  );
  const deadline = Stream.fromEffect(
    Effect.sleep("240 seconds").pipe(Effect.as("reconnect" as const)),
  );
  return Stream.fromQueue(subscription.changes).pipe(
    Stream.merge(ticks),
    Stream.merge(deadline),
    Stream.takeUntil((event) => event !== "change" && event !== "heartbeat"),
    Stream.map((event) => ({ event, data: "{}" as const })),
  );
};
