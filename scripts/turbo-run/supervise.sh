#!/usr/bin/env bash
# The supervisor owns the lifetime of the invocation directory and output locks,
# even if the calling Bun process disappears while Turbo is running.
set -eu
shared=$1
start=$2
shift 2
(umask 077; mkdir -p -- "$shared")
run=$(mktemp -d "$shared/run.XXXXXXXX")
trap 'rm -rf -- "$run"' EXIT
child=
cancel() {
  trap '' HUP TERM INT
  touch "$run/cancelled"
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" || true
  fi
  exit 143
}
trap cancel HUP TERM INT

# Bash defers traps during a foreground flock. Wait on a tracked child so
# cancellation can release earlier locks even when another build is stuck.
acquire() {
  local result=0
  bash "$run/lock.sh" "$run" "$1" "$2" "$held" &
  child=$!
  wait "$child" || result=$?
  child=
  return "$result"
}
touch -r "$start" "$run/start"
# Bash reads scripts incrementally. Snapshot the launcher so edits in a
# worktree cannot change the rest of a task that is already running.
cp "$(dirname "$0")/task.sh" "$run/bun"
cp "$(dirname "$0")/restore.sh" "$run/restore.sh"
cp "$(dirname "$0")/lock.sh" "$run/lock.sh"
ln -s "$(dirname "$0")/task-status.ts" "$run/task-status.ts"
held=${KVITBIT_TURBO_HELD_LOCKS:-:}

# A cycle prevents waiting for the whole graph. Wait for just this task,
# then let Turbo perform the restore once its local entry is published.
wait_for_publication() {
  local key=$1 fd status i
  [[ $held != *":task-$key:"* ]] || return 0
  exec {fd}>"$shared/$key.lock"
  if acquire "$fd" "task-$key"; then
    if [[ $shared/$key.result -nt $run/start ]] &&
       IFS= read -r status < "$shared/$key.result" && [[ $status == 0 ]]; then
      # Never trust a status alone for output tasks. If publication fails
      # or the producer dies, Turbo must get a chance to rebuild.
      for ((i=0; i<500; i++)); do
        [[ -s $cache/$key-meta.json && -s $cache/$key.tar.zst ]] && break
        sleep .02
      done
    fi
  else
    status=$?
    [[ $status == 75 ]] || exit "$status"
  fi
  exec {fd}>&-
}
cache=${TURBO_CACHE_DIR:-.turbo/cache}
# Only read Turbo flags, not arguments forwarded to the package script.
find_cache_dir() {
  while [[ $1 != -- ]]; do shift; done
  shift
  while (( $# )); do
    case $1 in
      --) break ;;
      --cache-dir=*) cache=${1#*=}; break ;;
      --cache-dir) cache=$2; break ;;
    esac
    shift
  done
}
find_cache_dir "$@"
printf '%s\0' "$cache" > "$run/cache"

while [[ $1 != -- ]]; do
  hash=${1%%:*}
  kind=${1#*:}
  if [[ $kind == outputs:* ]]; then
    printf '%s\0' "${kind#outputs:}" > "$run/$hash.outputs"
    count=$2
    printf '%s\0' "${@:3:count}" > "$run/$hash.patterns"
    shift "$((count+1))"
    kind=outputs
  else
    touch "$run/$hash.logs"
  fi
  # Wait for Turbo to publish declared outputs before another cache lookup.
  # The caller supplies hashes in canonical order to avoid lock cycles.
  if [[ $kind == outputs && $held != *":output-$hash:"* ]]; then
    exec {fd}>"$shared/$hash.outputs.lock"
    if acquire "$fd" "output-$hash"; then
      held+="output-$hash:"
    else
      status=$?
      [[ $status == 75 ]] || exit "$status"
      exec {fd}>&-
      wait_for_publication "$hash"
    fi
  fi
  shift
done
shift
# Strict Turbo environments filter the inherited list. Each task picks it
# up here, including uncached tasks that may themselves invoke the runner.
printf '%s\n' "$held" > "$run/held"
export PATH="$run:$PATH"
"$@" <&0 &
child=$!
wait "$child"
