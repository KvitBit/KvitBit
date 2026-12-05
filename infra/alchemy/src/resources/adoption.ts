import type { SecretManager } from "@alchemy.run/gcp";
import type { Input } from "alchemy/Input";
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
  yield* statePassphrase;
  const apiKey = yield* Config.Redacted("RESEND_API_KEY");
  return yield* declareResendDomain("ResendSendingDomain")({ name: domain, apiKey });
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

const declareManagedDatabases = Effect.fn(function* (
  config: KvitbitStackConfig,
  secrets: ReadonlyMap<string, SecretManager.Secret>,
) {
  if (config.manageNeonProject !== true) return;
  yield* statePassphrase;
  const pooled = Option.getOrUndefined(
    Arr.findFirst(config.secrets, (binding) => binding.environmentVariable === "DATABASE_URL"),
  );
  const direct = Option.getOrUndefined(
    Arr.findFirst(
      config.secrets,
      (binding) => binding.environmentVariable === "DATABASE_URL_UNPOOLED",
    ),
  );
  const pooledSecret = pooled === undefined ? undefined : secrets.get(pooled.secretId);
  const directSecret = direct === undefined ? undefined : secrets.get(direct.secretId);
  if (pooledSecret === undefined || directSecret === undefined) {
    return yield* AdoptionConfigError.make({
      message: "Managed Neon requires pooled and direct database secret bindings",
    });
  }
  const neon = yield* declareProductionNeon;
  const pooledVersion = yield* declareSecretVersion("NeonDatabaseUrlVersion")({
    secretName: pooledSecret.name,
    value: neon.pooledConnectionUri,
  });
  const directVersion = yield* declareSecretVersion("NeonDirectDatabaseUrlVersion")({
    secretName: directSecret.name,
    value: neon.connectionUri,
  });
  return { neon, dependencies: [pooledVersion.name, directVersion.name] };
});

export const declareReleaseAdoption = Effect.fn(function* (
  config: KvitbitStackConfig,
  secrets: ReadonlyMap<string, SecretManager.Secret>,
) {
  if (config.stage !== "prod") return { resend: undefined, secretDependencies: [] };
  const databases = yield* declareManagedDatabases(config, secrets);
  const resend = yield* declareManagedResend(config);
  yield* declareManagedGitHub(
    config,
    databases === undefined
      ? {}
      : {
          DATABASE_URL: databases.neon.pooledConnectionUri,
          DATABASE_DIRECT_URL: databases.neon.connectionUri,
        },
  );
  return { resend, secretDependencies: databases?.dependencies ?? [] };
});
