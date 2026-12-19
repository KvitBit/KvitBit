import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Alchemist from "alchemy/Alchemist";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Stack from "alchemy/Stack";
import * as State from "alchemy/State";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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
  const {
    KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: _altcha,
    KVITBIT_ALERT_EMAIL: _alert,
    replayInputsVersion: _version,
    ...legacyInputs
  } = versioned.inputs;
  expect(_version).toBe("2");
  // Sealed by 830fc889f with the synthetic environment above, before SSE.
  const configSha256 = "sha256:52e84fc6aecad9344795bff94af2e732be3b7770f94a65a54ae87223fc6365f1";
  const historical = (replayInputsVersion: string) =>
    Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))({
      ...versioned,
      inputs: { ...versioned.inputs, replayInputsVersion, configSha256 },
    }).pipe(Effect.runPromise);
  const [v1, v2, legacy] = await Promise.all([
    historical("1"),
    historical("2"),
    Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))({
      ...versioned,
      inputs: { ...legacyInputs, configSha256 },
    }).pipe(Effect.runPromise),
  ]);

  const [
    verifyCandidate,
    verifyRecorded,
    verifyWrongProject,
    verifyV1,
    verifyV1WrongProject,
    verifyV2,
    verifyLegacy,
    verifyUnsealed,
  ] = await Promise.all([
    runProcess("verify", candidate.output, env),
    runProcess("verify", recorded, changed),
    runProcess("verify", recorded, { ...changed, KVITBIT_GCP_PROJECT_ID: "different-project" }),
    runProcess("verify", v1, changed),
    runProcess("verify", v1, { ...env, KVITBIT_GCP_PROJECT_ID: "different-project" }),
    runProcess("verify", v2, env),
    runProcess("verify", legacy, env),
    runProcess("verify", manifest, env),
  ]);
  expect(verifyCandidate).toMatchObject({ code: 0 });
  expect(verifyRecorded).toMatchObject({ code: 0 });
  expect(verifyWrongProject).toMatchObject({ code: 1 });
  expect(verifyV1).toMatchObject({ code: 0 });
  expect(verifyV1WrongProject).toMatchObject({ code: 1 });
  expect(verifyV2).toMatchObject({ code: 1 });
  expect(verifyLegacy).toMatchObject({ code: 0 });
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
