import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import * as Output from "alchemy/Output";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  declareKvitbitFoundationStack,
  declareKvitbitStack,
  KVITBIT_FOUNDATION_STACK_NAME,
  KVITBIT_STACK_NAME,
} from "../src/bootstrap";
import {
  bankMailWebhookSecretBinding,
  bankMailWebhookSecretId,
  defaultSecretBindings,
  type KvitbitStackConfig,
  loadStackConfig,
  makeStackEnvLayer,
  validateStackConfigSync,
} from "../src/config";
import { validateDeployPreflight } from "../src/deploy-preflight";
import { buildRunnerWorkerConfig, serverPlainEnv, serverSecretEnv } from "../src/env";
import {
  buildMailForwarderConfig,
  buildMailForwarderStartupScript,
  bundleMailForwarderScript,
  MAIL_FORWARDER_BUN_IMAGE_DIGEST,
  serializeMailForwarderConfig,
  sha256Prefixed,
} from "../src/resources/mail";
import { parseDeployWorkflow } from "./deploy-workflow";
import { fixtureFileSystem, fixturePath, runCommand, systemPath } from "./process-fixture";

const { dirname, join, resolve } = fixturePath;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const SAMPLE_DIGEST = `sha256:${Str.repeat(64)("a")}`;
const catReconcileVarPattern =
  /cat <<'RECONCILE' > \/var\/lib\/kvitbit-mail\/reconcile-mail\.sh\n([\s\S]*?)\nRECONCILE\n/;

const PROD_MAIL_BASE_ENV = {
  KVITBIT_IMAGE_DIGEST: SAMPLE_DIGEST,
  KVITBIT_APP_ORIGIN: "https://kvitbit.com",
  KVITBIT_EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
  KVITBIT_EDGE_DOMAINS: "kvitbit.cz,kvitbit.com",
  KVITBIT_DNS_ZONES: "kvitbit.cz,kvitbit.com",
  KVITBIT_ENABLE_RESEND_SECRET: "true",
  KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
  KVITBIT_MAIL_DOMAIN: "kvitbit.com",
  KVITBIT_MAIL_FORWARD_TO: "operator@example.com",
  KVITBIT_MAIL_ALIASES: "ops,hello",
} as const;

const compileFoundationStack = (config: KvitbitStackConfig) =>
  Effect.scoped(
    Stack.Stack(
      KVITBIT_FOUNDATION_STACK_NAME,
      { state: State.inMemoryState(), providers: Layer.empty },
      declareKvitbitFoundationStack(config).pipe(Effect.orDie),
    ),
  ).pipe(Effect.provideService(Stage, config.stage), Effect.runPromise);

const compileStack = (config: KvitbitStackConfig) =>
  Effect.scoped(
    Stack.Stack(
      KVITBIT_STACK_NAME,
      { state: State.inMemoryState(), providers: Layer.empty },
      declareKvitbitStack(config).pipe(Effect.orDie),
    ),
  ).pipe(
    Effect.provideService(Stage, config.stage),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ KVITBIT_MANAGE_RESEND_DOMAIN: false }),
    ),
    Effect.runPromise,
  );

const decodeJsonObject = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.JsonObject));
const literalInterpolation = (expr: string): string => `$${"{"}${expr}}`;

const extractReconcileScript = (): string | undefined => {
  const startup = buildMailForwarderStartupScript();
  const match = Option.getOrNull(Str.match(catReconcileVarPattern)(startup));
  return match?.[1];
};

const writeReconcileFixture = Effect.fn("test.writeReconcileFixture")(function* (params: {
  readonly sandbox: string;
  readonly runtimeCfg: string;
  readonly runtimeCfgSha: string;
  readonly bundle: { readonly scriptB64Gz: string; readonly sha: string };
  readonly imageId: string;
  readonly secretPayloads: Readonly<Record<string, string>>;
}) {
  const binDir = join(params.sandbox, "bin");
  const metaDir = join(params.sandbox, "meta");
  const stateDir = join(params.sandbox, "state");
  const runDir = join(params.sandbox, "run");
  const secretDir = join(params.sandbox, "secrets");
  const guestAttrPath = join(params.sandbox, "guest-attr.txt");
  const pulledMarker = join(params.sandbox, "pulled");
  const runningMarker = join(params.sandbox, "running");

  for (const dir of [binDir, metaDir, stateDir, runDir, secretDir]) {
    yield* fixtureFileSystem.makeDirectory(dir, { recursive: true });
  }
  for (const [secretId, secretValue] of EffectRecord.toEntries(params.secretPayloads)) {
    const payload = JSON.stringify({
      payload: { data: Buffer.from(secretValue, "utf8").toString("base64") },
    });
    yield* fixtureFileSystem.writeFileString(join(secretDir, secretId), payload);
  }

  const reconcileScript = extractReconcileScript();
  if (reconcileScript === undefined) {
    return yield* Effect.die("Failed to extract reconcile-mail.sh from startup script");
  }
  yield* fixtureFileSystem.writeFileString(
    join(params.sandbox, "reconcile-mail.sh"),
    reconcileScript,
    { mode: 0o700 },
  );
  yield* fixtureFileSystem.writeFileString(
    join(metaDir, "kvitbit-mail-image-digest"),
    MAIL_FORWARDER_BUN_IMAGE_DIGEST,
  );
  yield* fixtureFileSystem.writeFileString(
    join(metaDir, "kvitbit-mail-image-ref"),
    `docker.io/oven/bun@${MAIL_FORWARDER_BUN_IMAGE_DIGEST}`,
  );
  yield* fixtureFileSystem.writeFileString(join(metaDir, "kvitbit-mail-config"), params.runtimeCfg);
  yield* fixtureFileSystem.writeFileString(
    join(metaDir, "kvitbit-mail-config-sha"),
    params.runtimeCfgSha,
  );
  yield* fixtureFileSystem.writeFileString(
    join(metaDir, "kvitbit-mail-script-b64gz"),
    params.bundle.scriptB64Gz,
  );
  yield* fixtureFileSystem.writeFileString(
    join(metaDir, "kvitbit-mail-script-sha"),
    params.bundle.sha,
  );

  yield* writeStubBinaries({
    binDir,
    metaDir,
    secretDir,
    guestAttrPath,
    pulledMarker,
    runningMarker,
    imageId: params.imageId,
    runtimeCfgSha: params.runtimeCfgSha,
    bundleSha: params.bundle.sha,
  });
  return { binDir, stateDir, runDir, guestAttrPath };
});

const writeStubBinaries = Effect.fn("test.writeStubBinaries")(function* (params: {
  readonly binDir: string;
  readonly metaDir: string;
  readonly secretDir: string;
  readonly guestAttrPath: string;
  readonly pulledMarker: string;
  readonly runningMarker: string;
  readonly imageId: string;
  readonly runtimeCfgSha: string;
  readonly bundleSha: string;
}) {
  yield* fixtureFileSystem.writeFileString(
    join(params.binDir, "curl"),
    `#!/bin/bash
set -euo pipefail
url=""
method="GET"
data=""
auth=""
prev=""
for arg in "$@"; do
  case "$arg" in
    http://*|https://*) url="$arg" ;;
  esac
  if [ "$prev" = "-X" ]; then method="$arg"; fi
  if [ "$prev" = "--data" ]; then data="$arg"; fi
  if [ "$prev" = "-H" ] && [[ "$arg" == Authorization:* ]]; then auth="$arg"; fi
  prev="$arg"
done
if [[ "$url" == *"/instance/attributes/?recursive=true" ]]; then
  printf 'HTTP/1.1 200 OK\\r\\nETag: etag-1\\r\\n\\r\\n'
  exit 0
fi
if [[ "$url" == *"/instance/attributes/"* ]]; then
  key="\${url##*/}"
  cat "${params.metaDir}/$key"
  exit 0
fi
if [[ "$url" == *"/instance/service-accounts/default/token" ]]; then
  printf '{"access_token":"fixture-gce-token","expires_in":3600}'
  exit 0
fi
if [[ "$url" == "https://secretmanager.googleapis.com/v1/projects/"*"/secrets/"*"/versions/latest:access" ]]; then
  [ "$auth" = "Authorization: Bearer fixture-gce-token" ] || exit 22
  rest="\${url#https://secretmanager.googleapis.com/v1/projects/*/secrets/}"
  secret_id="\${rest%/versions/latest:access}"
  cat "${params.secretDir}/$secret_id"
  exit 0
fi
if [[ "$url" == *"/instance/guest-attributes/kvitbit/mail-active-target" ]] && [ "$method" = "PUT" ]; then
  printf '%s' "$data" > "${params.guestAttrPath}"
  exit 0
fi
if [[ "$url" == "http://127.0.0.1:8081/healthz" ]]; then
  [ -f "${params.runningMarker}" ] || exit 7
  printf '{"status":"ok"}'
  exit 0
fi
exit 1
`,
    { mode: 0o755 },
  );

  yield* fixtureFileSystem.writeFileString(
    join(params.binDir, "docker"),
    `#!/bin/bash
set -euo pipefail
if [ "$1" = "pull" ]; then
  touch "${params.pulledMarker}"
  exit 0
fi
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  [ -f "${params.pulledMarker}" ] || exit 1
  printf '%s\\n%s\\n' "${params.imageId}" "oven/bun@${MAIL_FORWARDER_BUN_IMAGE_DIGEST}"
  exit 0
fi
if [ "$1" = "inspect" ]; then
  [ -f "${params.runningMarker}" ] || exit 1
  printf 'true|%s|%s|%s|%s\\n' "${params.imageId}" "${MAIL_FORWARDER_BUN_IMAGE_DIGEST}" "${params.runtimeCfgSha}" "${params.bundleSha}"
  exit 0
fi
exit 1
`,
    { mode: 0o755 },
  );

  yield* fixtureFileSystem.writeFileString(
    join(params.binDir, "systemctl"),
    `#!/bin/bash
if [ "$1" = "start" ]; then touch "${params.runningMarker}"; fi
if [ "$1" = "stop" ]; then rm -f "${params.runningMarker}"; fi
exit 0
`,
    { mode: 0o755 },
  );
  yield* fixtureFileSystem.writeFileString(
    join(params.binDir, "iptables"),
    "#!/bin/bash\nexit 0\n",
    { mode: 0o755 },
  );
  yield* fixtureFileSystem.writeFileString(join(params.binDir, "chown"), "#!/bin/bash\nexit 0\n", {
    mode: 0o755,
  });
});

describe("Bank mail feed Alchemy wiring (ADR-0015)", () => {
  test("stays disabled by default with zero secret bindings, IAM grants, or mail VM config drift", async () => {
    const config = await Effect.runPromise(
      loadStackConfig.pipe(Effect.provide(makeStackEnvLayer({ ...PROD_MAIL_BASE_ENV }))),
    );
    expect(config.bankMailDomain).toBeUndefined();

    const serverPlain = serverPlainEnv({
      config,
      buckets: {
        blobsBucket: config.blobsBucket,
        mobileAssetsBucket: config.mobileAssetsBucket,
      },
    });
    expect(Arr.some(serverPlain, (v) => v.name === "KVITBIT_BANK_MAIL_DOMAIN")).toBe(false);
    expect(
      Arr.some(serverSecretEnv(config), (s) => s.name === "KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
    ).toBe(false);

    const runner = buildRunnerWorkerConfig({ config });
    expect(Arr.some(runner.plainEnv, (v) => v.name === "KVITBIT_BANK_MAIL_DOMAIN")).toBe(false);
    expect(
      Arr.some(runner.secrets, (s) => s.environmentVariable === "KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
    ).toBe(false);

    const compiled = await compileStack(config);
    expect(compiled.resources["MailIngressBankMailWebhookSecretAccessor"]).toBeUndefined();
    expect(
      compiled.resources[`SecretAccess-${bankMailWebhookSecretId("prod")}-server`],
    ).toBeUndefined();

    const mailCfg =
      config.mail === undefined ? undefined : buildMailForwarderConfig(config, config.mail);
    expect(mailCfg?.bankMailDomain).toBeUndefined();
    expect(mailCfg?.bankMailWebhookUrl).toBeUndefined();
    expect(mailCfg?.bankMailWebhookSecretName).toBeUndefined();
  });

  test("wires server-only webhook secret, server+worker domain, and mail VM Secret Manager access when enabled", async () => {
    const config = await Effect.runPromise(
      loadStackConfig.pipe(
        Effect.provide(
          makeStackEnvLayer({
            ...PROD_MAIL_BASE_ENV,
            KVITBIT_BANK_MAIL_DOMAIN: "  Kvitbit.COM  ",
            KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET: "true",
          }),
        ),
      ),
    );
    expect(config.bankMailDomain).toBe("kvitbit.com");

    const serverPlain = serverPlainEnv({
      config,
      buckets: {
        blobsBucket: config.blobsBucket,
        mobileAssetsBucket: config.mobileAssetsBucket,
      },
    });
    expect(serverPlain).toContainEqual({ name: "KVITBIT_BANK_MAIL_DOMAIN", value: "kvitbit.com" });

    const serverSecrets = serverSecretEnv(config);
    expect(serverSecrets).toContainEqual({
      name: "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
      valueSource: {
        secretKeyRef: {
          secret: `projects/kvitbit-prod/secrets/${bankMailWebhookSecretId("prod")}`,
          version: "latest",
        },
      },
    });

    const runner = buildRunnerWorkerConfig({ config });
    expect(runner.plainEnv).toContainEqual({
      name: "KVITBIT_BANK_MAIL_DOMAIN",
      value: "kvitbit.com",
    });
    expect(
      Arr.some(runner.secrets, (s) => s.environmentVariable === "KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
    ).toBe(false);

    const foundation = await compileFoundationStack(config);
    expect(
      foundation.resources[`SecretAccess-${bankMailWebhookSecretId("prod")}-server`]?.Props,
    ).toMatchObject({
      kind: "secretmanager.secret",
      role: "roles/secretmanager.secretAccessor",
    });
    expect(
      foundation.resources[`SecretAccess-${bankMailWebhookSecretId("prod")}-runner`],
    ).toBeUndefined();

    const compiled = await compileStack(config);

    const mailGrant = compiled.resources["MailIngressBankMailWebhookSecretAccessor"];
    expect(mailGrant?.Type).toBe("GCP.IAM.Member");
    expect(mailGrant?.Props).toMatchObject({
      kind: "secretmanager.secret",
      role: "roles/secretmanager.secretAccessor",
    });

    const mailInstance = compiled.resources["KvitbitMailIngress"];
    const upstream = EffectRecord.keys(Output.upstreamAny(mailInstance?.Props));
    expect(upstream).toContain("MailIngressBankMailWebhookSecretAccessor");

    const rawConfig = Reflect.get(
      Reflect.get(mailInstance?.Props ?? {}, "metadata") ?? {},
      "kvitbit-mail-config",
    );
    const parsedConfig = decodeJsonObject(rawConfig);
    expect(Result.isSuccess(parsedConfig)).toBe(true);
    expect(Result.isSuccess(parsedConfig) ? parsedConfig.success : undefined).toMatchObject({
      bankMailDomain: "kvitbit.com",
      bankMailWebhookUrl: "https://kvitbit.com/api/internal/bank-mail/ingest",
      bankMailWebhookSecretName: `projects/kvitbit-prod/secrets/${bankMailWebhookSecretId("prod")}`,
    });
  });

  test("rejects partial bank-mail config, invalid domains, and runner exposure of the webhook secret", async () => {
    for (const [label, overrides, expectedField] of [
      ["domain without secret flag", { KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com" }, "secrets"],
      [
        "secret flag without domain",
        { KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET: "true" },
        "bankMailDomain",
      ],
      [
        "invalid bank mail domain",
        {
          KVITBIT_BANK_MAIL_DOMAIN: "localhost",
          KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET: "true",
        },
        "KVITBIT_BANK_MAIL_DOMAIN",
      ],
      [
        "bootstrap rejects partial bank mail config",
        {
          KVITBIT_BOOTSTRAP_FOUNDATION: "true",
          KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET: "true",
        },
        "bankMailDomain",
      ],
    ] as const) {
      const result = await Effect.runPromise(
        loadStackConfig.pipe(
          Effect.provide(makeStackEnvLayer({ ...PROD_MAIL_BASE_ENV, ...overrides })),
          Effect.result,
        ),
      );
      expect(Result.isFailure(result) ? result.failure : undefined, label).toMatchObject({
        _tag: "InvalidStackConfig",
        field: expectedField,
      });
    }

    const validConfig = await Effect.runPromise(
      loadStackConfig.pipe(Effect.provide(makeStackEnvLayer({ ...PROD_MAIL_BASE_ENV }))),
    );
    const leakedRunner = validateStackConfigSync({
      ...validConfig,
      bankMailDomain: "kvitbit.com",
      secrets: [
        ...defaultSecretBindings("prod", { enableResend: true, enableAltchaHmacKey: true }),
        {
          ...bankMailWebhookSecretBinding("prod"),
          consumers: ["server", "runner"],
        },
      ],
    });
    expect(leakedRunner.ok).toBe(false);
    expect(leakedRunner.ok ? undefined : leakedRunner.error.field).toBe("secrets");
  });

  test("reconcile-mail.sh parses bank-mail fields, fetches Secret Manager secrets, and writes tmpfs mail.env", async () => {
    const bundle = await Effect.runPromise(bundleMailForwarderScript);
    const runtimeCfg = serializeMailForwarderConfig({
      version: 1,
      projectId: "kvitbit-prod",
      mxHost: "mx.kvitbit.com",
      domain: "kvitbit.com",
      forwardTo: "operator@example.com",
      forwardFrom: "forwarder@kvitbit.com",
      aliases: ["ops", "hello"],
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      smtpPort: 2525,
      healthPort: 8081,
      resendSecretId: "kvitbit-prod-resend-api-key",
      bankMailDomain: "kvitbit.com",
      bankMailWebhookUrl: "https://kvitbit.com/api/internal/bank-mail/ingest",
      bankMailWebhookSecretName:
        "projects/kvitbit-prod/secrets/kvitbit-prod-bank-mail-webhook-secret",
    });
    const runtimeCfgSha = sha256Prefixed(runtimeCfg);
    const imageId = `sha256:${Str.repeat(64)("d")}`;

    const envContent = await Effect.gen(function* () {
      const sandbox = yield* Effect.acquireRelease(
        fixtureFileSystem.makeTempDirectory({ prefix: "kvitbit-bank-mail-reconcile-" }),
        (dir) =>
          fixtureFileSystem.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      const { binDir, stateDir, runDir } = yield* writeReconcileFixture({
        sandbox,
        runtimeCfg,
        runtimeCfgSha,
        bundle,
        imageId,
        secretPayloads: {
          "kvitbit-prod-resend-api-key": "re_fixture_secret_key",
          "kvitbit-prod-bank-mail-webhook-secret": "whsec_bank_mail_fixture_secret_value",
        },
      });
      const res = yield* Effect.promise(() =>
        runCommand({
          command: ["bash", join(sandbox, "reconcile-mail.sh")],
          env: {
            PATH: `${binDir}:${systemPath}`,
            KVITBIT_MAIL_STATE_DIR: stateDir,
            KVITBIT_MAIL_RUN_DIR: runDir,
          },
        }),
      );
      expect(res.exitCode, res.stderr.toString()).toBe(0);
      return yield* fixtureFileSystem.readFileString(join(runDir, "mail.env"));
    }).pipe(Effect.scoped, Effect.runPromise);

    expect(envContent).toContain("RESEND_API_KEY=re_fixture_secret_key");
    expect(envContent).toContain("KVITBIT_BANK_MAIL_DOMAIN=kvitbit.com");
    expect(envContent).toContain(
      "KVITBIT_BANK_MAIL_WEBHOOK_URL=https://kvitbit.com/api/internal/bank-mail/ingest",
    );
    expect(envContent).toContain(
      "KVITBIT_BANK_MAIL_WEBHOOK_SECRET=whsec_bank_mail_fixture_secret_value",
    );
  });

  test("reconcile-mail.sh fails fast when bank-mail fields are partially configured", async () => {
    const bundle = await Effect.runPromise(bundleMailForwarderScript);
    const runtimeCfg = serializeMailForwarderConfig({
      version: 1,
      projectId: "kvitbit-prod",
      mxHost: "mx.kvitbit.com",
      domain: "kvitbit.com",
      forwardTo: "operator@example.com",
      forwardFrom: "forwarder@kvitbit.com",
      aliases: ["ops"],
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "archive-only",
      smtpPort: 2525,
      healthPort: 8081,
      resendSecretId: undefined,
      bankMailDomain: "kvitbit.com",
    });
    const runtimeCfgSha = sha256Prefixed(runtimeCfg);
    const imageId = `sha256:${Str.repeat(64)("e")}`;

    const res = await Effect.gen(function* () {
      const sandbox = yield* Effect.acquireRelease(
        fixtureFileSystem.makeTempDirectory({ prefix: "kvitbit-bank-mail-partial-" }),
        (dir) =>
          fixtureFileSystem.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      const { binDir, stateDir, runDir } = yield* writeReconcileFixture({
        sandbox,
        runtimeCfg,
        runtimeCfgSha,
        bundle,
        imageId,
        secretPayloads: {},
      });
      return yield* Effect.promise(() =>
        runCommand({
          command: ["bash", join(sandbox, "reconcile-mail.sh")],
          env: {
            PATH: `${binDir}:${systemPath}`,
            KVITBIT_MAIL_STATE_DIR: stateDir,
            KVITBIT_MAIL_RUN_DIR: runDir,
          },
        }),
      );
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr.toString()).toContain("bankMailWebhookUrl");
  });

  test("deploy.yml wires KVITBIT_BANK_MAIL_DOMAIN and KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET through preflight, Secret Manager check, and Alchemy steps", async () => {
    const workflow = await Effect.runPromise(
      fixtureFileSystem.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const parsed = parseDeployWorkflow(workflow);

    expect(parsed.jobs.deploy.env?.["KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET"]).toBe(
      literalInterpolation("{ vars.KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET }"),
    );
    expect(parsed.jobs.deploy.env?.["KVITBIT_BANK_MAIL_DOMAIN"]).toBe(
      literalInterpolation("{ vars.KVITBIT_BANK_MAIL_DOMAIN }"),
    );

    const secretPreflight = Option.getOrUndefined(
      Arr.findFirst(
        parsed.jobs.deploy.steps,
        (step) => step.name === "Preflight Artifact Registry and Secret Manager versions",
      ),
    );
    expect(secretPreflight?.run).toContain("KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET");
    expect(secretPreflight?.run).toContain(
      `kvitbit-${literalInterpolation("KVITBIT_STAGE")}-bank-mail-webhook-secret`,
    );

    for (const stepPrefix of [
      "Run pure-Alchemy GCP stack",
      "Execute production release operation",
    ]) {
      const step = Option.getOrUndefined(
        Arr.findFirst(parsed.jobs.deploy.steps, (s) => Str.startsWith(stepPrefix)(s.name ?? "")),
      );
      expect(step?.env?.["KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET"], stepPrefix).toBe(
        literalInterpolation("{ env.KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET }"),
      );
      expect(step?.env?.["KVITBIT_BANK_MAIL_DOMAIN"], stepPrefix).toBe(
        literalInterpolation("{ env.KVITBIT_BANK_MAIL_DOMAIN }"),
      );
    }

    const preflightFail = validateDeployPreflight({
      KVITBIT_STAGE: "prod",
      GCP_PROJECT_ID: "kvitbit-prod",
      GCP_PROJECT_NUMBER: "449188423567",
      GCP_REGION: "europe-west3",
      GCP_ZONE: "europe-west3-a",
      GCP_WORKLOAD_IDENTITY_PROVIDER:
        "projects/449188423567/locations/global/workloadIdentityPools/gh/providers/gh",
      GCP_DEPLOYER_SERVICE_ACCOUNT: "deployer@kvitbit-prod.iam.gserviceaccount.com",
      ALCHEMY_STATE_BUCKET: "alchemy-state-kvitbit-prod",
      APP_ORIGIN: "https://kvitbit.com",
      EMAIL_FROM: "Kvitbit <noreply@kvitbit.cz>",
      KVITBIT_EDGE_DOMAINS: "kvitbit.com",
      KVITBIT_ENABLE_RESEND_SECRET: "true",
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
      KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com",
    });
    expect(preflightFail.ok).toBe(false);
    expect(preflightFail.ok ? undefined : preflightFail.field).toBe(
      "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
    );
  });
});
