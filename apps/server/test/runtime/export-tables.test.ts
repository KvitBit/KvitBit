import { expect, test } from "bun:test";
import { EXPORT_TABLES } from "../../src/runtime/workflows";

test("EXPORT_TABLES excludes webhook secrets, delivery logs, personal webhooks, and MCP operational tables", () => {
  const exported = new Set<string>(EXPORT_TABLES);
  for (const excluded of [
    "workspace_webhooks",
    "workspace_webhook_deliveries",
    "personal_webhooks",
    "mcp_sessions",
    "mcp_subscriptions",
    "mcp_resource_events",
  ]) {
    expect(exported.has(excluded)).toBe(false);
  }
});
