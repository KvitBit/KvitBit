/**
 * Test harness for the MCP Streamable HTTP adapter: `McpRoutesLive` behind
 * `HttpRouter.toWebHandler` on the SQL-backed core + `TestClock`.
 */

import { BunHttpServer } from "@effect/platform-bun";
import { ALL_SCOPES, Api, type Principal, READ_SCOPES, Unauthorized } from "@kvitbit/api-contract";
import type { TestCoreOptions } from "@kvitbit/core/testing";
import {
  Caller,
  type Locale,
  type NewWorkspace,
  Scope,
  Unavailable,
  UserId,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { HttpConfigTest, type RateLimiter, RateLimiterSql } from "../../src/http";
import { DeprecationHeadersLive } from "../../src/http/edge/deprecation";
import { EdgeMiddlewareLive } from "../../src/http/edge/middleware";
import { SchemaErrorsLive } from "../../src/http/edge/response";
import { BrandingGroupLive } from "../../src/http/groups/branding";
import { ExpensesGroupLive } from "../../src/http/groups/expenses";
import { ImportsGroupLive } from "../../src/http/groups/imports";
import { ReportsGroupLive } from "../../src/http/groups/reports";
import { TeamGroupLive } from "../../src/http/groups/team";
import { TemplatesGroupLive } from "../../src/http/groups/templates";
import { McpConfigTest, McpRoutesLive } from "../../src/mcp";
import { ServerDocumentProjectionsLive } from "../../src/projections/documents";
import { AnalyticsNoop } from "../../src/runtime/analytics";
import { SqlTestCore } from "../persistence/conformance/sqlCore";

export const MCP_ORIGIN = "https://kvitbit.test";

const BEARER_TOKEN = /^Bearer[ ]+(\S+)\s*$/i;
const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
type RpcObject = typeof JsonRecord.Type;
type PostBody = Schema.Json | RpcObject | ReadonlyArray<RpcObject> | undefined;
const decodeRpcResponse = JsonRecord.pipe(Schema.fromJsonString, Schema.decodeUnknownEffect);
const decodeToolResult = Schema.Struct({
  isError: Schema.Boolean,
  content: Schema.Array(JsonRecord),
  structuredContent: Schema.optionalKey(JsonRecord),
}).pipe(
  (result) => Schema.StructWithRest(result, [JsonRecord]),
  Schema.UndefinedOr,
  Schema.decodeUnknownEffect,
);
const decodeResourceResult = Schema.Struct({
  contents: Schema.Array(JsonRecord).pipe(Schema.optionalKey),
}).pipe(Schema.UndefinedOr, Schema.decodeUnknownEffect);
const decodeRpcError = Schema.Struct({
  code: Schema.Int,
  message: Schema.String,
}).pipe(
  (error) => Schema.StructWithRest(error, [JsonRecord]),
  Schema.UndefinedOr,
  Schema.decodeUnknownEffect,
);
const encodeJson = Schema.Unknown.pipe(Schema.fromJsonString, Schema.encodeEffect);

class McpIoError extends Schema.TaggedError<McpIoError, { readonly brand: unique symbol }>()(
  "McpIoError",
  {
    operation: Schema.Literals(["post", "read"]),
    cause: Schema.Unknown,
  },
) {}

export interface TestUser {
  readonly id: UserId;
  readonly email: string;
  readonly name: string;
}

export interface TestMcpGrant {
  readonly token: string;
  readonly user: TestUser;
  readonly workspaceId: WorkspaceId;
  readonly grantId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scopes: ReadonlyArray<Scope>;
  readonly locale?: Locale;
}

const isScope = Schema.is(Scope);

const FakeMcpPrincipalResolver = (grants: Map<string, TestMcpGrant>) =>
  Layer.effect(
    PrincipalResolver,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return PrincipalResolver.of({
        fromApiRequest: () => Effect.fail(Unauthorized.make({ reason: "invalid" })),
        fromMcpBearer: (request) =>
          Effect.gen(function* () {
            const auth = request.headers.get("authorization");
            if (auth === null) return yield* Unauthorized.make({ reason: "missing" });
            const match = BEARER_TOKEN.exec(auth);
            const rawToken = match?.[1];
            if (rawToken === undefined) return yield* Unauthorized.make({ reason: "missing" });
            if (rawToken === "expired-token") {
              return yield* Unauthorized.make({ reason: "expired" });
            }
            const grant = grants.get(rawToken);
            if (grant === undefined) return yield* Unauthorized.make({ reason: "invalid" });
            return {
              userId: grant.user.id,
              email: grant.user.email,
              channel: "mcp",
              locale: grant.locale ?? "en",
              credential: {
                _tag: "McpGrant",
                grantId: grant.grantId,
                clientId: grant.clientId,
                clientName: grant.clientName,
                workspaceId: grant.workspaceId,
                scopes: [...grant.scopes],
              },
            } satisfies Principal;
          }),
        fromApiKey: () => Effect.fail(Unauthorized.make({ reason: "invalid" })),
        fromSessionCookie: () => Effect.succeedNone,
        fromMcpGrant: ({ grantId, workspaceId, userId }) =>
          sql<{
            readonly email: string;
            readonly client_id: string;
            readonly client_name: string | null;
            readonly scopes: ReadonlyArray<string>;
          }>`
            SELECT u.email, g.client_id, cl.name AS client_name, g.scopes
            FROM mcp_workspace_grants g
            JOIN auth."user" u ON u.id = g.user_id
            LEFT JOIN auth.oauth_client cl ON cl.client_id = g.client_id
            WHERE g.id = ${grantId} AND g.workspace_id = ${workspaceId} AND g.user_id = ${userId}
            LIMIT 1
          `.pipe(
            Effect.mapBoth({
              onSuccess: (rows) => {
                const row = rows[0];
                if (row === undefined) return Option.none();
                return Option.some({
                  email: row.email,
                  scopes: Arr.filter(row.scopes, isScope),
                  clientId: row.client_id,
                  clientName: row.client_name ?? row.client_id,
                });
              },
              onFailure: () => Unavailable.make({ dependency: "database" }),
            }),
          ),
      });
    }),
  );

export interface McpHarnessOptions extends TestCoreOptions {
  readonly logger?: Layer.Layer<never>;
  readonly rateLimiter?: Layer.Layer<RateLimiter>;
}

export const makeMcpHarness = (options: McpHarnessOptions = {}) => {
  const { rateLimiter, logger, ...coreOptions } = options;
  const users = new Map<string, TestUser>();
  const grants = new Map<string, TestMcpGrant>();
  const seededGrants = new Map<string, Promise<unknown>>();

  const clockLayer = Layer.effectDiscard(
    TestClock.setTime(Date.parse("2026-11-23T10:00:00Z")),
  ).pipe(Layer.provideMerge(TestClock.layer()));
  const core = ServerDocumentProjectionsLive.pipe(
    Layer.provideMerge(SqlTestCore(coreOptions)),
    Layer.provideMerge(clockLayer),
  );
  const runtime = ManagedRuntime.make(core);
  const seedUser = (user: TestUser) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO auth."user" (id, name, email) VALUES (${user.id}, ${user.name}, ${user.email})
        ON CONFLICT (id) DO NOTHING
      `;
    });
  const seedGrant = (grant: TestMcpGrant) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedUser(grant.user);
        yield* sql`
        INSERT INTO auth.oauth_client (id, client_id, redirect_uris)
        VALUES (${grant.clientId}, ${grant.clientId}, '{}')
        ON CONFLICT (id) DO NOTHING
      `;
        yield* sql`
        INSERT INTO auth.oauth_consent (id, client_id, user_id, workspace_id, reference_id, scopes, access, granted_scopes)
        VALUES (${grant.grantId}, ${grant.clientId}, ${grant.user.id}, ${grant.workspaceId}, ${grant.grantId},
          '{kvitbit:read}', 'custom', string_to_array(${Arr.join(grant.scopes, ",")}, ','))
        ON CONFLICT (id) DO NOTHING
      `;
        yield* sql`
        INSERT INTO mcp_workspace_grants (id, workspace_id, user_id, client_id, access, scopes, wire_scopes)
        VALUES (${grant.grantId}, ${grant.workspaceId}, ${grant.user.id}, ${grant.clientId},
          'custom', string_to_array(${Arr.join(grant.scopes, ",")}, ','), '{kvitbit:read}')
        ON CONFLICT (id) DO NOTHING
      `;
      }),
    );
  const ensureGrantSeeded = (grant: TestMcpGrant) => {
    const pending = seededGrants.get(grant.grantId);
    if (pending !== undefined) return pending;
    const seeded = seedGrant(grant);
    seededGrants.set(grant.grantId, seeded);
    return seeded;
  };
  const sharedCore = Layer.effectContext(runtime.contextEffect);
  const limiterLayer =
    rateLimiter !== undefined ? rateLimiter : RateLimiterSql.pipe(Layer.provide(sharedCore));
  const testApi = HttpApi.make("kvitbit").add(
    Api.groups.templates,
    Api.groups.team,
    Api.groups.branding,
    Api.groups.expenses,
    Api.groups.reports,
    Api.groups.imports,
  );
  const testRoutes = HttpApiBuilder.layer(testApi).pipe(
    Layer.provide([
      TemplatesGroupLive,
      TeamGroupLive,
      BrandingGroupLive,
      ExpensesGroupLive,
      ReportsGroupLive,
      ImportsGroupLive,
    ]),
    HttpRouter.provideRequest(Digest.layerWebCrypto),
    Layer.provide([DeprecationHeadersLive, EdgeMiddlewareLive, SchemaErrorsLive]),
  );
  const resolverLayer = FakeMcpPrincipalResolver(grants).pipe(Layer.provide(sharedCore));
  const app = Layer.merge(McpRoutesLive, testRoutes).pipe(
    Layer.provide([
      sharedCore,
      limiterLayer,
      resolverLayer,
      McpConfigTest({ appOrigin: MCP_ORIGIN }),
      HttpConfigTest({ appOrigin: MCP_ORIGIN }),
      BunHttpServer.layerHttpServices,
      AnalyticsNoop,
    ]),
  );

  const instances = new Set<ReturnType<typeof HttpRouter.toWebHandler>>();
  const createInstance = (transform?: Statement.Transformer) => {
    const routes =
      transform === undefined
        ? app
        : app.pipe(Layer.provide(Layer.succeed(Statement.CurrentTransformer, transform)));
    const web = HttpRouter.toWebHandler(routes.pipe(Layer.provideMerge(logger ?? Layer.empty)), {
      disableLogger: true,
    });
    instances.add(web);

    const fetch = (path: string, init: RequestInit = {}) =>
      web.handler(new Request(`${MCP_ORIGIN}${path}`, init));

    const post = Effect.fn(function* (
      token: string | null,
      body: PostBody,
      extraHeaders: Record<string, string> = {},
    ) {
      const grant = token === null ? undefined : grants.get(token);
      if (grant !== undefined) {
        yield* Effect.promise(() => ensureGrantSeeded(grant));
      }
      const contentHeaders = { "content-type": "application/json" };
      const headers =
        token === null ? contentHeaders : { ...contentHeaders, authorization: `Bearer ${token}` };
      const requestBody = Str.isString(body) || body === undefined ? body : yield* encodeJson(body);
      return yield* Effect.tryPromise({
        try: () =>
          fetch("/mcp", {
            method: "POST",
            headers: { ...headers, ...extraHeaders },
            body: requestBody ?? null,
          }),
        catch: (cause) => McpIoError.make({ operation: "post", cause }),
      });
    });

    const requestRpc = Effect.fn(function* (
      token: string | null,
      method: string,
      params?: RpcObject,
      id: string | number = 1,
      extraHeaders: Record<string, string> = {},
    ) {
      const res = yield* post(token, { jsonrpc: "2.0", id, method, params }, extraHeaders);
      const body = yield* Effect.tryPromise({
        try: () => res.text(),
        catch: (cause) => McpIoError.make({ operation: "read", cause }),
      });
      const json = yield* decodeRpcResponse(body);
      return { res, json };
    });

    const invokeTool = Effect.fn(function* (
      token: string,
      name: string,
      args: RpcObject = {},
      id: string | number = 1,
    ) {
      const { res, json } = yield* requestRpc(token, "tools/call", { name, arguments: args }, id);
      return {
        res,
        json,
        result: yield* decodeToolResult(json["result"]),
        error: yield* decodeRpcError(json["error"]),
      };
    });

    const requestResource = Effect.fn(function* (
      token: string,
      uri: string,
      id: string | number = 1,
    ) {
      const { res, json } = yield* requestRpc(token, "resources/read", { uri }, id);
      const result = yield* decodeResourceResult(json["result"]);
      return {
        res,
        json,
        contents: result?.contents,
        error: yield* decodeRpcError(json["error"]),
      };
    });

    return {
      fetch,
      postMcp: (...args: Parameters<typeof post>) => Effect.runPromise(post(...args)),
      rpc: (...args: Parameters<typeof requestRpc>) => Effect.runPromise(requestRpc(...args)),
      callTool: (...args: Parameters<typeof invokeTool>) => Effect.runPromise(invokeTool(...args)),
      readResource: (...args: Parameters<typeof requestResource>) =>
        Effect.runPromise(requestResource(...args)),
      dispose: () => {
        instances.delete(web);
        return web.dispose();
      },
    };
  };
  const instance = createInstance();

  const addUser = (name: string): TestUser => {
    const id = UserId.make(
      `01900000-0000-7000-8000-${Str.padStart(12, "0")(String(users.size + 1))}`,
    );
    const user = {
      id,
      name,
      email: `${Str.replace(/\s+/g, ".")(Str.toLowerCase(name))}@example.cz`,
    };
    users.set(id, user);
    return user;
  };

  const createWorkspace = (
    user: TestUser,
    input: NewWorkspace = { name: "Kvitbit Test s.r.o.", taxRegime: "vat_payer" },
  ) =>
    runtime.runPromise(
      Effect.gen(function* () {
        yield* seedUser(user);
        const ws = yield* Workspaces;
        return yield* ws.create(
          Caller.account({ userId: user.id, email: user.email, locale: "en", channel: "web" }),
          input,
        );
      }),
    );

  const addGrant = (
    grant: Omit<TestMcpGrant, "token"> & { readonly token?: string },
  ): TestMcpGrant => {
    const token = grant.token ?? `mcp_tok_${grants.size + 1}`;
    const full: TestMcpGrant = { ...grant, token };
    grants.set(token, full);
    return full;
  };

  const addReadWriteGrant = (user: TestUser, workspaceId: WorkspaceId, locale: Locale = "en") =>
    addGrant({
      user,
      workspaceId,
      grantId: `grant-rw-${grants.size + 1}`,
      clientId: `client-claude-${grants.size + 1}`,
      clientName: "Claude Desktop",
      scopes: ALL_SCOPES,
      locale,
    });

  const addReadOnlyGrant = (user: TestUser, workspaceId: WorkspaceId, locale: Locale = "en") =>
    addGrant({
      user,
      workspaceId,
      grantId: `grant-ro-${grants.size + 1}`,
      clientId: `client-reader-${grants.size + 1}`,
      clientName: "ReadOnly Agent",
      scopes: READ_SCOPES,
      locale,
    });

  const dispose = () =>
    Effect.runPromise(
      Effect.forEach(instances, (web) => Effect.promise(() => web.dispose()), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.andThen(Effect.promise(() => runtime.dispose()))),
    );

  return {
    ...instance,
    createInstance,
    addUser,
    createWorkspace,
    addGrant,
    addReadWriteGrant,
    addReadOnlyGrant,
    run: runtime.runPromise,
    dispose,
  };
};
