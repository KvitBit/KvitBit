import * as SecretManager from "@alchemy.run/gcp/SecretManager";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  bankMailWebhookSecretId,
  edgeOriginSecretBinding,
  type KvitbitStackConfig,
} from "./config";
import { releaseWorkloadConfig } from "./release/replay-config";
import { declareReleaseAdoption } from "./resources/adoption";
import { declareCloudflareDns, declareCloudflareEdge } from "./resources/cloudflare";
import { declareKvitbitDns } from "./resources/dns";
import { declareKvitbitEdge, declareTokenRouteLogExclusion } from "./resources/edge";
import {
  CLOUD_DNS_API_ID,
  CLOUD_MONITORING_API_ID,
  declareFoundation,
  secretAccessorGrants,
  secretDeclarations,
} from "./resources/foundation";
import { declareMailForwarder } from "./resources/mail";
import { declareMonitoring } from "./resources/monitoring";
import { declareNetworkAndRunners } from "./resources/network";
import { declareServerService } from "./resources/server";
import { declareTurboCache } from "./resources/turbo-cache";

export const KVITBIT_STACK_NAME = "Kvitbit";

export const feedbackSecretFqn = (stage: KvitbitStackConfig["stage"]): string =>
  `Secret-kvitbit-${stage}-feedback-github-token`;

export const altchaSecretFqn = (stage: KvitbitStackConfig["stage"]): string =>
  `Secret-kvitbit-${stage}-altcha-hmac-key`;

export const resendSecretFqn = (stage: KvitbitStackConfig["stage"]): string =>
  `Secret-kvitbit-${stage}-resend-api-key`;

export const turboCacheSecretFqn = (stage: KvitbitStackConfig["stage"]): string =>
  `Secret-kvitbit-${stage}-turbo-cache-token`;

export const mobileSigningKeySecretFqn = (stage: KvitbitStackConfig["stage"]): string =>
  `Secret-kvitbit-${stage}-mobile-updates-signing-key`;

export class BootstrapSelectionError extends Schema.TaggedError<
  BootstrapSelectionError,
  { readonly brand: unique symbol }
>()("BootstrapSelectionError", {
  flagName: Schema.String,
  expectedInclude: Schema.String,
  observedIncludes: Schema.Array(Schema.String),
}) {
  override get message() {
    return (
      `Refusing ${this.flagName}=true without exact resource selection: ` +
      `expected --include ${this.expectedInclude} only (got [${Arr.join(this.observedIncludes, ", ")}]).`
    );
  }
}

/** Extracts every `--include <value>` / `--include=<value>` selector from CLI arguments. */
const parseIncludeArgs = (argv: ReadonlyArray<string>): ReadonlyArray<string> => {
  const includes: Array<string> = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--include") {
      const next = argv[i + 1];
      if (next !== undefined && next.length > 0) {
        includes.push(next);
        i += 1;
      }
    } else if (arg !== undefined && Str.startsWith("--include=")(arg)) {
      const value = Str.slice("--include=".length)(arg);
      if (value.length > 0) {
        includes.push(value);
      }
    }
  }
  return includes;
};

const TARGETED_SECRET_BOOTSTRAPS = [
  {
    isActive: (config: KvitbitStackConfig) => config.bootstrapFeedbackSecret ?? false,
    flagName: "KVITBIT_BOOTSTRAP_FEEDBACK_SECRET",
    fqn: feedbackSecretFqn,
  },
  {
    isActive: (config: KvitbitStackConfig) => config.bootstrapAltchaSecret ?? false,
    flagName: "KVITBIT_BOOTSTRAP_ALTCHA_SECRET",
    fqn: altchaSecretFqn,
  },
  {
    isActive: (config: KvitbitStackConfig) => config.bootstrapResendSecret ?? false,
    flagName: "KVITBIT_BOOTSTRAP_RESEND_SECRET",
    fqn: resendSecretFqn,
  },
  {
    isActive: (config: KvitbitStackConfig) => config.bootstrapTurboCacheSecret ?? false,
    flagName: "KVITBIT_BOOTSTRAP_TURBO_CACHE_SECRET",
    fqn: turboCacheSecretFqn,
  },
  {
    isActive: (config: KvitbitStackConfig) => config.bootstrapMobileSigningKeySecret ?? false,
    flagName: "KVITBIT_BOOTSTRAP_MOBILE_SIGNING_KEY_SECRET",
    fqn: mobileSigningKeySecretFqn,
  },
] as const;

/**
 * Enforces that a targeted secret-bootstrap CLI invocation explicitly selects ONLY the single
 * target secret container.
 */
const assertTargetedSecretSelectionImpl = (
  config: KvitbitStackConfig,
  argv: ReadonlyArray<string>,
): Effect.Effect<void, BootstrapSelectionError> => {
  const entry = Option.getOrUndefined(
    Arr.findFirst(TARGETED_SECRET_BOOTSTRAPS, (item) => item.isActive(config)),
  );
  if (entry === undefined) {
    return Effect.void;
  }
  const expectedInclude = entry.fqn(config.stage);
  const observedIncludes = parseIncludeArgs(argv);
  if (observedIncludes.length !== 1 || observedIncludes[0] !== expectedInclude) {
    return Effect.fail(
      BootstrapSelectionError.make({
        flagName: entry.flagName,
        expectedInclude,
        observedIncludes,
      }),
    );
  }
  return Effect.void;
};

export const assertTargetedSecretSelection: {
  (
    argv: ReadonlyArray<string>,
  ): (config: KvitbitStackConfig) => Effect.Effect<void, BootstrapSelectionError>;
  (
    config: KvitbitStackConfig,
    argv: ReadonlyArray<string>,
  ): Effect.Effect<void, BootstrapSelectionError>;
} = Fn.dual(2, assertTargetedSecretSelectionImpl);

class StackStageMismatchError extends Schema.TaggedError<
  StackStageMismatchError,
  { readonly brand: unique symbol }
>()("StackStageMismatchError", {
  alchemyStage: Schema.String,
  configStage: Schema.Literals(["prod", "staging"]),
}) {
  override get message() {
    return `Alchemy stage '${this.alchemyStage}' must match KVITBIT_STAGE '${this.configStage}'.`;
  }
}

export class BootstrapPopulatedStateError extends Schema.TaggedError<
  BootstrapPopulatedStateError,
  { readonly brand: unique symbol }
>()("BootstrapPopulatedStateError", {
  stackName: Schema.String,
  stage: Schema.String,
  unexpectedResources: Schema.Array(Schema.String),
}) {
  override get message() {
    return (
      `Refusing to run bootstrapFoundation on stack '${this.stackName}' (stage '${this.stage}'): ` +
      `state already contains non-foundation workload resource(s): ${Arr.join(this.unexpectedResources, ", ")}. ` +
      "Running bootstrap against a populated state would plan deletions of live workloads. " +
      "Run a normal full deploy instead."
    );
  }
}

/**
 * Exact set of Alchemy logical resource IDs declared during `bootstrapFoundation` mode.
 * Any persisted resource FQN outside this set indicates a populated production stack
 * where running foundation-only bootstrap would plan destructive workload deletions.
 */
export const foundationResourceIds = (config: KvitbitStackConfig): ReadonlySet<string> => {
  const ids = new Set<string>([
    "KvitbitImages",
    "KvitbitBlobs",
    "KvitbitMobileAssets",
    "KvitbitServerSa",
    "KvitbitRunnerSa",
    "ServerBlobsAdmin",
    "RunnerBlobsAdmin",
    "ServerMobileAssetsViewer",
    "RunnerArtifactReader",
    "EdgeTokenRouteExclusion",
    CLOUD_MONITORING_API_ID,
  ]);

  if (config.dnsZones.length > 0) {
    ids.add(CLOUD_DNS_API_ID);
  }
  for (const decl of secretDeclarations(config)) {
    ids.add(decl.id);
  }
  for (const grant of secretAccessorGrants(config)) {
    ids.add(grant.id);
  }

  return ids;
};

/**
 * Rejects `bootstrapFoundation` before Alchemy can plan or apply if the target
 * stack/stage state already contains any non-foundation workload resources
 * (VPC, runners, Cloud Run server, edge load balancer, etc.).
 */
const assertBootstrapSafeState = (params: {
  readonly stackName: string;
  readonly stage: string;
  readonly allowedFoundationIds: ReadonlySet<string>;
  readonly state: State.StateService;
}): Effect.Effect<
  { readonly existingFoundationResources: ReadonlyArray<string> },
  BootstrapPopulatedStateError | State.StateStoreError
> =>
  Effect.gen(function* () {
    const existingFqns = yield* params.state.list({
      stack: params.stackName,
      stage: params.stage,
    });
    const unexpectedResources = Arr.filter(
      existingFqns,
      (fqn) => !params.allowedFoundationIds.has(fqn),
    ).sort(Order.String);

    if (unexpectedResources.length > 0) {
      return yield* BootstrapPopulatedStateError.make({
        stackName: params.stackName,
        stage: params.stage,
        unexpectedResources,
      });
    }

    return { existingFoundationResources: existingFqns };
  });

/**
 * Shared Kvitbit stack declaration used by both `alchemy.run.ts` and hermetic tests.
 * When `config.bootstrapFoundation` is true, verifies the state store contains zero
 * non-foundation resources before returning foundation-only declarations.
 */
export const declareKvitbitStack = Effect.fn("declareKvitbitStack")(function* (
  config: KvitbitStackConfig,
  servingEdge = config.edge,
) {
  const stage = yield* Stage;
  if (stage !== config.stage) {
    return yield* StackStageMismatchError.make({
      alchemyStage: stage,
      configStage: config.stage,
    });
  }

  const targeted = yield* declareTargetedBootstrapSecret(config);
  if (targeted !== undefined) {
    return targeted;
  }

  if (config.bootstrapFoundation) {
    yield* checkFoundationBootstrap(config);
  }

  // The serving Cloudflare revision can still start instances while GCP is staged.
  const secrets =
    servingEdge?.provider === "cloudflare" && config.edge?.provider !== "cloudflare"
      ? [...config.secrets, edgeOriginSecretBinding(config.stage)]
      : config.secrets;
  const foundation = yield* declareFoundation({ ...config, edge: servingEdge, secrets });
  const tokenRouteExclusion = yield* declareTokenRouteLogExclusion(config);

  if (config.bootstrapFoundation) {
    return {
      stage: config.stage,
      bootstrapFoundation: true as const,
      projectId: config.projectId,
      region: config.region,
      repository: foundation.repositoryName,
      blobsBucket: foundation.blobsBucketName,
      mobileAssetsBucket: foundation.mobileAssetsBucketName,
      tokenRouteExclusion,
    };
  }

  // IAM belongs to the shared foundation. Rolling back a revision must keep
  // its successor's grants while restoring the exact historical container env.
  const workload = yield* releaseWorkloadConfig(config);
  return yield* declareWorkloadStack(workload, foundation, tokenRouteExclusion, servingEdge);
});

const bootstrapSecretBase = (config: KvitbitStackConfig) => ({
  stage: config.stage,
  bootstrapFoundation: false as const,
  projectId: config.projectId,
  region: config.region,
});

const declareTargetedBootstrapSecret = Effect.fn("declareTargetedBootstrapSecret")(function* (
  config: KvitbitStackConfig,
) {
  const base = bootstrapSecretBase(config);
  if (config.bootstrapFeedbackSecret ?? false) {
    const secret = yield* declareBootstrapSecret(
      config,
      feedbackSecretFqn(config.stage),
      "KVITBIT_BOOTSTRAP_FEEDBACK_SECRET",
    );
    return { ...base, bootstrapFeedbackSecret: true as const, feedbackSecretId: secret.secretId };
  }
  if (config.bootstrapAltchaSecret ?? false) {
    const secret = yield* declareBootstrapSecret(
      config,
      altchaSecretFqn(config.stage),
      "KVITBIT_BOOTSTRAP_ALTCHA_SECRET",
    );
    return { ...base, bootstrapAltchaSecret: true as const, altchaSecretId: secret.secretId };
  }
  if (config.bootstrapResendSecret ?? false) {
    const secret = yield* declareBootstrapSecret(
      config,
      resendSecretFqn(config.stage),
      "KVITBIT_BOOTSTRAP_RESEND_SECRET",
    );
    return { ...base, bootstrapResendSecret: true as const, resendSecretId: secret.secretId };
  }
  if (config.bootstrapTurboCacheSecret ?? false) {
    const secret = yield* declareBootstrapSecret(
      config,
      turboCacheSecretFqn(config.stage),
      "KVITBIT_BOOTSTRAP_TURBO_CACHE_SECRET",
    );
    return {
      ...base,
      bootstrapTurboCacheSecret: true as const,
      turboCacheSecretId: secret.secretId,
    };
  }
  if (config.bootstrapMobileSigningKeySecret ?? false) {
    const secret = yield* declareBootstrapSecret(
      config,
      mobileSigningKeySecretFqn(config.stage),
      "KVITBIT_BOOTSTRAP_MOBILE_SIGNING_KEY_SECRET",
    );
    return {
      ...base,
      bootstrapMobileSigningKeySecret: true as const,
      mobileSigningKeySecretId: secret.secretId,
    };
  }
});

const declareBootstrapSecret = Effect.fn("declareBootstrapSecret")(function* (
  config: KvitbitStackConfig,
  targetId: string,
  flagName: string,
) {
  const declaration = Option.getOrUndefined(
    Arr.findFirst(secretDeclarations(config), (decl) => decl.id === targetId),
  );
  if (declaration === undefined) {
    return yield* BootstrapSelectionError.make({
      flagName,
      expectedInclude: targetId,
      observedIncludes: [],
    });
  }
  return yield* SecretManager.Secret(declaration.id, declaration.props).pipe(retain());
});

const checkFoundationBootstrap = Effect.fn("checkFoundationBootstrap")(function* (
  config: KvitbitStackConfig,
) {
  const stage = config.stage;
  // Stack.build supplies State at runtime even though StackServices omits it.
  // Reuse that service so inspection shares the deploy's lease.
  const state = yield* Effect.serviceOption(State.State);
  if (Option.isNone(state)) {
    return yield* BootstrapPopulatedStateError.make({
      stackName: KVITBIT_STACK_NAME,
      stage,
      unexpectedResources: ["<state-inspection-unavailable>"],
    });
  }
  yield* assertBootstrapSafeState({
    stackName: KVITBIT_STACK_NAME,
    stage,
    allowedFoundationIds: foundationResourceIds(config),
    state: yield* state.value,
  });
});

const declareWorkloadStack = Effect.fn("declareWorkloadStack")(function* (
  config: KvitbitStackConfig,
  foundation: Effect.Success<ReturnType<typeof declareFoundation>>,
  tokenRouteExclusion: Effect.Success<ReturnType<typeof declareTokenRouteLogExclusion>>,
  servingEdge: KvitbitStackConfig["edge"],
) {
  const adoption = yield* declareReleaseAdoption(config, foundation.secretResources);
  const network = yield* declareNetworkAndRunners(config, {
    runnerServiceAccountEmail: foundation.runnerServiceAccountEmail,
    blobsBucketName: config.blobsBucket,
    runnerDependencies: [...foundation.runnerDependencies, ...adoption.secretDependencies],
  });

  const server = yield* declareServerService(config, {
    ingressEdge: servingEdge,
    networkName: network.networkName,
    subnetworkName: network.subnetworkName,
    blobsBucketName: config.blobsBucket,
    mobileAssetsBucketName: config.mobileAssetsBucket,
    serverServiceAccountEmail: foundation.serverServiceAccountEmail,
    serverDependencies: [
      ...foundation.serverDependencies,
      ...adoption.secretDependencies,
      ...network.networkReadyDependencies,
    ],
  });

  const mail =
    config.mail === undefined
      ? undefined
      : yield* declareMailForwarder(config, config.mail, {
          networkSelfLink: network.networkSelfLink,
          resendSecretName: foundation.resendSecretName,
          bankMailWebhookSecretName: foundation.secretResources.get(
            bankMailWebhookSecretId(config.stage),
          )?.name,
        });
  const turboCache =
    config.turboCache === undefined
      ? undefined
      : yield* declareTurboCache(config, config.turboCache, {
          tokenSecretName: foundation.turboCacheTokenSecretName,
        });
  const { edge, cloudflareEdge, dnsNameServers } = yield* declareServingEdge({
    config,
    servingEdge,
    server,
    dnsApi: foundation.dnsApi,
    mailIp: mail?.mailIpAddress,
    resendRecords: adoption.resend?.records,
  });
  yield* declareMonitoring(
    config,
    foundation.monitoringApi,
    server.serviceId,
    edge?.httpsForwardingRule,
  );

  const mailFields = mail === undefined ? {} : { mail };
  const turboCacheFields = turboCache === undefined ? {} : { turboCache };
  const dnsNameServersFields = dnsNameServers === undefined ? {} : { dnsNameServers };
  return {
    stage: config.stage,
    bootstrapFoundation: false as const,
    projectId: config.projectId,
    region: config.region,
    repository: foundation.repositoryName,
    blobsBucket: foundation.blobsBucketName,
    mobileAssetsBucket: foundation.mobileAssetsBucketName,
    network: network.networkName,
    subnetwork: network.subnetworkName,
    runners: network.runnerNames,
    runnerConfigSha: network.runnerConfigSha,
    serverService: server.serviceName,
    serverUri: server.serviceUri,
    tokenRouteExclusion,
    edge,
    cloudflareEdge,
    ...mailFields,
    ...turboCacheFields,
    ...dnsNameServersFields,
  };
});

const declareServingEdge = Effect.fn(function* ({
  config,
  servingEdge,
  server,
  dnsApi,
  mailIp,
  resendRecords,
}: {
  config: KvitbitStackConfig;
  servingEdge: KvitbitStackConfig["edge"];
  server: Effect.Success<ReturnType<typeof declareServerService>>;
  dnsApi: Effect.Success<ReturnType<typeof declareFoundation>>["dnsApi"];
  mailIp:
    | NonNullable<Effect.Success<ReturnType<typeof declareMailForwarder>>>["mailIpAddress"]
    | undefined;
  resendRecords:
    | NonNullable<Effect.Success<ReturnType<typeof declareReleaseAdoption>>["resend"]>["records"]
    | undefined;
}) {
  if (servingEdge?.provider === "cloudflare") {
    const cloudflareEdge = yield* declareCloudflareEdge(config, servingEdge, server.serviceUri);
    yield* declareCloudflareDns(config, servingEdge, mailIp, resendRecords);
    return { cloudflareEdge, edge: undefined, dnsNameServers: undefined };
  }
  const edge =
    servingEdge === undefined
      ? undefined
      : yield* declareKvitbitEdge(config, servingEdge, server.serviceId);
  const dnsNameServers =
    dnsApi === undefined
      ? undefined
      : yield* declareKvitbitDns(config, dnsApi, edge?.edgeIpAddress, mailIp, resendRecords);
  return { edge, dnsNameServers, cloudflareEdge: undefined };
});
