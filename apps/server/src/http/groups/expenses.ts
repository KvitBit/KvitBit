/**
 * `expenses` group handlers (http-mcp-contracts 3.4 & 3.5.4): CRUD, streamed multipart
 * attachment upload, download, and detach.
 */

import { API_PREFIX, Api, ATTACHMENT_MAX_BYTES, RequestCaller } from "@kvitbit/api-contract";
import { Expenses, Sync } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Predicate from "effect/Predicate";
import { Analytics } from "../../runtime/analytics";
import {
  compact,
  conditionalList,
  downloadResponse,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";
import { streamSingleFile } from "./records/multipart";

const attachHandler = (expenses: Expenses["Service"], analytics: Analytics["Service"]) =>
  HttpApiBuilder.handler(Api, "expenses", "attach", ({ params, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      Effect.tap(
        streamSingleFile(payload, ATTACHMENT_MAX_BYTES, (file) =>
          expenses.attach(caller, params.expenseId, file),
        ),
        (view) => {
          if (!(Predicate.hasProperty(view, "id") && Predicate.isString(view.id)))
            return Effect.void;
          return setLocation(
            `${API_PREFIX}/workspaces/${params.workspaceId}/expenses/${params.expenseId}/attachments/${view.id}`,
          );
        },
      ).pipe(
        Effect.tap(
          Effect.fn("Analytics.captureReceipt")(function* () {
            if (caller._tag === "Member") {
              yield* analytics.capture({
                event: "expense_receipt_uploaded",
                userId: caller.userId,
                workspaceId: params.workspaceId,
              });
            }
          }),
        ),
      ),
    ),
  );

export const ExpensesGroupLive = HttpApiBuilder.group(
  Api,
  "expenses",
  Effect.fnUntraced(function* (handlers) {
    const expenses = yield* Expenses;
    const analytics = yield* Analytics;
    const sync = yield* Sync;
    return handlers
      .handle("list", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.andThen(
            conditionalList(sync, caller, "expenses"),
            expenses.list(caller, compact(query)),
          ),
        ),
      )
      .handle("record", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          expenses.record(caller, payload, requestOptions(headers)).pipe(
            Effect.tap((view) => {
              if (!Predicate.isString(view["id"])) return Effect.void;
              return setLocation(
                `${API_PREFIX}/workspaces/${params.workspaceId}/expenses/${view["id"]}`,
              );
            }),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(expenses.get(caller, params.expenseId), withRevisionTag),
        ),
      )
      .handle("edit", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            expenses.edit(caller, params.expenseId, payload, expectedRevision),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("remove", ({ params, headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            expenses.remove(caller, params.expenseId, expectedRevision),
          ),
        ),
      )
      .handle("attach", attachHandler(expenses, analytics))
      .handle("attachment", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            expenses.attachment(caller, params.expenseId, params.attachmentId),
            downloadResponse({ disposition: query.disposition }),
          ),
        ),
      )
      .handle("detach", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          expenses.detach(caller, params.expenseId, params.attachmentId),
        ),
      );
  }),
);
