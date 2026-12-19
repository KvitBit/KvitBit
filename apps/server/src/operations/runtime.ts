import {
  makeApiErrorBody,
  type PayloadTooLarge,
  PreconditionFailed,
  PreconditionRequired,
  type RateLimited,
  type Unauthorized,
} from "@kvitbit/api-contract";
import {
  Conflict,
  type CoreError,
  Invalid,
  type Issue,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { RequestOutcome } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Multipart from "effect/http/Multipart";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaIssue from "effect/SchemaIssue";
import type * as Stream from "effect/Stream";
import { httpEndpointSchemas } from "../mcp/httpOperations";
import {
  type DownloadCallInput,
  HttpToolFailure,
  type OperationCallInput,
  type UploadCallInput,
} from "./types";

export const WorkspaceParams = { workspaceId: WorkspaceId };

export type OperationError =
  | CoreError
  | Unauthorized
  | PreconditionFailed
  | PreconditionRequired
  | PayloadTooLarge
  | RateLimited;

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
const decodeJson = Schema.decodeUnknownEffect(Schema.Json);
const encodeInvalidJson = Schema.encodeEffect(Schema.toCodecJson(Invalid));

const toSegment = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
  const key = Predicate.isObject(segment) ? segment.key : segment;
  return Predicate.isNumber(key) ? key : String(key);
};

const schemaErrorToInvalid = (error: Schema.SchemaError): Invalid => {
  const formatted = formatIssues(error.issue).issues;
  const issues: Array<Issue> = Arr.map(formatted, (entry) => ({
    path: Arr.map(entry.path ?? [], toSegment),
    code: "request.malformed",
  }));
  const [first, ...rest] = issues;
  return Invalid.make({ issues: [first ?? { path: [], code: "request.malformed" }, ...rest] });
};

/** Applies the optimistic-concurrency rule without requiring an HTTP header wrapper. */
export const withRevisionValue = Effect.fnUntraced(function* <A, E, R>(
  expectedRevision: number | undefined,
  run: (expectedRevision: number) => Effect.Effect<A, E, R>,
) {
  if (expectedRevision === undefined) return yield* PreconditionRequired.make({});
  const isConflict = Schema.is(Conflict);
  return yield* run(expectedRevision).pipe(
    Effect.catchFilter(
      (error) =>
        isConflict(error) && error.reason === "revision_changed"
          ? Result.succeed(error)
          : Result.fail(error),
      (error) =>
        Effect.fail(PreconditionFailed.make({ currentRevision: error.currentRevision ?? null })),
    ),
  );
});

const errorStatusOf = (error: OperationError): number => {
  switch (error._tag) {
    case "Unauthorized":
      return 401;
    case "Forbidden":
      return 403;
    case "NotFound":
      return 404;
    case "Conflict":
      return 409;
    case "PreconditionFailed":
      return 412;
    case "PayloadTooLarge":
      return 413;
    case "Invalid":
      return 422;
    case "PreconditionRequired":
      return 428;
    case "RateLimited":
      return 429;
    case "Unavailable":
      return 503;
  }
};

const errorFieldsOf = Effect.fnUntraced(function* (error: OperationError) {
  switch (error._tag) {
    case "Invalid": {
      const encoded = yield* encodeInvalidJson(error).pipe(Effect.orDie);
      return Schema.is(Schema.JsonObject)(encoded) ? encoded : { _tag: "Invalid" };
    }
    case "Unauthorized":
      return { _tag: error._tag, reason: error.reason };
    case "Forbidden":
      return { _tag: error._tag, action: error.action };
    case "NotFound":
      return { _tag: error._tag, entity: error.entity, id: error.id };
    case "Conflict":
      return Rec.filter(
        {
          _tag: error._tag,
          reason: error.reason,
          detail: error.detail,
          currentRevision: error.currentRevision,
        },
        Predicate.isNotUndefined,
      );
    case "PreconditionFailed":
      return { _tag: error._tag, currentRevision: error.currentRevision };
    case "PayloadTooLarge":
      return { _tag: error._tag, limitBytes: error.limitBytes };
    case "PreconditionRequired":
      return { _tag: error._tag };
    case "RateLimited":
      return { _tag: error._tag, retryAfterSeconds: error.retryAfterSeconds };
    case "Unavailable":
      return Rec.filter(
        {
          _tag: error._tag,
          dependency: error.dependency,
          retryAfterSeconds: error.retryAfterSeconds,
        },
        Predicate.isNotUndefined,
      );
  }
});

/** Encodes a typed core/edge error into the canonical `HttpToolFailure` envelope. */
export const encodeOperationError = Effect.fnUntraced(function* (error: OperationError) {
  const status = errorStatusOf(error);
  const fields = yield* errorFieldsOf(error);
  return HttpToolFailure.make({ status, body: makeApiErrorBody(status, fields) });
});

export const responseError = () =>
  HttpToolFailure.make({ status: 500, body: { message: "Invalid API response" } });

const failOperationError = (error: OperationError) =>
  encodeOperationError(error).pipe(Effect.flatMap(Effect.fail));

export const decodeParams = <S extends Schema.Top>({
  schema,
  params,
}: {
  readonly schema: S;
  readonly params: Readonly<Record<string, string>>;
}): Effect.Effect<S["Type"], Invalid> =>
  Schema.decodeEffect(Schema.make<Schema.Codec<S["Type"], unknown>>(schema.ast), {
    onExcessProperty: "error",
  })(params).pipe(Effect.mapError(schemaErrorToInvalid));

export const decodeQuery = <S extends Schema.Top>({
  schema,
  query,
}: {
  readonly schema: S;
  readonly query: Readonly<Record<string, Schema.Json>>;
}): Effect.Effect<S["Type"], Invalid> => {
  const stringified = Rec.map(query, (value) =>
    Arr.isArray(value) ? Arr.map(value, String) : String(value),
  );
  return Schema.decodeEffect(
    Schema.make<Schema.Codec<S["Type"], unknown>>(Schema.toCodecArrayFromSingle(schema).ast),
    { onExcessProperty: "error" },
  )(stringified).pipe(Effect.mapError(schemaErrorToInvalid));
};

export const decodePayload = <S extends Schema.Top>({
  schema,
  payload,
}: {
  readonly schema: S;
  readonly payload: Schema.Json | undefined;
}): Effect.Effect<S["Type"], Invalid> =>
  Schema.decodeEffect(
    Schema.make<Schema.Codec<S["Type"], unknown>>(Schema.toCodecJson(schema).ast),
    { onExcessProperty: "error" },
  )(payload).pipe(Effect.mapError(schemaErrorToInvalid));

const primarySuccess = (endpoint: HttpApiEndpoint.Top) => {
  for (const schema of endpoint.success) {
    const status = SchemaAST.resolveAt<number>("httpApiStatus")(schema.ast) ?? 200;
    if (status >= 200 && status < 300) return { status, schema };
  }
  return { status: 200, schema: undefined };
};

const encodeResult = Effect.fnUntraced(function* <A>(
  operationId: string,
  value: A,
): Effect.fn.Return<{ readonly status: number; readonly body: Schema.Json }, HttpToolFailure> {
  const endpoint = httpEndpointSchemas.get(operationId);
  if (endpoint === undefined) return yield* responseError();
  const { status, schema } = primarySuccess(endpoint);
  if (schema === undefined || HttpApiSchema.isNoContent(schema.ast) || value === undefined) {
    return { status, body: null };
  }
  const codec = Schema.toCodecJson(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast));
  const encoded = yield* Schema.encodeEffect(codec)(value).pipe(Effect.mapError(responseError));
  const body = yield* decodeJson(encoded).pipe(Effect.mapError(responseError));
  return { status, body };
});

export type CompiledJsonOperation = (
  input: OperationCallInput,
) => Effect.Effect<
  { readonly status: number; readonly body: Schema.Json },
  HttpToolFailure,
  RequestOutcome
>;

export type CompiledDownloadOperation = (
  input: DownloadCallInput,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpToolFailure, RequestOutcome>;

export type CompiledUploadOperation = (
  input: UploadCallInput,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpToolFailure, RequestOutcome>;

export type JsonOpEntry = readonly [string, CompiledJsonOperation];
export type DownloadOpEntry = readonly [string, CompiledDownloadOperation];
export type UploadOpEntry = readonly [string, CompiledUploadOperation];

export const jsonOp = <A>({
  id,
  run,
}: {
  readonly id: string;
  readonly run: (input: OperationCallInput) => Effect.Effect<A, OperationError, RequestOutcome>;
}): JsonOpEntry => [
  id,
  Effect.fnUntraced(function* (input) {
    const value = yield* run(input).pipe(Effect.catch(failOperationError));
    return yield* encodeResult(id, value);
  }),
];

export const downloadOp = ({
  id,
  run,
}: {
  readonly id: string;
  readonly run: (
    input: DownloadCallInput,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, OperationError, RequestOutcome>;
}): DownloadOpEntry => [
  id,
  Effect.fnUntraced(function* (input) {
    return yield* run(input).pipe(Effect.catch(failOperationError));
  }),
];

const MULTIPART_ENVELOPE_BYTES = 64 * 1024;

export const uploadOp = <A>({
  id,
  status,
  run,
}: {
  readonly id: string;
  readonly status: 200 | 201;
  readonly run: (
    input: UploadCallInput & {
      readonly parts: Stream.Stream<Multipart.Part, Multipart.MultipartError>;
    },
  ) => Effect.Effect<A, OperationError, RequestOutcome>;
}): UploadOpEntry => [
  id,
  Effect.fnUntraced(function* (input) {
    const value = yield* run({ ...input, parts: input.request.multipartStream }).pipe(
      Effect.provideService(Multipart.MaxParts, 1),
      Effect.provideService(Multipart.MaxFileSize, ByteSize.bytes(input.maxBytes)),
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(input.maxBytes + MULTIPART_ENVELOPE_BYTES),
      ),
      Effect.catch(failOperationError),
    );
    const encoded = yield* encodeResult(id, value);
    return HttpServerResponse.jsonUnsafe(encoded.body, { status });
  }),
];
