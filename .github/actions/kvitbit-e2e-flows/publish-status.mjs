#!/usr/bin/env node
import process from "node:process";
import {
  computeMissingFlows,
  formatPassedStatusDescription,
  KVITBIT_E2E_FLOW_IDS,
  KVITBIT_E2E_STATUS_CONTEXT,
  KVITBIT_E2E_SUPERSEDED_DESCRIPTION,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
  sortUniqueFlowIds,
} from "./flows.mjs";
import { ghApi, ghWorkflowDispatch } from "./gh.mjs";
import { computeMandatoryFlows } from "./mandatory-flows.mjs";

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

const FILES_PER_PAGE = 100;
const MAX_FILE_PAGES = 30;
const MAX_ATTEMPTS = 5;

const readPull = (prNumber) => ghApi(`${repo}/pulls/${prNumber}`);
// The inputs that decide which files a PR changes. A retarget keeps the head SHA.
const revisionOf = (pr) => `${pr.head.sha} ${pr.base.ref} ${pr.base.sha} ${pr.changed_files}`;

let latestMandatory = { revision: "", flows: [], reasons: [] };
const readMandatoryFlows = async (prNumber, pr) => {
  const revision = revisionOf(pr);
  // Status contexts belong to a commit. A second PR against a different base must
  // never publish a weaker verdict on the same head.
  const related = await ghApi(`${repo}/commits/${pr.head.sha}/pulls?per_page=100`);
  if (
    !Array.isArray(related) ||
    related.length >= 100 ||
    related.some(
      (other) =>
        other.state === "open" &&
        other.head.sha === pr.head.sha &&
        String(other.number) !== String(prNumber),
    )
  ) {
    return {
      flows: KVITBIT_E2E_FLOW_IDS,
      reasons: [{ path: "(shared or ambiguous PR head)", flows: "all" }],
    };
  }
  if (latestMandatory.revision === revision) return latestMandatory;
  const files = [];
  for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
    const batch = await ghApi(
      `${repo}/pulls/${prNumber}/files?per_page=${FILES_PER_PAGE}&page=${page}`,
    );
    if (!Array.isArray(batch)) break;
    files.push(...batch);
    if (batch.length < FILES_PER_PAGE) break;
  }
  const { flows, reasons } = computeMandatoryFlows(files, {
    changedFiles: pr.changed_files,
    headSha: pr.head.sha,
  });
  latestMandatory = { revision, flows, reasons };
  return latestMandatory;
};

/** One consistent view of the PR: its body, and the flows its author and its files require. */
const readPlan = async (prNumber) => {
  let pr = await readPull(prNumber);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const mandatory = await readMandatoryFlows(prNumber, pr);
    const latest = await readPull(prNumber);
    if (revisionOf(latest) === revisionOf(pr)) {
      const parsed = parsePrBodyE2EFlows(latest.body ?? "");
      return {
        pr: latest,
        parsed,
        mandatory,
        required: parsed.ok ? sortUniqueFlowIds([...parsed.selected, ...mandatory.flows]) : [],
      };
    }
    pr = latest;
  }
  throw new Error(`PR #${prNumber} kept changing while its files were read`);
};

const judge = (plan, states) => {
  if (!plan.parsed.ok) {
    return {
      state: "failure",
      description:
        "Invalid or missing ## E2E flows in PR description; list valid flows, all, or none",
    };
  }
  const passed = sortUniqueFlowIds(
    [...states].filter(([, state]) => state === "success").map(([flow]) => flow),
  );
  const missing = computeMissingFlows(plan.required, passed);
  if (missing.length === 0) {
    return { state: "success", description: formatPassedStatusDescription(passed) };
  }
  return missing.some((flow) => states.get(flow) === "failure" || states.get(flow) === "error")
    ? { state: "failure", description: "Required preview E2E flows failed" }
    : { state: "pending", description: "Waiting for required preview E2E flows" };
};

/**
 * Publishes the aggregate status, then checks that the PR and flow results it was based on are
 * still current. A concurrent description edit or flow result would otherwise leave it stale.
 */
const reconcile = async (sha, prNumber) => {
  let posted = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const plan = await readPlan(prNumber);
    if (plan.pr.head.sha !== sha) return;
    const verdict = judge(plan, await readFlowStates(sha));
    if (posted?.state === verdict.state && posted.description === verdict.description) return;
    await postStatus(sha, verdict.state, verdict.description);
    posted = verdict;
  }
  throw new Error(`PR #${prNumber} kept changing while its E2E status was published`);
};

/** Never leaves an earlier aggregate success in place when the requirements are unknown. */
const failClosed = async (sha, effect) => {
  try {
    return await effect();
  } catch (error) {
    await postStatus(sha, "error", "Could not determine required E2E flows; re-run this job");
    throw error;
  }
};

const syncPrFlows = async () => {
  const prNumber = process.env.PR_NUMBER;
  const first = await readPull(prNumber);
  if (first === null || first.state !== "open" || first.draft === true) {
    process.stdout.write(`PR #${prNumber} is closed or draft; skipping sync.\n`);
    return;
  }
  const headSha = first.head.sha;
  const plan = await failClosed(headSha, () => readPlan(prNumber));
  if (plan.pr.head.sha !== headSha || plan.pr.state !== "open" || plan.pr.draft === true) {
    process.stdout.write(`PR #${prNumber} changed during sync; its own event handles it.\n`);
    return;
  }
  for (const reason of plan.mandatory.reasons) {
    process.stdout.write(`Mandatory E2E flows: ${JSON.stringify(reason)}\n`);
  }
  if (!plan.parsed.ok) {
    await failClosed(headSha, () => reconcile(headSha, prNumber));
    process.exit(1);
  }

  const states = await failClosed(headSha, () => readFlowStates(headSha));
  const missing = plan.required.filter((flow) => !states.has(flow));
  if (missing.length > 0) {
    await postStatus(headSha, "pending", "Dispatching required preview E2E flows");
    for (const flow of missing) await postFlow(headSha, flow, "pending");
    try {
      await ghWorkflowDispatch("e2e-preview.yml", "main", {
        head_sha: headSha,
        head_ref: plan.pr.head.ref,
        pr_number: String(prNumber),
        flows: missing.join(","),
        trigger: "pr",
      });
    } catch (error) {
      for (const flow of missing) await postFlow(headSha, flow, "error");
      await failClosed(headSha, () => reconcile(headSha, prNumber));
      throw error;
    }
  }
  await failClosed(headSha, () => reconcile(headSha, prNumber));
};

const run = async () => {
  const command = process.argv[2];

  if (command === "sync-pr-flows") {
    await syncPrFlows();
    return;
  }

  // Fails the preview job before it creates anything. `publish-result` then records the outcome.
  if (command === "check-current") {
    const prNumber = process.env.PR_NUMBER;
    const sha = process.env.TARGET_SHA;
    const pr = await readPull(prNumber);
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
      const pr = await readPull(prNumber);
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
      await failClosed(sha, () => reconcile(sha, prNumber));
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
