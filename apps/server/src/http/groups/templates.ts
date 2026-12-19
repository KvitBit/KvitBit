/** `templates` group handlers (http-mcp-contracts 3.5.4): templates, recurring schedules, runs. */
import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Templates } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  compact,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";

const createHandler = (templates: Templates["Service"]) =>
  HttpApiBuilder.handler(Api, "templates", "create", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      templates.save(caller, payload, { ...requestOptions(headers), create: true }).pipe(
        Effect.tap((view) =>
          setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/templates/${view.id}`),
        ),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const setScheduleHandler = (templates: Templates["Service"]) =>
  HttpApiBuilder.handler(Api, "templates", "setSchedule", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(headers["if-match"], (expectedRevision) =>
        templates.schedule(caller, params.templateId, payload, expectedRevision),
      ).pipe(Effect.flatMap(withRevisionTag)),
    ),
  );

export const TemplatesGroupLive = HttpApiBuilder.group(
  Api,
  "templates",
  Effect.fnUntraced(function* (handlers) {
    const templates = yield* Templates;
    return handlers
      .handle("list", () => Effect.flatMap(RequestCaller, templates.list))
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(templates.get(caller, params.templateId), withRevisionTag),
        ),
      )
      .handle("create", createHandler(templates))
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            templates.save(caller, { ...payload, id: params.templateId, expectedRevision }),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("archive", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => templates.archive(caller, params.templateId)),
      )
      .handle("setSchedule", setScheduleHandler(templates))
      .handle("removeSchedule", ({ params, headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            templates.schedule(caller, params.templateId, null, expectedRevision),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("resume", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(templates.resume(caller, params.templateId), withRevisionTag),
        ),
      )
      .handle("runs", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates.runs(caller, params.templateId, compact(query)),
        ),
      )
      .handle("previewUse", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates.previewUse(caller, params.templateId, payload),
        ),
      )
      .handle("use", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates.use(caller, params.templateId, payload, requestOptions(headers)).pipe(
            Effect.tap((view) =>
              setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/documents/${view.id}`),
            ),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      );
  }),
);
