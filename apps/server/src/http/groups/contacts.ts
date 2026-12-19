/** `contacts` group handlers (http-mcp-contracts 3.5.4): one Contacts method per endpoint. */

import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Contacts, Sync, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Predicate from "effect/Predicate";
import { Analytics } from "../../runtime/analytics";
import {
  compact,
  conditionalList,
  requestOptions,
  requestWasReplayed,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";

export const ContactsGroupLive = HttpApiBuilder.group(
  Api,
  "contacts",
  Effect.fnUntraced(function* (handlers) {
    const contacts = yield* Contacts;
    const sync = yield* Sync;
    const analytics = yield* Analytics;
    const captureContactSaved = Effect.fn("captureContactSaved")(function* (
      workspaceId: WorkspaceId,
      mode: "created" | "updated",
    ) {
      const caller = yield* RequestCaller;
      if (caller._tag === "Member" && !(yield* requestWasReplayed)) {
        yield* analytics.capture({
          event: "contact_saved",
          userId: caller.userId,
          workspaceId,
          mode,
        });
      }
    });
    return handlers
      .handle("search", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.andThen(
            conditionalList(sync, caller, "contacts"),
            contacts.search(caller, compact(query)),
          ),
        ),
      )
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(contacts.get(caller, params.contactId), withRevisionTag),
        ),
      )
      .handle("create", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.tap(
            contacts.save(caller, payload, { ...requestOptions(headers), create: true }),
            (view) => {
              if (!Predicate.isString(view["id"])) return Effect.void;
              return setLocation(
                `${API_PREFIX}/workspaces/${params.workspaceId}/contacts/${view["id"]}`,
              );
            },
          ).pipe(
            Effect.tap(() => captureContactSaved(params.workspaceId, "created")),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            contacts.save(caller, { ...payload, id: params.contactId, expectedRevision }),
          ).pipe(
            Effect.tap(() => captureContactSaved(params.workspaceId, "updated")),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("fromIco", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(
            contacts.fromIco(
              caller,
              payload.ico,
              payload.role === undefined ? {} : { role: payload.role },
            ),
            withRevisionTag,
          ),
        ),
      )
      .handle("archive", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => contacts.archive(caller, params.contactId)),
      );
  }),
);
