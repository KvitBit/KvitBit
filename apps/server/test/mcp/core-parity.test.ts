import { expect, test } from "bun:test";
import { httpMcpToolName, mcpToolDiscovery } from "@kvitbit/api-contract";
import { NotificationsModule, ReportsModule, userOperationPort } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { mobileCoreCapabilities } from "../../../mobile/capabilities";
import { webCoreCapabilities } from "../../../web/capabilities";
import { httpCoreCapabilities, httpCoreGaps } from "../../src/http/coreCapabilities";
import { httpEndpointPolicies, httpOperations } from "../../src/mcp/httpOperations";

const lookup = <T>(record: Readonly<Record<string, T | undefined>>) =>
  new Map(Rec.toEntries(record));

const http = lookup(httpCoreCapabilities);
const ui = [
  ["web", lookup(webCoreCapabilities)],
  ["mobile", lookup(mobileCoreCapabilities)],
] as const;

test("every core operation has an HTTP, MCP, web, and mobile disposition", () => {
  const issues: string[] = [];
  const operations = new Set(userOperationPort);
  const gaps = lookup(httpCoreGaps);
  for (const operation of operations) {
    const endpoints = http.get(operation) ?? [];
    if (Arr.isReadonlyArrayEmpty(endpoints) && Str.trim(gaps.get(operation) ?? "") === "") {
      issues.push(`${operation} has no HTTP route or migration follow-up`);
    }
    for (const endpoint of endpoints) {
      if (!httpOperations.has(endpoint))
        issues.push(`${operation} points to a missing HTTP route ${endpoint}`);
      if (!httpEndpointPolicies.has(endpoint))
        issues.push(`${operation} lacks an MCP disposition for ${endpoint}`);
    }

    for (const [surface, capabilities] of ui) {
      const entry = capabilities.get(operation);
      if (entry === undefined) {
        issues.push(`${operation} lacks a ${surface} disposition`);
      } else if ("routes" in entry) {
        if (
          Arr.isReadonlyArrayEmpty(entry.routes) ||
          !Arr.every(entry.routes, (route) => Arr.some(endpoints, (endpoint) => route === endpoint))
        ) {
          issues.push(`${operation} points to incompatible ${surface} routes`);
        }
      } else {
        const reason = "gap" in entry ? entry.gap : entry.excluded;
        if (Str.trim(reason) === "")
          issues.push(`${operation} lacks a reason or follow-up for ${surface}`);
      }
    }
  }

  for (const [surface, capabilities] of ui) {
    for (const operation of capabilities.keys()) {
      if (!operations.has(operation))
        issues.push(`${surface} declares a removed or internal operation ${operation}`);
    }
  }
  expect(issues).toEqual([]);
});

test("binary operations hand off to signed MCP transfers", () => {
  const transfers = Arr.flatMap(Arr.fromIterable(httpEndpointPolicies), ([id, policy]) =>
    "transfer" in policy && policy.transfer !== undefined
      ? [[id, policy.transfer.direction] as const]
      : [],
  );
  expect(new Map(transfers)).toEqual(
    new Map([
      ["branding.previewPdf", "download"],
      ["branding.putImage", "upload"],
      ["branding.getImage", "download"],
      ["expenses.attach", "upload"],
      ["reports.export", "download"],
      ["reports.exportFile", "download"],
      ["reports.taxExport", "download"],
    ]),
  );
  const advertised = new Map(
    Arr.flatMap(mcpToolDiscovery, (tool) =>
      "transfer" in tool ? [[tool.name, tool.transfer] as const] : [],
    ),
  );
  for (const [id, direction] of transfers) {
    expect(advertised.get(httpMcpToolName(id))).toBe(direction);
  }
  const reasons = Arr.flatMap(Arr.fromIterable(httpEndpointPolicies.values()), (policy) =>
    "channel" in policy ? [policy.channel] : [],
  );
  expect(Arr.filter(reasons, Str.includes("file transfer"))).toEqual([]);
});

test("worker entry points are absent from public core namespaces", () => {
  expect(ReportsModule).not.toHaveProperty("ExportJobs");
  expect(NotificationsModule).not.toHaveProperty("webhookTargets");
  expect(NotificationsModule).not.toHaveProperty("deliverWebhook");
});

test("bulk import is exposed per scope area, with confirmed execution", () => {
  const inspect = httpEndpointPolicies.get("imports.inspect");
  const execute = httpEndpointPolicies.get("imports.execute");
  expect(inspect).toMatchObject({
    mode: "read",
    anyOf: ["contact.read", "document.read", "payment.read", "expense.read"],
  });
  expect(execute).toMatchObject({
    mode: "confirm",
    anyOf: ["contact.write", "document.issue", "payment.write", "expense.write"],
  });
  const names = Arr.map(mcpToolDiscovery, (tool) => tool.name);
  expect(names).toContain("imports_inspect");
  expect(names).toContain("imports_execute");
});
