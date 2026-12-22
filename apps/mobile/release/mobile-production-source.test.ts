import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import * as ChildProcess from "effect/process/ChildProcess";
import { runReleaseProcess } from "./release-process.testkit";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

const fixture = `
  set -euo pipefail
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  cd "$dir"
  git init -q
  git config user.name Fixture
  git config user.email fixture@example.com
  mkdir -p packages/domain/src apps/mobile/src apps/web/src packages/ui-port/src/local scripts/release
  cp "$REPO/scripts/release/backend-relevant-diff.sh" scripts/release/
  git add .
  git commit --quiet -m initial
  initial=$(git rev-parse HEAD)
  echo contract > packages/domain/src/reports.ts
  git add .
  git commit --quiet -m contract
  contract=$(git rev-parse HEAD)
  echo mobile > apps/mobile/src/screen.ts
  echo web > apps/web/src/page.ts
  echo local > packages/ui-port/src/local/cache.ts
  git add .
  git commit --quiet -m plugin
  plugin=$(git rev-parse HEAD)
  echo newer > packages/domain/src/reports.ts
  git add .
  git commit --quiet -m newer
  newer=$(git rev-parse HEAD)
  git update-ref refs/remotes/origin/main "\${!main_ref}"

  export deployed="\${!deployed_ref:-}" fixture_published="\${!published_ref:-}" initial
  export gcs_store="$dir/gcs"
  mkdir -p "$gcs_store/fixture/release"
  export KVITBIT_ALCHEMY_STATE_BUCKET=fixture
  export GITHUB_OUTPUT="$dir/output"

  ledger_phase="idle"
  if [[ "$state" != "success" ]]; then
    ledger_phase="rolling_out"
  fi
  jq -n --arg phase "$ledger_phase" --arg deployed "$deployed" --arg before "$initial" \
    '{phase:$phase,lkgManifest:{sourceSha:$deployed},history:[{sourceSha:$before}]}' \
    > "$gcs_store/fixture/release/prod.json"
  printf '1' > "$gcs_store/fixture/release/prod.json.gen"

  if [[ -n "$fixture_published" ]]; then
    mkdir -p "$gcs_store/fixture/release/mobile/$marker_channel"
    jq -n --arg sha "$fixture_published" --arg before "$initial" \
      '{sourceSha:$sha,previousSourceSha:$before,runtime:"",completed:true}' \
      > "$gcs_store/fixture/release/mobile/$marker_channel/android.json"
    printf '1' > "$gcs_store/fixture/release/mobile/$marker_channel/android.json.gen"
  fi

  gcloud() {
    local cmd="$1"; shift
    if [[ "$cmd" == "auth" && "$1" == "print-access-token" ]]; then
      printf 'fixture-token\n'
      return 0
    fi
    [[ "$cmd" == "storage" ]] || return 1
    local sub="$1"; shift
    case "$sub" in
      objects)
        local action="$1"; shift
        [[ "$action" == "describe" ]] || return 1
        local uri="$1"; shift
        local path="$gcs_store/\${uri#gs://}"
        [[ -f "$path.gen" ]] || return 1
        cat "$path.gen"
        ;;
      cat)
        local uri="$1"
        local path="$gcs_store/\${uri#gs://}"
        [[ -f "$path" ]] || return 1
        cat "$path"
        ;;
      *) return 1 ;;
    esac
  }
  curl() {
    local body="" url=""
    local config_stdin
    config_stdin=$(cat)
    [[ "$config_stdin" == *'Authorization: Bearer fixture-token'* ]] || return 1
    while [[ "$#" -gt 0 ]]; do
      case "$1" in
        --data-raw) body="$2"; shift 2 ;;
        --request | --header | --config) shift 2 ;;
        --silent | --show-error | --fail-with-body) shift ;;
        http://*|https://*) url="$1"; shift ;;
        *) shift ;;
      esac
    done
    local query="\${url#*?}"
    local bkt="\${url#*/b/}"
    bkt="\${bkt%%/o?*}"
    local encoded_name="" expected_gen=""
    local IFS='&'
    local param
    for param in $query; do
      case "$param" in
        name=*) encoded_name="\${param#name=}" ;;
        ifGenerationMatch=*) expected_gen="\${param#ifGenerationMatch=}" ;;
      esac
    done
    local decoded_name
    decoded_name=$(printf '%b' "\${encoded_name//%/\\\\x}")
    local path="$gcs_store/$bkt/$decoded_name"
    mkdir -p "$(dirname "$path")"
    local current_gen=0
    if [[ -f "$path.gen" ]]; then current_gen="$(cat "$path.gen")"; fi
    if [[ -n "$expected_gen" && "$expected_gen" != "$current_gen" ]]; then
      echo "412 Precondition Failed" >&2
      return 22
    fi
    printf '%s' "$body" > "$path"
    printf '%s' "$((current_gen + 1))" > "$path.gen"
  }
  export -f gcloud curl
  if [[ "$verify" == runtime ]]; then
    git checkout --quiet --detach "$plugin"
    MOBILE_RELEASE_RUNTIME=alternate-runtime bash "$REPO/scripts/release/mobile-production-source.sh" --reserve
    MOBILE_RELEASE_RUNTIME=alternate-runtime bash "$REPO/scripts/release/mobile-production-source.sh" --record
    git checkout --quiet --detach "$contract"
    if bash "$REPO/scripts/release/mobile-production-source.sh" --verify; then exit 1; fi
    bash "$REPO/scripts/release/mobile-production-source.sh" "$plugin" "" "$initial"
  elif [[ "$verify" == reserve ]]; then
    git checkout --quiet --detach "$plugin"
    bash "$REPO/scripts/release/mobile-production-source.sh" --reserve
    git checkout --quiet --detach "$contract"
    if bash "$REPO/scripts/release/mobile-production-source.sh" --verify; then exit 1; fi
    git checkout --quiet --detach "$plugin"
    bash "$REPO/scripts/release/mobile-production-source.sh" --verify
    bash "$REPO/scripts/release/mobile-production-source.sh" --record
    if bash "$REPO/scripts/release/mobile-production-source.sh" --verify; then exit 1; fi
  elif [[ "$verify" == true ]]; then
    git checkout --quiet --detach "\${!target_ref}"
    bash "$REPO/scripts/release/mobile-production-source.sh" --verify
  else
    bash "$REPO/scripts/release/mobile-production-source.sh" "\${!target_ref}" "\${!notification_ref:-}" "$initial"
  fi
  if [[ -s "$GITHUB_OUTPUT" ]]; then
    sed -e "s/$initial/initial/g" -e "s/$contract/contract/g" \
      -e "s/$plugin/plugin/g" -e "s/$newer/newer/g" "$GITHUB_OUTPUT"
  fi
`;

const select = (
  deployed: string,
  target: string,
  notification = "no_notification",
  state = "success",
  main = "newer",
  published = "no_publication",
  verify: boolean | "reserve" | "runtime" = false,
  channel = "production",
  markerChannel = "production",
) =>
  runReleaseProcess(
    ChildProcess.make("bash", ["-c", fixture], {
      env: {
        REPO: repo,
        deployed_ref: deployed,
        target_ref: target,
        notification_ref: notification,
        state,
        main_ref: main,
        published_ref: published,
        verify: String(verify),
        MOBILE_RELEASE_CHANNEL: channel,
        marker_channel: markerChannel,
      },
      extendEnv: true,
    }),
  );

test("defers a main push whose contract has yet to reach production", async () => {
  const result = await select("initial", "contract");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr).toContain("awaiting production rollout");
});

test("accepts a source already deployed with its contract", async () => {
  const result = await select("contract", "contract");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toBe("source-sha=contract\nbefore-sha=initial\n");
});

test("pins the rollout notification to deployed code when main has moved", async () => {
  const result = await select("contract", "newer", "contract");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toBe("source-sha=contract\nbefore-sha=initial\n");
});

test("accepts mobile-only source changes without a separate backend deployment", async () => {
  const result = await select("contract", "plugin");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toContain("source-sha=plugin\n");
});

test("a rollout notification picks up mobile-only commits queued during the rollout", async () => {
  const result = await select("contract", "contract", "contract", "success", "plugin");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toContain("source-sha=plugin\n");
});

test("defers on incomplete rollouts and ignores superseded notifications", async () => {
  const results = await Promise.all([
    select("contract", "plugin", "no_notification", "in_progress"),
    select("newer", "newer", "contract"),
  ]);
  for (const result of results) {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.toString()).toBe("");
  }
});

test("a successful mobile publication becomes the baseline for subsequent releases", async () => {
  const result = await select("newer", "newer", "newer", "success", "newer", "plugin");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toBe("source-sha=newer\nbefore-sha=plugin\n");
});

test("reruns refuse to publish an older client or code above a rolled-back backend", async () => {
  const rolledBack = await select(
    "initial",
    "contract",
    "no_notification",
    "success",
    "newer",
    "no_publication",
    true,
  );
  expect(rolledBack.exitCode).toBe(1);
  expect(rolledBack.stderr).toContain("awaiting production rollout");
  const stale = await select(
    "contract",
    "contract",
    "no_notification",
    "success",
    "newer",
    "plugin",
    true,
  );
  expect(stale.exitCode).toBe(1);
  expect(stale.stderr).toContain("precedes a reserved or published mobile release");
});

test("reserving before a partial publication blocks older reruns but permits the same source", async () => {
  const result = await select(
    "contract",
    "plugin",
    "no_notification",
    "success",
    "newer",
    "no_publication",
    "reserve",
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("precedes a reserved or published mobile release");
  expect(result.stderr).toContain("has already been published");
});

test("a completed preview OTA cannot suppress production publication", async () => {
  const result = await select(
    "contract",
    "plugin",
    "no_notification",
    "success",
    "newer",
    "plugin",
    false,
    "production",
    "preview",
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.toString()).toContain("source-sha=plugin\n");
});

test("alternate runtime completion preserves the source floor and leaves the default runtime eligible", async () => {
  const result = await select(
    "contract",
    "plugin",
    "no_notification",
    "success",
    "newer",
    "no_publication",
    "runtime",
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("precedes a reserved or published mobile release");
  expect(result.stdout.toString()).toBe("source-sha=plugin\nbefore-sha=\n");
});

const record = (operation: "begin" | "complete", phase: string) =>
  runReleaseProcess(
    ChildProcess.make(
      "bash",
      [
        "-c",
        `
          set -euo pipefail
          export GITHUB_REPOSITORY=fixture/repo GITHUB_OUTPUT=$(mktemp)
          trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
          export GITHUB_SHA=0987654321098765432109876543210987654321
          export KVITBIT_ALCHEMY_STATE_BUCKET=fixture
          export active=1234567890123456789012345678901234567890
          gcloud() {
            [[ "$*" == "storage cat gs://fixture/release/prod.json" ]]
            jq -n --arg phase "$phase" --arg sha "$active" \
              '{phase:$phase,lkgManifest:{sourceSha:$sha}}'
          }
          gh() {
            case "$2" in
              */deployments)
                jq -e --arg sha "$active" --arg ref "$GITHUB_SHA" \
                  '.ref == $ref and .payload.previous_source_sha == $sha and .auto_merge == false' >/dev/null
                echo '{"id":7}'
                ;;
              */deployments/7/statuses)
                [[ "$*" == *"state=success -f description=$active"* ]]
                ;;
              *) return 1 ;;
            esac
          }
          export -f gcloud gh
          bash "$REPO/scripts/release/record-production-backend.sh" "$operation" 7
        `,
      ],
      { env: { REPO: repo, operation, phase }, extendEnv: true },
    ),
  );

test("the deployment marker records success only for the idle serving ledger source", async () => {
  const started = await record("begin", "idle");
  expect(started.stderr).toBe("");
  expect(started.exitCode).toBe(0);
  expect(started.stdout.toString()).toBe("deployment-id=7\n");
  const pending = await record("complete", "rolling_back");
  expect(pending.exitCode).toBe(0);
  expect(pending.stdout.toString()).toBe("");
  const complete = await record("complete", "idle");
  expect(complete.exitCode).toBe(0);
  expect(complete.stdout.toString()).toBe("source-sha=1234567890123456789012345678901234567890\n");
});
