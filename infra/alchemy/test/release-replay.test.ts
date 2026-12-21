import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Alchemist from "alchemy/Alchemist";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Stack from "alchemy/Stack";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import {
  isPreSplitManifest,
  makeAlchemyRelease,
  releaseReplayConfig,
  validateManifest,
} from "../src/release/alchemy";
import { ReleaseManifest } from "../src/release/ledger";
import { executeReleasePlan } from "../src/release/native-release";

test("applies the gated plan once and refuses a protected deletion", async () => {
  const Fixture =
    Resource<Resource<"ReleaseFixture", { version: string }, { id: string }>>("ReleaseFixture");
  let declarations = 0;
  let writes = 0;
  const providers = Provider.effect(
    Fixture,
    Effect.succeed({
      reconcile: () =>
        Effect.sync(() => {
          writes++;
          return { id: "fixture" };
        }),
      delete: () =>
        Effect.sync(() => {
          writes++;
        }),
    }),
  );
  const state = State.inMemoryState();
  const program = Effect.gen(function* () {
    declarations++;
    yield* Fixture("ProtectedFixture", { version: "one" });
  });
  const stack = Stack.Stack("ReleaseFixture", { state, providers }, program);
  const empty = Stack.Stack("ReleaseFixture", { state, providers }, Effect.void);
  const result = await Effect.gen(function* () {
    yield* executeReleasePlan(stack, "test", true);
    return yield* Effect.exit(executeReleasePlan(empty, "test", true));
  }).pipe(Effect.provide(Alchemist.layer()), Effect.scoped, Effect.runPromise);

  expect(result).toMatchObject({ _tag: "Failure" });
  expect(declarations).toBe(1);
  expect(writes).toBe(1);
});

test("strict native adoption refuses deletion of an otherwise replaceable runner", async () => {
  const Instance =
    Resource<Resource<"GCP.Compute.Instance", { name: string }, { id: string }>>(
      "GCP.Compute.Instance",
    );
  let deletes = 0;
  const providers = Provider.effect(
    Instance,
    Effect.succeed({
      reconcile: () => Effect.succeed({ id: "fixture" }),
      delete: () =>
        Effect.sync(() => {
          deletes++;
        }),
    }),
  );
  const state = State.inMemoryState();
  const full = Stack.Stack(
    "RunnerFixture",
    { state, providers },
    Instance("KvitbitRunner0", { name: "fixture" }).pipe(Effect.asVoid),
  );
  const empty = Stack.Stack("RunnerFixture", { state, providers }, Effect.void);
  await Effect.gen(function* () {
    yield* executeReleasePlan(full, "test", true, true);
    const rejected = yield* Effect.exit(executeReleasePlan(empty, "test", true, true));
    expect(rejected).toMatchObject({ _tag: "Failure" });
    expect(deletes).toBe(0);
    yield* executeReleasePlan(empty, "test", true);
    expect(deletes).toBe(1);
  }).pipe(Effect.provide(Alchemist.layer()), Effect.scoped, Effect.runPromise);
});

test("only explicit Cloudflare activation can retire the GCP edge address", async () => {
  const Address = Resource<Resource<"GCP.Compute.GlobalAddress", { name: string }, { id: string }>>(
    "GCP.Compute.GlobalAddress",
  );
  const providers = Provider.effect(
    Address,
    Effect.succeed({
      reconcile: () => Effect.succeed({ id: "fixture" }),
      delete: () => Effect.void,
    }),
  );
  const state = State.inMemoryState();
  const full = Stack.Stack(
    "EdgeFixture",
    { state, providers },
    Address("EdgeAddress", { name: "fixture" }).pipe(Effect.asVoid),
  );
  const empty = Stack.Stack("EdgeFixture", { state, providers }, Effect.void);
  await Effect.gen(function* () {
    yield* executeReleasePlan(full, "test", true);
    const ordinary = yield* Effect.exit(executeReleasePlan(empty, "test", true));
    expect(ordinary._tag).toBe("Failure");
    const wrongTarget = yield* Effect.exit(executeReleasePlan(empty, "test", true, false, "gcp"));
    expect(wrongTarget._tag).toBe("Failure");
    const switching = yield* Effect.exit(
      executeReleasePlan(empty, "test", true, false, "cloudflare"),
    );
    expect(switching._tag).toBe("Success");
  }).pipe(Effect.provide(Alchemist.layer()), Effect.scoped, Effect.runPromise);
});

test.each([
  ["Cloudflare.Zone.Setting", "Cloudflare-kvitbit.com-SslStrict", "gcp"],
  ["Cloudflare.DNS.Record", "CloudflareDns-kvitbit.com-GitHubOrgVerification", "gcp"],
  ["GCP.DNS.ResourceRecordSet", "DnsZone-kvitbit.com-GitHubOrgVerificationTxt", "cloudflare"],
] as const)("retires %s %s only on %s edge activation", async (type, id, activation) => {
  const Fixture = Resource<Resource<typeof type, { name: string }, { id: string }>>(type);
  const providers = Provider.effect(
    Fixture,
    Effect.succeed({
      reconcile: () => Effect.succeed({ id: "fixture" }),
      delete: () => Effect.void,
    }),
  );
  const state = State.inMemoryState();
  const full = Stack.Stack(
    "EdgeRecordFixture",
    { state, providers },
    Fixture(id, { name: "fixture" }).pipe(Effect.asVoid),
  );
  const empty = Stack.Stack("EdgeRecordFixture", { state, providers }, Effect.void);
  await Effect.gen(function* () {
    yield* executeReleasePlan(full, "test", true);
    const ordinary = yield* Effect.exit(executeReleasePlan(empty, "test", true));
    expect(ordinary._tag).toBe("Failure");
    const switching = yield* Effect.exit(
      executeReleasePlan(empty, "test", true, false, activation),
    );
    expect(switching._tag).toBe("Success");
  }).pipe(Effect.provide(Alchemist.layer()), Effect.scoped, Effect.runPromise);
});

const script = `
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { makeAlchemyRelease } from "./src/release/alchemy";
const [action, input] = process.argv.slice(1);
const result = await Effect.gen(function* () {
  const adapter = yield* makeAlchemyRelease("staging");
  return yield* adapter[action](JSON.parse(input));
}).pipe(Effect.provide(BunServices.layer), Effect.runPromiseExit);
if (result._tag === "Failure") process.exit(1);
if (result.value) console.log(JSON.stringify(result.value));
`;

const runProcess = async (
  action: "seal" | "verify",
  manifest: string,
  env: Record<string, string>,
) => {
  const { PATH } = Bun.env;
  const child = Bun.spawn(["bun", "--no-env-file", "-e", script, action, manifest], {
    cwd: new URL("../", import.meta.url).pathname,
    env: { ...env, PATH },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output, error };
};

test("replays recorded inputs across processes and rejects changes to invariant configuration", async () => {
  const manifest = await Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))({
    imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    releaseId: "test-release",
    revision: "kvitbit-staging-server-test",
    inputs: {},
  }).pipe(Effect.runPromise);
  const env = {
    KVITBIT_APP_ORIGIN: "https://staging.kvitbit.cz",
    KVITBIT_EMAIL_MODE: "capture",
    KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
    KVITBIT_SERVER_MIN_INSTANCES: "1",
    KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS: "false",
    GOOGLE_ACCESS_TOKEN: "synthetic-credential",
    KVITBIT_ALERT_EMAIL: "old@example.test",
  };
  const changed = {
    ...env,
    GOOGLE_ACCESS_TOKEN: "rotated-credential",
    KVITBIT_ALERT_EMAIL: "new@example.test",
    KVITBIT_SERVER_MIN_INSTANCES: "4",
    KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS: "true",
  };
  const [sealed, candidate] = await Promise.all([
    runProcess("seal", manifest, env),
    runProcess("seal", manifest, changed),
  ]);
  expect(sealed).toMatchObject({ code: 0 });
  expect(sealed.output).toContain('"KVITBIT_SERVER_MIN_INSTANCES":"1"');
  expect(sealed.output).toContain('"KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS":"false"');
  expect(sealed.output).not.toContain("synthetic-credential");
  expect(sealed.output).toContain('"KVITBIT_ALERT_EMAIL":"old@example.test"');
  const recorded = sealed.output;
  expect(candidate).toMatchObject({ code: 0 });
  expect(candidate.output).toContain('"KVITBIT_ALERT_EMAIL":"new@example.test"');

  const versioned = await Schema.decodeEffect(Schema.fromJsonString(ReleaseManifest))(
    sealed.output,
  ).pipe(Effect.runPromise);
  expect(versioned.inputs["replayInputsVersion"]).toBeUndefined();
  const [verifyCandidate, verifyRecorded, verifyWrongProject, verifyUnsealed] = await Promise.all([
    runProcess("verify", candidate.output, env),
    runProcess("verify", recorded, changed),
    runProcess("verify", recorded, { ...changed, KVITBIT_GCP_PROJECT_ID: "different-project" }),
    runProcess("verify", manifest, env),
  ]);
  expect(verifyCandidate).toMatchObject({ code: 0 });
  expect(verifyRecorded).toMatchObject({ code: 0 });
  expect(verifyWrongProject).toMatchObject({ code: 1 });
  expect(verifyUnsealed).toMatchObject({ code: 1 });
}, 20_000);

test("release ConfigProvider masks absent mutable settings and preserves invariant settings", async () => {
  const ambient = ConfigProvider.fromEnv({
    env: {
      KVITBIT_SERVER_MIN_INSTANCES: "4",
      KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS: "true",
      KVITBIT_GCP_PROJECT_ID: "fixture-project",
    },
  });
  const replay = releaseReplayConfig({
    releaseId: "test-release",
    revision: "kvitbit-staging-server-test",
    imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    inputs: { KVITBIT_SERVER_MIN_INSTANCES: "1" },
  }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, ambient));
  const result = await Config.all({
    minInstances: Config.Int("KVITBIT_SERVER_MIN_INSTANCES"),
    githubOAuth: Config.Boolean("KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS").pipe(
      Config.withDefault(false),
    ),
    project: Config.String("KVITBIT_GCP_PROJECT_ID"),
  }).pipe(Effect.provideServiceEffect(ConfigProvider.ConfigProvider, replay), Effect.runPromise);
  expect(result).toEqual({ minInstances: 1, githubOAuth: false, project: "fixture-project" });
});

test("seals the release adapter inputs and verifies the recorded staging configuration", async () => {
  const alchemy = await makeAlchemyRelease("staging").pipe(
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );
  const config = ConfigProvider.fromEnv({
    env: {
      KVITBIT_APP_ORIGIN: "https://staging.example.test",
      KVITBIT_EMAIL_MODE: "capture",
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
      KVITBIT_RUNNER_COUNT: "2",
    },
  });
  const sealed = await alchemy
    .seal({
      releaseId: "fixture",
      revision: "kvitbit-staging-server-fixture",
      imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      inputs: {},
    })
    .pipe(Effect.provideService(ConfigProvider.ConfigProvider, config), Effect.runPromise);
  expect(sealed.inputs["KVITBIT_RUNNER_COUNT"]).toBe("2");
  await alchemy.verify(sealed).pipe(Effect.runPromise);
}, 20_000);

test("seals the Cloudflare account and refuses a different account during replay", async () => {
  const account = "0123456789abcdef0123456789abcdef";
  const alchemy = await makeAlchemyRelease("staging").pipe(
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );
  const config = ConfigProvider.fromEnv({
    env: {
      KVITBIT_APP_ORIGIN: "https://staging.example.test",
      KVITBIT_EDGE_DOMAINS: "staging.example.test",
      KVITBIT_EDGE_PROVIDER: "cloudflare",
      CLOUDFLARE_ACCOUNT_ID: account,
      KVITBIT_EMAIL_MODE: "capture",
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
    },
  });
  const sealed = await alchemy
    .seal({
      releaseId: "fixture",
      revision: "kvitbit-staging-server-fixture",
      imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      inputs: {},
    })
    .pipe(Effect.provideService(ConfigProvider.ConfigProvider, config), Effect.runPromise);
  expect(sealed.inputs["CLOUDFLARE_ACCOUNT_ID"]).toBe(account);
  await alchemy.verify(sealed).pipe(Effect.runPromise);

  const changedAccount = {
    ...sealed,
    inputs: { ...sealed.inputs, CLOUDFLARE_ACCOUNT_ID: "fedcba9876543210fedcba9876543210" },
  };
  const altered = await alchemy.verify(changedAccount).pipe(Effect.result, Effect.runPromise);
  expect(altered._tag).toBe("Failure");
}, 20_000);

test("seals bank mail feed inputs and verifies the recorded configuration", async () => {
  const alchemy = await makeAlchemyRelease("staging").pipe(
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );
  const config = ConfigProvider.fromEnv({
    env: {
      KVITBIT_APP_ORIGIN: "https://staging.example.test",
      KVITBIT_EMAIL_MODE: "capture",
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
      KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.test",
      KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET: "true",
    },
  });
  const sealed = await alchemy
    .seal({
      releaseId: "fixture",
      revision: "kvitbit-staging-server-fixture",
      imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      inputs: {},
    })
    .pipe(Effect.provideService(ConfigProvider.ConfigProvider, config), Effect.runPromise);
  expect(sealed.inputs["KVITBIT_BANK_MAIL_DOMAIN"]).toBe("kvitbit.test");
  expect(sealed.inputs["KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET"]).toBe("true");
  await alchemy.verify(sealed).pipe(Effect.runPromise);

  const alteredDomain = {
    ...sealed,
    inputs: { ...sealed.inputs, KVITBIT_BANK_MAIL_DOMAIN: "other.example.test" },
  };
  const altered = await alchemy.verify(alteredDomain).pipe(Effect.result, Effect.runPromise);
  expect(altered._tag).toBe("Failure");
}, 20_000);

const imageDigest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const fingerprint = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const sealedRelease = (releaseId: string, inputs: Readonly<Record<string, string>> = {}) => ({
  releaseId,
  revision: `kvitbit-production-server-${releaseId}`,
  imageDigest,
  inputs: { KVITBIT_APP_ORIGIN: "https://example.test", configSha256: fingerprint, ...inputs },
});
// The shape production serves: sealed by the last code before the stack split.
const preSplit = sealedRelease("serving", {
  replayInputsVersion: "2",
  KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS: "false",
});
const olderPreSplit = sealedRelease("older", { replayInputsVersion: "1" });
const current = sealedRelease("candidate");
const cannotReplay = (releaseId: string) =>
  `Release ${releaseId} was sealed before the Alchemy stack split and cannot be replayed; deploy a new release instead`;

const noop = () => {
  /* intentionally empty */
};

const captureErrors = (written: Array<string>): Console.Console => ({
  assert: noop,
  clear: noop,
  count: noop,
  countReset: noop,
  debug: noop,
  dir: noop,
  dirxml: noop,
  error: (...args) => {
    written.push(Arr.join(Arr.map(args, String), " "));
  },
  group: noop,
  groupCollapsed: noop,
  groupEnd: noop,
  info: noop,
  log: noop,
  table: noop,
  time: noop,
  timeEnd: noop,
  timeLog: noop,
  trace: noop,
  warn: noop,
});

interface Spawned {
  readonly args: ReadonlyArray<string>;
  readonly env: NonNullable<ChildProcess.CommandOptions["env"]>;
}

// Stands in for every subprocess: records the command and prints a sealed fingerprint.
const recordingSpawner = (spawned: Array<Spawned>) => {
  const code = ChildProcessSpawner.ExitCode(0);
  const stdout = Stream.make(new TextEncoder().encode(`${fingerprint}\n`));
  const reref: ChildProcessSpawner.Reref = Effect.void;
  return ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (command._tag === "StandardCommand") {
        spawned.push({
          args: [command.command, ...Arr.map(command.args, String)],
          env: command.options.env ?? {},
        });
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: stdout,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(reref),
      });
    }),
  );
};

type AlchemyRelease = Effect.Success<ReturnType<typeof makeAlchemyRelease>>;

const runWithRecordedShell = async <A, E>(
  use: (alchemy: AlchemyRelease) => Effect.Effect<A, E>,
  env: Readonly<Record<string, string>> = {},
) => {
  const spawned: Array<Spawned> = [];
  const notices: Array<string> = [];
  const result = await makeAlchemyRelease("production").pipe(
    Effect.flatMap(use),
    Effect.result,
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner(spawned)),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    Effect.provideService(Console.Console, captureErrors(notices)),
    Effect.runPromise,
  );
  // `bun --no-env-file src/release/native-release.ts <action> ...`, or `gcloud ...`.
  const actions = Arr.map(spawned, ({ args }) => (args[0] === "bun" ? args[3] : args[0]));
  return { result, spawned, actions, notices };
};

test("manifest validation accepts only the pre-split replay markers as an extra input", async () => {
  const check = (inputs: Readonly<Record<string, string>>) =>
    validateManifest(sealedRelease("fixture", inputs)).pipe(Effect.result, Effect.runPromise);
  expect(await check({ replayInputsVersion: "1" })).toMatchObject({ _tag: "Success" });
  expect(await check({ replayInputsVersion: "2" })).toMatchObject({ _tag: "Success" });
  expect(await check({ replayInputsVersion: "3" })).toMatchObject({
    _tag: "Failure",
    failure: { message: "Release manifest contains an unsupported replay input version" },
  });
  expect(await check({ replayInputsVersion: "" })).toMatchObject({ _tag: "Failure" });
  expect(await check({ replayInputsVersion: "2", KVITBIT_UNKNOWN: "1" })).toMatchObject({
    _tag: "Failure",
    failure: { message: "Release manifest contains an unsupported input" },
  });
  expect(isPreSplitManifest(preSplit)).toBe(true);
  expect(isPreSplitManifest(olderPreSplit)).toBe(true);
  expect(isPreSplitManifest(current)).toBe(false);
});

test("verifying a pre-split release skips Alchemy and says so", async () => {
  const skipped = await runWithRecordedShell((alchemy) => alchemy.verify(preSplit));
  expect(skipped.result).toMatchObject({ _tag: "Success" });
  expect(skipped.actions).toEqual([]);
  expect(skipped.notices).toEqual([
    "Release serving was sealed before the Alchemy stack split and cannot be replayed; replay verification is skipped",
  ]);

  const replayed = await runWithRecordedShell((alchemy) => alchemy.verify(current));
  expect(replayed.result).toMatchObject({ _tag: "Success" });
  expect(replayed.actions).toEqual(["verify"]);

  const unsupported = await runWithRecordedShell((alchemy) =>
    alchemy.verify(sealedRelease("serving", { replayInputsVersion: "3" })),
  );
  expect(unsupported.result).toMatchObject({ _tag: "Failure" });
  expect(unsupported.notices).toEqual([]);
});

test.each([
  ["preflight", "plan"],
  ["stage", "apply"],
] as const)(
  "%s replays a current candidate against a pre-split serving release",
  async (operation, action) => {
    const run = await runWithRecordedShell((alchemy) => alchemy[operation](current, preSplit));
    expect(run.result).toMatchObject({ _tag: "Success" });
    expect(run.actions).toEqual([action]);
    expect(run.spawned[0]?.args.slice(4, 6)).toEqual(["production", fingerprint]);
    expect(run.spawned[0]?.env).toMatchObject({
      KVITBIT_APP_ORIGIN: "https://example.test",
      KVITBIT_SERVER_REVISION: current.revision,
      KVITBIT_SERVER_STAGED_REVISION: current.revision,
      KVITBIT_SERVER_ACTIVE_REVISION: preSplit.revision,
      KVITBIT_STAGED_SERVING_EDGE_PROVIDER: "gcp",
      KVITBIT_STAGED_RESTRICT_DIRECT_INGRESS: "false",
    });
    expect(run.spawned[0]?.env["replayInputsVersion"]).toBeUndefined();
  },
);

const preSplitReplays = {
  preflight: (alchemy: AlchemyRelease) => alchemy.preflight(preSplit, olderPreSplit),
  stage: (alchemy: AlchemyRelease) => alchemy.stage(preSplit, current),
  activate: (alchemy: AlchemyRelease) => alchemy.activate(preSplit),
  // The orchestrator port declares adoption optional; a missing adopter fails the test below.
  adopt: (alchemy: AlchemyRelease) => alchemy.adopt?.(preSplit) ?? Effect.void,
};

test.each(["preflight", "stage", "activate", "adopt"] as const)(
  "%s of a pre-split release fails before any command runs",
  async (operation) => {
    // An edge cutover refreshes the GCP token first, so it would be the earliest command.
    const run = await runWithRecordedShell(preSplitReplays[operation], {
      KVITBIT_EDGE_CUTOVER: "true",
    });
    expect(run.result).toMatchObject({
      _tag: "Failure",
      failure: { message: cannotReplay("serving") },
    });
    expect(run.actions).toEqual([]);

    const control = await runWithRecordedShell((alchemy) => alchemy.activate(current), {
      KVITBIT_EDGE_CUTOVER: "true",
    });
    expect(control.result).toMatchObject({ _tag: "Success" });
    expect(control.actions).toEqual(["gcloud", "apply"]);
  },
);

test("sealing rejects a draft that records a replay input version", async () => {
  const draft = { ...current, inputs: { KVITBIT_APP_ORIGIN: "https://example.test" } };
  const marked = await runWithRecordedShell((alchemy) =>
    alchemy.seal({ ...draft, inputs: { ...draft.inputs, replayInputsVersion: "2" } }),
  );
  expect(marked.result).toMatchObject({
    _tag: "Failure",
    failure: { message: "Release manifest draft must not record a replay input version" },
  });
  expect(marked.actions).toEqual([]);

  const sealed = await runWithRecordedShell((alchemy) => alchemy.seal(draft));
  expect(sealed.actions).toEqual(["seal"]);
  expect(sealed.result).toMatchObject({
    _tag: "Success",
    success: { inputs: { KVITBIT_APP_ORIGIN: "https://example.test", configSha256: fingerprint } },
  });
});

test("release ConfigProvider pins a pre-split release's inputs and ignores its replay marker", async () => {
  const ambient = ConfigProvider.fromEnv({
    env: { KVITBIT_APP_ORIGIN: "https://ambient.test", KVITBIT_RUNNER_COUNT: "4" },
  });
  const replay = releaseReplayConfig(preSplit).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ambient),
  );
  const result = await Config.all({
    origin: Config.String("KVITBIT_APP_ORIGIN"),
    runners: Config.option(Config.String("KVITBIT_RUNNER_COUNT")),
    marker: Config.option(Config.String("replayInputsVersion")),
  }).pipe(
    Effect.map(({ origin, runners, marker }) => ({
      origin,
      runners: runners._tag,
      marker: marker._tag,
    })),
    Effect.provideServiceEffect(ConfigProvider.ConfigProvider, replay),
    Effect.runPromise,
  );
  expect(result).toEqual({ origin: "https://example.test", runners: "None", marker: "None" });
});
