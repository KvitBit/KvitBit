/**
 * An authorized MCP client end to end: real Better Auth OAuth (DCR + PKCE + consent), real
 * `PrincipalResolverLive`, and the production `/mcp` routes. Checks `initialize`, `tools/list`
 * parity with the published discovery, and scope enforcement on `tools/call` for narrowed grants.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { BunHttpServer } from "@effect/platform-bun";
import {
  ALL_SCOPES,
  httpEndpointPolicies,
  httpMcpToolName,
  MCP_PATH,
  MCP_SERVER_NAME,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_TOOLS,
  mcpToolDiscovery,
  READ_SCOPES,
  SESSION_COOKIE,
} from "@kvitbit/api-contract";
import { actionScope } from "@kvitbit/core/contract";
import type { Action, Scope, ScopeArea, ScopeLevel } from "@kvitbit/domain/contract";
import { UserId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { PrincipalResolverLive } from "../../src/auth/PrincipalResolverLive";
import { RateLimiterMemory } from "../../src/http";
import { McpConfigTest, McpRoutesLive } from "../../src/mcp";
import { seedWorkspaceRow } from "../http/credentials/seed";
import { json, makeHarness, ORIGIN } from "../http/harness";

const resource = `${ORIGIN}${MCP_PATH}`;
const must = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};
const redirectUri = "https://oauth-client.example.test/callback";
const clientMetadata = {
  client_name: "Authorized MCP test client",
  redirect_uris: [redirectUri],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  scope: "kvitbit:read kvitbit:write offline_access",
};
const identity = { email: "mcp-client-owner@example.test", password: "OAuth-test-password-123" };

const encodeBase64Url = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const base64Url = (bytes: Uint8Array) => encodeBase64Url(bytes).pipe(Effect.runSync);

const userFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    user: Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String }),
  }),
);
const clientFields = Schema.decodeUnknownEffect(Schema.Struct({ client_id: Schema.String }));
const redirectFields = Schema.decodeUnknownEffect(Schema.Struct({ redirectTo: Schema.String }));
const tokenFields = Schema.decodeUnknownEffect(Schema.Struct({ access_token: Schema.String }));
const initializeFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    result: Schema.Struct({
      protocolVersion: Schema.String,
      serverInfo: Schema.Struct({ name: Schema.String }),
      capabilities: Schema.Unknown,
    }),
  }),
);
const listedTools = Schema.decodeUnknownEffect(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          description: Schema.String,
          inputSchema: Schema.Json,
        }),
      ),
    }),
  }),
);
const callResult = Schema.decodeUnknownEffect(
  Schema.Struct({
    result: Schema.Struct({ isError: Schema.Boolean, structuredContent: Schema.Unknown }),
  }),
);

// ---------------------------------------------------------------------------------------------
// Structural JSON Schema validation (no validator dependency): enough to prove that every
// advertised `inputSchema` is a well-formed object schema a client can consume.
// ---------------------------------------------------------------------------------------------

const isJsonObject = Schema.is(Schema.JsonObject);
const isObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  isJsonObject(value);
const isList = Schema.is(Schema.Array(Schema.Json));
const isString = Schema.is(Schema.String);
const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

const validType = (type: Schema.Json | undefined) =>
  type === undefined ||
  (isString(type) && SCHEMA_TYPES.has(type)) ||
  (isList(type) && type.length > 0 && Arr.every(type, (t) => isString(t) && SCHEMA_TYPES.has(t)));

const childSchemas = (node: Schema.JsonObject): ReadonlyArray<readonly [string, Schema.Json]> => {
  const { properties, items, additionalProperties, $defs } = node;
  const named = (prefix: string, group: Schema.Json | undefined) =>
    isObject(group)
      ? Arr.map(Rec.toEntries(group), ([key, child]) => [`${prefix}.${key}`, child] as const)
      : [];
  const nested = (path: string, child: Schema.Json | undefined) =>
    child === undefined ? [] : [[path, child] as const];
  return [
    ...named("properties", properties),
    ...named("$defs", $defs),
    ...(isList(items)
      ? Arr.map(items, (child, i) => [`items[${i}]`, child] as const)
      : nested("items", items)),
    ...nested("additionalProperties", additionalProperties),
    ...Arr.flatMap(COMBINATORS, (key) => {
      const group = node[key];
      return isList(group) ? Arr.map(group, (child, i) => [`${key}[${i}]`, child] as const) : [];
    }),
  ];
};

const ownIssues = (node: Schema.JsonObject, path: string) => {
  const issues: string[] = [];
  if (!validType(node["type"])) issues.push(`${path}: invalid type`);
  const { required, properties, $ref } = node;
  if (required !== undefined) {
    const names = isList(required) && Arr.every(required, isString) ? required : undefined;
    if (names === undefined) issues.push(`${path}: required must list strings`);
    else if (!isObject(properties)) issues.push(`${path}: required without properties`);
    else
      for (const name of names) {
        if (!(name in properties))
          issues.push(`${path}: required key ${String(name)} is not declared`);
      }
  }
  if ($ref !== undefined && !(isString($ref) && Str.startsWith("#/")($ref)))
    issues.push(`${path}: unsupported $ref`);
  for (const key of COMBINATORS) {
    const group = node[key];
    if (group !== undefined && !(isList(group) && group.length > 0))
      issues.push(`${path}: ${key} must be a non-empty array`);
  }
  return issues;
};

const nodeIssues = (node: Schema.Json, path: string): ReadonlyArray<string> => {
  if (node === true || node === false) return [];
  if (!isObject(node)) return [`${path}: expected a schema object`];
  return [
    ...ownIssues(node, path),
    ...Arr.flatMap(childSchemas(node), ([key, child]) => nodeIssues(child, `${path}.${key}`)),
  ];
};

const resolves = (root: Schema.Json, ref: string) => {
  let cursor: Schema.Json | undefined = root;
  for (const segment of Str.split(Str.slice(2)(ref), "/")) {
    cursor = isObject(cursor) ? cursor[segment] : undefined;
  }
  return cursor !== undefined;
};

const refs = (node: Schema.Json): ReadonlyArray<string> => {
  if (isList(node)) return Arr.flatMap(node, refs);
  if (!isObject(node)) return [];
  const own = isString(node["$ref"]) ? [node["$ref"]] : [];
  return [...own, ...Arr.flatMap(Rec.values(node), refs)];
};

const inputSchemaIssues = (schema: Schema.Json): ReadonlyArray<string> => [
  ...(isObject(schema) && schema["type"] === "object" ? [] : ["$: root type must be object"]),
  ...nodeIssues(schema, "$"),
  ...Arr.flatMap(refs(schema), (ref) => (resolves(schema, ref) ? [] : [`unresolved ${ref}`])),
];

test("the structural validator rejects malformed input schemas", () => {
  expect(
    inputSchemaIssues({ type: "object", properties: { a: { type: "string" } }, required: ["a"] }),
  ).toEqual([]);
  expect(inputSchemaIssues({ type: "string" })).not.toEqual([]);
  expect(inputSchemaIssues({ type: "object", properties: {}, required: ["a"] })).not.toEqual([]);
  expect(inputSchemaIssues({ type: "object", properties: { a: { type: "nope" } } })).not.toEqual(
    [],
  );
  expect(
    inputSchemaIssues({ type: "object", properties: { a: { $ref: "#/$defs/x" } } }),
  ).not.toEqual([]);
  expect(inputSchemaIssues({ type: "object", properties: { a: { anyOf: [] } } })).not.toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// Expected tool admission, derived from the published discovery plus the scope of each action.
// ---------------------------------------------------------------------------------------------

type Requirement = { readonly mode: "every" | "some"; readonly actions: ReadonlyArray<Action> };

const requirements = new Map<string, Requirement>([
  ...Arr.map(MCP_TOOLS, (tool) => [tool.name, { mode: "every", actions: tool.actions }] as const),
  ...Arr.flatMap(Arr.fromIterable(httpEndpointPolicies), ([id, policy]) =>
    "action" in policy
      ? [
          [
            httpMcpToolName(id),
            { mode: "some", actions: [policy.action, ...(policy.anyOf ?? [])] },
          ] as const,
        ]
      : [],
  ),
]);

const covers = (scopes: ReadonlyArray<Scope>, area: ScopeArea, level: ScopeLevel) =>
  Arr.some(
    scopes,
    (scope) => scope === `${area}:write` || (level === "read" && scope === `${area}:read`),
  );

const admits = (scopes: ReadonlyArray<Scope>, action: Action) => {
  const { area, level } = actionScope(action);
  return covers(scopes, area, level);
};

const expectedTools = (scopes: ReadonlyArray<Scope>) =>
  Arr.filter(
    Arr.map(mcpToolDiscovery, (tool) => tool.name),
    (name) => {
      const requirement = requirements.get(name);
      if (requirement === undefined) throw new Error(`No policy for discovered tool ${name}`);
      const check = (action: Action) => admits(scopes, action);
      return requirement.mode === "every"
        ? Arr.every(requirement.actions, check)
        : Arr.some(requirement.actions, check);
    },
  );

// ---------------------------------------------------------------------------------------------
// Fixture: one owner, one Workspace, and a function that connects a fresh OAuth client per grant.
// ---------------------------------------------------------------------------------------------

type Grant =
  | { readonly access: "read" | "read_write" }
  | { readonly access: "custom"; readonly scopes: ReadonlyArray<Scope> };

const makeFixture = async () => {
  const harness = makeHarness({ principalResolver: "live" });
  const core = Layer.succeedContext(await harness.runtime.context());
  const mcp = HttpRouter.toWebHandler(
    McpRoutesLive.pipe(
      Layer.provide([
        core,
        RateLimiterMemory,
        PrincipalResolverLive.pipe(Layer.provide(core)),
        McpConfigTest({ appOrigin: ORIGIN }),
        BunHttpServer.layerHttpServices,
      ]),
    ),
    { disableLogger: true },
  );
  const post = (path: string, body: Schema.Json, session?: string) => {
    const headers = new Headers({ origin: ORIGIN, "content-type": "application/json" });
    if (session !== undefined) headers.set("cookie", session);
    return harness.fetch(path, { ...json(body), method: "POST", headers });
  };

  await harness.run(TestClock.setTime(Clock.currentTimeMillis.pipe(Effect.runSync)));
  const signUp = await post("/api/auth/sign-up/email", { ...identity, name: "MCP owner" });
  must(signUp.status === 200, "sign-up failed");
  const { user } = userFields(await signUp.json()).pipe(Effect.runSync);
  await harness.run(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`update auth."user" set email_verified = true where id = ${user.id}`,
    ),
  );
  const signIn = await post("/api/auth/sign-in/email", identity);
  must(signIn.status === 200, "sign-in failed");
  const cookie = Arr.findFirst(
    signIn.headers.getSetCookie(),
    Str.startsWith(`${SESSION_COOKIE}=`),
  ).pipe(
    Option.map((value) => Str.split(value, ";")[0]),
    Option.getOrThrowWith(() => new Error("Better Auth did not return a session cookie")),
  );
  const { workspaceId } = await harness.createWorkspace(
    { ...user, id: UserId.make(user.id) },
    { name: "MCP Client Workspace" },
  );
  await seedWorkspaceRow(harness, workspaceId, "mcp-client", "MCP Client Workspace");

  const authorize = async (clientId: string, challenge: string, state: string) => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "kvitbit:write offline_access",
      resource,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const response = await harness.fetch(`/api/auth/oauth2/authorize?${query}`, {
      headers: { cookie },
      redirect: "manual",
    });
    must(response.status === 302 || response.status === 303, "authorize did not redirect");
    const location = new URL(response.headers.get("location") ?? "", ORIGIN);
    must(location.pathname === "/oauth/consent", `unexpected redirect ${location.pathname}`);
    const consentId = location.searchParams.get("consent_id");
    if (consentId === null) throw new Error("The consent redirect must include consent_id");
    return `/api/v1/oauth/consents/${encodeURIComponent(consentId)}`;
  };

  const connect = async (grant: Grant) => {
    const registered = await post("/api/auth/oauth2/register", clientMetadata);
    must(registered.ok, "client registration failed");
    const { client_id: clientId } = clientFields(await registered.json()).pipe(Effect.runSync);
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const state = base64Url(crypto.getRandomValues(new Uint8Array(12)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const consentPath = await authorize(clientId, base64Url(new Uint8Array(digest)), state);
    const decision = await post(
      consentPath,
      { _tag: "Approve", workspace: workspaceId, grant },
      cookie,
    );
    must(decision.status === 200, "consent approval failed");
    const { redirectTo } = redirectFields(await decision.json()).pipe(Effect.runSync);
    const code = new URL(redirectTo).searchParams.get("code");
    if (code === null) throw new Error("Better Auth did not return an authorization code");
    const exchange = await harness.fetch("/api/auth/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        resource,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    });
    must(exchange.status === 200, "token exchange failed");
    return tokenFields(await exchange.json()).pipe(Effect.runSync).access_token;
  };

  const rpc = (token: string | undefined, method: string, params?: Schema.Json) => {
    const headers = new Headers({ "content-type": "application/json" });
    if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
    return mcp.handler(
      new Request(resource, {
        ...json({ jsonrpc: "2.0", id: 1, method, params }),
        method: "POST",
        headers,
      }),
    );
  };

  return {
    mcp,
    connect,
    rpc,
    dispose: async () => {
      await mcp.dispose();
      await harness.dispose();
    },
  };
};

type Fixture = Awaited<ReturnType<typeof makeFixture>>;
let fixture: Fixture;

beforeAll(async () => {
  fixture = await makeFixture();
}, 30_000);

afterAll(async () => {
  await fixture.dispose();
});

const listFor = async (token: string) => {
  const response = await fixture.rpc(token, "tools/list");
  must(response.status === 200, `tools/list returned ${response.status}`);
  return listedTools(await response.json()).pipe(Effect.runSync).result.tools;
};

const initialize = async (token: string) => {
  const response = await fixture.rpc(token, "initialize", {
    protocolVersion: MCP_SUPPORTED_PROTOCOL_VERSIONS[0],
    capabilities: {},
    clientInfo: { name: "authorized-tools-test", version: "1.0.0" },
  });
  must(response.status === 200, `initialize returned ${response.status}`);
  return initializeFields(await response.json()).pipe(Effect.runSync).result;
};

const discovered = Arr.map(mcpToolDiscovery, (tool) => tool.name);
// Rule R3: the owner cannot leave, so `member.leave` hides `team_leave` from every owner grant.
// All other discovered tools are role-admitted for an owner; the published list is a union
// across roles, so no single role lists all of it.
const ownerCannot = ["team_leave"];
const sorted = (names: ReadonlyArray<string>) => Arr.sort(names, Str.Order);

test("/mcp rejects unauthenticated requests and points at the protected resource metadata", async () => {
  for (const token of [undefined, "not-a-real-token"]) {
    const response = await fixture.rpc(token, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toStartWith("Bearer ");
    expect(challenge).toContain(`${ORIGIN}/.well-known/oauth-protected-resource`);
    expect(Str.includes('error="invalid_token"')(challenge)).toBe(token !== undefined);
  }
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    const response = await fixture.mcp.handler(new Request(`${ORIGIN}${path}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resource,
      authorization_servers: [`${ORIGIN}/api/auth`],
      bearer_methods_supported: ["header"],
      resource_name: MCP_SERVER_NAME,
    });
  }
});

test("a full-access OAuth client initializes and lists exactly the published tools", async () => {
  const token = await fixture.connect({ access: "read_write" });
  const server = await initialize(token);
  expect(server.serverInfo.name).toBe(MCP_SERVER_NAME);
  expect(Arr.some(MCP_SUPPORTED_PROTOCOL_VERSIONS, (v) => v === server.protocolVersion)).toBe(true);
  expect(server.capabilities).toHaveProperty("tools");

  const tools = await listFor(token);
  const names = Arr.map(tools, (tool) => tool.name);
  expect(new Set(names).size).toBe(names.length);
  expect(sorted(names)).toEqual(sorted(Arr.difference(discovered, ownerCannot)));
  expect(sorted(names)).toEqual(sorted(Arr.difference(expectedTools(ALL_SCOPES), ownerCannot)));
  const problems = Arr.flatMap(tools, (tool) => [
    ...(Str.trim(tool.description) === "" ? [`${tool.name}: empty description`] : []),
    ...Arr.map(inputSchemaIssues(tool.inputSchema), (issue) => `${tool.name}: ${issue}`),
  ]);
  expect(problems).toEqual([]);

  // The tools an owner never sees are still published and still refused, never executed.
  for (const name of ownerCannot) {
    expect(discovered).toContain(name);
    const refused = await fixture.rpc(token, "tools/call", { name, arguments: {} });
    const { result } = callResult(await refused.json()).pipe(Effect.runSync);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { _tag: "Forbidden" } });
  }
});

const narrowed: ReadonlyArray<readonly [string, Grant, ReadonlyArray<Scope>]> = [
  ["documents:read only", { access: "custom", scopes: ["documents:read"] }, ["documents:read"]],
  ["every read scope", { access: "read" }, READ_SCOPES],
];

test.each(narrowed)(
  "%s lists only admitted tools and every other call is Forbidden",
  async (_label, grant, scopes) => {
    const token = await fixture.connect(grant);
    const expected = expectedTools(scopes);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(discovered.length);

    const names = Arr.map(await listFor(token), (tool) => tool.name);
    expect(sorted(names)).toEqual(sorted(expected));

    const outside = Arr.filter(discovered, (name) => !expected.includes(name));
    const legacy = new Set<string>(Arr.map(MCP_TOOLS, (tool) => tool.name));
    expect(Arr.some(outside, (name) => legacy.has(name))).toBe(true);
    expect(Arr.some(outside, (name) => !legacy.has(name))).toBe(true);
    for (const name of outside) {
      const response = await fixture.rpc(token, "tools/call", { name, arguments: {} });
      expect(response.status).toBe(200);
      const { result } = callResult(await response.json()).pipe(Effect.runSync);
      expect({ name, isError: result.isError }).toEqual({ name, isError: true });
      expect({ name, forbidden: result.structuredContent }).toMatchObject({
        name,
        forbidden: { error: { _tag: "Forbidden" } },
      });
    }
  },
  60_000,
);
