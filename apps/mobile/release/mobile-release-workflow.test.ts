import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { runReleaseProcess } from "./release-process.testkit";

const stepSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  if: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
  run: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  with: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const workflowSchema = Schema.Struct({
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      uses: Schema.optional(Schema.String),
      if: Schema.optional(Schema.String),
      concurrency: Schema.optional(Schema.Struct({ group: Schema.String })),
      environment: Schema.optional(Schema.String),
      permissions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      steps: stepSchema.pipe(Schema.Array, Schema.optional),
    }),
  ),
});
const workflowPath = new URL("../../../.github/workflows/mobile-release.yml", import.meta.url);
const workflow = Schema.decodeUnknownOption(workflowSchema)(
  Bun.YAML.parse(await Bun.file(workflowPath).text()),
).pipe(Option.getOrThrow);
const pinnedSource = /^\$\{\{ needs\.prepare\.outputs\.source-sha \}\}$/;
const channelInput = /^\$\{\{ inputs\.channel \}\}$/;
const runtimeInput = /^\$\{\{ inputs\.runtime_version \}\}$/;
const shellInterpolation = /\$\{\{\s*(?:inputs\.|needs\.prepare\.outputs\.)/;
const falsyTernary = /&&\s*(?:0|false|''|"")\s*\|\|/;
const targetJsApiVersionOutput = /target_js_api_version=[1-9]\d*\n/;
const stateBucketVar = /^\$\{\{ vars\.ALCHEMY_STATE_BUCKET \}\}$/;
const ledgerReaderAccountVar = /^\$\{\{ vars\.GCP_RELEASE_LEDGER_READER_SERVICE_ACCOUNT \}\}$/;
const automaticMainExpr =
  /^\$\{\{ github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| \(inputs\.action == 'auto' && !inputs\.dry_run\)\) \}\}$/;

const { fileSystem, path } = Effect.runSync(
  Effect.all({ fileSystem: FileSystem.FileSystem, path: Path.Path }, { concurrency: 1 }).pipe(
    Effect.provide(BunServices.layer),
  ),
);

test("every workload-identity release job can request a GitHub OIDC token and sets up gcloud", () => {
  const authenticated = Arr.filter(Rec.toEntries(workflow.jobs), ([, job]) =>
    Arr.some(job.steps ?? [], (step) =>
      Str.startsWith("google-github-actions/auth@")(step.uses ?? ""),
    ),
  );
  expect(Arr.map(authenticated, ([name]) => name)).toEqual([
    "select-source",
    "plan-auto",
    "build-apk",
    "publish-apk",
    "publish-ota",
    "rollback",
  ]);
  for (const [, job] of authenticated) {
    expect(job.permissions?.["id-token"]).toBe("write");
    expect(
      Arr.some(job.steps ?? [], (step) =>
        Str.startsWith("google-github-actions/setup-gcloud@")(step.uses ?? ""),
      ),
    ).toBe(true);
  }
});

test("every mobile-production-source.sh call runs after GCP auth with the GCS release ledger bucket", () => {
  const checked: string[] = [];
  for (const [name, job] of Rec.toEntries(workflow.jobs)) {
    const steps = job.steps ?? [];
    const authIndex = Arr.findFirstIndex(steps, (step) =>
      Str.startsWith("google-github-actions/auth@")(step.uses ?? ""),
    ).pipe(Option.getOrElse(() => -1));
    const gcloudIndex = Arr.findFirstIndex(steps, (step) =>
      Str.startsWith("google-github-actions/setup-gcloud@")(step.uses ?? ""),
    ).pipe(Option.getOrElse(() => -1));
    for (const [index, step] of steps.entries()) {
      if (!Str.includes("scripts/release/mobile-production-source.sh")(step.run ?? "")) continue;
      checked.push(`${name}#${index}`);
      expect(job.permissions?.["id-token"]).toBe("write");
      expect(authIndex).toBeGreaterThanOrEqual(0);
      expect(gcloudIndex).toBeGreaterThan(authIndex);
      expect(index).toBeGreaterThan(gcloudIndex);
      expect(step.env?.["KVITBIT_ALCHEMY_STATE_BUCKET"]).toMatch(stateBucketVar);
    }
  }
  expect(checked.length).toBe(8);

  const selectJob = Rec.get(workflow.jobs, "select-source").pipe(Option.getOrThrow);
  const selectSteps = selectJob.steps ?? [];
  const selectAuth = Arr.findFirst(selectSteps, (step) =>
    Str.startsWith("google-github-actions/auth@")(step.uses ?? ""),
  ).pipe(Option.getOrThrow);
  const selectGcloud = Arr.findFirst(selectSteps, (step) =>
    Str.startsWith("google-github-actions/setup-gcloud@")(step.uses ?? ""),
  ).pipe(Option.getOrThrow);
  expect(selectJob.env?.["IS_AUTOMATIC_MAIN"]).toMatch(automaticMainExpr);
  expect(selectAuth.with?.["service_account"]).toMatch(ledgerReaderAccountVar);
  expect(selectAuth.if).toContain("env.IS_AUTOMATIC_MAIN == 'true'");
  expect(selectGcloud.if).toContain("env.IS_AUTOMATIC_MAIN == 'true'");
});

test("only the APK build step receives the Android signing keystore", () => {
  expect(Rec.get(workflow.jobs, "publish-apk").pipe(Option.getOrThrow).environment).toBe(
    "mobile-release",
  );
  expect(Rec.get(workflow.jobs, "build-apk").pipe(Option.getOrThrow).environment).toBe(
    "mobile-release",
  );
  for (const [name, job] of Rec.toEntries(workflow.jobs)) {
    const receivesKeystore = Arr.some(
      job.steps ?? [],
      (step) => step.env?.["ANDROID_KEYSTORE_BASE64"] !== undefined,
    );
    expect(receivesKeystore).toBe(name === "build-apk");
  }
  for (const name of ["plan-auto", "publish-ota", "rollback"] as const) {
    expect(Rec.get(workflow.jobs, name).pipe(Option.getOrThrow).environment).toBe("mobile-ota");
  }
});

test("release mode validates dispatch values loaded through the step environment", async () => {
  const prepare = Rec.get(workflow.jobs, "prepare").pipe(Option.getOrThrow);
  const mode = Arr.findFirst(prepare.steps ?? [], ({ id }) => id === "mode").pipe(
    Option.getOrThrow,
  );
  expect(mode.env?.["INPUT_CHANNEL"]).toMatch(channelInput);
  expect(mode.env?.["INPUT_RUNTIME_VERSION"]).toMatch(runtimeInput);
  for (const job of Rec.values(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      expect(step.run ?? "").not.toMatch(shellInterpolation);
    }
  }

  const dir = await Effect.runPromise(
    fileSystem.makeTempDirectory({ prefix: "kvitbit-release-workflow-" }),
  );
  try {
    const output = path.join(dir, "outputs");
    const run = (channel: string, runtime: string) =>
      runReleaseProcess(
        ChildProcess.make("bash", ["-c", mode.run ?? ""], {
          env: {
            EVENT_NAME: "workflow_dispatch",
            GITHUB_REF: "refs/heads/main",
            INPUT_ACTION: "ota-only",
            INPUT_DRY_RUN: "false",
            INPUT_CHANNEL: channel,
            INPUT_PLATFORM: "android",
            INPUT_RUNTIME_VERSION: runtime,
            GITHUB_OUTPUT: output,
          },
        }),
      );

    const badChannel = await run("prod/preview", "runtime-123");
    expect(badChannel.exitCode).toBe(1);
    expect(badChannel.stderr).toContain("Invalid release channel");
    const badRuntime = await run("preview", "runtime version");
    expect(badRuntime.exitCode).toBe(1);
    expect(badRuntime.stderr).toContain("Invalid runtime version");
    expect(await Bun.file(output).exists()).toBe(false);

    const good = await run("preview", "runtime-123");
    expect(good.exitCode).toBe(0);
    const expected = ["channel=preview", "platform=android", "runtime-version=runtime-123", ""];
    expect(await Bun.file(output).text()).toContain(Arr.join(expected, "\n"));
  } finally {
    await Effect.runPromise(fileSystem.remove(dir, { recursive: true, force: true }));
  }
});

test("checkout fetch-depth expressions avoid the GitHub Actions falsy-zero ternary trap", () => {
  const withStrings = Arr.flatMap(Rec.values(workflow.jobs), (job) =>
    Arr.flatMap(job.steps ?? [], (step) =>
      Arr.filter(Rec.values(step.with ?? {}), Schema.is(Schema.String)),
    ),
  );
  expect(withStrings.length).toBeGreaterThan(0);
  for (const value of withStrings) {
    expect(value).not.toMatch(falsyTernary);
  }
  const checkout = Arr.findFirst(workflow.jobs["prepare"]?.steps ?? [], (step) =>
    Str.startsWith("actions/checkout@")(step.uses ?? ""),
  ).pipe(Option.getOrThrow);
  expect(String(checkout.with?.["fetch-depth"] ?? "")).toContain("&& '0' || '1'");
});

test("release jobs consume the one SHA selected in prepare", () => {
  for (const name of ["plan-auto", "build-apk", "publish-apk", "publish-ota", "rollback"]) {
    const job = Rec.get(workflow.jobs, name).pipe(Option.getOrThrow);
    const checkout = Arr.findFirst(job.steps ?? [], (step) =>
      Str.startsWith("actions/checkout@")(step.uses ?? ""),
    ).pipe(Option.getOrThrow);
    expect(checkout.with?.["ref"]).toMatch(pinnedSource);
    expect(Str.includes("needs.prepare.outputs.dry-run == 'false'")(job.if ?? "")).toBe(
      name !== "publish-apk",
    );
  }
});

test.each([
  ["workflow_dispatch", "refs/heads/main", "auto", "auto", "false"],
  ["workflow_dispatch", "refs/heads/main", "dry-run", "dry-run", "true"],
  ["workflow_dispatch", "refs/heads/main", "apk-and-ota", "apk-and-ota", "false"],
  ["workflow_dispatch", "refs/heads/main", "ota-only", "ota-only", "false"],
  ["workflow_dispatch", "refs/heads/main", "rollback", "rollback", "false"],
  ["push", "refs/tags/mobile-v1.2.3", "", "apk-and-ota", "false"],
  ["pull_request", "refs/pull/42/merge", "", "dry-run", "true"],
])("%s on %s with action %s selects %s", async (event, ref, input, action, dryRun) => {
  const mode = Arr.findFirst(workflow.jobs["prepare"]?.steps ?? [], ({ id }) => id === "mode").pipe(
    Option.getOrThrow,
  );
  const result = await runReleaseProcess(
    ChildProcess.make(
      "bash",
      [
        "-c",
        `GITHUB_OUTPUT=$(mktemp)
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
${mode.run ?? ""}`,
      ],
      {
        env: {
          EVENT_NAME: event,
          GITHUB_REF: ref,
          INPUT_ACTION: input,
          INPUT_DRY_RUN: "false",
          INPUT_CHANNEL: "production",
          INPUT_PLATFORM: "android",
          INPUT_RUNTIME_VERSION: "",
        },
      },
    ),
  );
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain(`action=${action}\ndry-run=${dryRun}\n`);
});

test("only source selection and publish jobs share the production deployment queue", () => {
  const serialized = Arr.filter(Rec.toEntries(workflow.jobs), ([, job]) =>
    Str.includes("deploy-prod")(job.concurrency?.group ?? ""),
  );
  expect(Arr.map(serialized, ([name]) => name)).toEqual([
    "select-source",
    "publish-apk",
    "publish-ota",
  ]);
});

test.each([
  ["push", "refs/heads/main", "", "false", true, "eligible"],
  ["workflow_dispatch", "refs/heads/main", "auto", "false", true, "eligible"],
  ["workflow_dispatch", "refs/heads/main", "auto", "true", false, "explicit"],
  ["workflow_dispatch", "refs/heads/main", "ota-only", "false", false, "explicit"],
  ["push", "refs/tags/mobile-v1.2.3", "", "false", false, "explicit"],
  ["pull_request", "refs/pull/42/merge", "", "false", false, "explicit"],
])(
  "source selection handles %s on %s with action %s and dry-run %s",
  async (event, ref, action, dryRun, expectAuth, source) => {
    const selectJob = Rec.get(workflow.jobs, "select-source").pipe(Option.getOrThrow);
    const selectSteps = selectJob.steps ?? [];
    expect(selectJob.env?.["IS_AUTOMATIC_MAIN"]).toMatch(automaticMainExpr);
    const isAutomaticMain =
      ref === "refs/heads/main" && (event === "push" || (action === "auto" && dryRun !== "true"));
    expect(isAutomaticMain).toBe(expectAuth);

    const authStep = Arr.findFirst(selectSteps, (step) =>
      Str.startsWith("google-github-actions/auth@")(step.uses ?? ""),
    ).pipe(Option.getOrThrow);
    const gcloudStep = Arr.findFirst(selectSteps, (step) =>
      Str.startsWith("google-github-actions/setup-gcloud@")(step.uses ?? ""),
    ).pipe(Option.getOrThrow);
    expect(authStep.if).toContain("env.IS_AUTOMATIC_MAIN == 'true'");
    expect(gcloudStep.if).toContain("env.IS_AUTOMATIC_MAIN == 'true'");

    const sourceStep = Arr.findFirst(selectSteps, ({ id }) => id === "source").pipe(
      Option.getOrThrow,
    );
    const fixture = `
    GITHUB_OUTPUT=$(mktemp)
    trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
    git() { echo explicit; }
    bash() { echo source-sha=eligible >> "$GITHUB_OUTPUT"; }
    ${sourceStep.run ?? ""}
  `;
    const result = await runReleaseProcess(
      ChildProcess.make("bash", ["-c", fixture], {
        env: {
          IS_AUTOMATIC_MAIN: isAutomaticMain ? "true" : "false",
          GITHUB_SHA: "event",
          BEFORE_SHA: "before",
          DEPLOYED_SHA: "",
        },
      }),
    );
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`source-sha=${source}\n`);
  },
);

test("an unsuccessful production operation leaves its serving-source marker unconfirmed", async () => {
  const deploy = Schema.decodeUnknownOption(workflowSchema)(
    Bun.YAML.parse(
      await Bun.file(new URL("../../../.github/workflows/deploy.yml", import.meta.url)).text(),
    ),
  ).pipe(Option.getOrThrow);
  const production = Rec.get(deploy.jobs, "deploy").pipe(Option.getOrThrow);
  const completion = Arr.findFirst(
    production.steps ?? [],
    (step) => step.id === "record-source",
  ).pipe(Option.getOrThrow);
  expect(completion.if).toBe("success() && steps.release.outputs.deployment-id != ''");
});

test("deploy.yml stages a floor-gated OTA in mobile-ota before deploying a JS API floor bump", async () => {
  const deploySchema = Schema.Struct({
    jobs: Schema.Record(
      Schema.String,
      Schema.Struct({
        if: Schema.optional(Schema.String),
        needs: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
        environment: Schema.optional(Schema.String),
        permissions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        steps: stepSchema.pipe(Schema.Array, Schema.optional),
      }),
    ),
  });
  const deploy = Schema.decodeUnknownOption(deploySchema)(
    Bun.YAML.parse(
      await Bun.file(new URL("../../../.github/workflows/deploy.yml", import.meta.url)).text(),
    ),
  ).pipe(Option.getOrThrow);

  const stage = Rec.get(deploy.jobs, "stage-mobile-ota").pipe(Option.getOrThrow);
  expect(stage.environment).toBe("mobile-ota");
  expect(stage.permissions?.["id-token"]).toBe("write");
  expect(
    Arr.some(stage.steps ?? [], (step) => step.env?.["ANDROID_KEYSTORE_BASE64"] !== undefined),
  ).toBe(false);
  expect(
    Arr.some(stage.steps ?? [], (step) => Str.includes("--stage-js-api-version")(step.run ?? "")),
  ).toBe(true);

  const prod = Rec.get(deploy.jobs, "deploy").pipe(Option.getOrThrow);
  expect(prod.needs).toEqual(["check-pending", "stage-mobile-ota"]);
  expect(prod.if).toContain("needs.stage-mobile-ota.result == 'success'");
  expect(prod.if).toContain("needs.stage-mobile-ota.result == 'skipped'");

  // GitHub Actions' implicit success() skips jobs whose transitive ancestor (stage-mobile-ota)
  // was skipped, so notify-mobile must guard explicitly on deploy's own result.
  const notify = Rec.get(deploy.jobs, "notify-mobile").pipe(Option.getOrThrow);
  expect(notify.needs).toBe("deploy");
  expect(notify.if).toContain("always() && !cancelled() && needs.deploy.result == 'success'");

  // mobile-release.yml PR triggers cover deploy.yml and read-mobile-js-floor.sh so workflow tests run.
  const prTriggerSchema = Schema.Struct({
    on: Schema.Struct({
      pull_request: Schema.Struct({ paths: Schema.Array(Schema.String) }),
    }),
  });
  const prPaths = Schema.decodeUnknownOption(prTriggerSchema)(
    Bun.YAML.parse(await Bun.file(workflowPath).text()),
  ).pipe(Option.getOrThrow).on.pull_request.paths;
  expect(prPaths).toContain(".github/workflows/deploy.yml");
  expect(prPaths).toContain("scripts/release/read-mobile-js-floor.sh");

  // Verify publish-ota in mobile-release.yml promotes matching staged OTAs verbatim.
  const publishOta = Rec.get(workflow.jobs, "publish-ota").pipe(Option.getOrThrow);
  const otaStep = Arr.findFirst(publishOta.steps ?? [], ({ id }) => id === "ota").pipe(
    Option.getOrThrow,
  );
  expect(otaStep.env?.["SOURCE_SHA"]).toMatch(pinnedSource);
  expect(otaStep.run ?? "").toContain("--promote-staged-js-api-version");

  // Exercise the check-pending step script directly for floor bump vs unchanged vs non-normal deploy.
  const checkPending = Rec.get(deploy.jobs, "check-pending").pipe(Option.getOrThrow);
  const checkStep = Arr.findFirst(checkPending.steps ?? [], ({ id }) => id === "check").pipe(
    Option.getOrThrow,
  );
  const runCheck = (liveFloor: string, isNormalDeploy: string) =>
    runReleaseProcess(
      ChildProcess.make(
        "bash",
        [
          "-c",
          `GITHUB_OUTPUT=$(mktemp)
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
curl() { printf '{"mobile":{"minSupportedJsApiVersion":%s}}' "${liveFloor}"; }
${checkStep.run ?? ""}`,
        ],
        {
          cwd: new URL("../../..", import.meta.url).pathname,
          env: {
            GITHUB_EVENT_NAME: "workflow_dispatch",
            APP_ORIGIN: "https://kvitbit.test",
            IS_NORMAL_DEPLOY: isNormalDeploy,
          },
        },
      ),
    );

  const bumped = await runCheck("1", "true");
  expect(bumped.exitCode).toBe(0);
  expect(bumped.stdout.toString()).toContain("stage_mobile_ota=true\n");
  expect(bumped.stdout.toString()).toMatch(targetJsApiVersionOutput);

  const unchanged = await runCheck("999", "true");
  expect(unchanged.exitCode).toBe(0);
  expect(unchanged.stdout.toString()).toContain("stage_mobile_ota=false\n");

  const rollback = await runCheck("1", "false");
  expect(rollback.exitCode).toBe(0);
  expect(rollback.stdout.toString()).toContain("stage_mobile_ota=false\n");

  // Push event where curl fails falls back to reading last_sha's mobileFloor.ts via git show.
  const gitFallback = await runReleaseProcess(
    ChildProcess.make(
      "bash",
      [
        "-c",
        `GITHUB_OUTPUT=$(mktemp)
trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
curl() { return 1; }
gh() {
  if [[ "$2" == *"/workflows/deploy.yml/runs"* ]]; then
    printf '{"workflow_runs":[{"id":1,"head_branch":"main","display_title":"Deploy production release","head_sha":"prevsha"}]}'
  else
    printf '[{"jobs":[{"name":"Deploy (prod)","conclusion":"success"}]}]'
  fi
}
git() {
  if [[ "$1" == "cat-file" ]]; then return 0; fi
  if [[ "$1" == "show" ]]; then
    printf 'export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = 1;\n'
    return 0
  fi
  command git "$@"
}
bash() {
  if [[ "$1" == "scripts/release/deploy-relevant-diff.sh" ]]; then
    printf 'packages/api-contract/src/mobileFloor.ts\n'
    return 0
  fi
  command bash "$@"
}
${checkStep.run ?? ""}`,
      ],
      {
        cwd: new URL("../../..", import.meta.url).pathname,
        env: {
          GITHUB_EVENT_NAME: "push",
          GITHUB_REPOSITORY: "KvitBit/KvitBit",
          GITHUB_SHA: "headsha",
          APP_ORIGIN: "https://kvitbit.test",
          IS_NORMAL_DEPLOY: "true",
        },
      },
    ),
  );
  expect(gitFallback.exitCode).toBe(0);
  expect(gitFallback.stdout.toString()).toContain("stage_mobile_ota=true\n");
  expect(gitFallback.stdout.toString()).toMatch(targetJsApiVersionOutput);

  // read-mobile-js-floor.sh fails loudly when the declaration cannot be parsed.
  const badFloor = await runReleaseProcess(
    ChildProcess.make(
      "bash",
      ["-c", "printf 'nope\\n' | bash scripts/release/read-mobile-js-floor.sh -"],
      {
        cwd: new URL("../../..", import.meta.url).pathname,
      },
    ),
  );
  expect(badFloor.exitCode).toBe(1);
  expect(badFloor.stderr).toContain("Failed to parse MOBILE_MIN_SUPPORTED_JS_API_VERSION");
});
