/** `templates` group handlers (http-mcp-contracts 3.5.4): templates, recurring schedules, runs. */
import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Templates } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { compact, requestOptions, setLocation, withRevision } from "../conventions";

const createHandler = (templates: Templates["Service"]) =>
  HttpApiBuilder.handler(Api, "templates", "create", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      templates
        .save(caller, payload, requestOptions(headers))
        .pipe(
          Effect.tap((view) =>
            setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/templates/${view.id}`),
          ),
        ),
    ),
  );

const setScheduleHandler = (templates: Templates["Service"]) =>
  HttpApiBuilder.handler(Api, "templates", "setSchedule", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(headers["if-match"], (expectedRevision) =>
        templates.schedule(caller, params.templateId, payload, expectedRevision),
      ),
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
        Effect.flatMap(RequestCaller, (caller) => templates.get(caller, params.templateId)),
      )
      .handle("create", createHandler(templates))
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            templates.save(caller, { ...payload, id: params.templateId, expectedRevision }),
          ),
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
          ),
        ),
      )
      .handle("resume", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => templates.resume(caller, params.templateId)),
      )
      .handle("runs", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates.runs(caller, params.templateId, compact(query)),
        ),
      )
      .handle("use", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          templates
            .use(caller, params.templateId, payload, requestOptions(headers))
            .pipe(
              Effect.tap((view) =>
                setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/documents/${view.id}`),
              ),
            ),
        ),
      );
  }),
);
