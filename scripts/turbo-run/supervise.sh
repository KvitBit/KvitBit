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
ln -s "$(dirname "$0")/task-status.ts" "$run/task-status.ts"
while [[ $1 != -- ]]; do
  hash=${1%:*}
  kind=${1#*:}
  touch "$run/$hash.$kind"
  # Wait for Turbo to publish declared outputs before another cache lookup.
  # The caller supplies hashes in canonical order to avoid lock cycles.
  if [[ $kind == outputs ]]; then
    exec {fd}>"$shared/$hash.outputs.lock"
    flock -x "$fd"
  fi
  shift
done
shift
export PATH="$run:$PATH"
"$@" <&0 &
child=$!
trap 'kill -TERM "$child" 2>/dev/null || true; wait "$child" || true; exit 143' TERM INT
wait "$child"
