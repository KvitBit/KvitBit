import { DATABASE_ROLE_ENV_VARS } from "@kvitbit/config-contract";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { KvitbitStackConfig } from "../config";
import { declareGitHubRepoSettings } from "./github";
import { declareProductionNeon } from "./neon";
import { declareResendDomain } from "./resend";
import { declareSecretVersion } from "./secret-version";

class AdoptionConfigError extends Schema.TaggedError<
  AdoptionConfigError,
  { readonly brand: unique symbol }
>()("AdoptionConfigError", { message: Schema.String }) {}

const statePassphrase = Config.Redacted("ALCHEMY_STATE_PASSPHRASE").pipe(
  Effect.filterOrFail(
    (passphrase) => passphrase.pipe(Redacted.value, Str.trim).length > 0,
    () => AdoptionConfigError.make({ message: "ALCHEMY_STATE_PASSPHRASE must be nonempty" }),
  ),
);

const declareManagedResend = Effect.fn(function* (config: KvitbitStackConfig) {
  const enabled = yield* Config.Boolean("KVITBIT_MANAGE_RESEND_DOMAIN").pipe(
    Config.withDefault(false),
  );
  if (!enabled) return;
  const domain = config.mail?.domain;
  if (domain === undefined || !config.dnsZones.includes(domain)) {
    return yield* AdoptionConfigError.make({
      message: "Managed Resend requires a mail domain with a managed DNS zone",
    });
  }
  return yield* declareResendDomain("ResendSendingDomain")({ name: domain });
});

const declareManagedGitHub = Effect.fn(function* (
  config: KvitbitStackConfig,
  databases: Readonly<Record<string, Input<Redacted.Redacted<string>>>>,
) {
  const repo = yield* Config.option(Config.String("KVITBIT_MANAGED_GITHUB_REPO"));
  if (Option.isNone(repo)) return;
  const [owner, repository, extra] = Str.split(repo.value, "/");
  if (
    owner === undefined ||
    owner === "" ||
    repository === undefined ||
    repository === "" ||
    extra !== undefined
  ) {
    return yield* AdoptionConfigError.make({
      message: "KVITBIT_MANAGED_GITHUB_REPO must be in owner/repository form",
    });
  }
  const passphrase = yield* statePassphrase;
  yield* declareGitHubRepoSettings(
    { owner, repository },
    {
      GCP_PROJECT_ID: config.projectId,
      GCP_PROJECT_NUMBER: config.projectNumber,
      GCP_REGION: config.region,
      GCP_ZONE: config.zone,
      ALCHEMY_STATE_BUCKET: config.stateBucket,
    },
    { ALCHEMY_STATE_PASSPHRASE: passphrase, ...databases },
  );
});

export const deriveNeonRuntimeUrl = Effect.fn(function* (options: {
  readonly owner: Redacted.Redacted<string>;
  readonly runtime: Redacted.Redacted<string>;
}) {
  const { owner, runtime, sameLogin } = yield* Effect.try({
    try: () => {
      const ownerUri = new URL(Redacted.value(options.owner));
      const runtimeUri = new URL(Redacted.value(options.runtime));
      const sameRole =
        decodeURIComponent(runtimeUri.username) === decodeURIComponent(ownerUri.username);
      return { owner: ownerUri, runtime: runtimeUri, sameLogin: sameRole };
    },
    catch: () => AdoptionConfigError.make({ message: "Invalid Neon connection URL" }),
  });
  if (
    runtime.username === "" ||
    runtime.password === "" ||
    sameLogin ||
    runtime.pathname !== owner.pathname
  ) {
    return yield* AdoptionConfigError.make({
      message: "Neon runtime connection must use a separate login for the adopted database",
    });
  }
  owner.username = runtime.username;
  owner.password = runtime.password;
  return Redacted.make(owner.href);
});

const declareManagedDatabases = Effect.fn(function* (
  config: KvitbitStackConfig,
  secretNames: Readonly<Record<string, Output.Output<string>>>,
) {
  if (config.manageNeonProject !== true) return;
  yield* statePassphrase;
  const pooled = Option.getOrUndefined(
    Arr.findFirst(
      config.secrets,
      (binding) =>
        binding.environmentVariable === DATABASE_ROLE_ENV_VARS.APP_POOL ||
        binding.environmentVariable === "DATABASE_URL",
    ),
  );
  const direct = Option.getOrUndefined(
    Arr.findFirst(
      config.secrets,
      (binding) =>
        binding.environmentVariable === DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT ||
        binding.environmentVariable === DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN ||
        binding.environmentVariable === "DATABASE_URL_UNPOOLED",
    ),
  );
  const pooledSecretName = pooled === undefined ? undefined : secretNames[pooled.secretId];
  const directSecretName = direct === undefined ? undefined : secretNames[direct.secretId];
  if (pooledSecretName === undefined || directSecretName === undefined) {
    return yield* AdoptionConfigError.make({
      message: "Managed Neon requires pooled and direct database secret bindings",
    });
  }
  const runtime = yield* Config.Redacted("KVITBIT_NEON_RUNTIME_DATABASE_URL");
  const neon = yield* declareProductionNeon();
  const pooledRuntime = neon.pooledConnectionUri.pipe(
    Output.mapEffect((owner) => deriveNeonRuntimeUrl({ owner, runtime }).pipe(Effect.orDie)),
  );
  const directRuntime = neon.connectionUri.pipe(
    Output.mapEffect((owner) => deriveNeonRuntimeUrl({ owner, runtime }).pipe(Effect.orDie)),
  );
  const pooledVersion = yield* declareSecretVersion("NeonDatabaseUrlVersion")({
    secretName: pooledSecretName,
    value: pooledRuntime,
  });
  const directVersion = yield* declareSecretVersion("NeonDirectDatabaseUrlVersion")({
    secretName: directSecretName,
    value: directRuntime,
  });
  return {
    pooledRuntime,
    ownerDirect: neon.connectionUri,
    dependencies: [pooledVersion.name, directVersion.name],
  };
});

export const declareReleaseAdoption = Effect.fn(function* (
  config: KvitbitStackConfig,
  secretNames: Readonly<Record<string, Output.Output<string>>>,
) {
  if (config.stage !== "prod") return { resend: undefined, secretDependencies: [] };
  const databases = yield* declareManagedDatabases(config, secretNames);
  const resend = yield* declareManagedResend(config);
  yield* declareManagedGitHub(
    config,
    databases === undefined
      ? {}
      : {
          DATABASE_URL: databases.pooledRuntime,
          DATABASE_DIRECT_URL: databases.ownerDirect,
        },
  );
  return { resend, secretDependencies: databases?.dependencies ?? [] };
});
