import { isIPv4 } from "node:net";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  type BlobDriver,
  type BotProtectionMode,
  type EmailMode,
  FORBIDDEN_OPT_OUT_ENV_VARS,
  findForbiddenOptOutFlag,
  isAlchemyProdPushMode,
  isAlchemyProdWebhookMode,
  isBlobDriver,
  isBotProtectionMode,
  isEmailMode,
  isForbiddenOptOutPrefixKey,
  isProdBotProtectionMode,
  isProdEmailMode,
  isPushMode,
  isValidDomain,
  isValidEmailFrom,
  isWebhookMode,
  type PushMode,
  parseCsvDomainList,
  parseOptionalBoolean,
  validateOriginUrl,
  type WebhookMode,
} from "./deploy-preflight";

const trailingDotPattern = /\.$/;
const posthogHostPattern = /\/+$/;
const digitsOnlyPattern = /^\d+$/;
const SERVER_REVISION_PATTERN = /^[a-z][a-z0-9-]*[a-z0-9]$/;
const validateStackConfigSyncPattern = /\s/;
const optionalIntPattern = /^-?\d+$/;

export type KvitbitStage = "prod" | "staging";

export type KvitbitWorkload = "server" | "runner" | "turbo-cache";

export interface KvitbitTurboCacheConfig {
  readonly bucket: string;
  readonly image: string;
  readonly ttlDays: number;
  readonly maxInstances: number;
}

export interface KvitbitSecretBinding {
  readonly environmentVariable: string;
  readonly secretId: string;
  readonly version: string;
  readonly required: boolean;
  readonly managedExternally?: boolean;
  readonly consumers: ReadonlyArray<KvitbitWorkload>;
}

export type EdgeProvider = "gcp" | "cloudflare";

export const edgeOriginSecretBinding = (stage: KvitbitStage): KvitbitSecretBinding =>
  externalServerSecret("KVITBIT_EDGE_ORIGIN_SECRET", `kvitbit-${stage}-edge-origin-secret`);

export const bankMailWebhookSecretId = (stage: KvitbitStage): string =>
  `kvitbit-${stage}-bank-mail-webhook-secret`;

/** Pre-provisioned HMAC-SHA256 secret shared by Cloud Run server and the mail-forwarder VM. */
export const bankMailWebhookSecretBinding = (stage: KvitbitStage): KvitbitSecretBinding =>
  externalServerSecret("KVITBIT_BANK_MAIL_WEBHOOK_SECRET", bankMailWebhookSecretId(stage));

/** Pre-provisioned AES-256-GCM key for push device tokens; both server and runner decrypt/encrypt. */
export const pushTokenEncryptionKeySecretBinding = (stage: KvitbitStage): KvitbitSecretBinding => ({
  environmentVariable: "KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY",
  secretId: `kvitbit-${stage}-push-token-encryption-key`,
  managedExternally: true,
  version: "latest",
  required: true,
  consumers: ["server", "runner"],
});

/** Pre-provisioned AES-256-GCM key for webhook signing secrets; both server and runner encrypt/decrypt. */
export const webhookSecretEncryptionKeySecretBinding = (
  stage: KvitbitStage,
): KvitbitSecretBinding => ({
  environmentVariable: "KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY",
  secretId: `kvitbit-${stage}-webhook-secret-encryption-key`,
  managedExternally: true,
  version: "latest",
  required: true,
  consumers: ["server", "runner"],
});

export interface KvitbitEdgeConfig {
  readonly provider?: EdgeProvider | undefined;
  readonly domains: ReadonlyArray<string>;
  readonly enableHttps: boolean;
  readonly staticCdnEnabled: boolean;
  readonly wafPreview: boolean;
  readonly authRateLimitPerMinute: number;
  readonly restrictDirectIngress: boolean;
}

export interface KvitbitMailConfig {
  readonly domain: string;
  readonly mxHost: string;
  readonly forwardTo: string;
  readonly forwardFrom: string;
  readonly aliases: ReadonlyArray<string>;
  readonly region: string;
  readonly zone: string;
  readonly cidr: string;
  readonly archiveBucket: string;
  readonly relayMode: "archive-only" | "resend";
  readonly resendDkimTxt: string | undefined;
  readonly resendSendMx: string | undefined;
  readonly resendSendSpfTxt: string | undefined;
  readonly apexSpfTxt: string | undefined;
  readonly dmarcTxt: string | undefined;
}

export interface KvitbitStackConfig {
  readonly stage: KvitbitStage;
  readonly bootstrapFoundation: boolean;
  readonly bootstrapFeedbackSecret?: boolean | undefined;
  readonly bootstrapAltchaSecret?: boolean | undefined;
  readonly bootstrapResendSecret?: boolean | undefined;
  readonly bootstrapTurboCacheSecret?: boolean | undefined;
  readonly bootstrapMobileSigningKeySecret?: boolean | undefined;
  readonly projectId: string;
  readonly projectNumber: string;
  readonly region: string;
  readonly zone: string;
  readonly stateBucket: string;
  readonly artifactRepositoryId: string;
  readonly imageName: string;
  readonly imageDigest: string;
  readonly blobDriver?: BlobDriver | undefined;
  readonly blobsBucket: string;
  readonly mobileAssetsBucket: string;
  readonly runnerCount: number;
  readonly runnerMachineType: string;
  readonly runnerPort: number;
  readonly runnerCidr: string;
  readonly serverRevision?: string | undefined;
  readonly serverActiveRevision?: string | undefined;
  readonly serverStagedRevision?: string | undefined;
  readonly manageNeonProject?: boolean;
  readonly serverMinInstances: number;
  readonly serverMaxInstances: number;
  readonly appOrigin: string | undefined;
  readonly emailMode?: EmailMode | undefined;
  readonly emailFrom: string | undefined;
  readonly botProtectionMode?: BotProtectionMode | undefined;
  readonly pushMode?: PushMode | undefined;
  readonly fcmProjectId?: string | undefined;
  readonly webhookMode?: WebhookMode | undefined;
  readonly alertEmail?: string | undefined;
  readonly posthogKey?: string | undefined;
  readonly posthogHost?: string | undefined;
  readonly trustedProxyHops: number;
  readonly shareKeyVersion: number;
  readonly androidAssetlinksSha256: string | undefined;
  readonly webmcpOriginTrialTokens?: string | undefined;
  readonly feedbackGitHubRepo: string | undefined;
  readonly feedbackOwnerEmails: string | undefined;
  /** Optional inbound bank-mail domain (ADR-0015); requires `KVITBIT_BANK_MAIL_WEBHOOK_SECRET` on server. */
  readonly bankMailDomain?: string | undefined;
  /** Active `SecretBox` kid; required when the `KVITBIT_SECRETS_KEYS` binding is enabled. */
  readonly secretsActiveKid?: string | undefined;
  readonly secrets: ReadonlyArray<KvitbitSecretBinding>;
  readonly dnsZones: ReadonlyArray<string>;
  readonly edge: KvitbitEdgeConfig | undefined;
  readonly mail?: KvitbitMailConfig | undefined;
  readonly turboCache?: KvitbitTurboCacheConfig | undefined;
}

export class InvalidStackConfig extends Schema.TaggedError<
  InvalidStackConfig,
  { readonly brand: unique symbol }
>()("InvalidStackConfig", {
  field: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Invalid stack config (${this.field}): ${this.reason}`;
  }
}

export const KVITBIT_PROD_DEFAULTS = {
  stage: "prod" as const,
  projectId: "kvitbit-prod",
  projectNumber: "449188423567",
  region: "europe-west3",
  zone: "europe-west3-a",
  stateBucket: "alchemy-state-kvitbit-prod",
  artifactRepositoryId: "kvitbit",
  imageName: "kvitbit",
  runnerCount: 1,
  runnerMachineType: "e2-small",
  runnerPort: 34431,
  runnerCidr: "10.42.0.0/20",
  serverMinInstances: 0,
  serverMaxInstances: 10,
  shareKeyVersion: 1,
} as const;

const KVITBIT_MAIL_DEFAULTS = {
  region: "us-east1",
  zone: "us-east1-b",
  cidr: "10.42.16.0/28",
} as const;

export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export const KVITBIT_TURBO_CACHE_DEFAULTS = {
  image: "ducktors/turborepo-remote-cache:2.14.4",
  port: 3000,
  ttlDays: 30,
  maxInstances: 4,
  bodyLimitBytes: 104_857_600,
} as const;

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
// The URL parser repairs some invalid input. Check the raw authority and path syntax first.
const POSTHOG_URL_PATTERN =
  /^https:\/\/(?<hostname>\[[a-f0-9:.]+\]|[a-z0-9.\u00a0-\u{10fffd}-]+)(?::[0-9]*)?(?:\/(?:[a-z0-9!$&'()*+,./:;=@_~-]|%[a-f0-9]{2}|[\u00a0-\u{10fffd}])*)?$/iu;
const INVALID_URL_CODE_POINT = /[\p{Surrogate}\p{Noncharacter_Code_Point}]/u;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const EMAIL_ADDRESS_PATTERN =
  /^[a-z\d!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+/=?^_`{|}~-]+)*@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/i;
const ALIAS_LOCAL_PATTERN = /^[a-z0-9][a-z0-9._+-]{0,62}$/;
const CIDR_PATTERN = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const MX_RRDATA_PATTERN =
  /^(\d{1,5})\s+([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)\.?$/i;

interface SecretBindingOptions {
  readonly enableResend?: boolean;
  readonly enableSmtp?: boolean;
  readonly enableMobileSigningKey?: boolean;
  readonly enableFeedbackGitHubToken?: boolean;
  readonly enableAltchaHmacKey?: boolean;
  readonly enableTurboCache?: boolean;
  readonly enableSecretsKeys?: boolean;
  readonly enableBankMailWebhookSecret?: boolean;
  readonly enableGitHubOAuth?: boolean;
  readonly enableGitLabOAuth?: boolean;
  readonly enableChatGptOAuth?: boolean;
}

const externalServerSecret = (
  environmentVariable: string,
  secretId: string,
): KvitbitSecretBinding => ({
  environmentVariable,
  secretId,
  managedExternally: true,
  version: "latest",
  required: true,
  consumers: ["server"],
});

const optionalOAuthSecretBindings = (
  prefix: string,
  options?: SecretBindingOptions,
): ReadonlyArray<KvitbitSecretBinding> => {
  const bindings: Array<KvitbitSecretBinding> = [];
  if (options?.enableGitHubOAuth === true) {
    bindings.push(
      externalServerSecret("GITHUB_CLIENT_ID", `${prefix}-github-client-id`),
      externalServerSecret("GITHUB_CLIENT_SECRET", `${prefix}-github-client-secret`),
    );
  }
  if (options?.enableGitLabOAuth === true) {
    bindings.push(
      externalServerSecret("GITLAB_CLIENT_ID", `${prefix}-gitlab-client-id`),
      externalServerSecret("GITLAB_CLIENT_SECRET", `${prefix}-gitlab-client-secret`),
    );
  }
  if (options?.enableChatGptOAuth === true) {
    bindings.push(
      externalServerSecret("CHATGPT_CLIENT_ID", `${prefix}-chatgpt-client-id`),
      externalServerSecret("CHATGPT_CLIENT_SECRET", `${prefix}-chatgpt-client-secret`),
    );
  }
  return bindings;
};

const optionalSecretBindings = (
  prefix: string,
  stage: KvitbitStage,
  options?: SecretBindingOptions,
): ReadonlyArray<KvitbitSecretBinding> => {
  const specs: ReadonlyArray<readonly [boolean | undefined, KvitbitSecretBinding]> = [
    [
      options?.enableResend,
      {
        environmentVariable: "RESEND_API_KEY",
        secretId: `${prefix}-resend-api-key`,
        version: "latest",
        required: true,
        consumers: ["server", "runner"],
      },
    ],
    [
      options?.enableSmtp,
      {
        environmentVariable: "KVITBIT_SMTP_URL",
        secretId: `${prefix}-smtp-url`,
        version: "latest",
        required: true,
        consumers: ["server", "runner"],
      },
    ],
    [
      options?.enableMobileSigningKey,
      {
        environmentVariable: "KVITBIT_MOBILE_UPDATES_SIGNING_KEY",
        secretId: `${prefix}-mobile-updates-signing-key`,
        version: "latest",
        required: false,
        consumers: ["server"],
      },
    ],
    [
      options?.enableFeedbackGitHubToken,
      {
        environmentVariable: "KVITBIT_FEEDBACK_GITHUB_TOKEN",
        secretId: `${prefix}-feedback-github-token`,
        version: "latest",
        required: false,
        consumers: ["server"],
      },
    ],
    [
      options?.enableAltchaHmacKey,
      {
        environmentVariable: "ALTCHA_HMAC_KEY",
        secretId: `${prefix}-altcha-hmac-key`,
        version: "latest",
        required: true,
        consumers: ["server"],
      },
    ],
    [
      options?.enableSecretsKeys,
      {
        environmentVariable: "KVITBIT_SECRETS_KEYS",
        secretId: `${prefix}-secrets-keys`,
        version: "latest",
        required: false,
        consumers: ["server", "runner"],
      },
    ],
    [options?.enableBankMailWebhookSecret, bankMailWebhookSecretBinding(stage)],
    [
      options?.enableTurboCache,
      {
        environmentVariable: "TURBO_TOKEN",
        secretId: `${prefix}-turbo-cache-token`,
        version: "latest",
        required: false,
        consumers: ["turbo-cache"],
      },
    ],
  ];
  return Arr.filterMap(specs, ([enabled, binding]) =>
    enabled === true ? Result.succeed(binding) : Result.failVoid,
  );
};

const defaultSecretBindingsImpl = (
  stage: KvitbitStage,
  options?: SecretBindingOptions,
): ReadonlyArray<KvitbitSecretBinding> => {
  const prefix = `kvitbit-${stage}`;
  const bindings: Array<KvitbitSecretBinding> = [
    {
      environmentVariable: "DATABASE_URL",
      secretId: `${prefix}-database-url`,
      version: "latest",
      required: true,
      consumers: ["server", "runner"],
    },
    {
      environmentVariable: "DATABASE_URL_UNPOOLED",
      secretId: `${prefix}-runner-database-url-unpooled`,
      version: "latest",
      required: true,
      consumers: ["runner", "server"],
    },
    {
      environmentVariable: "BETTER_AUTH_SECRET",
      secretId: `${prefix}-better-auth-secret`,
      version: "latest",
      required: true,
      consumers: ["server", "runner"],
    },
  ];

  if (stage === "prod") {
    bindings.push(
      externalServerSecret("GOOGLE_CLIENT_ID", `${prefix}-google-client-id`),
      externalServerSecret("GOOGLE_CLIENT_SECRET", `${prefix}-google-client-secret`),
    );
  }

  bindings.push(
    ...optionalOAuthSecretBindings(prefix, options),
    ...optionalSecretBindings(prefix, stage, options),
  );

  return bindings;
};

export const resourceNames = (config: KvitbitStackConfig) => {
  const prefix = `kvitbit-${config.stage}`;
  return {
    prefix,
    serverServiceId: `${prefix}-server`,
    serverServiceAccountId: `${prefix}-server`,
    runnerServiceAccountId: `${prefix}-runner`,
    turboCacheServiceId: `${prefix}-turbo-cache`,
    turboCacheServiceAccountId: `${prefix}-turbo-cache`,
    mailServiceAccountId: `${prefix}-mail-ingress`,
    networkName: `${prefix}-vpc`,
    subnetworkName: `${prefix}-runners`,
    mailSubnetworkName: `${prefix}-mail-ingress`,
    mailAddressName: `${prefix}-mail-ingress`,
    mailFirewallName: `${prefix}-allow-mail-smtp`,
    mailTag: `${prefix}-mail-ingress`,
    mailInstanceName: `${prefix}-mail-ingress`,
    routerName: `${prefix}-router`,
    natName: `${prefix}-nat`,
    runnerFirewallName: `${prefix}-allow-runner-cluster`,
    runnerTag: `${prefix}-runner`,
    runnerInstanceName: (index: number) => `${prefix}-runner-${index}`,
  };
};

export const serviceAccountEmail = ({
  projectId,
  accountId,
}: {
  readonly projectId: string;
  readonly accountId: string;
}) => `${accountId}@${projectId}.iam.gserviceaccount.com`;

export const secretResourceName = ({
  projectId,
  secretId,
}: {
  readonly projectId: string;
  readonly secretId: string;
}) => `projects/${projectId}/secrets/${secretId}`;

export const imageReference = (config: KvitbitStackConfig) =>
  `${config.region}-docker.pkg.dev/${config.projectId}/${config.artifactRepositoryId}/${config.imageName}@${config.imageDigest}`;

export const stackLabels = (config: KvitbitStackConfig): Record<string, string> => ({
  app: "kvitbit",
  stage: config.stage,
  "managed-by": "alchemy",
});

const isValidPosthogHost = (value: string): boolean => {
  const hostname = POSTHOG_URL_PATTERN.exec(value)?.groups?.["hostname"];
  if (hostname === undefined || INVALID_URL_CODE_POINT.test(value)) return false;

  const url = URL.parse(value);
  if (url === null) return false;
  if (Str.startsWith("[")(hostname)) return true;
  if (isIPv4(url.hostname)) return hostname === url.hostname;

  const domain = Str.replace(trailingDotPattern, "")(url.hostname);
  return (
    domain.length <= 253 &&
    Arr.every(Str.split(domain, "."), (label) => DNS_LABEL_PATTERN.test(label))
  );
};

const normalizeValidatedConfig = (config: KvitbitStackConfig): KvitbitStackConfig => {
  const posthogHost =
    (config.posthogHost === undefined
      ? undefined
      : Str.replace(posthogHostPattern, "")(config.posthogHost)) ??
    (config.posthogKey === undefined ? undefined : DEFAULT_POSTHOG_HOST);
  const bankMailDomain =
    config.bankMailDomain === undefined
      ? undefined
      : Str.toLowerCase(Str.trim(config.bankMailDomain));
  if (posthogHost === config.posthogHost && bankMailDomain === config.bankMailDomain) {
    return config;
  }
  return bankMailDomain === undefined
    ? { ...config, posthogHost }
    : { ...config, posthogHost, bankMailDomain };
};

export type StackConfigValidationResult =
  | { readonly ok: true; readonly value: KvitbitStackConfig }
  | { readonly ok: false; readonly error: InvalidStackConfig };

const hasSecret = (
  config: KvitbitStackConfig,
  environmentVariable: string,
  requiredConsumers?: ReadonlyArray<KvitbitWorkload>,
): boolean =>
  Arr.some(
    config.secrets,
    (secret) =>
      secret.environmentVariable === environmentVariable &&
      (requiredConsumers === undefined ||
        Arr.every(requiredConsumers, (workload) => secret.consumers.includes(workload))),
  );

type StackConfigFailure = Extract<StackConfigValidationResult, { ok: false }>;

const failStack = (field: string, reason: string): StackConfigFailure => ({
  ok: false,
  error: InvalidStackConfig.make({ field, reason }),
});

const validateStack = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const targets = Arr.filter(targetedBootstraps, ({ flag }) => Boolean(config[flag]));
  const blobDriver = config.blobDriver ?? "gcs";
  // Report the first invalid field before checking bootstrap or workload requirements.
  const invalid =
    validateProject(config) ??
    validateBootstrapSelection(config, targets) ??
    validateWorkloadSizing(config) ??
    validateServerRevisions(config) ??
    validateObservability(config) ??
    validateDnsZones(config) ??
    validateEdgeDomains(config.edge) ??
    validateMail(config) ??
    validateTurboCache(config) ??
    validateBlobMode(config, blobDriver) ??
    validateEmailMode(config) ??
    validateBotProtectionMode(config) ??
    validatePushMode(config) ??
    validateWebhookMode(config) ??
    validateSecretsKeyring(config) ??
    validateBankMail(config);
  if (invalid !== undefined) return invalid;

  const target = targets[0];
  if (target !== undefined) return validateTargetedBootstrap(config, target);
  if (config.bootstrapFoundation) return undefined;

  return (
    validateCloudflareEdge(config) ??
    validatePushSecrets(config) ??
    validateWebhookSecrets(config) ??
    validateWorkloadSecrets(config) ??
    validateWorkloadStorageAndOrigin(config, blobDriver) ??
    validateRuntime(config)
  );
};

/** Pure synchronous stack validator backing `validateStackConfig` and Tier 1 exhaustive checks. */
export const validateStackConfigSync = (config: KvitbitStackConfig): StackConfigValidationResult =>
  validateStack(config) ?? { ok: true, value: normalizeValidatedConfig(config) };

const validateProject = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (Str.trim(config.projectId).length === 0) {
    return failStack("projectId", "must be non-empty");
  }
  if (!digitsOnlyPattern.test(config.projectNumber)) {
    return failStack("projectNumber", "must be a numeric GCP project number");
  }
  if (!Str.startsWith(`${config.region}-`)(config.zone)) {
    return failStack("zone", `zone '${config.zone}' must be inside region '${config.region}'`);
  }
  return undefined;
};

const targetedBootstraps = [
  {
    flag: "bootstrapFeedbackSecret",
    enable: "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
    binding: "KVITBIT_FEEDBACK_GITHUB_TOKEN",
    consumers: undefined,
  },
  {
    flag: "bootstrapAltchaSecret",
    enable: "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
    binding: "ALTCHA_HMAC_KEY",
    consumers: ["server"],
  },
  {
    flag: "bootstrapResendSecret",
    enable: "KVITBIT_ENABLE_RESEND_SECRET",
    binding: "RESEND_API_KEY",
    consumers: undefined,
  },
  {
    flag: "bootstrapTurboCacheSecret",
    enable: "KVITBIT_ENABLE_TURBO_CACHE",
    binding: "TURBO_TOKEN",
    consumers: undefined,
  },
  {
    flag: "bootstrapMobileSigningKeySecret",
    enable: "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
    binding: "KVITBIT_MOBILE_UPDATES_SIGNING_KEY",
    consumers: ["server"],
  },
] as const;

const validateBootstrapSelection = (
  config: KvitbitStackConfig,
  targets: ReadonlyArray<(typeof targetedBootstraps)[number]>,
): StackConfigFailure | undefined => {
  const active = targets.length + Number(Boolean(config.bootstrapFoundation));
  if (active > 1) {
    return failStack(
      targets.at(-1)?.flag ?? "bootstrapFeedbackSecret",
      "cannot combine bootstrapFoundation, bootstrapFeedbackSecret, bootstrapAltchaSecret, bootstrapResendSecret, bootstrapTurboCacheSecret, and bootstrapMobileSigningKeySecret",
    );
  }
  return undefined;
};

const validateTargetedBootstrap = (
  config: KvitbitStackConfig,
  target: (typeof targetedBootstraps)[number],
): StackConfigFailure | undefined =>
  hasSecret(config, target.binding, target.consumers)
    ? undefined
    : failStack(target.enable, `${target.flag} requires the ${target.binding} secret binding`);

const validateWorkloadSizing = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (!(config.bootstrapFoundation || DIGEST_PATTERN.test(config.imageDigest))) {
    return failStack(
      "imageDigest",
      `must be an immutable sha256 digest (got '${config.imageDigest}')`,
    );
  }
  if (!Number.isInteger(config.runnerCount) || config.runnerCount < 1 || config.runnerCount > 10) {
    return failStack("runnerCount", "must be an integer between 1 and 10");
  }
  if (config.runnerPort !== 34431) {
    return failStack("runnerPort", "must be 34431 per settled Effect Cluster runner contract");
  }
  if (
    !Number.isInteger(config.serverMinInstances) ||
    config.serverMinInstances < 0 ||
    !Number.isInteger(config.serverMaxInstances) ||
    config.serverMaxInstances < Math.max(1, config.serverMinInstances)
  ) {
    return failStack("serverMaxInstances", "must be >= max(1, serverMinInstances)");
  }
  return undefined;
};

const validateServerRevisions = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const { serverRevision, serverActiveRevision, serverStagedRevision } = config;
  const prefix = `${resourceNames(config).serverServiceId}-`;
  for (const revision of [serverRevision, serverActiveRevision, serverStagedRevision]) {
    if (
      revision !== undefined &&
      (!Str.startsWith(prefix)(revision) ||
        revision.length > 63 ||
        !SERVER_REVISION_PATTERN.test(revision))
    ) {
      return failStack("serverRevision", `must be a Cloud Run revision starting with ${prefix}`);
    }
  }
  if (
    serverStagedRevision !== undefined &&
    (serverActiveRevision === undefined ||
      serverStagedRevision === serverActiveRevision ||
      serverStagedRevision !== serverRevision)
  ) {
    return failStack(
      "serverStagedRevision",
      "must match the template revision and differ from the active revision",
    );
  }
  return undefined;
};

const validateObservability = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.alertEmail !== undefined && !EMAIL_ADDRESS_PATTERN.test(config.alertEmail)) {
    return failStack("KVITBIT_ALERT_EMAIL", "must be a single email address");
  }
  if (
    config.posthogKey !== undefined &&
    (!Str.startsWith("phc_")(config.posthogKey) ||
      validateStackConfigSyncPattern.test(config.posthogKey))
  ) {
    return failStack("KVITBIT_POSTHOG_KEY", "must start with phc_ and contain no whitespace");
  }
  if (config.posthogHost !== undefined && !isValidPosthogHost(config.posthogHost)) {
    return failStack(
      "KVITBIT_POSTHOG_HOST",
      "must be a valid HTTPS URL without a query, fragment, or credentials",
    );
  }
  return undefined;
};

const validateDnsZones = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  for (const domain of config.dnsZones) {
    if (!isValidDomain(domain)) {
      return failStack("KVITBIT_DNS_ZONES", `invalid domain '${domain}'`);
    }
    if (config.edge !== undefined && !config.bootstrapFoundation && `www.${domain}`.length > 253) {
      return failStack("KVITBIT_DNS_ZONES", `'www.${domain}' exceeds the DNS name length limit`);
    }
  }
  return undefined;
};

const validateEdgeDomains = (
  edge: KvitbitEdgeConfig | undefined,
): StackConfigFailure | undefined => {
  if (edge === undefined) return undefined;
  if (edge.enableHttps && edge.domains.length === 0) {
    return failStack("edge.domains", "HTTPS edge requires at least one domain");
  }
  for (const domain of edge.domains) {
    if (!isValidDomain(domain)) {
      return failStack("edge.domains", `invalid domain '${domain}'`);
    }
  }
  return undefined;
};

const validateMailDomain = (
  mail: KvitbitMailConfig,
  dnsZones: ReadonlyArray<string>,
): StackConfigFailure | undefined => {
  if (!DOMAIN_PATTERN.test(mail.domain)) {
    return failStack("KVITBIT_MAIL_DOMAIN", `invalid domain '${mail.domain}'`);
  }
  if (!dnsZones.includes(mail.domain)) {
    return failStack(
      "KVITBIT_MAIL_DOMAIN",
      `domain '${mail.domain}' must be included in KVITBIT_DNS_ZONES`,
    );
  }
  if (!(DOMAIN_PATTERN.test(mail.mxHost) && Str.endsWith(`.${mail.domain}`)(mail.mxHost))) {
    return failStack(
      "KVITBIT_MAIL_MX_HOST",
      `MX host '${mail.mxHost}' must be a subdomain of '${mail.domain}'`,
    );
  }
  return undefined;
};

const validateMailAddresses = (mail: KvitbitMailConfig): StackConfigFailure | undefined => {
  if (!EMAIL_PATTERN.test(mail.forwardTo)) {
    return failStack("KVITBIT_MAIL_FORWARD_TO", `invalid forwarding email '${mail.forwardTo}'`);
  }
  if (Str.endsWith(`@${mail.domain}`)(mail.forwardTo)) {
    return failStack(
      "KVITBIT_MAIL_FORWARD_TO",
      `forwarding target '${mail.forwardTo}' must not be on '${mail.domain}' (prevents forwarding loop)`,
    );
  }
  if (
    !(EMAIL_PATTERN.test(mail.forwardFrom) && Str.endsWith(`@${mail.domain}`)(mail.forwardFrom))
  ) {
    return failStack(
      "KVITBIT_MAIL_FORWARD_FROM",
      `forwardFrom '${mail.forwardFrom}' must be an address on '${mail.domain}'`,
    );
  }
  return undefined;
};

const validateMailAliases = (mail: KvitbitMailConfig): StackConfigFailure | undefined => {
  if (mail.aliases.length === 0) {
    return failStack(
      "KVITBIT_MAIL_ALIASES",
      "must list at least one explicit local-part alias (catch-all is not allowed)",
    );
  }
  const forwardFromLocal = Str.slice(
    0,
    Option.getOrElse(Str.indexOf("@")(mail.forwardFrom), () => -1),
  )(mail.forwardFrom);
  for (const alias of mail.aliases) {
    if (!ALIAS_LOCAL_PATTERN.test(alias)) {
      return failStack("KVITBIT_MAIL_ALIASES", `invalid alias local-part '${alias}'`);
    }
    if (alias === forwardFromLocal) {
      return failStack(
        "KVITBIT_MAIL_ALIASES",
        `alias '${alias}' must not match forwardFrom local-part '${forwardFromLocal}'`,
      );
    }
  }
  return undefined;
};

const validateMailRelay = (
  mail: KvitbitMailConfig,
  config: KvitbitStackConfig,
): StackConfigFailure | undefined => {
  if (!Str.startsWith(`${mail.region}-`)(mail.zone)) {
    return failStack(
      "KVITBIT_MAIL_ZONE",
      `zone '${mail.zone}' must be inside region '${mail.region}'`,
    );
  }
  if (!CIDR_PATTERN.test(mail.cidr) || mail.cidr === config.runnerCidr) {
    return failStack("KVITBIT_MAIL_CIDR", `invalid or conflicting CIDR '${mail.cidr}'`);
  }
  if (mail.resendSendMx !== undefined && !MX_RRDATA_PATTERN.test(mail.resendSendMx)) {
    return failStack(
      "KVITBIT_MAIL_RESEND_SEND_MX",
      `expected '<priority> <hostname>' (got '${mail.resendSendMx}')`,
    );
  }
  if (mail.relayMode === "resend" && !hasSecret(config, "RESEND_API_KEY")) {
    return failStack(
      "mail.relayMode",
      "relayMode 'resend' requires KVITBIT_ENABLE_RESEND_SECRET=true",
    );
  }
  return undefined;
};

const validateSecretsKeyring = (config: KvitbitStackConfig): StackConfigFailure | undefined =>
  hasSecret(config, "KVITBIT_SECRETS_KEYS") && config.secretsActiveKid === undefined
    ? failStack(
        "secretsActiveKid",
        "KVITBIT_SECRETS_ACTIVE_KID must be set when the KVITBIT_SECRETS_KEYS secret is enabled",
      )
    : undefined;

const validateBankMail = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const hasDomain = config.bankMailDomain !== undefined;
  const hasWebhookSecret = hasSecret(config, "KVITBIT_BANK_MAIL_WEBHOOK_SECRET");
  if (!(hasDomain || hasWebhookSecret)) return undefined;
  if (!hasDomain) {
    return failStack(
      "bankMailDomain",
      "KVITBIT_BANK_MAIL_DOMAIN must be set when KVITBIT_BANK_MAIL_WEBHOOK_SECRET is enabled",
    );
  }
  if (!isValidDomain(config.bankMailDomain)) {
    return failStack("KVITBIT_BANK_MAIL_DOMAIN", `invalid domain '${config.bankMailDomain}'`);
  }
  if (!hasSecret(config, "KVITBIT_BANK_MAIL_WEBHOOK_SECRET", ["server"])) {
    return failStack(
      "secrets",
      "KVITBIT_BANK_MAIL_DOMAIN requires the KVITBIT_BANK_MAIL_WEBHOOK_SECRET secret binding for server",
    );
  }
  if (hasSecret(config, "KVITBIT_BANK_MAIL_WEBHOOK_SECRET", ["runner"])) {
    return failStack(
      "secrets",
      "KVITBIT_BANK_MAIL_WEBHOOK_SECRET must not be exposed to runner workloads",
    );
  }
  return undefined;
};

const validateMail = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const { mail } = config;
  if (mail === undefined) return undefined;
  return (
    validateMailDomain(mail, config.dnsZones) ??
    validateMailAddresses(mail) ??
    validateMailAliases(mail) ??
    validateMailRelay(mail, config)
  );
};

const validateTurboCache = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const { turboCache } = config;
  if (turboCache === undefined) return undefined;
  if (Str.trim(turboCache.bucket).length === 0) {
    return failStack("KVITBIT_TURBO_CACHE_BUCKET", "must be non-empty");
  }
  if (Str.trim(turboCache.image).length === 0) {
    return failStack("KVITBIT_TURBO_CACHE_IMAGE", "must be non-empty");
  }
  if (!Number.isInteger(turboCache.ttlDays) || turboCache.ttlDays < 1 || turboCache.ttlDays > 365) {
    return failStack("KVITBIT_TURBO_CACHE_TTL_DAYS", "must be an integer between 1 and 365");
  }
  if (
    !Number.isInteger(turboCache.maxInstances) ||
    turboCache.maxInstances < 1 ||
    turboCache.maxInstances > 20
  ) {
    return failStack("KVITBIT_TURBO_CACHE_MAX_INSTANCES", "must be an integer between 1 and 20");
  }
  if (!hasSecret(config, "TURBO_TOKEN")) {
    return failStack("turboCache", "requires the TURBO_TOKEN secret binding");
  }
  return undefined;
};

const validateBlobMode = (
  config: KvitbitStackConfig,
  blobDriver: BlobDriver,
): StackConfigFailure | undefined => {
  if (!isBlobDriver(blobDriver)) {
    return failStack("blobDriver", `must be 'gcs' or 'local' (got '${String(blobDriver)}')`);
  }
  if (config.stage === "prod" && blobDriver !== "gcs") {
    return failStack(
      "blobDriver",
      `non-production blob driver '${blobDriver}' is forbidden when stage='prod'`,
    );
  }
  return undefined;
};

const validateEmailMode = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.emailMode === undefined) return undefined;
  if (!isEmailMode(config.emailMode)) {
    return failStack("emailMode", `invalid email mode '${String(config.emailMode)}'`);
  }
  if (config.emailMode === "disabled") {
    return failStack(
      "emailMode",
      "emailMode='disabled' is forbidden; configure a real email provider or capture/console in staging",
    );
  }
  if (config.stage === "prod" && !isProdEmailMode(config.emailMode)) {
    return failStack(
      "emailMode",
      `non-production email mode '${config.emailMode}' is forbidden when stage='prod'`,
    );
  }
  return undefined;
};

const validateBotProtectionMode = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.botProtectionMode === undefined) return undefined;
  if (!isBotProtectionMode(config.botProtectionMode)) {
    return failStack(
      "botProtectionMode",
      `invalid bot protection mode '${String(config.botProtectionMode)}'`,
    );
  }
  if (config.botProtectionMode === "disabled") {
    return failStack(
      "botProtectionMode",
      "botProtectionMode='disabled' is forbidden; configure ALTCHA_HMAC_KEY or botProtectionMode='none' in staging",
    );
  }
  if (config.stage === "prod" && !isProdBotProtectionMode(config.botProtectionMode)) {
    return failStack(
      "botProtectionMode",
      `non-production bot protection mode '${config.botProtectionMode}' is forbidden when stage='prod'`,
    );
  }
  return undefined;
};

const validatePushMode = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.fcmProjectId !== undefined && Str.trim(config.fcmProjectId).length === 0) {
    return failStack("fcmProjectId", "must be non-empty when set");
  }
  if (config.pushMode === undefined) return undefined;
  if (!isPushMode(config.pushMode)) {
    return failStack("pushMode", `invalid push mode '${String(config.pushMode)}'`);
  }
  if (config.pushMode === "web-push" || config.pushMode === "fcm+web-push") {
    return failStack(
      "pushMode",
      `pushMode='${config.pushMode}' is not wired in Alchemy yet (VAPID secrets are unconfigured)`,
    );
  }
  if (config.stage === "prod" && !isAlchemyProdPushMode(config.pushMode)) {
    return failStack(
      "pushMode",
      `non-production push mode '${config.pushMode}' is forbidden when stage='prod'`,
    );
  }
  return undefined;
};

const validatePushSecrets = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.pushMode !== "fcm") return undefined;
  if (!hasSecret(config, "KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY", ["server", "runner"])) {
    return failStack(
      "secrets",
      "pushMode='fcm' requires KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY secret binding for server and runner",
    );
  }
  return undefined;
};

const validateWebhookMode = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.webhookMode === undefined) return undefined;
  if (!isWebhookMode(config.webhookMode)) {
    return failStack("webhookMode", `invalid webhook mode '${String(config.webhookMode)}'`);
  }
  if (config.stage === "prod" && !isAlchemyProdWebhookMode(config.webhookMode)) {
    return failStack(
      "webhookMode",
      `non-production webhook mode '${config.webhookMode}' is forbidden when stage='prod'`,
    );
  }
  return undefined;
};

const validateWebhookSecrets = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.webhookMode !== "http") return undefined;
  if (!hasSecret(config, "KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY", ["server", "runner"])) {
    return failStack(
      "secrets",
      "webhookMode='http' requires KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY secret binding for server and runner",
    );
  }
  return undefined;
};

const validateCloudflareEdge = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.edge?.provider !== "cloudflare") return undefined;
  const origin = validateOriginUrl(config.appOrigin, { requireHttpsNonLocalhost: true });
  if (!(origin.ok && config.edge.domains.includes(new URL(origin.origin).hostname))) {
    return failStack("appOrigin", "Cloudflare requires an HTTPS APP_ORIGIN on an edge domain");
  }
  if (!hasSecret(config, "KVITBIT_EDGE_ORIGIN_SECRET", ["server"])) {
    return failStack("secrets", "Cloudflare requires KVITBIT_EDGE_ORIGIN_SECRET on the server");
  }
  return undefined;
};

const validateWorkloadSecrets = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (!hasSecret(config, "DATABASE_URL_UNPOOLED", ["server"])) {
    return failStack("secrets", "server workload requires a direct runtime secret for LISTEN");
  }
  if (!hasSecret(config, "DATABASE_URL", ["server"])) {
    return failStack("secrets", "server workload requires DATABASE_URL secret binding");
  }
  if (
    !(
      hasSecret(config, "DATABASE_URL", ["runner"]) ||
      hasSecret(config, "DATABASE_URL_UNPOOLED", ["runner"])
    )
  ) {
    return failStack(
      "secrets",
      "runner workload requires DATABASE_URL or DATABASE_URL_UNPOOLED secret binding",
    );
  }
  if (!hasSecret(config, "BETTER_AUTH_SECRET", ["server", "runner"])) {
    return failStack(
      "secrets",
      "server and runner workloads both require BETTER_AUTH_SECRET secret binding",
    );
  }
  return undefined;
};

const validateWorkloadStorageAndOrigin = (
  config: KvitbitStackConfig,
  blobDriver: BlobDriver,
): StackConfigFailure | undefined => {
  if (blobDriver === "gcs" && Str.trim(config.blobsBucket).length === 0) {
    return failStack("blobsBucket", "must be non-empty when blobDriver='gcs'");
  }
  if (config.stage === "prod" && Str.trim(config.mobileAssetsBucket).length === 0) {
    return failStack("mobileAssetsBucket", "must be non-empty when stage='prod'");
  }

  const originCheck = validateOriginUrl(config.appOrigin, {
    requireHttpsNonLocalhost: config.stage === "prod",
  });
  if (!originCheck.ok) {
    return failStack("appOrigin", originCheck.reason);
  }
  return undefined;
};

const validateProdEmail = (
  config: KvitbitStackConfig,
  hasResend: boolean,
  hasSmtp: boolean,
): StackConfigFailure | undefined => {
  if (!isValidEmailFrom(config.emailFrom)) {
    return failStack(
      "emailFrom",
      "stage='prod' requires an explicit valid emailFrom address (KVITBIT_EMAIL_FROM)",
    );
  }
  if (!(hasResend || hasSmtp)) {
    return failStack(
      "secrets",
      "stage='prod' requires at least one email secret enabled (RESEND_API_KEY and/or KVITBIT_SMTP_URL)",
    );
  }
  return undefined;
};

const validateEmailSecrets = (
  emailMode: EmailMode | undefined,
  hasResend: boolean,
  hasSmtp: boolean,
): StackConfigFailure | undefined => {
  if ((emailMode === "resend" || emailMode === "resend+smtp") && !hasResend) {
    return failStack(
      "secrets",
      `emailMode='${emailMode}' requires the RESEND_API_KEY secret binding`,
    );
  }
  if ((emailMode === "smtp" || emailMode === "resend+smtp") && !hasSmtp) {
    return failStack(
      "secrets",
      `emailMode='${emailMode}' requires the KVITBIT_SMTP_URL secret binding`,
    );
  }
  return undefined;
};

const validateProdEdge = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  if (config.edge === undefined || !config.edge.enableHttps || config.edge.domains.length === 0) {
    return failStack(
      "edge",
      "stage='prod' requires HTTPS edge with at least one domain (KVITBIT_EDGE_DOMAINS)",
    );
  }
  return undefined;
};

const validateProdBotSecret = (hasAltcha: boolean): StackConfigFailure | undefined => {
  if (!hasAltcha) {
    return failStack(
      "secrets",
      "stage='prod' requires the ALTCHA_HMAC_KEY secret binding for server (KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET=true)",
    );
  }
  return undefined;
};

const validateProdGoogleSecrets = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
    if (!hasSecret(config, name, ["server"])) {
      return failStack("secrets", `stage='prod' requires the ${name} secret binding for server`);
    }
  }
  return undefined;
};

const validateStagingRuntime = (
  config: KvitbitStackConfig,
  hasAltcha: boolean,
  hasResend: boolean,
  hasSmtp: boolean,
): StackConfigFailure | undefined => {
  // Staging normal deploy: require ALTCHA_HMAC_KEY unless botProtectionMode='none' is explicitly set,
  // and fail fast unless explicit non-prod emailMode ('capture' | 'console').
  if (config.botProtectionMode !== "none" && !hasAltcha) {
    return failStack(
      "secrets",
      "stage='staging' requires the ALTCHA_HMAC_KEY secret binding for server unless KVITBIT_BOT_PROTECTION_MODE=none is explicitly set",
    );
  }
  const isNonProdEmailMode = config.emailMode === "capture" || config.emailMode === "console";
  if (isNonProdEmailMode) {
    if (config.emailFrom !== undefined && !isValidEmailFrom(config.emailFrom)) {
      return failStack("emailFrom", `invalid emailFrom address '${config.emailFrom}'`);
    }
    return undefined;
  }

  if (!isValidEmailFrom(config.emailFrom)) {
    return failStack(
      "emailFrom",
      "stage='staging' requires an explicit valid emailFrom unless emailMode is 'capture' or 'console'",
    );
  }
  if (config.emailMode === undefined && !hasResend && !hasSmtp) {
    return failStack(
      "secrets",
      "stage='staging' requires RESEND_API_KEY and/or KVITBIT_SMTP_URL unless KVITBIT_EMAIL_MODE=capture or console is explicitly set",
    );
  }
  return validateEmailSecrets(config.emailMode, hasResend, hasSmtp);
};

const validateRuntime = (config: KvitbitStackConfig): StackConfigFailure | undefined => {
  const hasResend = hasSecret(config, "RESEND_API_KEY", ["server", "runner"]);
  const hasSmtp = hasSecret(config, "KVITBIT_SMTP_URL", ["server", "runner"]);
  const hasAltcha = hasSecret(config, "ALTCHA_HMAC_KEY", ["server"]);

  if (config.stage === "prod") {
    return (
      validateProdEdge(config) ??
      validateProdEmail(config, hasResend, hasSmtp) ??
      validateEmailSecrets(config.emailMode, hasResend, hasSmtp) ??
      validateProdBotSecret(hasAltcha) ??
      validateProdGoogleSecrets(config)
    );
  }
  return validateStagingRuntime(config, hasAltcha, hasResend, hasSmtp);
};

export const validateStackConfig = (
  config: KvitbitStackConfig,
): Effect.Effect<KvitbitStackConfig, InvalidStackConfig> =>
  Effect.suspend(() => {
    const result = validateStackConfigSync(config);
    return result.ok ? Effect.succeed(result.value) : Effect.fail(result.error);
  });

const optionalNonEmptyString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(
      Option.flatMap((value) => {
        const trimmed = Str.trim(value);
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
      }),
    ),
    Config.map(Option.getOrUndefined),
  );

const optionalBoolean = (
  name: string,
  defaultValue: boolean,
): Effect.Effect<boolean, Config.ConfigError | InvalidStackConfig> =>
  Effect.gen(function* () {
    const raw = yield* optionalNonEmptyString(name);
    const parsed = parseOptionalBoolean(raw, defaultValue);
    if (!parsed.ok) {
      return yield* InvalidStackConfig.make({
        field: name,
        reason: parsed.reason,
      });
    }
    return parsed.value;
  });

const optionalInt = (
  name: string,
  defaultValue: number,
): Effect.Effect<number, Config.ConfigError | InvalidStackConfig> =>
  Effect.gen(function* () {
    const raw = yield* optionalNonEmptyString(name);
    if (raw === undefined) {
      return defaultValue;
    }
    if (!optionalIntPattern.test(raw)) {
      return yield* InvalidStackConfig.make({
        field: name,
        reason: `expected integer, got '${raw}'`,
      });
    }
    return Number.parseInt(raw, 10);
  });

/**
 * Lossless raw environment snapshot carried alongside Effect's `ConfigProvider` for Alchemy stack
 * loading (`alchemy.run.ts`). Preserves exact key presence (including empty strings alongside
 * longer variable names) and candidate keys across composed sources before Effect normalization.
 */
export class StackEnv extends Context.Service<
  StackEnv,
  Readonly<Record<string, string | undefined>>
>()("@kvitbit/alchemy/config/StackEnv") {}

const mergeStackEnvSourcesImpl = (
  primary: Readonly<Record<string, string | undefined>>,
  fallback: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> => {
  const merged: Record<string, string | undefined> = {};
  const keys = new Set([...EffectRecord.keys(primary), ...EffectRecord.keys(fallback)]);
  for (const key of keys) {
    const primaryValue = primary[key];
    const fallbackValue = fallback[key];
    if (primaryValue !== undefined && primaryValue !== "") {
      merged[key] = primaryValue;
    } else if (fallbackValue !== undefined && fallbackValue !== "") {
      merged[key] = fallbackValue;
    } else if (primaryValue !== undefined) {
      merged[key] = primaryValue;
    } else if (fallbackValue !== undefined) {
      merged[key] = fallbackValue;
    }
  }
  return merged;
};

const mergeStackEnvSources: {
  (
    fallback: Readonly<Record<string, string | undefined>>,
  ): (primary: Readonly<Record<string, string | undefined>>) => Record<string, string | undefined>;
  (
    primary: Readonly<Record<string, string | undefined>>,
    fallback: Readonly<Record<string, string | undefined>>,
  ): Record<string, string | undefined>;
} = Fn.dual(2, mergeStackEnvSourcesImpl);

const definedEnvRecord = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
};

const DOT_ENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

const parseDotEnvRaw = (contents: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const normalized = Str.replace(/\r\n?/gm, "\n")(contents);
  for (const match of Str.matchAll(DOT_ENV_LINE)(normalized)) {
    const key = match[1];
    if (key === undefined) continue;
    let value = Str.trim(match[2] ?? "");
    const quote = value[0];
    value = Str.replace(/^(['"`])([\s\S]*)\1$/gm, "$2")(value);
    if (quote === '"') {
      value = Str.replace(/\\r/g, "\r")(Str.replace(/\\n/g, "\n")(value));
    }
    out[key] = value;
  }
  return out;
};

export const defaultSecretBindings: {
  (options?: SecretBindingOptions): (stage: KvitbitStage) => ReadonlyArray<KvitbitSecretBinding>;
  (stage: KvitbitStage, options?: SecretBindingOptions): ReadonlyArray<KvitbitSecretBinding>;
} = Fn.dual((args) => Predicate.isString(args[0]), defaultSecretBindingsImpl);

const parseEnvFileFlag = (argv: ReadonlyArray<string>): string | undefined => {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--env-file") {
      const next = argv[i + 1];
      if (next !== undefined && next.length > 0) return next;
    } else if (arg !== undefined && Str.startsWith("--env-file=")(arg)) {
      const value = Str.slice("--env-file=".length)(arg);
      if (value.length > 0) return value;
    }
  }
  return undefined;
};

/**
 * Reads the raw environment keys matching Alchemy CLI's precedence (`--env-file` > shell, or
 * shell > `.env`) without modifying Effect's `ConfigProvider`.
 */
export const readAlchemyRawEnv = Effect.fn("Alchemy.readRawEnv")(function* ({
  argv,
  env,
  cwd,
}: {
  readonly argv: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const envFile = parseEnvFileFlag(argv);
  const absolute = path.resolve(cwd, envFile ?? ".env");
  const exists = yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return { ...env };

  const contents = yield* fs.readFileString(absolute);
  const fileValues = parseDotEnvRaw(contents);
  return envFile === undefined
    ? mergeStackEnvSources(env, fileValues)
    : mergeStackEnvSources(fileValues, env);
});

export const makeStackEnvLayer = (
  env: Readonly<Record<string, string | undefined>>,
): Layer.Layer<StackEnv> =>
  ConfigProvider.fromEnv({ env: definedEnvRecord(env) }).pipe(
    ConfigProvider.layer,
    Layer.merge(Layer.succeed(StackEnv, env)),
  );

const composeStackEnvLayersImpl = (
  primary: Readonly<Record<string, string | undefined>>,
  fallback: Readonly<Record<string, string | undefined>>,
): Layer.Layer<StackEnv> => {
  const merged = mergeStackEnvSources(primary, fallback);
  return ConfigProvider.fromEnv({ env: definedEnvRecord(merged) }).pipe(
    ConfigProvider.layer,
    Layer.merge(Layer.succeed(StackEnv, merged)),
  );
};

export const composeStackEnvLayers: {
  (
    fallback: Readonly<Record<string, string | undefined>>,
  ): (primary: Readonly<Record<string, string | undefined>>) => Layer.Layer<StackEnv>;
  (
    primary: Readonly<Record<string, string | undefined>>,
    fallback: Readonly<Record<string, string | undefined>>,
  ): Layer.Layer<StackEnv>;
} = Fn.dual(2, composeStackEnvLayersImpl);

const MAX_ARRAY_DIRECT_SCAN = 4096;

const FORBIDDEN_PROVIDER_PROBE_PATHS: ReadonlyArray<ReadonlyArray<string>> = [
  [],
  ["KVITBIT", "DISABLE"],
  ["KVITBIT", "PREVIEW"],
  ["KVITBIT", "PREVIEW", "DISABLE"],
  ["KVITBIT", "ALLOW", "LOCAL"],
  ["KVITBIT", "ALLOW", "LOCAL", "BLOBS"],
];

type ProviderPath = ReadonlyArray<string | number>;
type ProviderEntry = readonly [string, string];

const collectKvitbitProviderSubtree = (
  provider: ConfigProvider.ConfigProvider,
  path: ProviderPath,
  visited: Set<string>,
): Effect.Effect<Array<ProviderEntry>, Config.ConfigError> =>
  Effect.gen(function* () {
    const pathKey = Arr.join(Arr.map(path, String), "\0");
    if (visited.has(pathKey)) return [];
    visited.add(pathKey);

    const node = yield* loadProviderNode(provider, path);
    if (node === undefined) return [];

    const entries = providerValueEntry(path, node.value);
    if (node._tag === "Record") {
      return [...entries, ...(yield* collectProviderRecord(provider, path, visited, node.keys))];
    }
    if (node._tag === "Array") {
      entries.push(...(yield* collectProviderArray(provider, path, visited, node.length)));
    }
    return entries;
  });

const loadProviderNode = (provider: ConfigProvider.ConfigProvider, path: ProviderPath) =>
  provider.load(path).pipe(Effect.mapError((error) => new Config.ConfigError(error)));

const providerEnvName = (path: ProviderPath) => Arr.join(Arr.map(path, String), "_");

const providerValueEntry = (path: ProviderPath, value: string | undefined): Array<ProviderEntry> =>
  value === undefined || path.length === 0 ? [] : [[providerEnvName(path), value]];

const collectProviderRecord = Effect.fn("Alchemy.collectProviderRecord")(function* (
  provider: ConfigProvider.ConfigProvider,
  path: ProviderPath,
  visited: Set<string>,
  keys: Iterable<string>,
) {
  const entries: Array<ProviderEntry> = [];
  for (const key of keys) {
    if (path.length === 0 && key !== "KVITBIT" && !Str.startsWith("KVITBIT_")(key)) {
      continue;
    }
    const child = [...path, key];
    const nested = yield* collectKvitbitProviderSubtree(provider, child, visited);
    entries.push(...nested);
    if (nested.length === 0) {
      entries.push(...(yield* collectUnresolvedOptOut(provider, child)));
    }
  }
  return entries;
});

const collectUnresolvedOptOut = Effect.fn("Alchemy.collectUnresolvedOptOut")(function* (
  provider: ConfigProvider.ConfigProvider,
  path: ProviderPath,
): Effect.fn.Return<Array<ProviderEntry>, Config.ConfigError> {
  const name = providerEnvName(path);
  if (isForbiddenOptOutPrefixKey(name)) return [[name, ""]];
  if (
    name === "KVITBIT_ALLOW_LOCAL_BLOBS" &&
    (yield* loadProviderNode(provider, path)) === undefined
  ) {
    return [[name, ""]];
  }
  return [];
});

const collectProviderArray = Effect.fn("Alchemy.collectProviderArray")(function* (
  provider: ConfigProvider.ConfigProvider,
  path: ProviderPath,
  visited: Set<string>,
  length: number,
) {
  const entries: Array<ProviderEntry> = [];
  const limit = Math.min(length, MAX_ARRAY_DIRECT_SCAN);
  for (let index = 0; index < limit; index++) {
    const nested = yield* collectKvitbitProviderSubtree(provider, [...path, index], visited);
    entries.push(...nested);
  }
  if (length > 0 && entries.length === 0) {
    const lastName = providerEnvName([...path, length - 1]);
    if (isForbiddenOptOutPrefixKey(lastName)) entries.push([lastName, ""]);
  }
  return entries;
});

const collectKvitbitProviderEnv = (
  provider: ConfigProvider.ConfigProvider,
): Effect.Effect<Array<readonly [string, string]>, Config.ConfigError> =>
  Effect.gen(function* () {
    const visited = new Set<string>();
    const entries: Array<readonly [string, string]> = [];
    for (const rootPath of FORBIDDEN_PROVIDER_PROBE_PATHS) {
      const found = yield* collectKvitbitProviderSubtree(provider, rootPath, visited);
      entries.push(...found);
    }
    return entries;
  });

export const loadStackConfig: Effect.Effect<
  KvitbitStackConfig,
  Config.ConfigError | InvalidStackConfig
> = Effect.gen(function* () {
  const stage = yield* loadDeployStage();
  yield* rejectProviderOptOuts();
  yield* checkStackEnvironment(stage);

  const bootstrap = yield* loadBootstrapFlags();
  const project = yield* loadProjectConfig();
  const sizing = yield* loadWorkloadSizing(bootstrap.bootstrapFoundation);
  const runtime = yield* loadRuntimeModes();
  const integrations = yield* loadIntegrationConfig();
  const network = yield* loadPublicNetwork(
    stage,
    bootstrap.bootstrapFoundation || Arr.some(targetedBootstraps, ({ flag }) => bootstrap[flag]),
  );
  const secrets = yield* loadSecretOptions();
  const buckets = yield* loadStorageBuckets(project.projectId, stage);
  const turboCache = yield* loadTurboCache(secrets.enableTurboCache, project.projectId, stage);
  const mail = yield* loadMailConfig(secrets.enableResend, project.projectId, stage);

  return yield* validateStackConfig({
    stage,
    ...bootstrap,
    ...project,
    artifactRepositoryId: KVITBIT_PROD_DEFAULTS.artifactRepositoryId,
    imageName: KVITBIT_PROD_DEFAULTS.imageName,
    imageDigest: sizing.imageDigest,
    blobDriver: runtime.blobDriver,
    ...buckets,
    runnerCount: sizing.runnerCount,
    runnerMachineType: sizing.runnerMachineType,
    runnerPort: KVITBIT_PROD_DEFAULTS.runnerPort,
    runnerCidr: KVITBIT_PROD_DEFAULTS.runnerCidr,
    serverRevision: yield* optionalNonEmptyString("KVITBIT_SERVER_REVISION"),
    serverActiveRevision: yield* optionalNonEmptyString("KVITBIT_SERVER_ACTIVE_REVISION"),
    serverStagedRevision: yield* optionalNonEmptyString("KVITBIT_SERVER_STAGED_REVISION"),
    manageNeonProject: yield* optionalBoolean("KVITBIT_MANAGE_NEON_PROJECT", false),
    serverMinInstances: sizing.serverMinInstances,
    serverMaxInstances: sizing.serverMaxInstances,
    appOrigin: runtime.appOrigin,
    emailMode: runtime.emailMode,
    emailFrom: runtime.emailFrom,
    botProtectionMode: runtime.botProtectionMode,
    pushMode: runtime.pushMode,
    fcmProjectId: runtime.fcmProjectId,
    webhookMode: runtime.webhookMode,
    alertEmail: integrations.alertEmail,
    posthogKey: integrations.posthogKey,
    posthogHost: integrations.posthogHost,
    trustedProxyHops: network.trustedProxyHops,
    shareKeyVersion: integrations.shareKeyVersion,
    androidAssetlinksSha256: integrations.androidAssetlinksSha256,
    webmcpOriginTrialTokens: integrations.webmcpOriginTrialTokens,
    feedbackGitHubRepo: integrations.feedbackGitHubRepo,
    feedbackOwnerEmails: integrations.feedbackOwnerEmails,
    bankMailDomain: integrations.bankMailDomain,
    secretsActiveKid: integrations.secretsActiveKid,
    secrets: [
      ...defaultSecretBindings(stage, secrets),
      ...network.originSecretBindings,
      ...(runtime.pushMode === "fcm" ? [pushTokenEncryptionKeySecretBinding(stage)] : []),
      ...(runtime.webhookMode === "http" ? [webhookSecretEncryptionKeySecretBinding(stage)] : []),
    ],
    dnsZones: network.dnsZones,
    edge: network.edge,
    ...mail,
    ...turboCache,
  });
});

const loadDeployStage = Effect.fn("Alchemy.loadDeployStage")(function* () {
  const stageRaw = yield* Config.String("KVITBIT_STAGE").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.stage),
  );
  if (stageRaw !== "prod" && stageRaw !== "staging") {
    return yield* InvalidStackConfig.make({
      field: "KVITBIT_STAGE",
      reason: `expected 'prod' or 'staging', got '${stageRaw}'`,
    });
  }
  return stageRaw;
});

const rejectProviderOptOuts = Effect.fn("Alchemy.rejectProviderOptOuts")(function* () {
  const rawEnv = yield* Effect.serviceOption(StackEnv);
  const provider = yield* ConfigProvider.ConfigProvider;
  const kvitbitEntries = yield* collectKvitbitProviderEnv(provider);
  const providerMap: Record<string, string | undefined> = EffectRecord.fromEntries(kvitbitEntries);
  for (const forbidden of FORBIDDEN_OPT_OUT_ENV_VARS) {
    const direct = yield* optionalNonEmptyString(forbidden);
    if (direct !== undefined) {
      providerMap[forbidden] = direct;
    }
  }
  const combinedForbiddenEnv = Option.isSome(rawEnv)
    ? mergeStackEnvSources(providerMap, rawEnv.value)
    : providerMap;
  const forbiddenFlag = findForbiddenOptOutFlag(combinedForbiddenEnv);
  if (forbiddenFlag !== undefined) {
    return yield* InvalidStackConfig.make({
      field: forbiddenFlag,
      reason: `boolean opt-out flag ${forbiddenFlag} is forbidden; use typed mode variables in staging only`,
    });
  }
});

const checkStackEnvironment = Effect.fn("Alchemy.checkStackEnvironment")(function* (
  stage: KvitbitStage,
) {
  const kvitbitEnvRaw = yield* optionalNonEmptyString("KVITBIT_ENV");
  const expectedKvitbitEnv = stage === "prod" ? "production" : "staging";
  if (kvitbitEnvRaw !== undefined && kvitbitEnvRaw !== expectedKvitbitEnv) {
    return yield* InvalidStackConfig.make({
      field: "KVITBIT_ENV",
      reason: `KVITBIT_ENV='${kvitbitEnvRaw}' conflicts with KVITBIT_STAGE='${stage}' (expected '${expectedKvitbitEnv}')`,
    });
  }
});

const loadBootstrapFlags = Effect.fn("Alchemy.loadBootstrapFlags")(function* () {
  const bootstrapFoundation = yield* optionalBoolean("KVITBIT_BOOTSTRAP_FOUNDATION", false);
  const bootstrapFeedbackSecret = yield* optionalBoolean(
    "KVITBIT_BOOTSTRAP_FEEDBACK_SECRET",
    false,
  );
  const bootstrapAltchaSecret = yield* optionalBoolean("KVITBIT_BOOTSTRAP_ALTCHA_SECRET", false);
  const bootstrapResendSecret = yield* optionalBoolean("KVITBIT_BOOTSTRAP_RESEND_SECRET", false);
  const bootstrapTurboCacheSecret = yield* optionalBoolean(
    "KVITBIT_BOOTSTRAP_TURBO_CACHE_SECRET",
    false,
  );
  const bootstrapMobileSigningKeySecret = yield* optionalBoolean(
    "KVITBIT_BOOTSTRAP_MOBILE_SIGNING_KEY_SECRET",
    false,
  );
  return {
    bootstrapFoundation,
    bootstrapFeedbackSecret,
    bootstrapAltchaSecret,
    bootstrapResendSecret,
    bootstrapTurboCacheSecret,
    bootstrapMobileSigningKeySecret,
  };
});

const loadProjectConfig = Effect.fn("Alchemy.loadProjectConfig")(function* () {
  const projectId = yield* Config.String("KVITBIT_GCP_PROJECT_ID").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.projectId),
  );
  const projectNumber = yield* Config.String("KVITBIT_GCP_PROJECT_NUMBER").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.projectNumber),
  );
  const region = yield* Config.String("KVITBIT_GCP_REGION").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.region),
  );
  const zone = yield* Config.String("KVITBIT_GCP_ZONE").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.zone),
  );
  const stateBucket = yield* Config.String("KVITBIT_ALCHEMY_STATE_BUCKET").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.stateBucket),
  );
  return { projectId, projectNumber, region, zone, stateBucket };
});

const loadWorkloadSizing = Effect.fn("Alchemy.loadWorkloadSizing")(function* (
  bootstrapFoundation: boolean,
) {
  const imageDigest = bootstrapFoundation
    ? ((yield* optionalNonEmptyString("KVITBIT_IMAGE_DIGEST")) ?? "")
    : yield* Config.String("KVITBIT_IMAGE_DIGEST");
  const runnerCount = yield* optionalInt("KVITBIT_RUNNER_COUNT", KVITBIT_PROD_DEFAULTS.runnerCount);
  const runnerMachineType = yield* Config.String("KVITBIT_RUNNER_MACHINE_TYPE").pipe(
    Config.withDefault(KVITBIT_PROD_DEFAULTS.runnerMachineType),
  );
  const serverMinInstances = yield* optionalInt(
    "KVITBIT_SERVER_MIN_INSTANCES",
    KVITBIT_PROD_DEFAULTS.serverMinInstances,
  );
  const serverMaxInstances = yield* optionalInt(
    "KVITBIT_SERVER_MAX_INSTANCES",
    KVITBIT_PROD_DEFAULTS.serverMaxInstances,
  );
  return { imageDigest, runnerCount, runnerMachineType, serverMinInstances, serverMaxInstances };
});

const loadOptionalMode = <T extends string>(
  name: string,
  isValid: (value: string) => value is T,
): Effect.Effect<T | undefined, Config.ConfigError | InvalidStackConfig> =>
  Effect.gen(function* () {
    const raw = yield* optionalNonEmptyString(name);
    if (raw === undefined) return undefined;
    if (!isValid(raw)) {
      return yield* InvalidStackConfig.make({
        field: name,
        reason: `unsupported ${name} '${raw}'`,
      });
    }
    return raw;
  });

const loadRuntimeModes = Effect.fn("Alchemy.loadRuntimeModes")(function* () {
  const appOrigin = yield* optionalNonEmptyString("KVITBIT_APP_ORIGIN");
  const emailFrom = yield* optionalNonEmptyString("KVITBIT_EMAIL_FROM");
  const emailMode = yield* loadOptionalMode("KVITBIT_EMAIL_MODE", isEmailMode);
  const blobDriver: BlobDriver =
    (yield* loadOptionalMode("KVITBIT_BLOB_DRIVER", isBlobDriver)) ?? "gcs";
  const botProtectionMode = yield* loadOptionalMode(
    "KVITBIT_BOT_PROTECTION_MODE",
    isBotProtectionMode,
  );
  const pushMode = yield* loadOptionalMode("KVITBIT_PUSH_MODE", isPushMode);
  const fcmProjectId = yield* optionalNonEmptyString("KVITBIT_FCM_PROJECT_ID");
  const webhookMode = yield* loadOptionalMode("KVITBIT_WEBHOOK_MODE", isWebhookMode);
  return {
    appOrigin,
    emailFrom,
    emailMode,
    blobDriver,
    botProtectionMode,
    pushMode,
    fcmProjectId,
    webhookMode,
  };
});

const loadIntegrationConfig = Effect.fn("Alchemy.loadIntegrationConfig")(function* () {
  const alertEmail = yield* optionalNonEmptyString("KVITBIT_ALERT_EMAIL");
  const posthogKey = yield* optionalNonEmptyString("KVITBIT_POSTHOG_KEY");
  const posthogHost = yield* optionalNonEmptyString("KVITBIT_POSTHOG_HOST");
  const androidAssetlinksSha256 = yield* optionalNonEmptyString(
    "KVITBIT_ANDROID_ASSETLINKS_SHA256",
  );
  const feedbackGitHubRepo = yield* optionalNonEmptyString("KVITBIT_FEEDBACK_GITHUB_REPO");
  const webmcpOriginTrialTokens = yield* optionalNonEmptyString("WEBMCP_ORIGIN_TRIAL_TOKENS");
  const feedbackOwnerEmails = yield* optionalNonEmptyString("KVITBIT_FEEDBACK_OWNER_EMAILS");
  const shareKeyVersion = yield* optionalInt(
    "KVITBIT_SHARE_KEY_VERSION",
    KVITBIT_PROD_DEFAULTS.shareKeyVersion,
  );
  const secretsActiveKid = yield* optionalNonEmptyString("KVITBIT_SECRETS_ACTIVE_KID");
  const bankMailDomainRaw = yield* optionalNonEmptyString("KVITBIT_BANK_MAIL_DOMAIN");
  const bankMailDomain =
    bankMailDomainRaw === undefined ? undefined : Str.toLowerCase(bankMailDomainRaw);
  return {
    secretsActiveKid,
    bankMailDomain,
    alertEmail,
    posthogKey,
    posthogHost,
    androidAssetlinksSha256,
    webmcpOriginTrialTokens,
    feedbackGitHubRepo,
    feedbackOwnerEmails,
    shareKeyVersion,
  };
});

const loadPublicNetwork = Effect.fn("Alchemy.loadPublicNetwork")(function* (
  stage: KvitbitStage,
  bootstrapFoundation: boolean,
) {
  const provider = (yield* optionalNonEmptyString("KVITBIT_EDGE_PROVIDER")) ?? "gcp";
  if (provider !== "gcp" && provider !== "cloudflare") {
    return yield* InvalidStackConfig.make({
      field: "KVITBIT_EDGE_PROVIDER",
      reason: "expected gcp or cloudflare",
    });
  }
  const edgeDomainsRaw = yield* optionalNonEmptyString("KVITBIT_EDGE_DOMAINS");
  const edgeDomains = parseCsvDomainList(edgeDomainsRaw);
  if (provider === "cloudflare" && !bootstrapFoundation && edgeDomains.length === 0) {
    return yield* InvalidStackConfig.make({
      field: "KVITBIT_EDGE_DOMAINS",
      reason: "Cloudflare requires at least one edge domain",
    });
  }
  const dnsZonesRaw = yield* optionalNonEmptyString("KVITBIT_DNS_ZONES");
  const dnsZones = [
    ...new Set(
      Arr.map(parseCsvDomainList(dnsZonesRaw), (domain) =>
        Str.replace(trailingDotPattern, "")(domain),
      ),
    ),
  ];
  const edgeWafPreview = yield* optionalBoolean("KVITBIT_EDGE_WAF_PREVIEW", false);
  const edgeStaticCdnEnabled = yield* optionalBoolean("KVITBIT_EDGE_STATIC_CDN", true);
  // Default to restricting direct Cloud Run ingress when Cloud Armor edge is enabled.
  const edgeRestrictDirectIngress = yield* optionalBoolean(
    "KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS",
    true,
  );

  const edge: KvitbitEdgeConfig | undefined =
    edgeDomains.length > 0
      ? {
          provider: provider === "cloudflare" ? provider : undefined,
          domains: edgeDomains,
          enableHttps: true,
          staticCdnEnabled: edgeStaticCdnEnabled,
          wafPreview: edgeWafPreview,
          authRateLimitPerMinute: 60,
          restrictDirectIngress: provider === "gcp" && edgeRestrictDirectIngress,
        }
      : undefined;

  const trustedProxyHops = yield* optionalInt(
    "KVITBIT_TRUSTED_PROXY_HOPS",
    edge !== undefined && provider === "gcp" ? 2 : 1,
  );
  const originSecretBindings = provider === "cloudflare" ? [edgeOriginSecretBinding(stage)] : [];
  return { dnsZones, edge, trustedProxyHops, originSecretBindings };
});

const loadSecretOptions = Effect.fn("Alchemy.loadSecretOptions")(function* () {
  const enableResend = yield* optionalBoolean("KVITBIT_ENABLE_RESEND_SECRET", false);
  const enableSmtp = yield* optionalBoolean("KVITBIT_ENABLE_SMTP_SECRET", false);
  const enableMobileSigningKey = yield* optionalBoolean(
    "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
    false,
  );
  const enableFeedbackGitHubToken = yield* optionalBoolean(
    "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
    false,
  );
  const enableAltchaHmacKey = yield* optionalBoolean(
    "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
    false,
  );
  const enableTurboCache = yield* optionalBoolean("KVITBIT_ENABLE_TURBO_CACHE", false);
  const enableSecretsKeys = yield* optionalBoolean("KVITBIT_ENABLE_SECRETS_KEYS_SECRET", false);
  const enableBankMailWebhookSecret = yield* optionalBoolean(
    "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
    false,
  );
  const enableGitHubOAuth = yield* optionalBoolean("KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS", false);
  const enableGitLabOAuth = yield* optionalBoolean("KVITBIT_ENABLE_GITLAB_OAUTH_SECRETS", false);
  const enableChatGptOAuth = yield* optionalBoolean("KVITBIT_ENABLE_CHATGPT_OAUTH_SECRETS", false);
  return {
    enableSecretsKeys,
    enableBankMailWebhookSecret,
    enableResend,
    enableSmtp,
    enableMobileSigningKey,
    enableFeedbackGitHubToken,
    enableAltchaHmacKey,
    enableTurboCache,
    enableGitHubOAuth,
    enableGitLabOAuth,
    enableChatGptOAuth,
  };
});

const loadStorageBuckets = Effect.fn("Alchemy.loadStorageBuckets")(function* (
  projectId: string,
  stage: KvitbitStage,
) {
  const blobsBucket = yield* Config.String("KVITBIT_BLOB_BUCKET").pipe(
    Config.withDefault(`${projectId}-blobs-${stage}`),
  );
  const mobileAssetsBucket = yield* Config.String("KVITBIT_MOBILE_STORAGE_BUCKET").pipe(
    Config.withDefault(`${projectId}-mobile-${stage}`),
  );
  return { blobsBucket, mobileAssetsBucket };
});

const loadTurboCache = Effect.fn("Alchemy.loadTurboCache")(function* (
  enabled: boolean,
  projectId: string,
  stage: KvitbitStage,
) {
  if (!enabled) return {};
  const turboCache: KvitbitTurboCacheConfig = {
    bucket:
      (yield* optionalNonEmptyString("KVITBIT_TURBO_CACHE_BUCKET")) ??
      `${projectId}-turbo-cache-${stage}`,
    image:
      (yield* optionalNonEmptyString("KVITBIT_TURBO_CACHE_IMAGE")) ??
      KVITBIT_TURBO_CACHE_DEFAULTS.image,
    ttlDays: yield* optionalInt(
      "KVITBIT_TURBO_CACHE_TTL_DAYS",
      KVITBIT_TURBO_CACHE_DEFAULTS.ttlDays,
    ),
    maxInstances: yield* optionalInt(
      "KVITBIT_TURBO_CACHE_MAX_INSTANCES",
      KVITBIT_TURBO_CACHE_DEFAULTS.maxInstances,
    ),
  };
  return { turboCache };
});

const loadMailConfig = Effect.fn("Alchemy.loadMailConfig")(function* (
  enableResend: boolean,
  projectId: string,
  stage: KvitbitStage,
) {
  const mailDomainRaw = yield* optionalNonEmptyString("KVITBIT_MAIL_DOMAIN");
  if (mailDomainRaw === undefined) return {};
  const domain = Str.replace(trailingDotPattern, "")(Str.toLowerCase(mailDomainRaw));
  const forwarding = yield* loadMailForwarding(domain);
  const placement = yield* loadMailPlacement(projectId, stage);
  const mail: KvitbitMailConfig = {
    domain,
    ...forwarding,
    ...placement,
    relayMode: enableResend ? "resend" : "archive-only",
    ...(yield* loadMailDnsRecords()),
  };
  return { mail };
});

const loadMailForwarding = Effect.fn("Alchemy.loadMailForwarding")(function* (mailDomain: string) {
  const mailAliases = yield* optionalNonEmptyString("KVITBIT_MAIL_ALIASES");
  return {
    mxHost: Str.replace(
      trailingDotPattern,
      "",
    )(
      Str.toLowerCase(
        (yield* optionalNonEmptyString("KVITBIT_MAIL_MX_HOST")) ?? `mx.${mailDomain}`,
      ),
    ),
    forwardTo: Str.toLowerCase((yield* optionalNonEmptyString("KVITBIT_MAIL_FORWARD_TO")) ?? ""),
    forwardFrom: Str.toLowerCase(
      (yield* optionalNonEmptyString("KVITBIT_MAIL_FORWARD_FROM")) ?? `forwarder@${mailDomain}`,
    ),
    aliases: [...new Set(parseCsvDomainList(mailAliases))],
  };
});

const loadMailPlacement = Effect.fn("Alchemy.loadMailPlacement")(function* (
  projectId: string,
  stage: KvitbitStage,
) {
  return {
    region: Str.toLowerCase(
      (yield* optionalNonEmptyString("KVITBIT_MAIL_REGION")) ?? KVITBIT_MAIL_DEFAULTS.region,
    ),
    zone: Str.toLowerCase(
      (yield* optionalNonEmptyString("KVITBIT_MAIL_ZONE")) ?? KVITBIT_MAIL_DEFAULTS.zone,
    ),
    cidr: (yield* optionalNonEmptyString("KVITBIT_MAIL_CIDR")) ?? KVITBIT_MAIL_DEFAULTS.cidr,
    archiveBucket:
      (yield* optionalNonEmptyString("KVITBIT_MAIL_ARCHIVE_BUCKET")) ??
      `${projectId}-mail-archive-${stage}`,
  };
});

const loadMailDnsRecords = Effect.fn("Alchemy.loadMailDnsRecords")(function* () {
  return {
    resendDkimTxt: yield* optionalNonEmptyString("KVITBIT_MAIL_RESEND_DKIM_TXT"),
    resendSendMx: yield* optionalNonEmptyString("KVITBIT_MAIL_RESEND_SEND_MX"),
    resendSendSpfTxt: yield* optionalNonEmptyString("KVITBIT_MAIL_RESEND_SEND_SPF_TXT"),
    apexSpfTxt: yield* optionalNonEmptyString("KVITBIT_MAIL_APEX_SPF_TXT"),
    dmarcTxt: yield* optionalNonEmptyString("KVITBIT_MAIL_DMARC_TXT"),
  };
});
