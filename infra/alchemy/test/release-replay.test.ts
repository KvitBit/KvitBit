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
import * as Effect from "effect/Effect";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { makeAlchemyRelease, releaseReplayConfig } from "../src/release/alchemy";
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

const unsealed: ReleaseManifest = {
  imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  releaseId: "test-release",
  revision: "kvitbit-staging-server-test",
  inputs: {},
};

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
  const manifest = await Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))(unsealed).pipe(
    Effect.runPromise,
  );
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

test.each([
  ["set", "WEBMCP_ORIGIN_TRIAL_TOKENS", "token-one", "token-two"],
  ["empty", "WEBMCP_ORIGIN_TRIAL_TOKENS", "", "token-two"],
  ["set", "KVITBIT_FCM_PROJECT_ID", "fcm-one", "fcm-two"],
  ["empty", "KVITBIT_FCM_PROJECT_ID", "", "fcm-two"],
  ["set", "KVITBIT_WEBHOOK_MODE", "disabled", "http"],
  ["empty", "KVITBIT_WEBHOOK_MODE", "", "disabled"],
] as const)(
  "a release sealed with %s %s still verifies after the repository variable changes",
  async (_, key, before, after) => {
    const encode = Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest));
    const manifest = await encode(unsealed).pipe(Effect.runPromise);
    const env = {
      KVITBIT_APP_ORIGIN: "https://staging.example.test",
      KVITBIT_EMAIL_MODE: "capture",
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
    };
    const sealed = await runProcess("seal", manifest, { ...env, [key]: before });
    expect(sealed).toMatchObject({ code: 0 });
    const release = await Schema.decodeEffect(Schema.fromJsonString(ReleaseManifest))(
      sealed.output,
    ).pipe(Effect.runPromise);
    expect(release.inputs[key]).toBe(before);

    // Production releases sealed before the key was recorded fingerprinted the ambient value.
    const { [key]: _recorded, ...inputs } = release.inputs;
    const legacy = await encode({ ...release, inputs }).pipe(Effect.runPromise);
    const [recorded, legacyUnchanged, legacyChanged] = await Promise.all([
      runProcess("verify", sealed.output, { ...env, [key]: after }),
      runProcess("verify", legacy, { ...env, [key]: before }),
      runProcess("verify", legacy, { ...env, [key]: after }),
    ]);
    expect(recorded).toMatchObject({ code: 0 });
    expect(legacyUnchanged).toMatchObject({ code: 0 });
    expect(legacyChanged).toMatchObject({ code: 1 });
  },
  20_000,
);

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
// The shape of the production ledger's history: sealed by code before the stack split.
const preSplit = sealedRelease("serving", { replayInputsVersion: "2" });
const current = sealedRelease("candidate");
const unsupportedInput = "Release manifest contains an unsupported input";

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
  const result = await makeAlchemyRelease("production").pipe(
    Effect.flatMap(use),
    Effect.result,
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner(spawned)),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    Effect.runPromise,
  );
  // `bun --no-env-file src/release/native-release.ts <action> ...`, or `gcloud ...`.
  const actions = Arr.map(spawned, ({ args }) => (args[0] === "bun" ? args[3] : args[0]));
  return { result, spawned, actions };
};

test("a pre-split release is not restorable, and says why without running a command", async () => {
  const refused = await runWithRecordedShell((alchemy) => alchemy.restorable(preSplit));
  expect(refused.result).toMatchObject({
    _tag: "Failure",
    failure: {
      message:
        "Release serving was sealed before the Alchemy stack split, so a rollback could restore only its web server, not its runners, mail ingress or Alchemy state. Roll forward with a revert commit instead.",
    },
  });
  expect(refused.actions).toEqual([]);

  const older = await runWithRecordedShell((alchemy) =>
    alchemy.restorable(sealedRelease("older", { replayInputsVersion: "1" })),
  );
  expect(older.result).toMatchObject({ _tag: "Failure" });

  const invalid = await runWithRecordedShell((alchemy) =>
    alchemy.restorable(sealedRelease("other", { KVITBIT_UNKNOWN: "1" })),
  );
  expect(invalid.result).toMatchObject({ _tag: "Failure", failure: { message: unsupportedInput } });

  const restorable = await runWithRecordedShell((alchemy) => alchemy.restorable(current));
  expect(restorable.result).toMatchObject({ _tag: "Success" });
  expect(restorable.actions).toEqual([]);
});

// The staged environment pins the serving release's revision and edge settings.
test.each([
  ["preflight", ["verify", "plan"]],
  ["stage", ["apply"]],
] as const)("%s replays a candidate against the serving release", async (operation, actions) => {
  const serving = sealedRelease("serving", { KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS: "false" });
  const run = await runWithRecordedShell((alchemy) => alchemy[operation](current, serving));
  expect(run.result).toMatchObject({ _tag: "Success" });
  expect(run.actions).toEqual([...actions]);
  const replay = run.spawned.at(-1);
  expect(replay?.args.slice(4, 6)).toEqual(["production", fingerprint]);
  expect(replay?.env).toMatchObject({
    KVITBIT_APP_ORIGIN: "https://example.test",
    KVITBIT_SERVER_REVISION: current.revision,
    KVITBIT_SERVER_STAGED_REVISION: current.revision,
    KVITBIT_SERVER_ACTIVE_REVISION: serving.revision,
    KVITBIT_STAGED_SERVING_EDGE_PROVIDER: "gcp",
    KVITBIT_STAGED_RESTRICT_DIRECT_INGRESS: "false",
  });
});

test("staging pins the serving edge provider, not the candidate's", async () => {
  const serving = sealedRelease("serving", {
    KVITBIT_EDGE_PROVIDER: "cloudflare",
    CLOUDFLARE_ACCOUNT_ID: "account",
  });
  const run = await runWithRecordedShell((alchemy) => alchemy.stage(current, serving));
  expect(run.result).toMatchObject({ _tag: "Success" });
  expect(run.spawned.at(-1)?.env).toMatchObject({
    KVITBIT_STAGED_SERVING_EDGE_PROVIDER: "cloudflare",
  });
});

const preSplitReplays = {
  verify: (alchemy: AlchemyRelease) => alchemy.verify(preSplit),
  preflight: (alchemy: AlchemyRelease) => alchemy.preflight(current, preSplit),
  stage: (alchemy: AlchemyRelease) => alchemy.stage(preSplit, current),
  activate: (alchemy: AlchemyRelease) => alchemy.activate(preSplit),
  // The orchestrator port declares adoption optional; a missing adopter fails the test below.
  adopt: (alchemy: AlchemyRelease) => alchemy.adopt?.(preSplit) ?? Effect.void,
  seal: (alchemy: AlchemyRelease) =>
    alchemy.seal({ ...current, inputs: { replayInputsVersion: "2" } }),
};

test.each(["verify", "preflight", "stage", "activate", "adopt", "seal"] as const)(
  "%s of a pre-split release fails before any command runs",
  async (operation) => {
    // An edge cutover refreshes the GCP token first, so it would be the earliest command.
    const run = await runWithRecordedShell(preSplitReplays[operation], {
      KVITBIT_EDGE_CUTOVER: "true",
    });
    expect(run.result).toMatchObject({ _tag: "Failure", failure: { message: unsupportedInput } });
    expect(run.actions).toEqual([]);

    const control = await runWithRecordedShell((alchemy) => alchemy.activate(current), {
      KVITBIT_EDGE_CUTOVER: "true",
    });
    expect(control.result).toMatchObject({ _tag: "Success" });
    expect(control.actions).toEqual(["gcloud", "apply"]);
  },
);
