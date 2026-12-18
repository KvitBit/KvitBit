import {
  confirmationBoundArgs,
  confirmStep,
  entityTag,
  McpFileTransfer,
  mcpRequestKey,
  type Transfer,
} from "@kvitbit/api-contract";
import type { CoreStore } from "@kvitbit/core";
import {
  type Conflict,
  Forbidden,
  type RequestKey,
  TemplateId,
  Templates,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { runMcpRequest } from "../runtime/mcpRequests";
import type { AuthenticatedMcpCaller } from "./caller";
import { McpConfig } from "./config";
import { confirmationRequiredError, McpConfirmations } from "./confirmation";
import type { McpToolCallResult } from "./errors";
import { httpEndpointSchemas, policyAdmits } from "./httpOperations";
import { type generatedHttpTools, HttpToolArgs } from "./httpToolsCatalog";
import {
  HttpToolFailure,
  type HttpToolRouter,
  responseError,
  routeInternal,
} from "./internalRoute";
import { mintTransfer } from "./transfer";

export { HttpToolRouter, responseError } from "./internalRoute";

export class HttpToolInvalidParams extends Schema.TaggedError<
  HttpToolInvalidParams,
  { readonly brand: unique symbol }
>()("HttpToolInvalidParams", { message: Schema.String }) {}

type HttpTool = typeof generatedHttpTools extends ReadonlyMap<string, infer Tool> ? Tool : never;
const decodeTransfer = Schema.decodeUnknownOption(McpFileTransfer);
const encodeTransfer = Schema.encodeEffect(Schema.toCodecJson(McpFileTransfer));
const decodeArgs = Schema.decodeUnknownEffect(HttpToolArgs, { onExcessProperty: "error" });
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const decodeJson = Schema.decodeUnknownEffect(Schema.Json);

const invalid = (message: string) => HttpToolInvalidParams.make({ message });

const requestPath = Effect.fnUntraced(function* (
  tool: HttpTool,
  { params }: HttpToolArgs,
  auth: AuthenticatedMcpCaller,
) {
  let path = tool.path;
  for (const { name, in: location } of tool.operation.parameters) {
    if (location !== "path") continue;
    const value = name === "workspaceId" ? auth.grant.workspaceId : params?.[name];
    if (!Predicate.isString(value) || value === "" || value === "." || value === "..") {
      return yield* invalid(`Invalid or missing path argument: ${name}`);
    }
    const encoded = yield* Effect.try({
      try: () => encodeURIComponent(value),
      catch: () => invalid(`Invalid path argument: ${name}`),
    });
    path = Str.replace(`{${name}}`, encoded)(path);
  }
  return path;
});

const checkArguments = Effect.fnUntraced(function* (tool: HttpTool, args: HttpToolArgs) {
  const requestBody = tool.operation.requestBody;
  const jsonBody = requestBody?.content["application/json"] !== undefined;
  if (args.payload !== undefined && !jsonBody) {
    return yield* invalid("This operation takes no payload");
  }
  if (args.payload === undefined && jsonBody && requestBody?.required === true) {
    return yield* invalid("This operation requires a payload");
  }
  if (
    tool.policy.mode !== "confirm" &&
    (args.confirm !== undefined || args.confirmationToken !== undefined)
  ) {
    return yield* invalid("This operation takes no confirmation arguments");
  }
  if (tool.requiresRevision && args.expectedRevision === undefined) {
    return yield* invalid("This operation requires expectedRevision");
  }
  if (args.expectedRevision !== undefined && !tool.acceptsRevision) {
    return yield* invalid("This operation takes no expectedRevision");
  }
  if (args.idempotencyKey !== undefined && !tool.acceptsRetryKey) {
    return yield* invalid("This operation takes no idempotencyKey");
  }
  const groups = [
    ["path", args.params],
    ["query", args.query],
  ] as const;
  for (const [location, supplied] of groups) {
    for (const key of Rec.keys(supplied ?? {})) {
      const known = Arr.some(
        tool.operation.parameters,
        (param) => param.in === location && param.name === key && key !== "workspaceId",
      );
      if (!known) return yield* invalid(`Unexpected ${location} argument: ${key}`);
    }
  }
});

const queryValue = Schema.is(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]));

const addQuery = Effect.fnUntraced(function* (url: URL, name: string, value: Schema.Json) {
  const values = Arr.isArray(value) ? value : [value];
  for (const item of values) {
    if (!queryValue(item)) return yield* invalid(`Invalid query argument: ${name}`);
    url.searchParams.append(name, String(item));
  }
});

const requestTarget = Effect.fnUntraced(function* (
  tool: HttpTool,
  args: HttpToolArgs,
  auth: AuthenticatedMcpCaller,
) {
  const path = yield* requestPath(tool, args, auth);
  const url = new URL(path, "https://internal.kvitbit.invalid");
  for (const [name, value] of Rec.toEntries(args.query ?? {})) {
    yield* addQuery(url, name, value);
  }
  const body =
    args.payload === undefined ? undefined : yield* encodeJson(args.payload).pipe(Effect.orDie);
  return { url, body };
});

const prepareRequest = Effect.fnUntraced(function* (
  tool: HttpTool,
  args: HttpToolArgs,
  auth: AuthenticatedMcpCaller,
) {
  const { url, body } = yield* requestTarget(tool, args, auth);
  const headers = new Headers({ accept: "application/json" });
  if (args.expectedRevision !== undefined)
    headers.set("if-match", entityTag(args.expectedRevision));
  if (body !== undefined) headers.set("content-type", "application/json");
  return yield* Effect.try({
    try: () =>
      HttpServerRequest.fromWeb(
        new Request(url.href, { method: tool.method, headers, body: body ?? null }),
      ),
    catch: () => invalid("Could not build the API request"),
  });
});

const responseBody = Effect.fnUntraced(function* (response: HttpServerResponse.HttpServerResponse) {
  if (response.status === 204 || response.body._tag === "Empty") return null;
  const web = HttpServerResponse.toWeb(response);
  if (!Str.includes("application/json")(web.headers.get("content-type") ?? "")) {
    return yield* responseError();
  }
  return yield* Effect.tryPromise({ try: () => web.json(), catch: responseError }).pipe(
    Effect.flatMap(decodeJson),
    Effect.mapError(() => responseError()),
  );
});

const dispatch = Effect.fnUntraced(function* (
  tool: HttpTool,
  auth: AuthenticatedMcpCaller,
  args: HttpToolArgs,
) {
  const request = yield* prepareRequest(tool, args, auth);
  const response = yield* routeInternal(request, tool.operation.operationId, auth.principal);
  const body = yield* responseBody(response);
  if (response.status < 200 || response.status >= 300)
    return yield* HttpToolFailure.make({ status: response.status, body });
  return body;
});

const result = (text: string, structuredContent: Schema.JsonObject): McpToolCallResult => ({
  content: [{ type: "text", text }],
  isError: false,
  structuredContent,
});

const checkSchema = (schema: Schema.Top, input: Schema.Json | undefined, field: string) =>
  Schema.decodeEffect(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast), {
    onExcessProperty: "error",
  })(input).pipe(Effect.mapError(() => invalid(`Invalid ${field}`)));

const validateEndpointInput = Effect.fnUntraced(function* (
  tool: HttpTool,
  args: HttpToolArgs,
  auth: AuthenticatedMcpCaller,
) {
  const endpoint = httpEndpointSchemas.get(tool.operation.operationId);
  if (endpoint === undefined) return yield* invalid("Unknown API operation");
  if (endpoint.params !== undefined) {
    yield* checkSchema(
      endpoint.params,
      { ...args.params, workspaceId: auth.grant.workspaceId },
      "path arguments",
    );
  }
  if (endpoint.query !== undefined) {
    const query = Rec.map(args.query ?? {}, (value) =>
      Arr.isArray(value) ? Arr.map(value, String) : String(value),
    );
    yield* checkSchema(Schema.toCodecArrayFromSingle(endpoint.query), query, "query arguments");
  }
  const payload = endpoint.payload.get("application/json");
  if (payload !== undefined)
    yield* checkSchema(Schema.Union(payload.schemas), args.payload, "payload");
});

const summarizeCredentialsAction = (credentials: Schema.Json | undefined) => {
  if (credentials === undefined) return "unchanged";
  if (credentials === null) return "remove";
  return "replace";
};

const addressBookSummary = (payload: Schema.Json | undefined) => {
  if (!Schema.is(Schema.JsonObject)(payload)) return {};
  const url = payload["url"];
  const destination = Predicate.isString(url) ? URL.parse(url)?.origin : undefined;
  return {
    name: payload["name"],
    kind: payload["kind"],
    destination,
    credentials: summarizeCredentialsAction(payload["credentials"]),
  };
};

const approvalSummary = Effect.fnUntraced(function* (tool: HttpTool, raw: Schema.JsonObject) {
  const target = confirmationBoundArgs(raw);
  const fields =
    tool.operation.operationId === "addressBooks.create" ||
    tool.operation.operationId === "addressBooks.update"
      ? { ...target, payload: addressBookSummary(raw["payload"]) }
      : target;
  const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(fields).pipe(
    Effect.orDie,
  );
  return `${tool.operation.summary ?? tool.operation.operationId} with ${encoded}.`;
});

type ToolOperation = Effect.Effect<
  Schema.Json,
  HttpToolFailure | HttpToolInvalidParams | Forbidden | Unavailable | Conflict,
  HttpToolRouter | CoreStore | McpConfig
>;

/** Operations whose response carries a one-time signing secret that must never sit in `request_log`. */
const SECRET_RESULT_OPS: ReadonlySet<string> = new Set([
  "workspaceWebhooks.createWebhook",
  "workspaceWebhooks.rotateWebhookSecret",
]);

const decodeJsonObject = Schema.decodeUnknownOption(Schema.JsonObject);

const redactSecretField = (value: Schema.Json): Schema.Json =>
  Option.match(decodeJsonObject(value), {
    onNone: () => value,
    onSome: (obj) => Rec.filter(obj, (_, key) => key !== "secret"),
  });

const runWithKey = Effect.fnUntraced(function* (
  tool: HttpTool,
  auth: AuthenticatedMcpCaller,
  raw: Schema.JsonObject,
  key: RequestKey,
  operation: ToolOperation,
) {
  const liveSecretResult = yield* Ref.make<Schema.Json | undefined>(undefined);
  const redact = SECRET_RESULT_OPS.has(tool.operation.operationId);
  const recordedOp: ToolOperation = redact
    ? Effect.flatMap(operation, (value) =>
        Ref.set(liveSecretResult, value).pipe(Effect.as(redactSecretField(value))),
      )
    : operation;
  const stored = yield* runMcpRequest(
    {
      scope: { _tag: "Workspace", workspaceId: auth.grant.workspaceId },
      key,
      method: `Mcp.${tool.listing.name}`,
      payload: { schema: Schema.JsonObject, value: confirmationBoundArgs(raw) },
      result: Schema.Json,
    },
    recordedOp,
  ).pipe(Effect.catchTag("StoreUnavailable", () => Unavailable.make({ dependency: "database" })));
  return (yield* Ref.get(liveSecretResult)) ?? stored;
});

/**
 * Operations that claim their own per-entity request keys, which must run in the outermost
 * transaction. Their confirmation is consumed in its own claim; the operation runs after it.
 */
const SELF_KEYED: ReadonlySet<string> = new Set(["imports.execute"]);

const confirmedRun =
  (tool: HttpTool, auth: AuthenticatedMcpCaller, raw: Schema.JsonObject, run: ToolOperation) =>
  (key: RequestKey) =>
    SELF_KEYED.has(tool.operation.operationId)
      ? Effect.andThen(runWithKey(tool, auth, raw, key, Effect.succeed(null)), run)
      : runWithKey(tool, auth, raw, key, run);

const decodeTemplateId = Schema.decodeUnknownOption(TemplateId);
const templateSubject = (tool: HttpTool, args: HttpToolArgs) => {
  const operation = tool.operation.operationId;
  if (operation !== "templates.archive" && operation !== "templates.resume") return;
  const id = decodeTemplateId(args.params?.["templateId"]);
  return id._tag === "Some" ? { table: "templates" as const, id: id.value } : undefined;
};

const templateRevision = Effect.fnUntraced(function* (
  auth: AuthenticatedMcpCaller,
  id: TemplateId,
) {
  const templates = yield* Templates;
  const view = yield* templates.get(auth.caller, id);
  return view.revision;
});

const approve = Effect.fnUntraced(function* (
  auth: AuthenticatedMcpCaller,
  tool: HttpTool,
  raw: Schema.JsonObject,
  args: HttpToolArgs,
  operation: ReturnType<typeof perform>,
) {
  const name = tool.listing.name;
  const bound = { ...raw, callerRole: auth.caller.role, scopes: auth.grant.scopes };
  const approval = yield* McpConfirmations;
  const context = {
    tool: name,
    workspaceId: auth.grant.workspaceId,
    grantId: auth.grant.grantId,
    userId: auth.principal.userId,
  };
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();
  const subject = templateSubject(tool, args);
  if (step === "preview") {
    yield* prepareRequest(tool, args, auth);
    yield* validateEndpointInput(tool, args, auth);
    const text = yield* approvalSummary(tool, raw);
    const revision = subject === undefined ? null : yield* templateRevision(auth, subject.id);
    const { token, expiresAt } = yield* approval.mint(context, bound, revision);
    return result(text, {
      _tag: "ConfirmationRequired",
      action: name,
      summary: { text },
      confirmationToken: token,
      expiresAt,
      warnings: [],
      next: `Show the summary to the user. After approval, repeat ${name} with confirm: true and this confirmationToken.`,
    });
  }
  if (args.confirmationToken === undefined) return yield* confirmationRequiredError();
  const body = yield* approval.confirm(
    context,
    bound,
    args.confirmationToken,
    subject,
    confirmedRun(tool, auth, raw, operation),
  );
  const text = tool.policy.transfer === undefined ? "Operation confirmed." : transferText(body);
  return result(text, { _tag: "Confirmed", result: body });
});

const transferLink = Effect.fnUntraced(function* (
  tool: HttpTool,
  auth: AuthenticatedMcpCaller,
  args: HttpToolArgs,
  transfer: Transfer,
) {
  yield* validateEndpointInput(tool, args, auth);
  const { url, body } = yield* requestTarget(tool, args, auth);
  const config = yield* McpConfig;
  const link = yield* mintTransfer(config, auth, {
    operationId: tool.operation.operationId,
    method: tool.method,
    url,
    body,
    transfer,
  }).pipe(Effect.catchTag("TransferTooLarge", ({ message }) => invalid(message)));
  return yield* encodeTransfer(link).pipe(Effect.orDie);
});

/** Binary operations return a signed transfer link instead of calling the endpoint. */
const perform = (tool: HttpTool, auth: AuthenticatedMcpCaller, args: HttpToolArgs) => {
  const { transfer } = tool.policy;
  return transfer === undefined
    ? dispatch(tool, auth, args)
    : transferLink(tool, auth, args, transfer);
};

const transferText = (body: Schema.Json) => {
  const link = decodeTransfer(body);
  if (link._tag === "None") return "Operation completed.";
  const { method, url, expiresAt, upload } = link.value;
  return upload === undefined
    ? `Download the file with ${method} ${url} before ${expiresAt}. The link needs no other credential.`
    : `Upload one file of at most ${upload.maxBytes} bytes (${Arr.join(upload.contentTypes, ", ")}) as multipart/form-data part "file" with ${method} ${url} before ${expiresAt}. The link needs no other credential.`;
};

const runUnconfirmed = (
  tool: HttpTool,
  args: HttpToolArgs,
  raw: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
) => {
  const operation = perform(tool, auth, args);
  return args.idempotencyKey === undefined
    ? operation
    : runWithKey(
        tool,
        auth,
        raw,
        mcpRequestKey(auth.grant.grantId, args.idempotencyKey),
        operation,
      );
};

export const callHttpTool = Effect.fnUntraced(
  function* (tool: HttpTool, raw: Schema.JsonObject, auth: AuthenticatedMcpCaller) {
    const { action } = tool.policy;
    if (!policyAdmits({ caller: auth.caller, policy: tool.policy }))
      return yield* Forbidden.make({ action });
    const args = yield* decodeArgs(raw).pipe(Effect.mapError((error) => invalid(error.message)));
    yield* checkArguments(tool, args);
    if (tool.policy.mode === "confirm") {
      return yield* approve(auth, tool, raw, args, perform(tool, auth, args));
    }
    const body = yield* runUnconfirmed(tool, args, raw, auth);
    return result(transferText(body), { result: body });
  },
  Effect.catchTag("HttpToolFailure", ({ status, body }) =>
    Effect.succeed<McpToolCallResult>({
      isError: true,
      content: [{ type: "text", text: `KvitBit API returned HTTP ${status}.` }],
      structuredContent: { error: body },
    }),
  ),
);
