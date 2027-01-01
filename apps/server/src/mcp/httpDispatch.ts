import {
  confirmationBoundArgs,
  confirmStep,
  McpFileTransfer,
  mcpRequestKey,
  type Transfer,
} from "@kvitbit/api-contract";
import type { CoreStore } from "@kvitbit/core";
import {
  type Conflict,
  Forbidden,
  type RequestOptions,
  TemplateId,
  Templates,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { CoreOperations, type HttpToolFailure } from "../operations";
import { runMcpRequest } from "../runtime/mcpRequests";
import type { AuthenticatedMcpCaller } from "./caller";
import { McpConfig } from "./config";
import { confirmationRequiredError, McpConfirmations } from "./confirmation";
import type { McpToolCallResult } from "./errors";
import { httpEndpointSchemas, policyAdmits } from "./httpOperations";
import { type generatedHttpTools, HttpToolArgs } from "./httpToolsCatalog";
import { mintTransfer } from "./transfer";

class HttpToolInvalidParams extends Schema.TaggedError<
  HttpToolInvalidParams,
  { readonly brand: unique symbol }
>()("HttpToolInvalidParams", { message: Schema.String }) {}

type HttpTool = typeof generatedHttpTools extends ReadonlyMap<string, infer Tool> ? Tool : never;
const decodeTransfer = Schema.decodeUnknownOption(McpFileTransfer);
const encodeTransfer = Schema.encodeEffect(Schema.toCodecJson(McpFileTransfer));
const decodeArgs = Schema.decodeUnknownEffect(HttpToolArgs, { onExcessProperty: "error" });

const invalid = (message: string) => HttpToolInvalidParams.make({ message });

const resolveParams = Effect.fnUntraced(function* (
  tool: HttpTool,
  { params }: HttpToolArgs,
  auth: AuthenticatedMcpCaller,
) {
  const resolved: Record<string, string> = {};
  for (const { name, in: location } of tool.operation.parameters) {
    if (location !== "path") continue;
    const value = name === "workspaceId" ? auth.grant.workspaceId : params?.[name];
    if (!Predicate.isString(value) || value === "" || value === "." || value === "..") {
      return yield* invalid(`Invalid or missing path argument: ${name}`);
    }
    resolved[name] = value;
  }
  return resolved;
});

const queryValue = Schema.is(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]));

const validateQueryPrimitives = Effect.fnUntraced(function* (
  query: Readonly<Record<string, Schema.Json>> | undefined,
) {
  for (const [name, value] of Rec.toEntries(query ?? {})) {
    const values = Arr.isArray(value) ? value : [value];
    for (const item of values) {
      if (!queryValue(item)) return yield* invalid(`Invalid query argument: ${name}`);
    }
  }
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

const dispatch = Effect.fnUntraced(function* (
  tool: HttpTool,
  auth: AuthenticatedMcpCaller,
  args: HttpToolArgs,
) {
  const params = yield* resolveParams(tool, args, auth);
  yield* validateQueryPrimitives(args.query);
  const operations = yield* CoreOperations;
  return yield* operations.invoke(tool.operation.operationId, {
    caller: auth.caller,
    principal: auth.principal,
    params,
    query: args.query ?? {},
    payload: args.payload,
    expectedRevision: args.expectedRevision,
  });
});

const result = (text: string, structuredContent: Schema.JsonObject): McpToolCallResult => ({
  content: [{ type: "text", text }],
  isError: false,
  structuredContent,
});

const checkSchema = (schema: Schema.Top, input: Schema.Json | undefined, field: string) =>
  Schema.decodeEffect(Schema.make<Schema.Codec<unknown, unknown>>(schema.ast), {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.catch((error) =>
      Effect.logDebug(`MCP tool ${field} failed validation`, error).pipe(
        Effect.andThen(Effect.fail(invalid(`Invalid ${field}`))),
      ),
    ),
  );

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
  CoreOperations | CoreStore | McpConfig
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
  options: RequestOptions,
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
      key: options.requestKey,
      ...(options.onClaim !== undefined ? { onClaim: options.onClaim } : undefined),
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
  (options: RequestOptions) =>
    SELF_KEYED.has(tool.operation.operationId)
      ? Effect.andThen(runWithKey(tool, auth, raw, options, Effect.succeed(null)), run)
      : runWithKey(tool, auth, raw, options, run);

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
    yield* resolveParams(tool, args, auth);
    yield* validateQueryPrimitives(args.query);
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
  const params = yield* resolveParams(tool, args, auth);
  yield* validateQueryPrimitives(args.query);
  yield* validateEndpointInput(tool, args, auth);
  const config = yield* McpConfig;
  const link = yield* mintTransfer(config, auth, {
    operationId: tool.operation.operationId,
    method: tool.method,
    params,
    query: args.query,
    payload: args.payload,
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
        { requestKey: mcpRequestKey(auth.grant.grantId, args.idempotencyKey) },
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
