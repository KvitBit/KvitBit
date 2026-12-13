#!/usr/bin/env bash
# The caller keeps the open file description, so the lock survives this helper.
set -eu
run=$1
fd=$2
requested=$3
held=$4
if flock -n "$fd"; then exit 0; fi
if [[ $requested == output-* ]]; then printf 'Turbo waiting on %s\n' "$requested" >&2; fi
if [[ $held == : ]]; then exec flock -x "$fd"; fi

# A nested invocation may add a lock out of order. Under a short-lived gate,
# check whether the requested lock already waits (transitively) on one we hold.
shared=${run%/*}
exec 8>"$shared/waits.lock"
flock -x 8
seen=:
closes_cycle() {
  local key=$1 edge owners target
  [[ $held == *":$key:"* ]] && return 0
  [[ $seen == *":$key:"* ]] && return 1
  seen+="$key:"
  for edge in "$shared"/run.*/wait.*; do
    [[ -f $edge ]] || continue
    kill -0 "${edge##*.}" 2>/dev/null || continue
    read -r owners target 2>/dev/null < "$edge" || continue
    if [[ $owners == *":$key:"* ]] && closes_cycle "$target"; then return 0; fi
  done
  return 1
}
if closes_cycle "$requested"; then exit 75; fi
edge=$run/wait.$$
trap 'rm -f -- "$edge"' EXIT
printf '%s %s\n' "$held" "$requested" > "$edge"
flock -u 8
# A signal can arrive between spawning flock and assigning its PID. Install
# the trap first and use $! directly: this helper starts just one child in
# the background, and it inherits every lock the caller already holds.
cancel() {
  trap '' HUP TERM INT
  if [[ -n ${!:-} ]]; then
    # Before exec the child may still have the inherited TERM trap.
    kill -KILL "$!" 2>/dev/null || true
    wait "$!" 2>/dev/null || true
  fi
  exit 143
}
trap cancel HUP TERM INT
flock -x "$fd" &
wait "$!"
