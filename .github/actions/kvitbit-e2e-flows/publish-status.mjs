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

const postStatus = async (sha, state, description, targetUrl = runUrl) => {
  await ghApi(`${repo}/statuses/${sha}`, {
    method: "POST",
    body: {
      state,
      context: KVITBIT_E2E_STATUS_CONTEXT,
      description: description.slice(0, 140),
      target_url: targetUrl,
    },
  });
};

const readPassedFlowsForSha = async (sha) => {
  const combined = await ghApi(`${repo}/commits/${sha}/status`);
  const statuses = Array.isArray(combined?.statuses) ? combined.statuses : [];
  const existing = statuses.find((s) => s.context === KVITBIT_E2E_STATUS_CONTEXT);
  if (existing === undefined || existing.state !== "success") return [];
  return parsePassedFlowsFromStatusDescription(existing.description);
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

    if (parsed.kind === "none") {
      await postStatus(headSha, "success", formatPassedStatusDescription([]));
      process.stdout.write(`PR #${prNumber} requests no E2E flows; posted success.\n`);
      return;
    }

    const alreadyPassed = await readPassedFlowsForSha(headSha);
    const missing = computeMissingFlows(parsed.selected, alreadyPassed);
    if (missing.length === 0) {
      await postStatus(headSha, "success", formatPassedStatusDescription(alreadyPassed));
      process.stdout.write(`All requested E2E flows already passed for ${headSha.slice(0, 7)}.\n`);
      return;
    }

    await postStatus(
      headSha,
      "pending",
      `Running preview E2E flows: ${missing.join(",")}`.slice(0, 140),
    );
    await ghWorkflowDispatch("e2e-preview.yml", "main", {
      head_sha: headSha,
      head_ref: headRef,
      pr_number: String(prNumber),
      flows: missing.join(","),
      trigger: "pr",
    });
    process.stdout.write(
      `Dispatched e2e-preview.yml for PR #${prNumber} (${headSha.slice(0, 7)}): ${missing.join(",")}\n`,
    );
    return;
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

    if (outcome !== "success") {
      await postStatus(sha, "failure", `Preview E2E failed (${ranFlows.flows})`.slice(0, 140));
      return;
    }

    const previouslyPassed = await readPassedFlowsForSha(sha);
    const mergedPassed = sortUniqueFlowIds([...previouslyPassed, ...ranFlows.selected]);

    if (prNumber !== "") {
      const pr = await ghApi(`${repo}/pulls/${prNumber}`);
      const parsed = parsePrBodyE2EFlows(pr?.body ?? "");
      if (parsed.ok && parsed.selected.length > 0) {
        const stillMissing = computeMissingFlows(parsed.selected, mergedPassed);
        if (stillMissing.length > 0) {
          await postStatus(
            sha,
            "pending",
            `Passed partial; still missing: ${stillMissing.join(",")}`.slice(0, 140),
          );
          return;
        }
      }
    }

    await postStatus(sha, "success", formatPassedStatusDescription(mergedPassed));
    return;
  }

  process.stderr.write(`Unknown command: ${command ?? "(none)"}\n`);
  process.exit(2);
};

await run();
