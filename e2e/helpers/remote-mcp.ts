import { type APIRequestContext, expect } from "@playwright/test";
import * as Schema from "effect/Schema";
import { decodeJson } from "./decode";

const clientSchema = Schema.Struct({ client_id: Schema.String });
const redirectSchema = Schema.Struct({ redirectTo: Schema.String });
const tokenSchema = Schema.Struct({ access_token: Schema.String });
const protocolVersion = "2025-11-25";

export const authorizeMcp = async (api: APIRequestContext, origin: string, workspace: string) => {
  const resource = `${origin}/mcp`;
  const redirectUri = "https://oauth-client.example.test/callback";
  const registration = await api.post("/api/auth/oauth2/register", {
    headers: { origin },
    data: {
      client_name: "Preview MCP test",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      scope: "kvitbit:write",
    },
  });
  expect(registration.ok(), await registration.text()).toBe(true);
  const { client_id } = await decodeJson(registration, clientSchema);
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const state = crypto.randomUUID();
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: redirectUri,
    scope: "kvitbit:write",
    resource,
    state,
    code_challenge: Buffer.from(challenge).toString("base64url"),
    code_challenge_method: "S256",
  });
  const authorization = await api.get(`/api/auth/oauth2/authorize?${query}`, { maxRedirects: 0 });
  expect([302, 303]).toContain(authorization.status());
  const consent = new URL(authorization.headers()["location"] ?? "", origin);
  expect(consent.pathname).toBe("/oauth/consent");
  const consentId = consent.searchParams.get("consent_id");
  expect(consentId).toBeTruthy();
  const approval = await api.post(`/api/v1/oauth/consents/${encodeURIComponent(consentId ?? "")}`, {
    headers: { origin },
    data: {
      _tag: "Approve",
      workspace,
      grant: { access: "custom", scopes: ["workspace:read", "documents:write"] },
    },
  });
  expect(approval.ok(), await approval.text()).toBe(true);
  const { redirectTo } = await decodeJson(approval, redirectSchema);
  const callback = new URL(redirectTo);
  expect(callback.origin + callback.pathname).toBe(redirectUri);
  expect(callback.searchParams.get("state")).toBe(state);
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();
  const token = await api.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      client_id,
      resource,
      code: code ?? "",
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
  });
  expect(token.ok()).toBe(true);
  const { access_token } = await decodeJson(token, tokenSchema);
  return { token: access_token, clientId: client_id };
};

const mcpRpc =
  (api: APIRequestContext, token: string) =>
  (method: string, id?: number, params?: Schema.JsonObject) =>
    api.post("/mcp", {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": protocolVersion,
      },
      data: { jsonrpc: "2.0", id, method, params },
    });

const toolResult = Schema.Struct({
  result: Schema.Struct({ isError: Schema.Literal(false), structuredContent: Schema.Unknown }),
});
const confirmation = Schema.Struct({
  _tag: Schema.Literal("ConfirmationRequired"),
  confirmationToken: Schema.String,
  summary: Schema.Struct({ document: Schema.Struct({ total: Schema.String }) }),
});
const connectedApps = Schema.Array(
  Schema.Struct({ grantId: Schema.String, client: Schema.Struct({ id: Schema.String }) }),
);

export const checkMcpWorkspace = async (
  api: APIRequestContext,
  token: string,
  workspace: string,
  contact: string,
) => {
  const rpc = mcpRpc(api, token);

  const initialized = await rpc("initialize", 1, {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: "kvitbit-preview-e2e", version: "1" },
  });
  expect(initialized.ok(), await initialized.text()).toBe(true);
  expect(await initialized.json()).toMatchObject({ id: 1, result: { protocolVersion } });
  expect((await rpc("notifications/initialized")).status()).toBe(202);
  const listed = await rpc("tools/list", 2);
  expect(listed.ok()).toBe(true);
  expect(await listed.json()).toMatchObject({
    id: 2,
    result: { tools: expect.arrayContaining([expect.objectContaining({ name: "get_workspace" })]) },
  });
  const result = await rpc("tools/call", 3, { name: "get_workspace", arguments: {} });
  expect(result.ok()).toBe(true);
  expect(await result.json()).toMatchObject({
    id: 3,
    result: { structuredContent: { workspace: { id: workspace } } },
  });

  const args = {
    from: {
      input: {
        kind: "invoice",
        contact,
        currency: "CZK",
        lines: [{ description: "MCP invoice", quantity: "1", unitPrice: "100", vat: "standard" }],
      },
    },
  };
  const preview = await rpc("tools/call", 4, { name: "issue_document", arguments: args });
  expect(preview.ok(), await preview.text()).toBe(true);
  const { result: previewResult } = await decodeJson(preview, toolResult);
  const proposal = Schema.decodeUnknownSync(confirmation)(previewResult.structuredContent);
  expect(Number(proposal.summary.document.total)).toBe(121);

  const issued = await rpc("tools/call", 5, {
    name: "issue_document",
    arguments: { ...args, confirm: true, confirmationToken: proposal.confirmationToken },
  });
  expect(issued.ok(), await issued.text()).toBe(true);
  const { result: issuedResult } = await decodeJson(issued, toolResult);
  expect(issuedResult.structuredContent).toMatchObject({
    _tag: "Confirmed",
    result: { document: { status: "issued", number: expect.any(String) } },
  });
};

export const revokeMcp = async (
  api: APIRequestContext,
  workspace: string,
  grant: Awaited<ReturnType<typeof authorizeMcp>>,
) => {
  const path = `/api/v1/workspaces/${workspace}/connected-apps`;
  const listed = await api.get(path);
  expect(listed.ok(), await listed.text()).toBe(true);
  const apps = await decodeJson(listed, connectedApps);
  const app = apps.find(({ client }) => client.id === grant.clientId);
  if (app === undefined) throw new Error("OAuth client is missing from connected apps");
  const revoked = await api.delete(`${path}/${encodeURIComponent(app.grantId)}`);
  expect(revoked.ok(), await revoked.text()).toBe(true);
  const denied = await mcpRpc(api, grant.token)("tools/list", 6);
  expect(denied.status()).toBe(401);
};
