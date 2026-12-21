import { expect, test } from "bun:test";
import { type Principal, READ_SCOPES, Unauthorized } from "@kvitbit/api-contract";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { json, makeHarness, TEST_NOW } from "./harness";

test.each(["gcp", "cloudflare"] as const)(
  "the %s router accepts the authenticated internal MCP caller",
  async (provider) => {
    const edgeHeaders = provider === "cloudflare" ? { "x-origin-secret": "test-secret" } : {};
    let mcpPrincipal: Principal | undefined;
    let sessionPrincipal: Principal | undefined;
    const harness = makeHarness({
      withMcp: true,
      config: {
        edge:
          provider === "cloudflare"
            ? { provider, originSecret: Redacted.make("test-secret") }
            : { provider },
      },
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
        fromApiKey: () => Effect.fail(Unauthorized.make({ reason: "invalid" })),
        fromSessionCookie: () => Effect.succeedNone,
        fromMcpGrant: () => Effect.succeedNone,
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
          transport: "bearer",
        },
      };
      const path = `/api/v1/workspaces/${workspaceId}/bank-accounts`;
      const external = await harness.fetch(path, {
        headers: { ...edgeHeaders, authorization: "Bearer mcp-test" },
      });
      expect(external.status).toBe(401);
      const session = await harness.fetch(path, {
        headers: { ...edgeHeaders, authorization: "Bearer session-test" },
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
        headers: {
          ...edgeHeaders,
          "content-type": "application/json",
          authorization: "Bearer mcp-test",
        },
      });
      expect(mcp.status).toBe(200);
      expect(await mcp.json()).toMatchObject({
        result: { isError: false, structuredContent: { result: [] } },
      });
    } finally {
      await harness.dispose();
    }
  },
);
