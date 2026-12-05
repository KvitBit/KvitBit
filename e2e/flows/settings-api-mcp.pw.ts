import { expect, request as playwrightRequest, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { ApiKeyCreatedSchema, decodeJson, UnknownArraySchema } from "../helpers/decode";

import { authorizeMcp, checkMcpWorkspace, revokeMcp } from "../helpers/remote-mcp";

const env = loadE2EEnvironment();
const webMcpDraftToolPattern = /kvitbit_create_invoice_draft/;

test.describe("Group 10: Settings, API Keys, Remote MCP discovery & WebMCP", () => {
  test("10.1–10.10 issuing entity, bank accounts, branding, numbering series, API key lifecycle, /mcp & WebMCP", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Settings & API ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      await test.step("10.1–10.6 settings pages render and persist issuing entity, bank account & branding", async () => {
        const current = await user.api.get(`/api/v1/workspaces/${ws.id}`);
        expect(current.ok(), await current.text()).toBe(true);
        const workspaceEtag = current.headers()["etag"] ?? "";
        expect(workspaceEtag).not.toBe("");
        const entityRes = await user.api.patch(`/api/v1/workspaces/${ws.id}/issuing-entity`, {
          headers: { "if-match": workspaceEtag },
          data: { name: `Kvitbit ${env.runId}` },
        });
        expect(entityRes.ok(), `update issuing entity failed: ${await entityRes.text()}`).toBe(
          true,
        );

        const bankRes = await user.api.post(`/api/v1/workspaces/${ws.id}/bank-accounts`, {
          data: {
            name: "EUR Account",
            currency: "EUR",
            iban: "DE89370400440532013000",
            bic: "COBADEFFXXX",
            isDefault: true,
          },
        });
        expect(bankRes.ok(), `create EUR bank account failed: ${await bankRes.text()}`).toBe(true);

        const branding = await user.api.get(`/api/v1/workspaces/${ws.id}/branding`);
        expect(branding.ok(), await branding.text()).toBe(true);
        const brandingEtag = branding.headers()["etag"] ?? "";
        expect(brandingEtag).not.toBe("");
        const brandingRes = await user.api.patch(`/api/v1/workspaces/${ws.id}/branding`, {
          headers: { "if-match": brandingEtag },
          data: { pdfTemplate: "modern_minimal" },
        });
        expect(brandingRes.ok(), `update branding failed: ${await brandingRes.text()}`).toBe(true);

        const seriesRes = await user.api.get(`/api/v1/workspaces/${ws.id}/numbering-series`);
        expect(seriesRes.ok()).toBe(true);
        const series = await decodeJson(seriesRes, UnknownArraySchema);
        expect(series.length).toBeGreaterThanOrEqual(3);
      });

      await test.step("10.7 create API key, call /api/v1 with Bearer key, revoke & verify 401", async () => {
        const createKey = await user.api.post(`/api/v1/workspaces/${ws.id}/api-keys`, {
          data: {
            name: "E2E Automation Key",
            access: "custom",
            scopes: ["documents:read", "contacts:read"],
          },
        });
        expect(createKey.ok(), `create API key failed: ${await createKey.text()}`).toBe(true);
        const created = await decodeJson(createKey, ApiKeyCreatedSchema);
        expect(created.secret.length).toBeGreaterThan(16);

        const keyClient = await playwrightRequest.newContext({
          baseURL: env.baseUrl,
          extraHTTPHeaders: { authorization: `Bearer ${created.secret}` },
        });
        try {
          const docsRes = await keyClient.get(`/api/v1/workspaces/${ws.id}/documents`);
          expect(docsRes.ok()).toBe(true);

          const revokeRes = await user.api.delete(
            `/api/v1/workspaces/${ws.id}/api-keys/${created.key.id}`,
          );
          expect(revokeRes.ok()).toBe(true);

          const afterRevoke = await keyClient.get(`/api/v1/workspaces/${ws.id}/documents`);
          expect(afterRevoke.status()).toBe(401);
        } finally {
          await keyClient.dispose();
        }
      });

      await test.step("10.8–10.10 MCP OAuth consent, workspace tool, revocation, /docs/mcp & llms.txt", async () => {
        const mcpUnauth = await page.request.post("/mcp", { data: {} });
        expect(mcpUnauth.status()).toBe(401);
        const origin = new URL(env.baseUrl).origin;
        const metadata = await page.request.get("/.well-known/oauth-protected-resource/mcp");
        expect(metadata.ok()).toBe(true);
        expect(await metadata.json()).toMatchObject({ resource: `${origin}/mcp` });
        const contact = await bootstrapContact(user, ws.id, env, "settings-api-mcp");
        const grant = await authorizeMcp(user.api, origin, ws.id);
        try {
          await checkMcpWorkspace(page.request, grant.token, ws.id, contact.id);
        } finally {
          await revokeMcp(user.api, ws.id, grant);
        }

        const llms = await page.request.get("/llms.txt");
        expect(llms.ok()).toBe(true);

        await page.goto("/docs/mcp", { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toBeVisible();
      });

      await test.step("WebMCP registers workspace tools when navigator/document.modelContext is supported", async () => {
        await page.addInitScript(() => {
          const active = new Set<string>();
          const update = () => {
            document.documentElement.setAttribute("data-webmcp-tools", [...active].join(" "));
          };
          Object.defineProperty(document, "modelContext", {
            value: {
              registerTool: (tool: { name: string }, { signal }: { signal: AbortSignal }) => {
                if (signal.aborted) return Promise.resolve();
                active.add(tool.name);
                update();
                signal.addEventListener("abort", () => {
                  active.delete(tool.name);
                  update();
                });
                return Promise.resolve();
              },
            },
          });
        });

        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveAttribute(
          "data-webmcp-tools",
          webMcpDraftToolPattern,
        );
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
