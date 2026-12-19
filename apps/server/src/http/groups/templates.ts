/** `templates` group handlers (http-mcp-contracts 3.5.4): templates, recurring schedules, runs. */
import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Templates } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Predicate from "effect/Predicate";
import {
  compact,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";
import { jsonizeDocumentView } from "./documents/jsonize";
import { jsonizeTemplate } from "./records/json";

export const TemplatesGroupLive = HttpApiBuilder.group(
  Api,
  "templates",
  Effect.fnUntraced(function* (handlers) {
    const templates = yield* Templates;
    return handlers
      .handle("list", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(templates.list(caller), Arr.map(jsonizeTemplate)),
        ),
      )
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates
            .get(caller, params.templateId)
            .pipe(Effect.map(jsonizeTemplate), Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("create", createHandler(templates))
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            Effect.map(
              templates.save(caller, { ...payload, id: params.templateId, expectedRevision }),
              jsonizeTemplate,
            ),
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
            Effect.map(
              templates.schedule(caller, params.templateId, null, expectedRevision),
              jsonizeTemplate,
            ),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("resume", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates
            .resume(caller, params.templateId)
            .pipe(Effect.map(jsonizeTemplate), Effect.flatMap(withRevisionTag)),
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
            Effect.map(jsonizeDocumentView),
            Effect.tap((view) =>
              setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/documents/${view.id}`),
            ),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      );
  }),
);

function createHandler(templates: Templates["Service"]) {
  return HttpApiBuilder.handler(Api, "templates", "create", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      templates.save(caller, payload, { ...requestOptions(headers), create: true }).pipe(
        Effect.map(jsonizeTemplate),
        Effect.tap((view) => {
          if (!Predicate.isString(view["id"])) return Effect.void;
          return setLocation(
            `${API_PREFIX}/workspaces/${params.workspaceId}/templates/${view["id"]}`,
          );
        }),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );
}

function setScheduleHandler(templates: Templates["Service"]) {
  return HttpApiBuilder.handler(Api, "templates", "setSchedule", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(headers["if-match"], (expectedRevision) =>
        Effect.map(
          templates.schedule(caller, params.templateId, payload, expectedRevision),
          jsonizeTemplate,
        ),
      ).pipe(Effect.flatMap(withRevisionTag)),
    ),
  );
}
