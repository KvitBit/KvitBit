/** `myWorkspaces` group handlers (http-mcp-contracts 3.5.2): list and create workspaces for the signed-in account. */
import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { WorkspaceId, Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Analytics } from "../../runtime/analytics";
import { requestOptions, requestWasReplayed, setLocation, withRevisionTag } from "../conventions";

const decodeWorkspaceId = Schema.decodeUnknownOption(WorkspaceId);

export const MyWorkspacesGroupLive = HttpApiBuilder.group(
  Api,
  "myWorkspaces",
  Effect.fnUntraced(function* (handlers) {
    const workspaces = yield* Workspaces;
    const analytics = yield* Analytics;
    return handlers
      .handle("listMine", () => Effect.flatMap(RequestCaller, workspaces.listMine))
      .handle(
        "create",
        Effect.fnUntraced(function* ({ headers, payload }) {
          const caller = yield* RequestCaller;
          const member = yield* workspaces.create(caller, payload, requestOptions(headers));
          const view = yield* workspaces.current(member);
          yield* setLocation(`${API_PREFIX}/workspaces/${member.workspaceId}`);
          if (!(yield* requestWasReplayed)) {
            yield* analytics.capture({
              event: "workspace_created",
              userId: member.userId,
              workspaceId: member.workspaceId,
            });
          }
          return yield* withRevisionTag(view);
        }),
      )
      .handle(
        "provision",
        Effect.fnUntraced(function* ({ headers, payload }) {
          const caller = yield* RequestCaller;
          const view = yield* workspaces.provision(caller, payload, requestOptions(headers));
          const workspaceId = decodeWorkspaceId(view["id"]);
          if (Option.isSome(workspaceId)) {
            yield* setLocation(`${API_PREFIX}/workspaces/${workspaceId.value}`);
            if (caller._tag === "Account" && !(yield* requestWasReplayed)) {
              yield* analytics.capture({
                event: "workspace_created",
                userId: caller.userId,
                workspaceId: workspaceId.value,
              });
            }
          }
          return yield* withRevisionTag(view);
        }),
      );
  }),
);
