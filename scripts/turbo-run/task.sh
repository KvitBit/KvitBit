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
trap 'trap "" HUP INT TERM; exit 143' HUP INT TERM
exec 9>"$shared/$hash.lock"
bash "$run/lock.sh" "$run" 9 "task-$hash" "$KVITBIT_TURBO_HELD_LOCKS" || {
  status=$?
  [[ $status == 75 ]] || exit "$status"
  exec bun "$@"
}
KVITBIT_TURBO_HELD_LOCKS+="task-$hash:"

# In a nested cycle Turbo can miss before another graph publishes the
# artifact. Restore that local entry after contention, leaving this process's
# active Turbo log alone. An absent or unreadable archive requires a rebuild.
restore_outputs() {
  local root cache archive i directory
  # Turbo starts the package manager in the task directory, even with --cwd
  # or workspace inference. Its dry-run directory is relative to the repo.
  IFS= read -r -d '' directory < "$run/$hash.outputs" || return 1
  root=$(pwd -P) || return 1
  if [[ -n $directory && $directory != . ]]; then
    [[ $root == */"$directory" ]] || return 1
    root=${root%/"$directory"}
  fi
  [[ -f $root/package.json && "$root/$directory" -ef . ]] || return 1
  IFS= read -r -d '' cache < "$run/cache" || return 1
  if [[ $cache != /* ]]; then cache=$root/$cache; fi
  archive=$cache/$hash.tar.zst
  for ((i=0; i<500; i++)); do
    if [[ -s $cache/$hash-meta.json && -s $archive ]]; then
      if tar -tf "$archive" >/dev/null 2>&1; then
        bash "$run/restore.sh" "$archive" "$directory" "$run/$hash.patterns"
        return $?
      fi
    fi
    sleep .02
  done
  return 1
}

# A waiter may reach this task after other dependencies. Only replay a record
# published during its own invocation. Successful outputs require Turbo restore.
if [[ $record -nt $run/start ]] && IFS= read -r status < "$record" &&
   [[ $status =~ ^[0-9]+$ ]] && (( status <= 255 )) &&
   { [[ $status != 0 || -f $run/$hash.logs ]] || restore_outputs; }; then
  tail -n +2 "$record"
  exit "$status"
fi

set +e
bun "$(dirname "$(realpath "$0")")/task-status.ts" "$run/$hash.status" "$@" 2>&1 | tee "$run/$hash.log" 9>&-
codes=("${PIPESTATUS[@]}")
set -e
status=${codes[0]}
# Never commit incomplete logs or a process terminated by a signal.
if [[ ! -e $run/cancelled && -f $run/$hash.status && $(cat "$run/$hash.status") == "$status" ]] && (( codes[1] == 0 )); then
  { printf '%s\n' "$status"; cat "$run/$hash.log"; } > "$run/$hash.result"
  mv -f -- "$run/$hash.result" "$record"
fi
exit "$status"
