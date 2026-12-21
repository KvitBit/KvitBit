import { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Str from "effect/String";

const fields = {
  code: Schema.String,
  message: Schema.String,
  hint: Schema.optionalKey(Schema.String),
};

export const ApiErrorEnvelope = Schema.Struct({ _tag: Schema.String, ...fields });

const JsonObject = Schema.Record(Schema.String, Schema.Json);
type JsonObject = typeof JsonObject.Type;
const isString = Schema.is(Schema.String);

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

export const UpgradeRequiredDetails = {
  minSupportedVersionCode: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  minSupportedJsApiVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reason: Schema.Literals(["native", "js"]),
};

export const InternalErrorEnvelope = Schema.TaggedStruct("InternalError", {
  ...fields,
  requestId: Schema.String,
});

const requiredEnvelopeField = (fallback: string) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transformOptional((input) =>
        Option.isSome(input) ? input : Option.some(fallback),
      ),
      encode: SchemaGetter.passthrough(),
    }),
  );

/** Wire envelope fields (`code`, `message`, optional `hint`) attached to every HTTP API error schema. */
export const apiErrorFields = ({
  tag,
  status,
}: {
  readonly tag: string;
  readonly status: number;
}) => {
  const [, message] = defaults.get(status) ?? ["RequestFailed", "The request failed."];
  return {
    code: requiredEnvelopeField(tag),
    message: requiredEnvelopeField(message),
    hint: Schema.optionalKey(Schema.String),
  };
};

interface EnvelopeValues {
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

/**
 * Wraps a domain or edge error class so `HttpApiBuilder` emits the canonical `{ _tag, code,
 * message, hint?, ...fields }` wire envelope directly, `HttpApiClient` decodes it back into the
 * error class, and `OpenApi.fromApi` emits the envelope natively without AST patching.
 */
export const apiErrorEnvelope = <S extends Schema.Top, W extends Schema.Top>(options: {
  readonly tag: string;
  readonly status: number;
  readonly schema: S;
  readonly wire: W;
  readonly decode: (wire: W["Type"]) => S["Type"];
  readonly encode: (error: S["Type"], envelope: EnvelopeValues) => W["Type"];
  readonly description?: string;
}) => {
  const [, message, hint] = defaults.get(options.status) ?? [
    "RequestFailed",
    "The request failed.",
  ];
  const envelope: EnvelopeValues =
    hint === undefined ? { code: options.tag, message } : { code: options.tag, message, hint };
  const annotated = options.wire.annotate({
    identifier: `${options.tag}HttpError`,
    ...(options.description !== undefined ? { description: options.description } : undefined),
  });
  return annotated.pipe(
    Schema.decodeTo(
      Schema.toType(options.schema),
      SchemaTransformation.transform({
        decode: options.decode,
        encode: (error) => options.encode(error, envelope),
      }),
    ),
    HttpApiSchema.status(options.status),
  );
};

export const NotFoundHttpError = apiErrorEnvelope({
  tag: "NotFound",
  status: 404,
  schema: NotFound,
  wire: Schema.Struct({ ...NotFound.fields, ...apiErrorFields({ tag: "NotFound", status: 404 }) }),
  decode: ({ entity, id }) => NotFound.make({ entity, id }),
  encode: (error, envelope) => ({
    _tag: error._tag,
    entity: error.entity,
    id: error.id,
    ...envelope,
  }),
});

export const ForbiddenHttpError = apiErrorEnvelope({
  tag: "Forbidden",
  status: 403,
  schema: Forbidden,
  wire: Schema.Struct({
    ...Forbidden.fields,
    ...apiErrorFields({ tag: "Forbidden", status: 403 }),
  }),
  decode: ({ action }) => Forbidden.make({ action }),
  encode: (error, envelope) => ({ _tag: error._tag, action: error.action, ...envelope }),
});

export const InvalidHttpError = apiErrorEnvelope({
  tag: "Invalid",
  status: 422,
  schema: Invalid,
  wire: Schema.Struct({ ...Invalid.fields, ...apiErrorFields({ tag: "Invalid", status: 422 }) }),
  decode: ({ issues }) => Invalid.make({ issues }),
  encode: (error, envelope) => ({ _tag: error._tag, issues: error.issues, ...envelope }),
});

export const ConflictHttpError = apiErrorEnvelope({
  tag: "Conflict",
  status: 409,
  schema: Conflict,
  wire: Schema.Struct({ ...Conflict.fields, ...apiErrorFields({ tag: "Conflict", status: 409 }) }),
  decode: ({ reason, currentRevision, detail }) =>
    Conflict.make({
      reason,
      ...(currentRevision !== undefined ? { currentRevision } : undefined),
      ...(detail !== undefined ? { detail } : undefined),
    }),
  encode: (error, envelope) => ({
    _tag: error._tag,
    reason: error.reason,
    ...(error.currentRevision !== undefined
      ? { currentRevision: error.currentRevision }
      : undefined),
    ...(error.detail !== undefined ? { detail: error.detail } : undefined),
    ...envelope,
  }),
});

export const UnavailableHttpError = apiErrorEnvelope({
  tag: "Unavailable",
  status: 503,
  schema: Unavailable,
  wire: Schema.Struct({
    ...Unavailable.fields,
    ...apiErrorFields({ tag: "Unavailable", status: 503 }),
  }),
  decode: ({ dependency, retryAfterSeconds }) =>
    Unavailable.make({
      dependency,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined),
    }),
  encode: (error, envelope) => ({
    _tag: error._tag,
    dependency: error.dependency,
    ...(error.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : undefined),
    ...envelope,
  }),
});
