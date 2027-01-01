#!/usr/bin/env node
import process from "node:process";
import {
  computeMissingFlows,
  formatPassedStatusDescription,
  KVITBIT_E2E_STATUS_CONTEXT,
  KVITBIT_E2E_SUPERSEDED_DESCRIPTION,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
  sortUniqueFlowIds,
} from "./flows.mjs";
import { ghApi, ghWorkflowDispatch } from "./gh.mjs";

const repo = `repos/${process.env.GITHUB_REPOSITORY}`;
const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;

const postStatus = async (sha, state, description, context = KVITBIT_E2E_STATUS_CONTEXT) => {
  await ghApi(`${repo}/statuses/${sha}`, {
    method: "POST",
    body: {
      state,
      context,
      description: description.slice(0, 140),
      target_url: runUrl,
    },
  });
};

const flowContext = (flow) => `${KVITBIT_E2E_STATUS_CONTEXT} / ${flow}`;
const postFlow = (sha, flow, state) => postStatus(sha, state, flow, flowContext(flow));

const readFlowStates = async (sha) => {
  const combined = await ghApi(`${repo}/commits/${sha}/status?per_page=100`);
  const statuses = combined?.statuses ?? [];
  const aggregate = statuses.find((status) => status.context === KVITBIT_E2E_STATUS_CONTEXT);
  const states = new Map(
    aggregate?.state === "success"
      ? parsePassedFlowsFromStatusDescription(aggregate.description).map((flow) => [
          flow,
          "success",
        ])
      : [],
  );
  const prefix = `${KVITBIT_E2E_STATUS_CONTEXT} / `;
  for (const status of statuses) {
    if (status.context.startsWith(prefix))
      states.set(status.context.slice(prefix.length), status.state);
  }
  return states;
};

const reconcile = async (sha, body) => {
  const parsed = parsePrBodyE2EFlows(body);
  if (!parsed.ok) {
    await postStatus(sha, "failure", "Invalid or missing ## E2E flows in PR description");
    return;
  }
  const states = await readFlowStates(sha);
  const passed = sortUniqueFlowIds(
    [...states].filter(([, state]) => state === "success").map(([flow]) => flow),
  );
  const missing = computeMissingFlows(parsed.selected, passed);
  if (missing.length === 0) {
    await postStatus(sha, "success", formatPassedStatusDescription(passed));
  } else if (
    missing.some((flow) => states.get(flow) === "failure" || states.get(flow) === "error")
  ) {
    await postStatus(sha, "failure", "Selected preview E2E flows failed");
  } else {
    await postStatus(sha, "pending", "Waiting for selected preview E2E flows");
  }
};

const run = async () => {
  const command = process.argv[2];

  if (command === "sync-pr-flows") {
    const prNumber = process.env.PR_NUMBER;
    const pr = await ghApi(`${repo}/pulls/${prNumber}`);
    if (pr === null || pr.state !== "open" || pr.draft === true) {
      process.stdout.write(`PR #${prNumber} is closed or draft; skipping sync.\n`);
      return;
    }
    const headSha = pr.head.sha;
    const headRef = pr.head.ref;
    const parsed = parsePrBodyE2EFlows(pr.body ?? "");
    if (!parsed.ok) {
      await postStatus(
        headSha,
        "failure",
        "Invalid or missing ## E2E flows in PR description; list valid flows, all, or none",
      );
      process.exit(1);
    }

    const states = await readFlowStates(headSha);
    const missing = parsed.selected.filter((flow) => !states.has(flow));
    if (missing.length > 0) {
      await postStatus(headSha, "pending", "Dispatching selected preview E2E flows");
      for (const flow of missing) await postFlow(headSha, flow, "pending");
      try {
        await ghWorkflowDispatch("e2e-preview.yml", "main", {
          head_sha: headSha,
          head_ref: headRef,
          pr_number: String(prNumber),
          flows: missing.join(","),
          trigger: "pr",
        });
      } catch (error) {
        for (const flow of missing) await postFlow(headSha, flow, "error");
        await reconcile(headSha, pr.body ?? "");
        throw error;
      }
    }
    const latest = await ghApi(`${repo}/pulls/${prNumber}`);
    if (latest?.head?.sha === headSha) await reconcile(headSha, latest.body ?? "");
    return;
  }

  // Fails the preview job before it creates anything. `publish-result` then records the outcome.
  if (command === "check-current") {
    const prNumber = process.env.PR_NUMBER;
    const sha = process.env.TARGET_SHA;
    const pr = await ghApi(`${repo}/pulls/${prNumber}`);
    if (pr?.state === "open" && pr.head?.sha === sha) return;
    const reason = pr?.state === "open" ? `moved past ${sha.slice(0, 7)}` : "is no longer open";
    process.stdout.write(`::error::PR #${prNumber} ${reason}; not creating a preview for it.\n`);
    process.exit(1);
  }

  if (command === "publish-result") {
    const sha = process.env.TARGET_SHA;
    const prNumber = process.env.PR_NUMBER ?? "";
    const outcome = process.env.E2E_OUTCOME;
    const ranFlows = parseFlowsInput(process.env.RAN_FLOWS ?? "");
    if (!ranFlows.ok) {
      await postStatus(sha, "failure", "Invalid E2E flow list");
      process.exit(1);
    }

    if (prNumber !== "") {
      const pr = await ghApi(`${repo}/pulls/${prNumber}`);
      if (pr !== null && typeof pr.head?.sha === "string" && pr.head.sha !== sha) {
        await postStatus(sha, "error", KVITBIT_E2E_SUPERSEDED_DESCRIPTION);
        process.stdout.write(`PR #${prNumber} moved past ${sha.slice(0, 7)}; marked superseded.\n`);
        return;
      }
    }

    const state = outcome === "success" ? "success" : "failure";
    const states = await readFlowStates(sha);
    for (const flow of ranFlows.selected) {
      if (states.get(flow) !== "success") await postFlow(sha, flow, state);
    }

    if (prNumber !== "") {
      const pr = await ghApi(`${repo}/pulls/${prNumber}`);
      if (pr?.head?.sha === sha) await reconcile(sha, pr.body ?? "");
    } else {
      await postStatus(
        sha,
        state,
        state === "success"
          ? formatPassedStatusDescription(ranFlows.selected)
          : `Preview E2E failed (${ranFlows.flows})`,
      );
    }
    return;
  }

  process.stderr.write(`Unknown command: ${command ?? "(none)"}\n`);
  process.exit(2);
};

await run();
