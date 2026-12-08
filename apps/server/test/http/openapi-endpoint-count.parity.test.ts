import { expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as OpenApi from "effect/http-api/OpenApi";

const contractsDoc = `${import.meta.dir}/../../../../docs/design/http-mcp-contracts.md`;
const statedCounts = /^(\d+) groups, (\d+) endpoints\./m;
const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

// http-mcp-contracts.md states the size of the generated OpenAPI document in one sentence.
test("http-mcp-contracts.md states the generated OpenAPI group and endpoint counts", async () => {
  const spec = OpenApi.fromApi(Api);
  const operations = Arr.flatMap(Object.values(spec.paths), (item) =>
    Arr.filter(Object.keys(item), (key) => methods.has(key)),
  );
  const stated = statedCounts.exec(await Bun.file(contractsDoc).text());
  expect(stated).not.toBeNull();
  expect({ groups: Number(stated?.[1]), endpoints: Number(stated?.[2]) }).toEqual({
    groups: spec.tags.length,
    endpoints: operations.length,
  });
});
