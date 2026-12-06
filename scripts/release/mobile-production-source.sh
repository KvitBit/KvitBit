#!/usr/bin/env bash
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
mobile_environment=kvitbit-production-mobile
if [[ "$1" == --record ]]; then
  sha=$(git rev-parse HEAD)
  body=$(jq -n --arg ref "$sha" --arg environment "$mobile_environment" '{
    ref: $ref, environment: $environment, production_environment: true,
    auto_merge: false, required_contexts: []
  }')
  gh api "$repo/deployments" --input - <<< "$body" >/dev/null
  exit
fi

verify=false
if [[ "$1" == --verify ]]; then
  verify=true
  target=$(git rev-parse HEAD)
  notify_sha=
  before=
else
  target="$1"
  notify_sha="$2"
  before="$3"
fi

defer() {
  printf '%s\n' "$1" >&2
  if [[ "$verify" == true ]]; then exit 1; fi
  exit 0
}

# Read the latest rollout attempt, even if it did not finish. An older success
# cannot establish what is serving after an interrupted release or rollback.
record=$(gh api "$repo/deployments?environment=kvitbit-production-backend&per_page=1")
id=$(jq -r '.[0].id // empty' <<< "$record")
if [[ -z "$id" ]]; then
  defer 'No production rollout recorded. Automatic mobile release is deferred.'
fi
statuses=$(gh api "$repo/deployments/$id/statuses?per_page=1")
deployed=$(jq -r '.[0] | select(.state == "success") | .description' <<< "$statuses")
if ! [[ "$deployed" =~ ^[0-9a-f]{40}$ ]]; then
  defer 'Production source is unknown. Automatic mobile release is deferred.'
fi

if [[ -n "$notify_sha" ]]; then
  if [[ "$notify_sha" != "$deployed" ]]; then
    defer 'Production rollout notification has been superseded.'
  fi
  before=$(jq -r '.[0].payload.previous_source_sha // empty' <<< "$record")
fi

main=$(git rev-parse origin/main)
if ! git merge-base --is-ancestor "$deployed" "$main"; then
  defer 'Production rollout is outside main history. Automatic mobile release is deferred.'
fi

if [[ -n "$notify_sha" ]]; then
  target="$main"
fi
if ! git merge-base --is-ancestor "$deployed" "$target" ||
   ! git merge-base --is-ancestor "$target" "$main"; then
  defer 'Automatic mobile source is outside the deployed-to-main range.'
fi

changed=$(bash scripts/release/deploy-relevant-diff.sh "$deployed" "$target")
if [[ -n "$changed" ]]; then
  if [[ -z "$notify_sha" ]]; then
    defer 'Automatic mobile source has changes awaiting production rollout.'
  fi
  target="$deployed"
fi

# Only a completed OTA writes this marker. It lets later triggers include
# deferred changes and prevents retries from superseding a newer client.
mobile_record=$(gh api "$repo/deployments?environment=$mobile_environment&per_page=1")
published=$(jq -r '.[0].sha // empty' <<< "$mobile_record")
if [[ -n "$published" ]]; then
  if ! [[ "$published" =~ ^[0-9a-f]{40}$ ]] ||
     [[ "$published" == "$target" ]] ||
     ! git merge-base --is-ancestor "$published" "$target"; then
    defer 'The selected source does not advance the last automatic mobile release.'
  fi
  before="$published"
fi

if [[ "$verify" == false ]]; then
  printf 'source-sha=%s\nbefore-sha=%s\n' "$target" "$before" >> "$GITHUB_OUTPUT"
fi
