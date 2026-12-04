import { Api } from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import type { Action, MemberCaller } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

export { httpEndpointPolicies } from "@kvitbit/api-contract";

const spec = OpenApi.fromApi(Api, { referencePolicy: () => undefined });
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

export const httpOperations = new Map(
  Arr.flatMap(Rec.toEntries(spec.paths), ([path, item]) =>
    Arr.flatMap(methods, (method) => {
      const operation = item[method];
      return operation === undefined
        ? []
        : [[operation.operationId, { path, method: Str.toUpperCase(method), operation }] as const];
    }),
  ),
);

export const httpEndpointSchemas = new Map<string, HttpApiEndpoint.Top>();
HttpApi.reflect(Api, {
  onGroup: () => undefined,
  onEndpoint: ({ group, endpoint }) => {
    httpEndpointSchemas.set(`${group.identifier}.${endpoint.identifier}`, endpoint);
  },
});

/** Whether a tool's policy lists and admits `caller`; handlers still check derived actions. */
export const policyAdmits = ({
  caller,
  policy,
}: {
  readonly caller: MemberCaller;
  readonly policy: { readonly action: Action; readonly anyOf?: ReadonlyArray<Action> | undefined };
}) => Arr.some([policy.action, ...(policy.anyOf ?? [])], (action) => can(caller, action));
