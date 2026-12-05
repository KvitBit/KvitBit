#!/usr/bin/env node
import process from "node:process";
import {
  computeMissingFlows,
  formatPassedStatusDescription,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
} from "./flows.mjs";

const command = process.argv[2];

const writeJson = (value) => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

if (command === "parse-pr-body") {
  const result = parsePrBodyE2EFlows(process.env.PR_BODY ?? "");
  writeJson(result);
  process.exit(result.ok ? 0 : 1);
} else if (command === "parse-flows") {
  const result = parseFlowsInput(process.env.E2E_FLOWS ?? "");
  writeJson(result);
  process.exit(result.ok ? 0 : 1);
} else if (command === "diff-flows") {
  const requested = parseFlowsInput(process.env.REQUESTED_FLOWS ?? "");
  if (!requested.ok) {
    writeJson(requested);
    process.exit(1);
  }
  const passed = parsePassedFlowsFromStatusDescription(process.env.STATUS_DESCRIPTION ?? "");
  const missing = computeMissingFlows(requested.selected, passed);
  writeJson({
    ok: true,
    requested: requested.selected,
    passed,
    missing,
    flows: missing.length === 0 ? "none" : missing.join(","),
    statusDescription: formatPassedStatusDescription(passed),
  });
} else {
  process.stderr.write(`Unknown command: ${command ?? "(none)"}\n`);
  process.exit(2);
}
