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
    "plan-auto",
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
  ["push", "refs/heads/main", "", "false", "eligible"],
  ["workflow_dispatch", "refs/heads/main", "auto", "false", "eligible"],
  ["workflow_dispatch", "refs/heads/main", "auto", "true", "explicit"],
  ["workflow_dispatch", "refs/heads/main", "ota-only", "false", "explicit"],
  ["push", "refs/tags/mobile-v1.2.3", "", "false", "explicit"],
  ["pull_request", "refs/pull/42/merge", "", "false", "explicit"],
])(
  "source selection handles %s on %s with action %s and dry-run %s",
  async (event, ref, action, dryRun, source) => {
    const step = Arr.findFirst(
      workflow.jobs["select-source"]?.steps ?? [],
      ({ id }) => id === "source",
    ).pipe(Option.getOrThrow);
    const fixture = `
    GITHUB_OUTPUT=$(mktemp)
    trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
    git() { echo explicit; }
    bash() { echo source-sha=eligible >> "$GITHUB_OUTPUT"; }
    ${step.run ?? ""}
  `;
    const result = await runReleaseProcess(
      ChildProcess.make("bash", ["-c", fixture], {
        env: {
          GITHUB_EVENT_NAME: event,
          GITHUB_REF: ref,
          GITHUB_SHA: "event",
          BEFORE_SHA: "before",
          DEPLOYED_SHA: "",
          INPUT_ACTION: action,
          INPUT_DRY_RUN: dryRun,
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
  expect(completion.if).toBe("success() && steps.record-start.outputs.deployment-id != ''");
});
