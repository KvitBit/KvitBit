#!/usr/bin/env bash
# Keep writes in the serialized GitHub workflow. Only pass its fixed name and branch.
set -euo pipefail

repo=KvitBit/KvitBit
workflow=dependency-incidents.yml
since=$(date -u -d '24 hours ago' +%FT%TZ)
opened=$(gcloud monitoring alerts list --project=kvitbit-prod \
  --filter="policy.display_name=\"kvitbit-prod dependency unavailable\" AND (state=\"OPEN\" OR open_time>=\"$since\")" \
  --limit=1 --format='value(openTime)')
[[ -n "$opened" ]] || exit 0

# Allow for the incident becoming visible after a concurrent run fetched alerts.
# Compare the run start, not its completion, to the opening time.
covered=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=main&status=success&per_page=1" \
  --jq '.workflow_runs[0].run_started_at // empty')
if [[ -n "$covered" ]] && (( $(date -d "$covered" +%s) >= $(date -d "$opened" +%s) + 120 )); then
  exit 0
fi
# Bound retries if Actions is backed up or the workflow itself fails.
latest=$(gh api "repos/$repo/actions/workflows/$workflow/runs?branch=main&event=workflow_dispatch&per_page=1" \
  --jq '.workflow_runs[0].created_at // empty')
if [[ -n "$latest" ]] && (( $(date -d "$latest" +%s) > $(date +%s) - 600 )); then
  exit 0
fi
gh workflow run "$workflow" --repo "$repo" --ref main
