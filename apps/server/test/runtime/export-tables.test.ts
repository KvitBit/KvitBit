import { expect, test } from "bun:test";
import { EXPORT_TABLES } from "../../src/runtime/workflows";

test("EXPORT_TABLES excludes webhook secrets, delivery logs, personal webhooks, MCP operational tables, and import sessions", () => {
  const exported = new Set<string>(EXPORT_TABLES);
  for (const excluded of [
    "workspace_webhooks",
    "workspace_webhook_deliveries",
    "personal_webhooks",
    "mcp_sessions",
    "mcp_subscriptions",
    "mcp_resource_events",
    // Working data of an import: sealed source files, and labels that go with the session.
    "import_sessions",
    "import_session_files",
    "import_session_items",
  ]) {
    expect(exported.has(excluded)).toBe(false);
  }
});
