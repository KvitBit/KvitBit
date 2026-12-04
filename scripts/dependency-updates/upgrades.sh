#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
work="$scratch/work"
trap 'git -C "$root" worktree remove --force "$work" 2>/dev/null || true; rm -rf "$scratch"' EXIT
base=$(git rev-parse HEAD)
git show "$base:bun.lock" > "$scratch/base.lock"
bun --no-install scripts/dependency-updates/plan.mjs list > "$scratch/plan"
if (cd "$root" && bun --no-install -e 'process.exit(Bun.TOML.parse(await Bun.file("bunfig.toml").text()).install.minimumReleaseAgeExcludes.length > 0 ? 0 : 1)'); then
  printf 'cleanup\tcooldown-exceptions\t%s\n' "$(git hash-object bunfig.toml)" >> "$scratch/plan"
fi
git worktree add --detach "$work" "$base"

label=dependency-upgrade
gh label create "$label" --force --description 'Dependency upgrades for the issue pool'
ticket() {
  local detail=$1
  local marker="<!-- kvitbit-dep-upgrade:group:$kind:$name -->"
  local existing
  existing=$(gh api --paginate "repos/$GH_REPO/issues?state=open&labels=$label&per_page=100" \
    --jq '.[] | select(.pull_request == null) | .body')
  if ! grep -Fxq -- "$marker" <<< "$existing"; then
    printf '%s\n\n%s\n' "$marker" "$detail" > "$scratch/issue"
    gh issue create --label "$label" --title "Upgrade $name to $version" --body-file "$scratch/issue"
  fi
}

prepare() {
  if [[ $kind == cleanup ]]; then
    bun --no-install scripts/dependency-updates/plan.mjs prune
    return
  fi
  bun --no-install scripts/dependency-updates/plan.mjs apply "$name" "$version" || return 1
  if ! bun install --lockfile-only --ignore-scripts > "$scratch/resolve.log" 2>&1; then
    cat "$scratch/resolve.log" >&2
    if grep -Fq 'blocked by minimum-release-age:' "$scratch/resolve.log"; then return 3; fi
    return 1
  fi
  bun run generate:bun-nix
}

gate() {
  local status=0
  bun --no-install scripts/dependency-updates/scan.mjs "$1" "$2" "$3" || status=$?
  if [[ $status == 3 ]]; then
    printf 'Dependency policy deferred %s@%s\n' "$name" "$version"
    return 1
  fi
  if [[ $status != 0 ]]; then exit "$status"; fi
}

consider() {
  if [[ $kind == major ]]; then
    ticket "Evaluate the major upgrade to $name@$version, make the required repository changes and run CI before opening the PR."
    return
  fi

  local key branch head run pr_info pr_number pr_is_draft pr_state status=0
  key=$(printf '%s' "$name@$version" | sha256sum | cut -c1-24)
  branch="renovate/dependency-$key"
  pr_info=$(gh pr list --head "$branch" --state all --limit 1 --json number,isDraft,state \
    --jq '.[0] | select(. != null) | [.number, .isDraft, .state] | @tsv')
  IFS=$'\t' read -r pr_number pr_is_draft pr_state <<< "$pr_info"
  if [[ -n ${pr_number:-} && ( "$pr_state" != "OPEN" || "$pr_is_draft" != "true" ) ]]; then
    return 0
  fi
  head=$(git ls-remote --heads origin "refs/heads/$branch" | cut -f1)
  if [[ -z $head ]]; then
    git -C "$work" reset --hard "$base"
    (cd "$work" && prepare) || status=$?
    if [[ $status == 3 ]]; then
      printf 'Bun deferred %s@%s until its dependency graph clears the cooldown.\n' "$name" "$version"
      return 0
    fi
    if [[ $status != 0 ]]; then
      ticket "Preparing the candidate for $name@$version failed in $GITHUB_SERVER_URL/$GH_REPO/actions/runs/$GITHUB_RUN_ID. Inspect the failure, resolve it and pass CI before marking the PR ready."
      return
    fi
    if git -C "$work" diff --quiet; then return; fi
    if ! gate "$work/bun.lock" "$scratch/base.lock" "$work/bunfig.toml"; then return 0; fi
    git -C "$work" add -u
    git -C "$work" -c user.name='Kvitbit Dependency Updates' -c user.email='dependency-updates@users.noreply.github.com' \
      commit -m "Update $name ($version)"
    git -C "$work" push origin "HEAD:refs/heads/$branch"
    gh pr create --draft --head "$branch" --base "$DEFAULT_BRANCH" --title "Update $name ($version)" \
      --body "Automated dependency update candidate. Waiting for CI before marking ready for review."
    return
  fi
  if [[ -z ${pr_number:-} ]]; then
    gh pr create --draft --head "$branch" --base "$DEFAULT_BRANCH" --title "Update $name ($version)" \
      --body "Automated dependency update candidate. Waiting for CI before marking ready for review."
    return
  fi
  run=$(gh run list --workflow ci.yml --branch "$branch" --commit "$head" --event pull_request --limit 1 \
    --json conclusion,databaseId --jq '.[0] | select(. != null) | [.conclusion, .databaseId] | @tsv')
  local conclusion run_id
  IFS=$'\t' read -r conclusion run_id <<< "$run"
  case "$conclusion" in
    success)
      git fetch --no-tags --depth=2 origin "$head"
      git show "$head^:bun.lock" > "$scratch/checked-base.lock"
      git show "$head:bun.lock" > "$scratch/checked.lock"
      git show "$head:bunfig.toml" > "$scratch/checked.toml"
      if ! gate "$scratch/checked.lock" "$scratch/checked-base.lock" "$scratch/checked.toml"; then return 0; fi
      gh pr edit "$pr_number" --body "CI passed for $head. $GITHUB_SERVER_URL/$GH_REPO/actions/runs/$run_id"
      gh pr ready "$pr_number"
      ;;
    failure|timed_out|action_required|cancelled|stale|skipped|neutral)
      ticket "CI failed for $name@$version on $head (draft PR #$pr_number). Inspect $GITHUB_SERVER_URL/$GH_REPO/actions/runs/$run_id and pass CI before marking the PR ready."
      ;;
  esac
}

while IFS=$'\t' read -r kind name version; do
  consider
done < "$scratch/plan"
