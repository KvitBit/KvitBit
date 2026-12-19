/** `workspace` group handlers (http-mcp-contracts 3.5.3): Issuing Entity, settings, bank accounts, numbering series and close. */

import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { requestOptions, setLocation, withRevision, withRevisionTag } from "../conventions";

const createBankAccountHandler = (workspaces: Workspaces["Service"]) =>
  HttpApiBuilder.handler(Api, "workspace", "createBankAccount", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      workspaces.saveBankAccount(caller, payload, requestOptions(headers)).pipe(
        Effect.tap((view) =>
          setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/bank-accounts/${view.id}`),
        ),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const createSeriesHandler = (workspaces: Workspaces["Service"]) =>
  HttpApiBuilder.handler(Api, "workspace", "createSeries", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      Effect.tap(workspaces.configureSeries(caller, payload, requestOptions(headers)), (view) =>
        setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/numbering-series/${view.id}`),
      ),
    ),
  );

export const WorkspaceGroupLive = HttpApiBuilder.group(
  Api,
  "workspace",
  Effect.fnUntraced(function* (handlers) {
    const workspaces = yield* Workspaces;
    return handlers
      .handle("current", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(workspaces.current(caller), withRevisionTag),
        ),
      )
      .handle("updateIssuingEntity", ({ headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            workspaces.updateIssuingEntity(caller, payload, expectedRevision),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("updateSettings", ({ headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            workspaces.updateSettings(caller, payload, expectedRevision),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("listBankAccounts", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(workspaces.current(caller), (view) => view.bankAccounts),
        ),
      )
      .handle("createBankAccount", createBankAccountHandler(workspaces))
      .handle("updateBankAccount", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            workspaces.saveBankAccount(caller, {
              ...payload,
              id: params.bankAccountId,
              expectedRevision,
            }),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("removeBankAccount", ({ params, headers, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            workspaces.removeBankAccount(
              caller,
              params.bankAccountId,
              query.replacement,
              expectedRevision,
            ),
          ),
        ),
      )
      .handle("listSeries", () => Effect.flatMap(RequestCaller, workspaces.listSeries))
      .handle("createSeries", createSeriesHandler(workspaces))
      .handle("updateSeries", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          workspaces.configureSeries(caller, { ...payload, id: params.seriesId }),
        ),
      )
      .handle("close", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) => workspaces.close(caller, payload.confirmName)),
      );
  }),
);
