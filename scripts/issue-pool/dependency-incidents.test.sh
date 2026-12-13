#!/usr/bin/env bash
# Run with bash from the repository root. No live credentials or network needed.
set -euo pipefail

gcloud() { echo "$openedTest"; }
gh() {
  if [[ "$1" == api ]]; then
    case "$2" in
      *status=success*) echo "$successTest";;
      *event=workflow_dispatch*) echo "$latestTest";;
      *) exit 2;;
    esac
  else
    echo "$*"
  fi
}
export -f gh gcloud
export openedTest='' successTest='' latestTest=''
checkCase() {
  local result
  result=$(bash scripts/issue-pool/dependency-incidents.sh)
  [[ "$result" == "$1" ]] || { echo "Expected '$1', got '$result'" >&2; exit 1; }
}
dispatch="workflow run dependency-incidents.yml --repo KvitBit/KvitBit --ref main"
checkCase ''
openedTest='2026-01-01T14:40:58Z'
checkCase "$dispatch"
successTest='2026-01-01T14:42:57Z'
checkCase "$dispatch"
latestTest=$(date -u +%FT%TZ)
checkCase ''
latestTest=$(date -u -d '11 minutes ago' +%FT%TZ)
checkCase "$dispatch"
successTest='2026-01-01T14:42:58Z'
checkCase ''
