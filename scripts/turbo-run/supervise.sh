#!/usr/bin/env bash
# The supervisor owns the lifetime of the invocation directory and output locks,
# even if the calling Bun process disappears while Turbo is running.
set -eu
shared=$1
start=$2
shift 2
mkdir -p -m 700 -- "$shared"
run=$(mktemp -d "$shared/run.XXXXXXXX")
trap 'rm -rf -- "$run"' EXIT
touch -r "$start" "$run/start"
# Bash reads scripts incrementally. Snapshot the launcher so edits in a
# worktree cannot change the rest of a task that is already running.
cp "$(dirname "$0")/task.sh" "$run/bun"
cp "$(dirname "$0")/lock.sh" "$run/lock.sh"
ln -s "$(dirname "$0")/task-status.ts" "$run/task-status.ts"
held=${KVITBIT_TURBO_HELD_LOCKS:-:}
while [[ $1 != -- ]]; do
  hash=${1%:*}
  kind=${1#*:}
  touch "$run/$hash.$kind"
  # Wait for Turbo to publish declared outputs before another cache lookup.
  # The caller supplies hashes in canonical order to avoid lock cycles.
  if [[ $kind == outputs && $held != *":output-$hash:"* ]]; then
    exec {fd}>"$shared/$hash.outputs.lock"
    if bash "$run/lock.sh" "$run" "$fd" "output-$hash" "$held"; then
      held+="output-$hash:"
    else
      status=$?
      [[ $status == 75 ]] || exit "$status"
      exec {fd}>&-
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
trap 'kill -TERM "$child" 2>/dev/null || true; wait "$child" || true; exit 143' TERM INT
wait "$child"
