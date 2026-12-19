// Prints the core user-port surface audit as TSV (docs/design/core-surface-audit.tsv).
// It reads this tree's capability maps; test/mcp/core-surface-audit.parity.test.ts keeps the file current.
import { httpEndpointPolicies, httpMcpToolName } from "@kvitbit/api-contract";
import { userOperationPort } from "@kvitbit/core";
import { mobileCoreCapabilities } from "@kvitbit/mobile/capabilities";
import { webCoreCapabilities } from "@kvitbit/web/capabilities";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { httpCoreCapabilities, httpCoreGaps } from "./src/http/coreCapabilities";

type Policy = typeof httpEndpointPolicies extends Map<string, infer P> ? P : never;
type UiCapability = (typeof webCoreCapabilities)[string];

const columns = ["operation", "http_routes", "http_gap", "mcp", "web", "mobile"];

const describePolicy = (endpoint: string, policy: Policy | undefined): string => {
  if (policy === undefined) return `${endpoint}=missing`;
  if ("action" in policy) return `${endpoint}=tool ${httpMcpToolName(endpoint)} (${policy.mode})`;
  if ("legacy" in policy) return `${endpoint}=legacy ${policy.legacy}`;
  if ("resource" in policy) return `${endpoint}=resource ${policy.resource}`;
  if ("channel" in policy) return `${endpoint}=channel: ${policy.channel}`;
  if ("gap" in policy) return `${endpoint}=gap: ${policy.gap}`;
  return `${endpoint}=${policy.credential}: ${policy.reason}`;
};

const describeUi = (entry: UiCapability | undefined): string => {
  if (entry === undefined) return "missing";
  if ("routes" in entry) return `routes ${Arr.join(entry.routes, ", ")}`;
  if ("gap" in entry) return `gap: ${entry.gap}`;
  return `excluded: ${entry.excluded}`;
};

const gaps: Readonly<Record<string, string>> = httpCoreGaps;
const httpRoutes: Readonly<Record<string, readonly string[] | undefined>> = httpCoreCapabilities;

const row = (operation: string) => {
  const endpoints = httpRoutes[operation] ?? [];
  const mcp = Arr.map(endpoints, (endpoint) =>
    describePolicy(endpoint, httpEndpointPolicies.get(endpoint)),
  );
  return Arr.join(
    [
      operation,
      Arr.join(endpoints, ", "),
      gaps[operation] ?? "",
      Arr.join(mcp, "; "),
      describeUi(webCoreCapabilities[operation]),
      describeUi(mobileCoreCapabilities[operation]),
    ],
    "\t",
  );
};

export const renderCoreSurfaceAudit = (): string =>
  Arr.join([Arr.join(columns, "\t"), ...Arr.map(userOperationPort, row)], "\n");

if (import.meta.main) Effect.runSync(Console.log(renderCoreSurfaceAudit()));
