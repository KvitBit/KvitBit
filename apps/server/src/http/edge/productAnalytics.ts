import type { Principal } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { ImportActivity } from "../../imports/coordinator";
import { Analytics } from "../../runtime/analytics";
import { type ProductAction, productActions } from "../../runtime/productActions";
import { requestWasReplayed } from "../conventions";

const actions = new Map<string, ProductAction>(Record.toEntries(productActions));
const isWorkspaceId = Schema.is(WorkspaceId);

export const captureOperation = Effect.fn("Analytics.captureOperation")(function* (
  key: string,
  principal: Principal,
  status: number,
) {
  const action = actions.get(key);
  if (action === undefined || status < 200 || status >= 300) return;
  if (key === "imports.execute" && !(yield* ImportActivity).committed) return;
  if (yield* requestWasReplayed) return;
  // Restoring a device, rotating tokens and signing out also use these routes.
  if (action === "push_device_registered" || action === "push_device_revoked") {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers["x-kvitbit-push-intent"] !== "user") return;
  }
  const route = yield* HttpRouter.RouteContext;
  const workspaceId = route.params["workspaceId"];
  if (workspaceId !== undefined && !isWorkspaceId(workspaceId)) return;
  const analytics = yield* Analytics;
  yield* analytics.capture({
    event: "product_action",
    action,
    userId: principal.userId,
    channel: principal.channel,
    workspaceId,
  });
});

export const captureWorkspaceOperation = Effect.fn("Analytics.captureWorkspaceOperation")(
  function* ({
    key,
    principal,
    workspaceId,
    status,
    analytics,
  }: {
    readonly key: string;
    readonly principal: Principal;
    readonly workspaceId: WorkspaceId;
    readonly status: number;
    readonly analytics: Analytics["Service"];
  }) {
    const action = actions.get(key);
    if (action === undefined || status < 200 || status >= 300) return;
    if (yield* requestWasReplayed) return;
    yield* analytics.capture({
      event: "product_action",
      action,
      userId: principal.userId,
      channel: principal.channel,
      workspaceId,
    });
  },
);
