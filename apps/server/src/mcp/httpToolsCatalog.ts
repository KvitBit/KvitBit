import {
  ConfirmationRequired,
  ConfirmationToken,
  httpMcpToolName,
  IdempotencyKey,
  McpExpenseInput,
  McpFileTransfer,
  RevisionNumber,
  type Transfer,
  toolJsonSchema,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import type * as OpenApi from "effect/http-api/OpenApi";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { httpEndpointPolicies, httpOperations } from "./httpOperations";

const confirmationSchema = toolJsonSchema(ConfirmationRequired);
const confirmationTokenSchema = toolJsonSchema(ConfirmationToken);
const fileTransferSchema = toolJsonSchema(McpFileTransfer);

const transferNote = {
  download:
    "Returns a signed HTTPS link (no other credential, short expiry) that serves the file with GET.",
  upload:
    'Returns a signed HTTPS link (no other credential, short expiry) that accepts one multipart/form-data part named "file".',
} as const;

const jsonObjectSchema = (
  properties: Readonly<Record<string, OpenApi.OpenAPISpecParameter["schema"]>>,
  required: ReadonlyArray<string>,
) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const parameterSchema = (parameters: ReadonlyArray<OpenApi.OpenAPISpecParameter>) =>
  jsonObjectSchema(
    Rec.fromEntries(Arr.map(parameters, ({ name, schema }) => [name, schema] as const)),
    Arr.map(
      Arr.filter(parameters, ({ required }) => required),
      ({ name }) => name,
    ),
  );

const argumentGroup = (
  parameters: ReadonlyArray<OpenApi.OpenAPISpecParameter>,
  location: "path" | "query" | "header",
) =>
  Arr.filter(parameters, ({ in: source, name }) => source === location && name !== "workspaceId");

const acceptsHeader = (operation: OpenApi.OpenAPISpecOperation, name: string) =>
  Arr.some(operation.parameters, (param) => param.in === "header" && param.name === name);

const requestSchema = (operation: OpenApi.OpenAPISpecOperation) => {
  const params = argumentGroup(operation.parameters, "path");
  const query = argumentGroup(operation.parameters, "query");
  const payload =
    operation.operationId === "expenses.edit" || operation.operationId === "expenses.record"
      ? toolJsonSchema(McpExpenseInput)
      : operation.requestBody?.content["application/json"]?.schema;
  return {
    ...(!Arr.isReadonlyArrayEmpty(params) && { params: parameterSchema(params) }),
    ...(!Arr.isReadonlyArrayEmpty(query) && { query: parameterSchema(query) }),
    ...(payload !== undefined && { payload }),
  };
};

const responseSchema = (responses: OpenApi.OpenAPISpecResponses) => {
  const schemas = Arr.flatMap(Rec.toEntries(responses), ([status, response]) =>
    Str.startsWith("2")(status)
      ? [response.content?.["application/json"]?.schema ?? { type: "null" }]
      : [],
  );
  const [first] = schemas;
  return first !== undefined && schemas.length === 1 ? first : { anyOf: schemas };
};

const operationHasPrecondition = (operation: OpenApi.OpenAPISpecOperation) =>
  operation.responses[428] !== undefined;

export const generatedHttpTools = new Map(
  Arr.flatMap(Arr.fromIterable(httpOperations), ([operationId, entry]) => {
    const policy = httpEndpointPolicies.get(operationId);
    if (policy === undefined || !("action" in policy)) return [];
    const name = httpMcpToolName(operationId);
    const description = entry.operation.summary ?? operationId;
    const input = requestSchema(entry.operation);
    const required = Arr.filter(["params", "payload"] as const, (key) => input[key] !== undefined);
    const queryRequired = Arr.some(
      entry.operation.parameters,
      (param) => param.in === "query" && param.required,
    );
    const confirmed = policy.mode === "confirm";
    const acceptsRevision = acceptsHeader(entry.operation, "if-match");
    const requiresRevision = acceptsRevision && operationHasPrecondition(entry.operation);
    const acceptsRetryKey = !confirmed && acceptsHeader(entry.operation, "idempotency-key");
    const inputSchema = jsonObjectSchema(
      {
        ...input,
        ...(acceptsRevision && {
          expectedRevision: toolJsonSchema(RevisionNumber),
        }),
        ...(acceptsRetryKey && {
          idempotencyKey: toolJsonSchema(IdempotencyKey),
        }),
        ...(confirmed && {
          confirm: { const: true },
          confirmationToken: confirmationTokenSchema,
        }),
      },
      [
        ...required,
        ...(queryRequired ? ["query"] : []),
        ...(requiresRevision ? ["expectedRevision"] : []),
      ],
    );
    const { result, summary } = transferSchema(policy.transfer, entry.operation, description);
    const outputSchema = confirmed
      ? {
          type: "object",
          anyOf: [
            confirmationSchema,
            jsonObjectSchema({ _tag: { const: "Confirmed" }, result }, ["_tag", "result"]),
          ],
        }
      : jsonObjectSchema({ result }, ["result"]);
    return [
      [
        name,
        {
          ...entry,
          policy,
          acceptsRevision,
          requiresRevision,
          acceptsRetryKey,
          listing: {
            name,
            description: confirmed
              ? `${summary}. Call once for a preview, then repeat the same arguments with confirm: true and the confirmationToken after the user approves.`
              : summary,
            inputSchema,
            outputSchema,
            annotations: {
              readOnlyHint: policy.mode === "read",
              destructiveHint: confirmed,
              idempotentHint: confirmed || entry.method === "GET",
              openWorldHint: policy.openWorld === true,
            },
          },
        },
      ] as const,
    ];
  }),
);

const jsonObject = Schema.optionalKey(Schema.JsonObject);
export const HttpToolArgs = Schema.Struct({
  params: jsonObject,
  query: jsonObject,
  expectedRevision: Schema.optionalKey(RevisionNumber),
  idempotencyKey: Schema.optionalKey(IdempotencyKey),
  payload: Schema.optionalKey(Schema.Json),
  confirm: Schema.optionalKey(Schema.Literal(true)),
  confirmationToken: Schema.optionalKey(ConfirmationToken),
});
export type HttpToolArgs = typeof HttpToolArgs.Type;

/** Binary operations return a signed transfer link instead of the HTTP response body. */
function transferSchema(
  transfer: Transfer | undefined,
  operation: OpenApi.OpenAPISpecOperation,
  description: string,
) {
  return transfer === undefined
    ? { result: responseSchema(operation.responses), summary: description }
    : {
        result: fileTransferSchema,
        summary: `${description}. ${transferNote[transfer.direction]}`,
      };
}
