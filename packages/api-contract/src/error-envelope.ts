import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import * as Fn from "effect/Function";
import type * as OpenApi from "effect/http-api/OpenApi";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const fields = {
  code: Schema.String,
  message: Schema.String,
  hint: Schema.optional(Schema.String),
};

export const ApiErrorEnvelope = Schema.Struct({ _tag: Schema.String, ...fields });

const JsonObject = Schema.Record(Schema.String, Schema.Json);
type JsonObject = typeof JsonObject.Type;
const decodeObject = Fn.flow(
  Schema.decodeUnknownOption(JsonObject),
  Option.getOrElse((): JsonObject => ({})),
);
const isObject = Schema.is(JsonObject);
const isString = Schema.is(Schema.String);
const isJsonArray = Schema.is(Schema.Array(Schema.Json));
const object = (value: Schema.Json | undefined): JsonObject => (isObject(value) ? value : {});

const defaults = new Map<number, readonly [string, string, string?]>([
  [400, ["BadRequest", "The request is invalid.", "Check the request parameters and body."]],
  [401, ["Unauthorized", "Authentication is required.", "Supply a valid credential."]],
  [403, ["Forbidden", "You do not have permission to make this request."]],
  [404, ["RouteNotFound", "The requested resource was not found.", "Check the request URL."]],
  [
    405,
    [
      "MethodNotAllowed",
      "This method is not allowed for the resource.",
      "Use a method listed in the Allow header.",
    ],
  ],
  [
    406,
    [
      "NotAcceptable",
      "The requested response format is unsupported.",
      "Check the Accept header and protocol version.",
    ],
  ],
  [409, ["Conflict", "The request conflicts with the current resource state."]],
  [
    412,
    ["PreconditionFailed", "The request precondition failed.", "Reload the resource and retry."],
  ],
  [413, ["PayloadTooLarge", "The request body exceeds the allowed size."]],
  [
    415,
    [
      "UnsupportedMediaType",
      "The request media type is unsupported.",
      "Check the endpoint's accepted Content-Type.",
    ],
  ],
  [422, ["Invalid", "The request failed validation.", "Correct the invalid fields and retry."]],
  [
    426,
    ["UpgradeRequired", "This app version is no longer supported.", "Update the app and retry."],
  ],
  [
    428,
    [
      "PreconditionRequired",
      "The request requires a precondition.",
      "Send the current resource ETag in If-Match.",
    ],
  ],
  [429, ["RateLimited", "Too many requests.", "Wait as directed by the Retry-After header."]],
  [
    500,
    [
      "InternalError",
      "An unexpected server error occurred.",
      "Contact support with the request ID if the error persists.",
    ],
  ],
  [502, ["BadGateway", "An upstream service could not complete the request."]],
  [503, ["Unavailable", "The service is temporarily unavailable.", "Retry later."]],
]);

const nonEmptyString = (value: Schema.Json | undefined) =>
  isString(value) && Str.trim(value).length > 0 ? value : undefined;

interface ApiErrorBody extends JsonObject {
  readonly _tag: string;
  readonly code: string;
  readonly message: string;
}

export const makeApiErrorBody: {
  (payload: JsonObject | undefined): (status: number) => ApiErrorBody;
  (status: number, payload: JsonObject | undefined): ApiErrorBody;
} = Fn.dual(2, (status: number, payload: JsonObject = {}): ApiErrorBody => {
  const [tag, message, hint] = defaults.get(status) ?? ["RequestFailed", "The request failed."];
  const errorTag = nonEmptyString(payload["_tag"]) ?? tag;
  const { hint: suppliedHint, ...details } = payload;
  const resolution = nonEmptyString(suppliedHint) ?? hint;
  const error = {
    ...details,
    _tag: errorTag,
    code: nonEmptyString(payload["code"]) ?? errorTag,
    message: nonEmptyString(payload["message"]) ?? message,
  };
  return resolution === undefined ? error : { ...error, hint: resolution };
});

const componentPrefix = "#/components/schemas/";

const envelopeFor = (components: JsonObject, errorComponents: Record<string, Schema.Json>) => {
  const errorFields = decodeObject(Schema.toJsonSchemaDocument(Schema.Struct(fields)).schema);
  const envelope = (schema: Schema.Json | undefined): Schema.Json => {
    const shape = object(schema);
    const ref = shape["$ref"];
    if (isString(ref) && Str.startsWith(componentPrefix)(ref)) {
      const name = Str.slice(componentPrefix.length)(ref);
      const errorName = `${name}HttpError`;
      if (errorComponents[errorName] === undefined) {
        errorComponents[errorName] = envelope(components[name]);
      }
      return { $ref: `${componentPrefix}${errorName}` };
    }
    const variants = shape["anyOf"];
    if (isJsonArray(variants)) {
      return { ...shape, anyOf: Arr.map(variants, envelope) };
    }

    return {
      ...shape,
      properties: { ...object(shape["properties"]), ...object(errorFields["properties"]) },
      required: Arr.dedupe([
        ...(isJsonArray(shape["required"]) ? shape["required"] : []),
        "code",
        "message",
      ]),
    };
  };
  return envelope;
};

const UnsupportedMediaType = Schema.TaggedStruct("UnsupportedMediaType", fields);
export const UpgradeRequiredDetails = {
  minSupportedVersionCode: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  minSupportedJsApiVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reason: Schema.Literals(["native", "js"]),
};
const UpgradeRequired = Schema.TaggedStruct("UpgradeRequired", {
  ...fields,
  ...UpgradeRequiredDetails,
});
export const InternalErrorEnvelope = Schema.TaggedStruct("InternalError", {
  ...fields,
  requestId: Schema.String,
});

const transportError = (description: string, schema: Schema.Top) => ({
  description,
  content: {
    "application/json": { schema: decodeObject(Schema.toJsonSchemaDocument(schema).schema) },
  },
});

// Derived per call, not at module load: browsers import the contract for the typed client and
// never describe the API, so they skip deriving these JSON Schemas.
const transportErrors = () => ({
  unsupportedMediaType: transportError("Unsupported media type", UnsupportedMediaType),
  upgradeRequired: transportError("Upgrade required", UpgradeRequired),
  internalError: transportError("Internal server error", InternalErrorEnvelope),
});
type TransportErrors = ReturnType<typeof transportErrors>;

const quotaHeaders = {
  RateLimit: { $ref: "#/components/headers/RateLimit" },
  "RateLimit-Policy": { $ref: "#/components/headers/RateLimit-Policy" },
};

const responseHeaders = {
  RateLimit: {
    description:
      "Available requests (a) and seconds until the next capacity returns (w), when metered.",
    schema: { type: "string" },
  },
  "RateLimit-Policy": {
    description: "Request limit (q) and trailing window in seconds (w), when metered.",
    schema: { type: "string" },
  },
};

// The v1 compatibility policy freezes error statuses and shapes, including headers.
// Document existing edge behavior in error descriptions without changing typed failures.
const describeQuotaHeaders = (responses: JsonObject) =>
  Rec.map(responses, (response, status) => {
    const metadata = object(response);
    if (Number(status) < 400) {
      return { ...metadata, headers: { ...object(metadata["headers"]), ...quotaHeaders } };
    }
    const detail =
      status === "429"
        ? "RateLimit and RateLimit-Policy identify the exhausted quota. Retry-After gives the wait in seconds."
        : "RateLimit and RateLimit-Policy may be present if the request was metered.";
    return { ...metadata, description: `${metadata["description"] ?? ""} ${detail}` };
  });

const operationErrors = (
  responses: JsonObject,
  envelope: (schema: Schema.Json | undefined) => Schema.Json,
) => {
  const result = { ...responses };
  for (const [status, response] of Rec.toEntries(responses)) {
    if (Number(status) < 400 || Number(status) >= 600) continue;
    const metadata = object(response);
    const media = object(object(metadata["content"])["application/json"]);
    result[status] = {
      ...metadata,
      content: { "application/json": { schema: envelope(media["schema"]) } },
    };
  }
  return result;
};

const describeOperation = (
  value: Schema.Json,
  envelope: (schema: Schema.Json | undefined) => Schema.Json,
  transport: TransportErrors,
  isPublicConfig: boolean,
) => {
  const operation = object(value);
  if (operation["responses"] === undefined) return value;
  const responses = operationErrors(object(operation["responses"]), envelope);
  if (operation["requestBody"] !== undefined) responses[415] ??= transport.unsupportedMediaType;
  responses[500] ??= transport.internalError;
  // Config is metered by the public metadata middleware outside the typed handler.
  const described: Record<string, Schema.Json> =
    isPublicConfig || responses[429] !== undefined ? describeQuotaHeaders(responses) : responses;
  // Mobile version checks always precede metering.
  if (!isPublicConfig) described[426] ??= transport.upgradeRequired;
  return { ...operation, responses: described };
};

/** Describe the final HTTP responses, after the server adds the error envelope. */
export const describeApiErrors: Context.Service.Shape<typeof OpenApi.Transform> = (spec) => {
  const components = decodeObject(spec["components"]);
  const schemas = object(components["schemas"]);
  const errorComponents: Record<string, Schema.Json> = {};
  const envelope = envelopeFor(schemas, errorComponents);
  const transport = transportErrors();
  const paths = Rec.map(decodeObject(spec["paths"]), (item, path) => {
    const isPublicConfig = path === "/api/v1/config";
    return Rec.map(object(item), (value, key) =>
      key === "x-oai-additionalOperations"
        ? Rec.map(object(value), (operation) =>
            describeOperation(operation, envelope, transport, isPublicConfig),
          )
        : describeOperation(value, envelope, transport, isPublicConfig),
    );
  });
  return {
    ...spec,
    paths,
    components: {
      ...components,
      headers: { ...object(components["headers"]), ...responseHeaders },
      schemas: { ...schemas, ...errorComponents },
    },
  };
};
