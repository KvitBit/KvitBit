#!/usr/bin/env bash
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
ledger="gs://$KVITBIT_ALCHEMY_STATE_BUCKET/${KVITBIT_RELEASE_LEDGER_OBJECT:-release/prod.json}"

serving_source() {
  gcloud storage cat "$ledger" | jq -r '
    select(.phase == "idle") | .lkgManifest.sourceSha // "" |
    select(test("^[a-f0-9]{40}$"))'
}

case "$1" in
  begin)
    # Absence of a prior ledger/source is valid during initial adoption.
    previous=$(serving_source) || previous=
    body=$(jq -n --arg ref "$GITHUB_SHA" --arg previous "$previous" '{
      ref: $ref, environment: "kvitbit-production-backend", production_environment: true,
      auto_merge: false, required_contexts: [], payload: {previous_source_sha: $previous}
    }')
    result=$(gh api "$repo/deployments" --input - <<< "$body")
    id=$(jq -er '.id | select(type == "number")' <<< "$result")
    printf 'deployment-id=%s\n' "$id" >> "$GITHUB_OUTPUT"
    ;;
  complete)
    sha=$(serving_source)
    if [[ -z "$sha" ]]; then
      echo 'Production ledger has no confirmed source SHA. Automatic mobile release remains deferred.' >&2
      exit 0
    fi
    gh api "$repo/deployments/$2/statuses" -f state=success -f description="$sha" -F auto_inactive=false >/dev/null
    printf 'source-sha=%s\n' "$sha" >> "$GITHUB_OUTPUT"
    ;;
esac
