import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { compatibilityIssues, policyIssue } from "./check-openapi-compat";

const path = "/api/v2/widgets";
const media = (schema: Schema.Json) => ({ content: { "application/json": { schema } } });
const text = { type: "string" };
const object = (properties: Schema.JsonObject, required: readonly string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const operation = {
  requestBody: { ...media(object({ name: text, color: text }, ["name"])), required: true },
  parameters: [{ name: "q", in: "query", required: false, schema: text }],
  responses: {
    200: media(object({ name: text, color: { enum: ["red", "blue"] } }, ["name"])),
    400: media({ $ref: "#/components/schemas/Error" }),
  },
};

const spec = (post: Schema.Json = operation, error: Schema.Json = object({ message: text })) => ({
  paths: { [path]: { post } },
  components: { schemas: { Error: error } },
});

test("checks existing versioned paths and methods and allows a new API version", () => {
  const base = spec();
  expect(compatibilityIssues({ base, head: { paths: {} } })).toEqual([`${path}: removed path`]);
  expect(compatibilityIssues({ base, head: { paths: { [path]: {} } } })).toEqual([
    `POST ${path}: removed method`,
  ]);
  expect(
    compatibilityIssues({
      base,
      head: { ...base, paths: { ...base.paths, "/api/v3/widgets": { post: operation } } },
    }),
  ).toEqual([]);
  expect(
    compatibilityIssues({
      base: { paths: { "/api/mobile/releases/latest": { get: {} } } },
      head: { paths: {} },
    }),
  ).toEqual([]);
});

test("rejects removed response properties and narrowed response types and enums", () => {
  const base = spec();
  const response = (success: Schema.Json) =>
    spec({
      ...operation,
      responses: { ...operation.responses, 200: media(success) },
    });
  const changed = [
    object({ name: text }, ["name"]),
    object({ name: { type: "integer" }, color: { enum: ["red", "blue"] } }, ["name"]),
    object({ name: text, color: { enum: ["red"] } }, ["name"]),
  ];
  for (const success of changed) {
    expect(compatibilityIssues({ base, head: response(success) })).toEqual([
      `POST ${path}: response 200 changed application/json schema`,
    ]);
  }
  expect(
    compatibilityIssues({
      base,
      head: response(
        object({ name: text, color: { enum: ["blue", "red"] }, size: { type: "integer" } }, [
          "name",
        ]),
      ),
    }),
  ).toEqual([]);
});

test("rejects nested required request fields, required parameters, and narrowed request types", () => {
  const payload = (child: Schema.Json) => ({
    ...media(object({ child }, ["child"])),
    required: true,
  });
  const base = spec({ ...operation, requestBody: payload(object({ name: text })) });
  const head = spec({
    ...operation,
    requestBody: payload(object({ name: { enum: ["fixed"] } }, ["name"])),
    parameters: [
      { name: "mandatory", in: "query", required: true, schema: text },
      { name: "q", in: "query", required: false, schema: { type: "integer" } },
    ],
  });
  expect(compatibilityIssues({ base, head })).toEqual([
    `POST ${path}: narrowed parameter schema for query q`,
    `POST ${path}: new required parameter query mandatory`,
    `POST ${path}: request body changed application/json schema`,
  ]);
});

test("follows referenced schemas and ignores descriptions and equivalent enum order", () => {
  const renamedError = {
    ...object({ message: { ...text, description: "Error detail" } }),
    description: "Error",
  };
  expect(compatibilityIssues({ base: spec(), head: spec(operation, renamedError) })).toEqual([]);
  expect(
    compatibilityIssues({
      base: spec(),
      head: spec(operation, object({ message: { type: "integer" } })),
    }),
  ).toEqual([`POST ${path}: changed error response 400`]);
});

test("pre-GA requires a fresh reason and a floor bump, and strict always rejects a break", () => {
  const issues = ["removed path"];
  const base = { mode: "pre-ga", native: 1, js: 1, reason: "prior break" } as const;
  const approved = { ...base, js: 2, reason: "new break" };
  expect(policyIssue({ issues, base, head: approved })).toBeUndefined();
  expect(policyIssue({ issues, base, head: { ...approved, js: 1 } })).toContain("Pre-GA");
  expect(policyIssue({ issues, base, head: { ...approved, reason: base.reason } })).toContain(
    "Pre-GA",
  );
  expect(policyIssue({ issues, base, head: { ...approved, mode: "strict" } })).toContain(
    "Strict mode",
  );
  expect(policyIssue({ issues, base: { ...base, mode: "strict" }, head: approved })).toContain(
    "Strict mode",
  );
  expect(policyIssue({ issues: [], base, head: base })).toBeUndefined();
});

test("rejects removing a query parameter from an endpoint that still decodes query input", () => {
  const kept = { name: "limit", in: "query", required: false, schema: { type: "integer" } };
  const base = spec({ ...operation, parameters: [...operation.parameters, kept] });
  const head = spec({ ...operation, parameters: [kept] });
  expect(compatibilityIssues({ base, head })).toEqual([`POST ${path}: removed parameter query q`]);
});

test("checks newly declared request properties against the base additional property schema", () => {
  const request = (shape: Schema.JsonObject) =>
    spec({
      ...operation,
      requestBody: { ...media(shape), required: true },
    });
  const open = { type: "object", additionalProperties: true };
  const named = { ...open, properties: { name: { type: "integer" } } };
  expect(compatibilityIssues({ base: request(open), head: request(named) })).toEqual([
    `POST ${path}: request body changed application/json schema`,
  ]);
  expect(
    compatibilityIssues({
      base: request({ ...open, additionalProperties: false }),
      head: request({ ...named, additionalProperties: false }),
    }),
  ).toEqual([]);
});

test("checks parameter, request body, and error response component references", () => {
  const references = (required: boolean, type: string) => ({
    paths: {
      [path]: {
        post: {
          parameters: [{ $ref: "#/components/parameters/Query" }],
          requestBody: { $ref: "#/components/requestBodies/Body" },
          responses: { 400: { $ref: "#/components/responses/Error" } },
        },
      },
    },
    components: {
      parameters: { Query: { ...operation.parameters[0], required } },
      requestBodies: {
        Body: { ...media(object({ name: text }, required ? ["name"] : [])), required: true },
      },
      responses: { Error: media(object({ message: { type } })) },
    },
  });
  expect(
    compatibilityIssues({ base: references(false, "string"), head: references(true, "integer") }),
  ).toEqual([
    `POST ${path}: changed error response 400`,
    `POST ${path}: new required parameter query q`,
    `POST ${path}: request body changed application/json schema`,
  ]);
});

test("rejects replacing the final named query parameter with a restrictive query record", async () => {
  const base = OpenApi.fromApi(
    HttpApi.make("compat-test").add(
      HttpApiGroup.make("widgets").add(
        HttpApiEndpoint.get("list", path, {
          query: Schema.Struct({ language: Schema.optionalKey(Schema.String) }),
          success: Schema.String,
        }),
      ),
    ),
  );
  const head = OpenApi.fromApi(
    HttpApi.make("compat-test").add(
      HttpApiGroup.make("widgets").add(
        HttpApiEndpoint.get("list", path, {
          query: Schema.Record(Schema.String, Schema.Literal("yes")),
          success: Schema.String,
        }),
      ),
    ),
  );
  const decodePaths = Schema.decodeUnknownEffect(Schema.Struct({ paths: Schema.JsonObject }));
  const documents = await Effect.runPromise(
    Effect.all({ base: decodePaths(base), head: decodePaths(head) }, { concurrency: 2 }),
  );
  expect(compatibilityIssues(documents)).toEqual([`GET ${path}: removed parameter query language`]);
});

test("rejects policy rollback even when the OpenAPI contract has not changed", () => {
  const base = { mode: "strict", native: 2, js: 2, reason: "" } as const;
  expect(policyIssue({ issues: [], base, head: { ...base, mode: "pre-ga" } })).toContain(
    "downgraded",
  );
  expect(policyIssue({ issues: [], base, head: { ...base, native: 1 } })).toContain(
    "cannot decrease",
  );
});

test("rejects widening response values and dropping an unhandled request constraint", () => {
  const response = (success: Schema.Json) =>
    spec({
      ...operation,
      responses: { ...operation.responses, 200: media(success) },
    });
  const request = (shape: Schema.Json) =>
    spec({
      ...operation,
      requestBody: { ...media(shape), required: true },
    });
  expect(
    compatibilityIssues({
      base: response({ enum: ["red"] }),
      head: response({ enum: ["red", "blue"] }),
    }),
  ).toEqual([`POST ${path}: response 200 changed application/json schema`]);
  expect(
    compatibilityIssues({
      base: request({ type: "object", not: { required: ["legacy"] } }),
      head: request({ type: "object" }),
    }),
  ).toEqual([`POST ${path}: request body changed application/json schema`]);
});

test("allows compatible object fields on existing generated response variants", async () => {
  const a = Schema.TaggedStruct("A", {});
  const b = Schema.TaggedStruct("B", {});
  const added = Schema.TaggedStruct("A", { detail: Schema.optionalKey(Schema.String) });
  const required = Schema.TaggedStruct("A", { detail: Schema.String });
  const c = Schema.TaggedStruct("C", {});
  const decodePaths = Schema.decodeUnknownEffect(Schema.Struct({ paths: Schema.JsonObject }));
  const document = (success: Schema.Top) =>
    HttpApi.make("compat-test")
      .add(HttpApiGroup.make("widgets").add(HttpApiEndpoint.get("list", path, { success })))
      .pipe(OpenApi.fromApi, decodePaths);
  const { base, optional, requiredField, newVariant } = await Effect.runPromise(
    Effect.all(
      {
        base: document(Schema.Union([a, b])),
        optional: document(Schema.Union([added, b])),
        requiredField: document(Schema.Union([required, b])),
        newVariant: document(Schema.Union([a, b, c])),
      },
      { concurrency: 4 },
    ),
  );
  expect(compatibilityIssues({ base, head: optional })).toEqual([]);
  expect(compatibilityIssues({ base: optional, head: requiredField })).toEqual([]);
  expect(compatibilityIssues({ base, head: newVariant })).toEqual([
    `GET ${path}: response 200 changed application/json schema`,
  ]);
});
