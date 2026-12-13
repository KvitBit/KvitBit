import { afterEach, describe, expect, test } from "bun:test";
import { MCP_METHODS } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { makeMcpHarness } from "./harness";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const METHOD_NOT_FOUND = -32_601;
const decodeErrorCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.Finite }));

// `/docs/mcp` lists MCP_METHODS; the transport must answer exactly those.
describe("MCP methods documented in /docs/mcp", () => {
  test("the transport answers every documented method and rejects undocumented ones", async () => {
    const h = makeMcpHarness();
    cleanup = h.dispose;
    const owner = h.addUser("Docs Owner");
    const ws = await h.createWorkspace(owner);
    const grant = h.addReadWriteGrant(owner, ws.workspaceId);
    const errorCode = async (method: string) => {
      const { json } = await h.rpc(grant.token, method, {});
      return decodeErrorCode(json["error"]).pipe(
        Option.map(({ code }) => code),
        Option.getOrNull,
      );
    };
    const documented = await Promise.all(Arr.map(MCP_METHODS, errorCode));
    expect(Arr.filter(documented, (code) => code === METHOD_NOT_FOUND)).toEqual([]);
    expect(await errorCode("prompts/list")).toBe(METHOD_NOT_FOUND);
    expect(await errorCode("resources/subscribe")).toBe(METHOD_NOT_FOUND);
  }, 30_000);
});
