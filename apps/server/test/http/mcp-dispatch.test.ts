import { expect, test } from "bun:test";
import { type Principal, READ_SCOPES, Unauthorized } from "@kvitbit/api-contract";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { json, makeHarness, TEST_NOW } from "./harness";

test("the production API router accepts the internal MCP caller and rejects its bearer on HTTP", async () => {
  let mcpPrincipal: Principal | undefined;
  let sessionPrincipal: Principal | undefined;
  const harness = makeHarness({
    withMcp: true,
    principalResolver: Layer.succeed(PrincipalResolver, {
      fromApiRequest: (request) =>
        request.headers.get("authorization") === "Bearer session-test" &&
        sessionPrincipal !== undefined
          ? Effect.succeed(sessionPrincipal)
          : Effect.fail(Unauthorized.make({ reason: "invalid" })),
      fromMcpBearer: (request) =>
        request.headers.get("authorization") === "Bearer mcp-test" && mcpPrincipal !== undefined
          ? Effect.succeed(mcpPrincipal)
          : Effect.fail(Unauthorized.make({ reason: "invalid" })),
    }),
  });
  try {
    const user = harness.addUser("MCP user");
    const { workspaceId } = await harness.createWorkspace(user);
    mcpPrincipal = {
      userId: user.id,
      email: user.email,
      locale: "en",
      channel: "mcp",
      credential: {
        _tag: "McpGrant",
        grantId: "test-grant",
        clientId: "test-client",
        clientName: "Test client",
        workspaceId,
        scopes: [...READ_SCOPES],
      },
    };
    sessionPrincipal = {
      ...mcpPrincipal,
      channel: "mobile",
      credential: {
        _tag: "Session",
        sessionId: "test-session",
        authenticatedAt: DateTime.formatIso(DateTime.makeUnsafe(TEST_NOW)),
      },
    };
    const path = `/api/v1/workspaces/${workspaceId}/bank-accounts`;
    const external = await harness.fetch(path, {
      headers: { authorization: "Bearer mcp-test" },
    });
    expect(external.status).toBe(401);
    const session = await harness.fetch(path, {
      headers: { authorization: "Bearer session-test" },
    });
    expect(session.status).toBe(200);

    const mcp = await harness.fetch("/mcp", {
      method: "POST",
      ...json({
        jsonrpc: "2.0",
        id: "bank-accounts",
        method: "tools/call",
        params: { name: "workspace_list_bank_accounts", arguments: {} },
      }),
      headers: { "content-type": "application/json", authorization: "Bearer mcp-test" },
    });
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toMatchObject({
      result: { isError: false, structuredContent: { result: [] } },
    });
  } finally {
    await harness.dispose();
  }
});
