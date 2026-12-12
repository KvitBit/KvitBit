#!/usr/bin/env bash
# Turbo invokes this as bun run <task> only on a cache miss. Remove the shim
# before entering the real package script, including any nested Bun calls.
set -eu
run=${0%/*}
export PATH=${PATH#"$run":}
IFS= read -r KVITBIT_TURBO_HELD_LOCKS < "$run/held"
export KVITBIT_TURBO_HELD_LOCKS
hash=${TURBO_HASH:-}
if [[ ${1:-} != run || ! $hash =~ ^[a-zA-Z0-9_-]+$ ]] ||
   [[ $KVITBIT_TURBO_HELD_LOCKS == *":task-$hash:"* ]] ||
   [[ ! -f $run/$hash.logs && ! -f $run/$hash.outputs ]]; then
  exec bun "$@"
fi
shared=${run%/*}
record=$shared/$hash.result
exec 9>"$shared/$hash.lock"
bash "$run/lock.sh" "$run" 9 "task-$hash" "$KVITBIT_TURBO_HELD_LOCKS" || {
  status=$?
  [[ $status == 75 ]] || exit "$status"
  exec bun "$@"
}
KVITBIT_TURBO_HELD_LOCKS+="task-$hash:"

# A waiter may reach this task after other dependencies. Only replay a record
# published during its own invocation. Successful outputs require Turbo restore.
if [[ $record -nt $run/start ]] && IFS= read -r status < "$record" &&
   [[ $status =~ ^[0-9]+$ ]] && (( status <= 255 )) &&
   [[ $status != 0 || -f $run/$hash.logs ]]; then
  tail -n +2 "$record"
  exit "$status"
fi

set +e
bun "$(dirname "$(realpath "$0")")/task-status.ts" "$run/$hash.status" "$@" 2>&1 | tee "$run/$hash.log"
codes=("${PIPESTATUS[@]}")
set -e
status=${codes[0]}
# Never commit incomplete logs or a process terminated by a signal.
if [[ -f $run/$hash.status && $(cat "$run/$hash.status") == "$status" ]] && (( codes[1] == 0 )); then
  { printf '%s\n' "$status"; cat "$run/$hash.log"; } > "$run/$hash.result"
  mv -f -- "$run/$hash.result" "$record"
fi
exit "$status"
