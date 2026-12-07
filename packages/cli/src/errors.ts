/**
 * Failures the CLI reports, and the exit code each one maps to. Scripts branch on the code, so
 * the table in README.md is part of the public contract.
 */
import * as Arr from "effect/Array";
import * as CliError from "effect/cli/CliError";
import * as Effect from "effect/Effect";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export const ExitCode = {
  ok: 0,
  internal: 1,
  usage: 2,
  auth: 3,
  notFound: 4,
  unavailable: 5,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

export class CliFailure extends Schema.TaggedError<CliFailure, { readonly brand: unique symbol }>()(
  "CliFailure",
  {
    code: Schema.String,
    message: Schema.String,
    exitCode: Schema.Int,
    status: Schema.optional(Schema.Int),
  },
) {}

/** A usage, validation, or missing configuration failure (exit code 2) with its error code. */
export const usageFailure = (code: string) => (message: string) =>
  CliFailure.make({ code, message, exitCode: ExitCode.usage });

export const usageError = usageFailure("usage");

const exitForStatus = (status: number): ExitCode => {
  if (status === 401 || status === 403) return ExitCode.auth;
  if (status === 404 || status === 409 || status === 412 || status === 428) {
    return ExitCode.notFound;
  }
  if (status === 429 || status >= 500) return ExitCode.unavailable;
  if (status >= 400) return ExitCode.usage;
  return ExitCode.internal;
};

/** Declared API error tags and the HTTP status the server sends them with. */
const API_ERROR_STATUS: Readonly<Record<string, number>> = {
  Unauthorized: 401,
  Forbidden: 403,
  OriginRejected: 403,
  NotFound: 404,
  Conflict: 409,
  PreconditionFailed: 412,
  PreconditionRequired: 428,
  RateLimited: 429,
  Unavailable: 503,
  Invalid: 422,
  InvalidBotProof: 400,
  PayloadTooLarge: 413,
};

const IssueShape = Schema.Struct({
  path: Schema.Array(Schema.Union([Schema.String, Schema.Finite])),
  code: Schema.String,
});
const ApiErrorShape = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optional(Schema.String),
  entity: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
  dependency: Schema.optional(Schema.String),
  retryAfterSeconds: Schema.optional(Schema.Finite),
  limitBytes: Schema.optional(Schema.Finite),
  currentRevision: Schema.Int.pipe(Schema.NullOr, Schema.optional),
  issues: IssueShape.pipe(Schema.Array, Schema.optional),
});
type ApiErrorShape = typeof ApiErrorShape.Type;
const decodeApiError = Schema.decodeUnknownOption(ApiErrorShape);
const isCliFailure = Schema.is(CliFailure);

const describeIssues = (issues: ReadonlyArray<typeof IssueShape.Type>) =>
  Arr.join(
    Arr.map(issues, (issue) =>
      issue.path.length === 0
        ? issue.code
        : `${Arr.join(Arr.map(issue.path, String), ".")}: ${issue.code}`,
    ),
    "; ",
  );

/** One-line messages for the declared API errors, from their typed fields. */
const DETAIL: Readonly<Record<string, (error: ApiErrorShape) => string | undefined>> = {
  Unauthorized: (error) =>
    error.reason === undefined
      ? undefined
      : `Authentication failed: the API key is ${error.reason}`,
  Forbidden: (error) => (error.action === undefined ? undefined : `Not allowed: ${error.action}`),
  NotFound: (error) =>
    error.entity === undefined
      ? undefined
      : `${error.entity}${error.id === undefined ? "" : ` ${error.id}`} not found`,
  Invalid: (error) =>
    error.issues === undefined ? undefined : `Invalid input: ${describeIssues(error.issues)}`,
  Conflict: (error) => (error.reason === undefined ? undefined : `Conflict: ${error.reason}`),
  PreconditionFailed: (error) =>
    error.currentRevision === undefined || error.currentRevision === null
      ? undefined
      : `The record changed; its revision is now ${error.currentRevision}`,
  RateLimited: (error) =>
    error.retryAfterSeconds === undefined
      ? undefined
      : `Rate limited; retry in ${error.retryAfterSeconds} s`,
  Unavailable: (error) =>
    error.dependency === undefined ? undefined : `${error.dependency} is unavailable`,
  PreconditionRequired: () =>
    "This write needs --if-match with the record's current revision (from the matching get command)",
  PayloadTooLarge: (error) =>
    error.limitBytes === undefined
      ? undefined
      : `The request body is over the ${error.limitBytes}-byte limit`,
  OriginRejected: () => "The server rejected the request's origin",
  InvalidBotProof: () => "The server asked for a bot check, which an API key request cannot pass",
};

const fromApiError = (error: ApiErrorShape, status: number) =>
  CliFailure.make({
    code: error._tag,
    message:
      DETAIL[error._tag]?.(error) ??
      (error.message === undefined || error.message === "" ? error._tag : error.message),
    exitCode: exitForStatus(status),
    status,
  });

/** Failures before any response: a bad URL is usage, an unencodable body is a CLI bug. */
const NO_RESPONSE: Readonly<
  Record<string, { readonly code: string; readonly exitCode: ExitCode }>
> = {
  InvalidUrlError: { code: "invalid_url", exitCode: ExitCode.usage },
  EncodeError: { code: "internal", exitCode: ExitCode.internal },
};

const fromHttpClientError = (error: HttpClientError.HttpClientError) => {
  const response = error.response;
  if (response === undefined) {
    const { code, exitCode } = NO_RESPONSE[error.reason._tag] ?? {
      code: "network",
      exitCode: ExitCode.unavailable,
    };
    return CliFailure.make({ code, message: `Request failed: ${error.message}`, exitCode });
  }
  return CliFailure.make({
    code: "http",
    message: `Unexpected HTTP ${response.status} response`,
    exitCode: exitForStatus(response.status),
    status: response.status,
  });
};

const fromCliError = (error: CliError.CliError) => {
  if (error._tag === "ShowHelp") {
    const messages = Arr.map(error.errors, (inner) => inner.message);
    return CliFailure.make({
      code: messages.length === 0 ? "help" : "usage",
      message: messages.length === 0 ? "Help shown" : Arr.join(messages, "\n"),
      exitCode: messages.length === 0 ? ExitCode.ok : ExitCode.usage,
    });
  }
  return usageError(error.message);
};

const fromApiTag = (cause: unknown) =>
  Option.flatMap(decodeApiError(cause), (error) => {
    const status = API_ERROR_STATUS[error._tag];
    return status === undefined ? Option.none() : Option.some(fromApiError(error, status));
  });

/** Turns any failure of a command into the report the CLI prints and the exit code it uses. */
const toFailure = (cause: unknown): CliFailure => {
  if (isCliFailure(cause)) return cause;
  if (CliError.isCliError(cause)) return fromCliError(cause);
  if (HttpClientError.isHttpClientError(cause)) return fromHttpClientError(cause);
  return Option.getOrElse(fromApiTag(cause), () =>
    CliFailure.make({
      code: "internal",
      message: Predicate.hasProperty(cause, "message") ? String(cause.message) : String(cause),
      exitCode: ExitCode.internal,
    }),
  );
};

/**
 * `toFailure`, plus the server's error envelope (`_tag`, `message`) for a status the endpoint
 * does not declare, such as a 409 from a proxy or a 500.
 */
export const describeFailure = Effect.fn("cli.describeFailure")(function* (cause: unknown) {
  const failure = toFailure(cause);
  const response = HttpClientError.isHttpClientError(cause) ? cause.response : undefined;
  if (response === undefined) return failure;
  const body = yield* Effect.option(response.json);
  return Option.match(Option.flatMap(body, decodeApiError), {
    onNone: () => failure,
    onSome: (error) => fromApiError(error, response.status),
  });
});
