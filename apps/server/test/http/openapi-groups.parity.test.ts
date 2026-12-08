import { expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Order from "effect/Order";
import * as Str from "effect/String";

const contractsDoc = `${import.meta.dir}/../../../../docs/design/http-mcp-contracts.md`;
const groupsHeading = /^### 3\.5 Groups\n([\s\S]*?)^### 3\.6 /m;
const statedCounts = /^(\d+) groups, (\d+) endpoints\./m;
const endpointRow = /^\| `(\w+)` \| `(\w+)` \|/gm;

// Section 3.5 of http-mcp-contracts.md states the group and endpoint counts and has one
// table row per endpoint. The OpenAPI document has one operation per `group.endpoint`.
const groupsSection = async () =>
  groupsHeading.exec(await Bun.file(contractsDoc).text())?.[1] ?? "";

const contract = () => {
  const endpoints: string[] = [];
  HttpApi.reflect(Api, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      endpoints.push(`${group.identifier}.${endpoint.identifier}`);
    },
  });
  return { groups: OpenApi.fromApi(Api).tags.length, endpoints: Arr.sort(endpoints, Order.String) };
};

test("http-mcp-contracts.md 3.5 states the generated OpenAPI group and endpoint counts", async () => {
  const { groups, endpoints } = contract();
  const stated = statedCounts.exec(await groupsSection());
  expect(stated).not.toBeNull();
  expect({ groups: Number(stated?.[1]), endpoints: Number(stated?.[2]) }).toEqual({
    groups,
    endpoints: endpoints.length,
  });
});

test("http-mcp-contracts.md 3.5 has one table row per endpoint", async () => {
  const rows = Arr.map(
    Arr.fromIterable(Str.matchAll(endpointRow)(await groupsSection())),
    (m) => `${m[1]}.${m[2]}`,
  );
  expect(Arr.sort(rows, Order.String)).toEqual(contract().endpoints);
});
