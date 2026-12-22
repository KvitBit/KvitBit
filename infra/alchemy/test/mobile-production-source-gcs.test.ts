import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { fixtureFileSystem, fixturePath, runCommand, systemPath } from "./process-fixture";

const { join, resolve } = fixturePath;
const repoRoot = resolve(import.meta.dir, "../../..");
const scriptPath = join(repoRoot, "scripts/release/mobile-production-source.sh");

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);
const decodeJson = (text: string) =>
  Result.getOrThrow(Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(text));

const fakeGcloudScript = `#!/usr/bin/env bash
set -euo pipefail
store="$FAKE_GCS_STORE"
cmd="$1"; shift
[[ "$cmd" == "storage" ]] || exit 1
sub="$1"; shift

key_of() {
  local uri="$1"
  uri="\${uri#gs://}"
  printf '%s' "$store/$uri"
}

case "$sub" in
  objects)
    action="$1"; shift
    [[ "$action" == "describe" ]] || exit 1
    uri="$1"; shift
    path="$(key_of "$uri")"
    gen_file="$path.gen"
    [[ -f "$gen_file" ]] || exit 1
    cat "$gen_file"
    ;;
  cat)
    uri="$1"
    path="$(key_of "$uri")"
    [[ -f "$path" ]] || exit 1
    cat "$path"
    ;;
  cp)
    src="$1"; dst="$2"; shift 2
    expected_gen=""
    for arg in "$@"; do
      case "$arg" in
        --if-generation-match=*) expected_gen="\${arg#--if-generation-match=}" ;;
      esac
    done
    path="$(key_of "$dst")"
    gen_file="$path.gen"
    # Real gcloud storage cp issues a bucket-level storage.objects.list with
    # prefix=<object> when the destination object does not yet exist.
    if [[ ! -f "$gen_file" && -n "\${FAKE_GCS_ENFORCE_OBJECT_LIST_PREFIX:-}" ]]; then
      rel="\${dst#gs://}"
      bucket_name="\${rel%%/*}"
      object_path="\${rel#*/}"
      allowed="\${FAKE_GCS_ALLOWED_LIST_PREFIX:-}"
      if [[ -z "$allowed" || "$object_path" != "$allowed"* ]]; then
        echo "HTTPError 403: Permission 'storage.objects.list' denied on resource '//storage.googleapis.com/projects/_/buckets/$bucket_name'" >&2
        exit 1
      fi
    fi
    mkdir -p "$(dirname "$path")"
    current_gen=0
    if [[ -f "$gen_file" ]]; then
      current_gen="$(cat "$gen_file")"
    fi
    if [[ -n "$expected_gen" && "$expected_gen" != "$current_gen" ]]; then
      echo "412 Precondition Failed: expected generation $expected_gen, got $current_gen" >&2
      exit 1
    fi
    if [[ "$src" == "-" ]]; then
      cat > "$path"
    else
      cp "$src" "$path"
    fi
    next_gen=$((current_gen + 1))
    printf '%s' "$next_gen" > "$gen_file"
    ;;
  *)
    exit 1
    ;;
esac
`;

const runGit = async (cwd: string, args: string[]) => {
  const proc = await runCommand({ command: ["git", ...args], cwd });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${Arr.join(args, " ")} failed: ${proc.stderr}`);
  }
  return Str.trim(proc.stdout);
};

const setupFixture = async () => {
  const root = await Effect.runPromise(
    fixtureFileSystem.makeTempDirectory({ prefix: "kvitbit-mobile-gcs-" }),
  );
  const repo = join(root, "repo");
  const binDir = join(root, "bin");
  const gcsStore = join(root, "gcs");
  const outputFile = join(root, "github-output.txt");

  await Effect.runPromise(
    Effect.all(
      [
        fixtureFileSystem.makeDirectory(join(repo, "scripts/release"), { recursive: true }),
        fixtureFileSystem.makeDirectory(binDir, { recursive: true }),
        fixtureFileSystem.makeDirectory(gcsStore, { recursive: true }),
        fixtureFileSystem.writeFileString(join(binDir, "gcloud"), fakeGcloudScript),
        fixtureFileSystem.writeFileString(outputFile, ""),
      ],
      { concurrency: 1 },
    ),
  );
  await Effect.runPromise(fixtureFileSystem.chmod(join(binDir, "gcloud"), 0o755));
  const diffScript = await Effect.runPromise(
    fixtureFileSystem.readFileString(join(repoRoot, "scripts/release/backend-relevant-diff.sh")),
  );
  await Effect.runPromise(
    fixtureFileSystem.writeFileString(
      join(repo, "scripts/release/backend-relevant-diff.sh"),
      diffScript,
    ),
  );
  await Effect.runPromise(
    fixtureFileSystem.chmod(join(repo, "scripts/release/backend-relevant-diff.sh"), 0o755),
  );

  await runGit(repo, ["init", "-b", "main"]);
  await runGit(repo, ["config", "user.email", "test@kvitbit.test"]);
  await runGit(repo, ["config", "user.name", "Test"]);

  await Effect.runPromise(fixtureFileSystem.writeFileString(join(repo, "README.md"), "initial\n"));
  await runGit(repo, ["add", "."]);
  await runGit(repo, ["commit", "-m", "initial"]);
  const baseSha = await runGit(repo, ["rev-parse", "HEAD"]);

  await Effect.runPromise(
    fixtureFileSystem.makeDirectory(join(repo, "apps/mobile"), { recursive: true }),
  );
  await Effect.runPromise(
    fixtureFileSystem.writeFileString(join(repo, "apps/mobile/app.txt"), "mobile-only\n"),
  );
  await runGit(repo, ["add", "."]);
  await runGit(repo, ["commit", "-m", "mobile change"]);
  const mobileSha = await runGit(repo, ["rev-parse", "HEAD"]);

  await runGit(repo, ["update-ref", "refs/remotes/origin/main", mobileSha]);

  const putGcs = async (objectPath: string, content: string, generation = 1) => {
    const full = join(gcsStore, "test-state-bucket", objectPath);
    await Effect.runPromise(
      fixtureFileSystem.makeDirectory(resolve(full, ".."), { recursive: true }),
    );
    await Effect.runPromise(fixtureFileSystem.writeFileString(full, content));
    await Effect.runPromise(fixtureFileSystem.writeFileString(`${full}.gen`, String(generation)));
  };

  const runScript = async (args: string[], extraEnv: Record<string, string> = {}) => {
    const proc = await runCommand({
      command: ["bash", scriptPath, ...args],
      cwd: repo,
      env: {
        PATH: `${binDir}:${systemPath}`,
        FAKE_GCS_STORE: gcsStore,
        KVITBIT_ALCHEMY_STATE_BUCKET: "test-state-bucket",
        GITHUB_OUTPUT: outputFile,
        MOBILE_RELEASE_CHANNEL: "production",
        MOBILE_RELEASE_PLATFORM: "android",
        MOBILE_RELEASE_RUNTIME: "1.0.0",
        ...extraEnv,
      },
    });
    const output = await Effect.runPromise(fixtureFileSystem.readFileString(outputFile));
    return {
      exitCode: proc.exitCode,
      stdout: proc.stdout,
      stderr: proc.stderr,
      output,
    };
  };

  return {
    root,
    gcsStore,
    baseSha,
    mobileSha,
    putGcs,
    runScript,
    cleanup: () =>
      Effect.runPromise(fixtureFileSystem.remove(root, { recursive: true, force: true })),
  };
};

describe("mobile-production-source.sh authoritative GCS ledger & CAS markers", () => {
  test("selects, reserves with CAS, and records mobile release purely via GCS", async () => {
    const fx = await setupFixture();
    try {
      await fx.putGcs(
        "release/prod.json",
        encodeJson({
          phase: "idle",
          lkgManifest: {
            releaseId: "r1",
            imageDigest: "sha256:0000",
            revision: "kvitbit-prod-server-r1",
            sourceSha: fx.baseSha,
            inputs: {},
          },
          candidateManifest: null,
          history: [],
        }),
      );

      const selected = await fx.runScript([fx.mobileSha, "", fx.baseSha]);
      expect(selected.exitCode).toBe(0);
      expect(selected.output).toContain(`source-sha=${fx.mobileSha}`);
      expect(selected.output).toContain(`before-sha=${fx.baseSha}`);

      const reserved = await fx.runScript(["--reserve"], { MOBILE_RELEASE_BEFORE_SHA: fx.baseSha });
      expect(reserved.exitCode).toBe(0);
      const markerPath = join(
        fx.gcsStore,
        "test-state-bucket/release/mobile/production/android.json",
      );
      expect(
        decodeJson(await Effect.runPromise(fixtureFileSystem.readFileString(markerPath))),
      ).toEqual({
        sourceSha: fx.mobileSha,
        previousSourceSha: fx.baseSha,
        runtime: "1.0.0",
        completed: false,
      });
      expect(await Effect.runPromise(fixtureFileSystem.readFileString(`${markerPath}.gen`))).toBe(
        "1",
      );

      const recorded = await fx.runScript(["--record"]);
      expect(recorded.exitCode).toBe(0);
      expect(
        decodeJson(await Effect.runPromise(fixtureFileSystem.readFileString(markerPath))),
      ).toEqual({
        sourceSha: fx.mobileSha,
        previousSourceSha: fx.baseSha,
        runtime: "1.0.0",
        completed: true,
      });
      expect(await Effect.runPromise(fixtureFileSystem.readFileString(`${markerPath}.gen`))).toBe(
        "2",
      );

      const alreadyPublished = await fx.runScript(["--verify"]);
      expect(alreadyPublished.exitCode).toBe(1);
      expect(alreadyPublished.stderr).toContain("already been published");
    } finally {
      await fx.cleanup();
    }
  });

  test("defers when backend GCS ledger is missing or mid-rollout", async () => {
    const fx = await setupFixture();
    try {
      const missing = await fx.runScript(["--verify"]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("No production rollout recorded");

      await fx.putGcs(
        "release/prod.json",
        encodeJson({
          phase: "rolling_out",
          lkgManifest: {
            releaseId: "r1",
            imageDigest: "sha256:0000",
            revision: "kvitbit-prod-server-r1",
            sourceSha: fx.baseSha,
            inputs: {},
          },
          candidateManifest: {
            releaseId: "r2",
            imageDigest: "sha256:1111",
            revision: "kvitbit-prod-server-r2",
            sourceSha: fx.mobileSha,
            inputs: {},
          },
          history: [],
        }),
      );
      const midRollout = await fx.runScript(["--verify"]);
      expect(midRollout.exitCode).toBe(1);
      expect(midRollout.stderr).toContain("Production rollout is in progress");
    } finally {
      await fx.cleanup();
    }
  });

  test("creating the first reservation marker requires prefix-scoped storage.objects.list permission", async () => {
    const fx = await setupFixture();
    try {
      await fx.putGcs(
        "release/prod.json",
        encodeJson({
          phase: "idle",
          lkgManifest: {
            releaseId: "r1",
            imageDigest: "sha256:0000",
            revision: "kvitbit-prod-server-r1",
            sourceSha: fx.baseSha,
            inputs: {},
          },
          candidateManifest: null,
          history: [],
        }),
      );

      const denied = await fx.runScript(["--reserve"], {
        MOBILE_RELEASE_BEFORE_SHA: fx.baseSha,
        FAKE_GCS_ENFORCE_OBJECT_LIST_PREFIX: "1",
        FAKE_GCS_ALLOWED_LIST_PREFIX: "",
      });
      expect(denied.exitCode).toBe(1);
      expect(denied.stderr).toContain("storage.objects.list");

      const allowed = await fx.runScript(["--reserve"], {
        MOBILE_RELEASE_BEFORE_SHA: fx.baseSha,
        FAKE_GCS_ENFORCE_OBJECT_LIST_PREFIX: "1",
        FAKE_GCS_ALLOWED_LIST_PREFIX: "release/mobile/",
      });
      expect(allowed.exitCode).toBe(0);

      const recorded = await fx.runScript(["--record"], {
        FAKE_GCS_ENFORCE_OBJECT_LIST_PREFIX: "1",
        FAKE_GCS_ALLOWED_LIST_PREFIX: "",
      });
      expect(recorded.exitCode).toBe(0);
    } finally {
      await fx.cleanup();
    }
  });
});
