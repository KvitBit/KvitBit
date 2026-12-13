#!/usr/bin/env bash
# Turbo already missed, so it will republish the package's outputs on exit 0.
# Overlaying a directory would include obsolete files from this checkout.
set -eu
archive=$1
directory=$2
patterns=$3
[[ ! -L .turbo ]] || exit 1
mkdir -p .turbo
stage=$(mktemp -d .turbo/restore.XXXXXXXX)
declare -a targets=() installed=()
committed=false
cleanup() {
  trap '' HUP INT TERM
  if [[ $committed == false ]]; then
    for target in "${installed[@]}"; do
      if [[ -e $stage/old/$target ]]; then
        if [[ -e $target ]]; then mv -- "$target" "$stage/new/$directory/$target" || return 1; fi
        mv -- "$stage/old/$target" "$target" || return 1
      elif [[ ! -e $stage/new/$directory/$target && -e $target ]]; then
        mv -- "$target" "$stage/new/$directory/$target" || return 1
      fi
    done
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir "$stage/new" "$stage/old"
tar -xmf "$archive" -C "$stage/new"
source_dir=$stage/new/$directory
[[ $(realpath -e -- "$source_dir") == "$(realpath -e -- "$stage/new")"/* || -z $directory || $directory == . ]] || exit 1

# Only replace literal files or fully owned trees. Complex globs, exclusions,
# missing outputs and symlinks require the package's own build logic.
while IFS= read -r -d '' pattern; do
  target=${pattern%/\*\*}
  [[ $target =~ ^[[:alnum:]_-][[:alnum:]_.-]*(/[[:alnum:]_-][[:alnum:]_.-]*)*$ ]] || exit 1
  [[ ! -L $target && ! -L $source_dir/$target ]] || exit 1
  [[ $(realpath -m -- "$target") == "$(pwd -P)/$target" ]] || exit 1
  [[ $(realpath -e -- "$source_dir/$target") == "$(realpath -e -- "$source_dir")/$target" ]] || exit 1
  if [[ $pattern == "$target" ]]; then
    [[ -f $source_dir/$target && ( ! -e $target || -f $target ) ]] || exit 1
  else
    [[ -d $source_dir/$target && ( ! -e $target || -d $target ) ]] || exit 1
  fi
  for other in "${targets[@]}"; do
    [[ $target/ != "$other/"* && $other/ != "$target/"* ]] || exit 1
  done
  targets+=("$target")
done < "$patterns"
(( ${#targets[@]} > 0 ))
for target in "${targets[@]}"; do
  parent=$(dirname -- "$target")
  mkdir -p -- "$parent" "$stage/old/$parent" || { echo "Cannot restore $target" >&2; exit 1; }
  installed+=("$target")
  if [[ -e $target ]]; then mv -- "$target" "$stage/old/$target"; fi
  mv -- "$source_dir/$target" "$target"
done
committed=true
