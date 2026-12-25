#!/usr/bin/env bash
set -euo pipefail

# Authoritative GCS-backed mobile production source gate & CAS channel reservation ledger.
# Reads backend production release state from the GCS release ledger
# (`gs://<bucket>/<KVITBIT_RELEASE_LEDGER_OBJECT:-release/prod.json>`) and stores per-channel
# mobile reservation markers under `gs://<bucket>/<KVITBIT_MOBILE_LEDGER_PREFIX:-release/mobile>/<channel>/<platform>.json`
# guarded by GCS `--if-generation-match` compare-and-swap preconditions.

bucket=${KVITBIT_ALCHEMY_STATE_BUCKET:-${ALCHEMY_STATE_BUCKET:-}}
backend_ledger_object=${KVITBIT_RELEASE_LEDGER_OBJECT:-release/prod.json}
mobile_ledger_prefix=${KVITBIT_MOBILE_LEDGER_PREFIX:-release/mobile}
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

[[ -n "$bucket" ]] || defer 'Missing KVITBIT_ALCHEMY_STATE_BUCKET for authoritative GCS release ledger.'

marker_uri() {
  local entry="$1"
  printf 'gs://%s/%s/%s/%s.json' "$bucket" "$mobile_ledger_prefix" "$channel" "$entry"
}

read_marker() {
  local uri="$1" generation payload
  marker_generation=0
  marker_present=false
  marker_sha=
  marker_runtime=
  published=
  completed=false

  if generation=$(gcloud storage objects describe "$uri" --format='value(generation)' 2>/dev/null) && [[ -n "$generation" ]]; then
    marker_generation="$generation"
    marker_present=true
    payload=$(gcloud storage cat "$uri")
    marker_sha=$(jq -r '.sourceSha // empty' <<< "$payload")
    marker_runtime=$(jq -r '.runtime // empty' <<< "$payload")
    completed=$(jq -r 'if .completed == true then "true" else "false" end' <<< "$payload")
    if [[ "$completed" == true ]]; then
      published="$marker_sha"
    else
      published=$(jq -r '.previousSourceSha // empty' <<< "$payload")
    fi
  fi

  # The source floor applies across runtimes. Completion and the comparison
  # baseline belong to the runtime selected when the source was reserved.
  if [[ "$marker_runtime" != "$runtime" ]]; then
    completed=false
    published=
  fi
}

write_marker_cas() {
  local uri="$1" generation="$2" source_sha="$3" previous="$4" is_completed="$5"
  local body object_path encoded_bucket encoded_object token upload_url response
  body=$(jq -n \
    --arg sourceSha "$source_sha" \
    --arg previousSourceSha "$previous" \
    --arg runtime "$runtime" \
    --argjson completed "$is_completed" \
    '{sourceSha: $sourceSha, previousSourceSha: $previousSourceSha, runtime: $runtime, completed: $completed}')
  # Upload via the GCS JSON API so first-marker creation uses only object-scoped
  # storage.objects.create + ifGenerationMatch CAS without gcloud storage cp's
  # bucket-level storage.objects.list target lookup.
  object_path="${uri#"gs://${bucket}/"}"
  encoded_bucket=$(jq -rn --arg s "$bucket" '$s | @uri')
  encoded_object=$(jq -rn --arg s "$object_path" '$s | @uri')
  token=$(gcloud auth print-access-token)
  upload_url="${KVITBIT_GCS_UPLOAD_BASE_URL:-https://storage.googleapis.com}/upload/storage/v1/b/${encoded_bucket}/o?uploadType=media&name=${encoded_object}&ifGenerationMatch=${generation}"
  if ! response=$(
    printf 'header = "Authorization: Bearer %s"\n' "$token" |
      curl --silent --show-error --fail-with-body \
        --request POST \
        --header "Content-Type: application/json" \
        --config - \
        --data-raw "$body" \
        "$upload_url"
  ); then
    [[ -n "$response" ]] && printf '%s\n' "$response" >&2
    return 1
  fi
}

if [[ "$operation" == --record ]]; then
  for entry in "${platforms[@]}"; do
    uri=$(marker_uri "$entry")
    read_marker "$uri"
    [[ "$marker_present" == true && "$marker_sha" == "$target" && "$marker_runtime" == "$runtime" ]] ||
      defer 'Publication is missing its source reservation.'
    if [[ "$completed" == false ]]; then
      write_marker_cas "$uri" "$marker_generation" "$target" "$published" true
    fi
  done
  exit
fi

backend_uri="gs://$bucket/$backend_ledger_object"
if ! ledger=$(gcloud storage cat "$backend_uri" 2>/dev/null); then
  defer 'No production rollout recorded. Automatic mobile release is deferred.'
fi
ledger_phase=$(jq -r '.phase // empty' <<< "$ledger")
[[ "$ledger_phase" == idle ]] ||
  defer 'Production rollout is in progress. Automatic mobile release is deferred.'
deployed=$(jq -r '.lkgManifest.sourceSha // empty' <<< "$ledger")
[[ "$deployed" =~ ^[0-9a-f]{40}$ ]] ||
  defer 'Production source is unknown. Automatic mobile release is deferred.'

main=$(git rev-parse origin/main)
if [[ -n "$notify_sha" ]]; then
  [[ "$notify_sha" == "$deployed" ]] || defer 'Production rollout notification has been superseded.'
  before=$(jq -r '.history[0].sourceSha // empty' <<< "$ledger")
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
reservation_uris=()
reservation_generations=()
previous_sources=()
for entry in "${platforms[@]}"; do
  uri=$(marker_uri "$entry")
  read_marker "$uri"
  if [[ -n "$marker_sha" ]] && ! git merge-base --is-ancestor "$marker_sha" "$target"; then
    defer 'The selected source precedes a reserved or published mobile release.'
  fi
  previous="$published"
  if [[ "$marker_present" == false ]]; then previous="$before"; fi
  if [[ "$marker_sha" != "$target" || "$completed" == false ]]; then
    pending=true
    baselines+=("$previous")
  fi
  if [[ "$marker_sha" != "$target" || "$marker_runtime" != "$runtime" ]]; then
    reservation_uris+=("$uri")
    reservation_generations+=("$marker_generation")
    previous_sources+=("$previous")
  fi
done
[[ "$pending" == true ]] || defer 'The selected source has already been published.'

# Reserve before any live write using GCS generation CAS. A partial write or failed
# verification leaves a source floor, while a retry of the reserved commit stays eligible.
if [[ "$operation" == --reserve ]]; then
  for index in "${!reservation_uris[@]}"; do
    write_marker_cas \
      "${reservation_uris[index]}" \
      "${reservation_generations[index]}" \
      "$target" \
      "${previous_sources[index]}" \
      false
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
