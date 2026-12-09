#!/usr/bin/env bash
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
channel=${MOBILE_RELEASE_CHANNEL:-production}
platform=${MOBILE_RELEASE_PLATFORM:-android}
runtime=${MOBILE_RELEASE_RUNTIME:-}
if [[ -n "$runtime" && ! "$runtime" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then exit 1; fi
[[ "$channel" =~ ^[a-z0-9][a-z0-9_-]{0,63}$ ]] || exit 1
case "$platform" in
  android | ios) platforms=("$platform") ;;
  all) platforms=(android ios) ;;
  *) exit 1 ;;
esac

operation="$1"
case "$operation" in
  --verify | --reserve | --record)
    target=$(git rev-parse HEAD)
    notify_sha=
    before=${MOBILE_RELEASE_BEFORE_SHA:-}
    ;;
  *)
    operation=select
    target="$1"
    notify_sha="$2"
    before="$3"
    ;;
esac

defer() {
  printf '%s\n' "$1" >&2
  if [[ "$operation" == select ]]; then exit 0; fi
  exit 1
}

read_marker() {
  local environment="$1" record statuses
  record=$(gh api "$repo/deployments?environment=$environment&per_page=1")
  marker_id=$(jq -r '.[0].id // empty' <<< "$record")
  marker_sha=$(jq -r '.[0].sha // empty' <<< "$record")
  marker_runtime=$(jq -r '.[0].payload.runtime // empty' <<< "$record")
  published=$(jq -r '.[0].payload.previous_source_sha // empty' <<< "$record")
  completed=false
  if [[ -n "$marker_id" ]]; then
    statuses=$(gh api "$repo/deployments/$marker_id/statuses?per_page=1")
    if jq -e '.[0].state == "success"' <<< "$statuses" >/dev/null; then
      completed=true
      published="$marker_sha"
    fi
  fi
  # The source floor applies across runtimes. Completion and the comparison
  # baseline belong to the runtime selected when the source was reserved.
  if [[ "$marker_runtime" != "$runtime" ]]; then
    completed=false
    published=
  fi
}

reserve_marker() {
  local environment="$1" previous="$2" body
  body=$(jq -n --arg ref "$target" --arg environment "$environment" --arg previous "$previous" --arg runtime "$runtime" '{
    ref: $ref, environment: $environment, production_environment: true,
    auto_merge: false, required_contexts: [], payload: {previous_source_sha: $previous, runtime: $runtime}
  }')
  gh api "$repo/deployments" --input - <<< "$body" >/dev/null
}

if [[ "$operation" == --record ]]; then
  for entry in "${platforms[@]}"; do
    read_marker "kvitbit-mobile-$channel-$entry"
    [[ -n "$marker_id" && "$marker_sha" == "$target" && "$marker_runtime" == "$runtime" ]] ||
      defer 'Publication is missing its source reservation.'
    if [[ "$completed" == false ]]; then
      gh api "$repo/deployments/$marker_id/statuses" -f state=success -F auto_inactive=false >/dev/null
    fi
  done
  exit
fi

# Use the latest attempt, including an incomplete rollout or rollback.
record=$(gh api "$repo/deployments?environment=kvitbit-production-backend&per_page=1")
id=$(jq -r '.[0].id // empty' <<< "$record")
[[ -n "$id" ]] || defer 'No production rollout recorded. Automatic mobile release is deferred.'
statuses=$(gh api "$repo/deployments/$id/statuses?per_page=1")
deployed=$(jq -r '.[0] | select(.state == "success") | .description' <<< "$statuses")
[[ "$deployed" =~ ^[0-9a-f]{40}$ ]] ||
  defer 'Production source is unknown. Automatic mobile release is deferred.'

main=$(git rev-parse origin/main)
if [[ -n "$notify_sha" ]]; then
  [[ "$notify_sha" == "$deployed" ]] || defer 'Production rollout notification has been superseded.'
  before=$(jq -r '.[0].payload.previous_source_sha // empty' <<< "$record")
  target="$main"
fi

if ! git merge-base --is-ancestor "$deployed" "$target" ||
   ! git merge-base --is-ancestor "$target" "$main"; then
  defer 'Automatic mobile source is outside the deployed-to-main range.'
fi

changed=$(bash scripts/release/backend-relevant-diff.sh "$deployed" "$target")
if [[ -n "$changed" ]]; then
  [[ -n "$notify_sha" ]] || defer 'Automatic mobile source has changes awaiting production rollout.'
  target="$deployed"
fi

pending=false
baselines=()
reservations=()
previous_sources=()
for entry in "${platforms[@]}"; do
  environment="kvitbit-mobile-$channel-$entry"
  read_marker "$environment"
  if [[ -n "$marker_sha" ]] && ! git merge-base --is-ancestor "$marker_sha" "$target"; then
    defer 'The selected source precedes a reserved or published mobile release.'
  fi
  previous="$published"
  if [[ -z "$marker_id" ]]; then previous="$before"; fi
  if [[ "$marker_sha" != "$target" || "$completed" == false ]]; then
    pending=true
    baselines+=("$previous")
  fi
  if [[ "$marker_sha" != "$target" || "$marker_runtime" != "$runtime" ]]; then
    reservations+=("$environment")
    previous_sources+=("$previous")
  fi
done
[[ "$pending" == true ]] || defer 'The selected source has already been published.'

# Reserve before any live write. A partial write or failed verification must
# leave a source floor, while a retry of the reserved commit stays eligible.
if [[ "$operation" == --reserve ]]; then
  for index in "${!reservations[@]}"; do
    reserve_marker "${reservations[index]}" "${previous_sources[index]}"
  done
elif [[ "$operation" == select ]]; then
  baseline="${baselines[0]}"
  if [[ "${#baselines[@]}" -gt 1 && -n "$baseline" ]]; then
    other="${baselines[1]}"
    if [[ -z "$other" ]]; then
      baseline=
    else
      baseline=$(git merge-base "$baseline" "$other") || baseline=
    fi
  fi
  printf 'source-sha=%s\nbefore-sha=%s\n' "$target" "$baseline" >> "$GITHUB_OUTPUT"
fi
