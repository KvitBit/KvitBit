import { createHash } from "node:crypto";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

const dependencies = new Set([
  "exchange_rates",
  "company_registry",
  "database",
  "blob_storage",
  "address_book",
  "simulation",
]);

// Publish only bounded labels and a one-way incident key. Never copy notification
// text, log content, resource labels, or customer data into the repository.
export function tickets(alerts, issues) {
  const pending = [];
  const seen = new Set();
  for (const alert of alerts) {
    const dependency = alert.metric?.labels?.dependency;
    if (
      alert.policy?.displayName !== "kvitbit-prod dependency unavailable" ||
      alert.metric?.type !== "logging.googleapis.com/user/kvitbit-prod-dependency-failures" ||
      !dependencies.has(dependency)
    )
      continue;
    // Monitoring returns newest first. Older incidents for the same dependency are superseded.
    if (seen.has(dependency)) continue;
    seen.add(dependency);
    const id = createHash("sha256").update(alert.name).digest("hex");
    const marker = `<!-- dependency-incident:${id} -->`;
    const title = `Production dependency unavailable — ${dependency}`;
    if (
      issues.some(
        (issue) =>
          !issue.pull_request &&
          (issue.body?.includes(marker) || (issue.state === "open" && issue.title === title)),
      )
    )
      continue;
    const instruction =
      dependency === "simulation"
        ? "Synthetic monitoring drill. Acknowledge pickup and close this issue without code or deployment changes."
        : `Cloud Monitoring detected at least three failures of ${dependency} in twenty minutes. Check production logs for jsonPayload.annotations.event="dependency_unavailable" and this dependency around ${new Date(alert.openTime).toISOString()}. Check for an existing repair before starting work. Keep customer data and raw telemetry private.`;
    pending.push({ title, body: `${marker}\n\n${instruction}`, labels: ["alert"] });
  }
  return pending;
}

async function incidents() {
  const url = new URL("https://monitoring.googleapis.com/v3/projects/kvitbit-prod/alerts");
  // Include short incidents that closed before the scheduled job ran.
  // The alerts filter rejects fractional seconds.
  const since = new Date(Date.now() - 86400000).toISOString().slice(0, 19) + "Z";
  url.searchParams.set("filter", `state = "OPEN" OR open_time >= "${since}"`);
  const alerts = [];
  let next;
  do {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.MONITORING_TOKEN}` },
    });
    if (!response.ok) throw new Error(`Monitoring alerts returned ${response.status}`);
    const page = await response.json();
    alerts.push(...(page.alerts ?? []));
    next = page.nextPageToken;
    if (next) url.searchParams.set("pageToken", next);
  } while (next);
  return alerts;
}

async function github(query, ticket) {
  const response = await fetch(`https://api.github.com/repos/KvitBit/KvitBit/issues${query}`, {
    method: ticket ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(ticket),
  });
  if (!response.ok) throw new Error(`GitHub issues returned ${response.status}`);
  return response.json();
}

async function existingIssues() {
  const issues = [];
  for (let page = 1; ; page++) {
    const batch = await github(`?labels=alert&state=all&per_page=100&page=${page}`);
    issues.push(...batch);
    if (batch.length < 100) return issues;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const alerts = await incidents();
  if (alerts.length) {
    for (const ticket of tickets(alerts, await existingIssues())) {
      const issue = await github("", ticket);
      process.stdout.write(`${issue.html_url}\n`);
    }
  }
}
