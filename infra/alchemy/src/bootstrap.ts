/**
 * Native Alchemy 2.0 stack split for Kvitbit:
 * - `KvitbitFoundation` (`foundation.run.ts`): Artifact Registry, GCS buckets, service accounts,
 *   Secret Manager containers, IAM grants, the Monitoring API, and token-route log exclusion.
 * - `Kvitbit` (`alchemy.run.ts`): Workload resources (VPC/runners, Cloud Run server, mail
 *   forwarder, turbo cache, monitoring) and every edge resource (GCP or Cloudflare edge, Cloud DNS
 *   API and zones, the origin-secret grant), referencing `KvitbitFoundation` outputs via
 *   Alchemy 2.0's native `Output.stackRef`.
 *
 * Retires the 6 mutually exclusive bootstrap boolean flags, CLI `--include` argv policing, and
 * populated-state guard workarounds.
 */

import * as IAM from "@alchemy.run/gcp/IAM";
import * as SecretManager from "@alchemy.run/gcp/SecretManager";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { Stage } from "alchemy/Stage";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  bankMailWebhookSecretId,
  type KvitbitStackConfig,
  resourceNames,
  secretResourceName,
} from "./config";
import { declareReleaseAdoption } from "./resources/adoption";
import { declareCloudflareDns, declareCloudflareEdge } from "./resources/cloudflare";
import { CLOUD_DNS_API_ID, declareCloudDnsApi, declareKvitbitDns } from "./resources/dns";
import { declareKvitbitEdge, declareTokenRouteLogExclusion } from "./resources/edge";
import { declareFoundation, edgeOriginSecretGrant } from "./resources/foundation";
import { declareMailForwarder } from "./resources/mail";
import { declareMonitoring } from "./resources/monitoring";
import { declareNetworkAndRunners } from "./resources/network";
import { declareServerService } from "./resources/server";
import { declareTurboCache } from "./resources/turbo-cache";

export const KVITBIT_FOUNDATION_STACK_NAME = "KvitbitFoundation";
export const KVITBIT_STACK_NAME = "Kvitbit";

export interface KvitbitFoundationOutputs {
  readonly stage: KvitbitStackConfig["stage"];
  readonly projectId: string;
  readonly region: string;
  readonly repositoryName: string;
  readonly blobsBucketName: string;
  readonly mobileAssetsBucketName: string;
  readonly serverServiceAccountEmail: string;
  readonly runnerServiceAccountEmail: string;
  readonly monitoringApiState: string | undefined;
  readonly resendSecretName: string | undefined;
  readonly turboCacheTokenSecretName: string | undefined;
  readonly bankMailWebhookSecretName: string | undefined;
  readonly secretNames: Readonly<Record<string, string>>;
  readonly tokenRouteExclusion: string;
}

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

const assertStageMatches = Effect.fn("KvitbitStack.assertStageMatches")(function* (
  config: KvitbitStackConfig,
) {
  const stage = yield* Stage;
  if (stage !== config.stage) {
    return yield* StackStageMismatchError.make({
      alchemyStage: stage,
      configStage: config.stage,
    });
  }
});

/**
 * Declares the long-lived Foundation stack (`KvitbitFoundation`): Artifact Registry, GCS buckets,
 * runtime service accounts, Secret Manager containers & IAM grants, GCP APIs, and log exclusions.
 * It is the same for every edge provider; edge resources belong to the workload.
 */
export const declareKvitbitFoundationStack = Effect.fn("declareKvitbitFoundationStack")(function* (
  config: KvitbitStackConfig,
) {
  yield* assertStageMatches(config);

  const foundation = yield* declareFoundation(config);
  const tokenRouteExclusion = yield* declareTokenRouteLogExclusion(config);

  const secretNameEntries: Record<string, Output.Output<string>> = {};
  for (const [secretId, resource] of foundation.secretResources.entries()) {
    secretNameEntries[secretId] = resource.name;
  }

  return {
    stage: config.stage,
    projectId: config.projectId,
    region: config.region,
    repositoryName: foundation.repositoryName,
    blobsBucketName: foundation.blobsBucketName,
    mobileAssetsBucketName: foundation.mobileAssetsBucketName,
    serverServiceAccountEmail: foundation.serverServiceAccountEmail,
    runnerServiceAccountEmail: foundation.runnerServiceAccountEmail,
    monitoringApiState: foundation.monitoringApi.state,
    resendSecretName: foundation.resendSecretName,
    turboCacheTokenSecretName: foundation.turboCacheTokenSecretName,
    bankMailWebhookSecretName: foundation.secretResources.get(bankMailWebhookSecretId(config.stage))
      ?.name,
    secretNames: secretNameEntries,
    tokenRouteExclusion,
  };
});

/**
 * Declares the Workload stack (`Kvitbit`), consuming Foundation outputs through Alchemy 2.0's
 * native `Output.stackRef("KvitbitFoundation", { stage })`.
 */
export const declareKvitbitStack = Effect.fn("declareKvitbitStack")(function* (
  config: KvitbitStackConfig,
  servingEdge = config.edge,
) {
  yield* assertStageMatches(config);

  const foundationRef = yield* Output.stackRef<KvitbitFoundationOutputs>(
    KVITBIT_FOUNDATION_STACK_NAME,
    { stage: config.stage },
  );
  const projectSecretName = makeProjectSecretResolver(config.projectId, foundationRef);
  const secretNameMap = buildWorkloadSecretNameMap(config, projectSecretName);
  const adoption = yield* declareReleaseAdoption(config, secretNameMap);

  const network = yield* declareNetworkAndRunners(config, {
    runnerServiceAccountEmail: foundationRef.pipe(Output.map((f) => f.runnerServiceAccountEmail)),
    blobsBucketName: config.blobsBucket,
    runnerDependencies: [...adoption.secretDependencies],
  });

  const serverServiceAccountEmail = foundationRef.pipe(
    Output.map((f) => f.serverServiceAccountEmail),
  );
  const edgeOriginGrant = yield* declareEdgeOriginGrant(
    config,
    servingEdge,
    serverServiceAccountEmail,
  );
  const server = yield* declareServerService(config, {
    ingressEdge: servingEdge,
    networkName: network.networkName,
    subnetworkName: network.subnetworkName,
    blobsBucketName: config.blobsBucket,
    mobileAssetsBucketName: config.mobileAssetsBucket,
    serverServiceAccountEmail,
    serverDependencies: [
      ...adoption.secretDependencies,
      ...network.networkReadyDependencies,
      ...(edgeOriginGrant === undefined ? [] : [edgeOriginGrant.member]),
    ],
  });

  const mail = yield* declareOptionalMail({
    config,
    networkSelfLink: network.networkSelfLink,
    projectSecretName,
  });
  const turboCache = yield* declareOptionalTurboCache(config, projectSecretName);
  const dnsApiReady =
    servingEdge?.provider === "cloudflare" || config.dnsZones.length === 0
      ? undefined
      : yield* declareCloudDnsApi(config);
  const edgeResult = yield* declareServingEdge({
    config,
    servingEdge,
    server,
    dnsApiReady,
    mailIp: mail?.mailIpAddress,
    resendRecords: adoption.resend?.records,
  });

  yield* declareMonitoring(
    config,
    foundationRef.pipe(Output.map((f) => f.monitoringApiState)),
    server.serviceId,
    edgeResult.edge?.httpsForwardingRule,
  );

  return buildWorkloadOutputs({
    config,
    foundationRef,
    network,
    server,
    edgeResult,
    mail,
    turboCache,
  });
});

const makeProjectSecretResolver =
  (projectId: string, foundationRef: Output.Output<KvitbitFoundationOutputs>) =>
  (secretId: string): Output.Output<string> =>
    foundationRef.pipe(
      Output.map((f) => f.secretNames[secretId] ?? secretResourceName({ projectId, secretId })),
    );

const buildWorkloadSecretNameMap = (
  config: KvitbitStackConfig,
  projectSecretName: (secretId: string) => Output.Output<string>,
): Record<string, Output.Output<string>> => {
  const secretNameMap: Record<string, Output.Output<string>> = {};
  for (const binding of config.secrets) {
    if (secretNameMap[binding.secretId] === undefined) {
      secretNameMap[binding.secretId] = projectSecretName(binding.secretId);
    }
  }
  return secretNameMap;
};

const declareOptionalMail = Effect.fn(function* (params: {
  readonly config: KvitbitStackConfig;
  readonly networkSelfLink: Effect.Success<
    ReturnType<typeof declareNetworkAndRunners>
  >["networkSelfLink"];
  readonly projectSecretName: (secretId: string) => Output.Output<string>;
}) {
  if (params.config.mail === undefined) return;
  const { prefix } = resourceNames(params.config);
  return yield* declareMailForwarder(params.config, params.config.mail, {
    networkSelfLink: params.networkSelfLink,
    resendSecretName:
      params.config.mail.relayMode === "resend"
        ? params.projectSecretName(`${prefix}-resend-api-key`)
        : undefined,
    bankMailWebhookSecretName:
      params.config.bankMailDomain !== undefined
        ? params.projectSecretName(bankMailWebhookSecretId(params.config.stage))
        : undefined,
  });
});

const declareOptionalTurboCache = Effect.fn(function* (
  config: KvitbitStackConfig,
  projectSecretName: (secretId: string) => Output.Output<string>,
) {
  if (config.turboCache === undefined) return;
  const { prefix } = resourceNames(config);
  return yield* declareTurboCache(config, config.turboCache, {
    tokenSecretName: projectSecretName(`${prefix}-turbo-cache-token`),
  });
});

/**
 * The Cloudflare Worker's origin secret is mounted by Cloud Run while either the serving or the
 * target edge is Cloudflare, so a cutback keeps the grant until the GCP edge activates.
 */
export const declareEdgeOriginGrant = Effect.fn(function* (
  config: KvitbitStackConfig,
  servingEdge: KvitbitStackConfig["edge"],
  serverServiceAccountEmail: Input<string>,
) {
  if (config.edge?.provider !== "cloudflare" && servingEdge?.provider !== "cloudflare") return;
  const grant = edgeOriginSecretGrant(config);
  // Keep the props the foundation stored: a changed name or member replaces the grant, and
  // Secret Manager names carry the project number.
  const secret = SecretManager.Secret.lookup({ secretId: grant.secretId });
  return yield* IAM.Member(grant.id, {
    ...grant.props,
    name: secret.name,
    member: Output.interpolate`serviceAccount:${serverServiceAccountEmail}`,
  });
});

/**
 * Workload-owned edge resources that `KvitbitFoundation` state may still hold from when the
 * foundation declared them. `foundation-deploy.ts` hands their rows back before planning.
 */
export const workloadEdgeFqns = (config: KvitbitStackConfig): ReadonlyArray<string> => [
  CLOUD_DNS_API_ID,
  edgeOriginSecretGrant(config).id,
];

const buildWorkloadOutputs = (params: {
  readonly config: KvitbitStackConfig;
  readonly foundationRef: Output.Output<KvitbitFoundationOutputs>;
  readonly network: Effect.Success<ReturnType<typeof declareNetworkAndRunners>>;
  readonly server: Effect.Success<ReturnType<typeof declareServerService>>;
  readonly edgeResult: Effect.Success<ReturnType<typeof declareServingEdge>>;
  readonly mail: Effect.Success<ReturnType<typeof declareOptionalMail>>;
  readonly turboCache: Effect.Success<ReturnType<typeof declareOptionalTurboCache>>;
}) => ({
  stage: params.config.stage,
  projectId: params.config.projectId,
  region: params.config.region,
  repository: params.foundationRef.pipe(Output.map((f) => f.repositoryName)),
  blobsBucket: params.foundationRef.pipe(Output.map((f) => f.blobsBucketName)),
  mobileAssetsBucket: params.foundationRef.pipe(Output.map((f) => f.mobileAssetsBucketName)),
  network: params.network.networkName,
  subnetwork: params.network.subnetworkName,
  runners: Arr.map(params.network.runnerNames, (name) => name),
  runnerConfigSha: params.network.runnerConfigSha,
  serverService: params.server.serviceName,
  serverUri: params.server.serviceUri,
  tokenRouteExclusion: params.foundationRef.pipe(Output.map((f) => f.tokenRouteExclusion)),
  edge: params.edgeResult.edge,
  cloudflareEdge: params.edgeResult.cloudflareEdge,
  ...(params.mail !== undefined && { mail: params.mail }),
  ...(params.turboCache !== undefined && { turboCache: params.turboCache }),
  ...(params.edgeResult.dnsNameServers !== undefined && {
    dnsNameServers: params.edgeResult.dnsNameServers,
  }),
});

const declareServingEdge = Effect.fn(function* ({
  config,
  servingEdge,
  server,
  dnsApiReady,
  mailIp,
  resendRecords,
}: {
  config: KvitbitStackConfig;
  servingEdge: KvitbitStackConfig["edge"];
  server: Effect.Success<ReturnType<typeof declareServerService>>;
  dnsApiReady: Output.Output<string | undefined> | undefined;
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
    dnsApiReady === undefined
      ? undefined
      : yield* declareKvitbitDns(config, dnsApiReady, edge?.edgeIpAddress, mailIp, resendRecords);
  return { edge, dnsNameServers, cloudflareEdge: undefined };
});
