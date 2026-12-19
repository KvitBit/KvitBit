import { expect, test } from "bun:test";
import {
  Api,
  FreshSession,
  MCP_RESOURCES,
  MCP_TOOLS,
  SessionOnly,
  toolJsonSchema,
  WorkspaceMember,
} from "@kvitbit/api-contract";
import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { httpEndpointPolicies } from "../../src/mcp/httpOperations";
import { generatedHttpTools } from "../../src/mcp/httpToolsCatalog";

test("every HTTP capability has a published MCP tool or an explicit exclusion", () => {
  const legacy = new Set(Arr.map(MCP_TOOLS, ({ name }) => name));
  const generated = new Map(
    Arr.map(Arr.fromIterable(generatedHttpTools), ([name, tool]) => [
      tool.operation.operationId,
      name,
    ]),
  );
  const inventory = new Set<string>();
  const invalid: string[] = [];

  HttpApi.reflect(Api, {
    onGroup: Fn.constVoid,
    onEndpoint: ({ group, endpoint, middleware }) => {
      const id = `${group.identifier}.${endpoint.identifier}`;
      inventory.add(id);
      const policy = httpEndpointPolicies.get(id);
      if (policy === undefined) {
        invalid.push(`${id} lacks an exposure policy`);
      } else if ("channel" in policy || "gap" in policy) {
        const reason = "gap" in policy ? policy.gap : policy.channel;
        if (Str.trim(reason) === "") invalid.push(`${id} lacks a channel reason or follow-up`);
      } else if ("credential" in policy) {
        const expected = policy.credential === "fresh-session" ? FreshSession.key : SessionOnly.key;
        if (
          Str.trim(policy.reason) === "" ||
          !Arr.some(Arr.fromIterable(middleware), ({ key }) => key === expected)
        ) {
          invalid.push(`${id} lacks its declared credential guard`);
        }
      } else if ("legacy" in policy) {
        if (!legacy.has(policy.legacy)) invalid.push(`${id} refers to an unknown legacy tool`);
      } else if ("resource" in policy) {
        if (!Arr.some(MCP_RESOURCES, ({ uri }) => uri === policy.resource)) {
          invalid.push(`${id} refers to an unknown MCP resource`);
        }
      } else {
        const middlewareKeys = new Set(Arr.map(Arr.fromIterable(middleware), ({ key }) => key));
        if (
          !(generated.has(id) && middlewareKeys.has(WorkspaceMember.key)) ||
          middlewareKeys.has(SessionOnly.key) ||
          middlewareKeys.has(FreshSession.key)
        ) {
          invalid.push(`${id} lacks a generated tool or uses incompatible middleware`);
        }
      }
    },
  });

  expect(invalid).toEqual([]);
  expect(new Set(httpEndpointPolicies.keys())).toEqual(inventory);
  expect(generated.size).toBe(generatedHttpTools.size);
  expect(Arr.filter(Arr.fromIterable(legacy), (name) => generatedHttpTools.has(name))).toEqual([]);
});

test("the legacy tool names, schemas, and annotations match the published contract", () => {
  const snapshot = Arr.map(MCP_TOOLS, ({ name, input, output, annotations }) => ({
    name,
    inputSchema: toolJsonSchema(input),
    outputSchema: toolJsonSchema(output),
    annotations,
  }));
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
  // Includes ValueChange|RedactedChange (WS-04A), SystemJob.AddressBookHealth (ADR-0017),
  // WS-04B1 expanded EntityKind/IssueCode/AlertTopic schemas, WS-06B ExpenseSummary.supplierContactId
  // and server filter query fields, and WS-07A optional client-minted UUIDv7 create IDs.
  expect(CryptoHasher.hash("sha256", Effect.runSync(encode(snapshot)), "hex")).toBe(
    "7fce14401d0f0d96b3972f84840d18b4e65706bfa8529de718a365cb951a31cd",
  );
});
