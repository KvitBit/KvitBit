import type { RepositoryProps } from "@alchemy.run/gcp/ArtifactRegistry";
import * as ArtifactRegistry from "@alchemy.run/gcp/ArtifactRegistry";
import type { MemberProps, ServiceAccountProps } from "@alchemy.run/gcp/IAM";
import * as IAM from "@alchemy.run/gcp/IAM";
import type { SecretProps } from "@alchemy.run/gcp/SecretManager";
import * as SecretManager from "@alchemy.run/gcp/SecretManager";
import { ProjectService } from "@alchemy.run/gcp/ServiceUsage";
import type { BucketProps } from "@alchemy.run/gcp/Storage";
import * as Storage from "@alchemy.run/gcp/Storage";
import * as Output from "alchemy/Output";
import { protect } from "alchemy/RemovalPolicy";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import type { KvitbitStackConfig, KvitbitWorkload } from "../config";
import {
  edgeOriginSecretBinding,
  resourceNames,
  secretResourceName,
  serviceAccountEmail,
  stackLabels,
} from "../config";

const CLOUD_MONITORING_API_ID = "CloudMonitoringApi";
/** Google-managed IAM role carrying `cloudmessaging.messages.create` for FCM HTTP v1. */
export const FCM_SEND_ROLE = "roles/firebasecloudmessaging.admin";

export const artifactRepositoryProps = (config: KvitbitStackConfig): RepositoryProps => ({
  repositoryId: config.artifactRepositoryId,
  location: config.region,
  format: "DOCKER",
  description: "Kvitbit container images, deployed by immutable digest.",
  labels: stackLabels(config),
  // Release replay still needs the tagged image digests from its ledger.
  dockerConfig: { immutableTags: true },
  cleanupPolicies: {
    "delete-untagged-older-than-14-days": {
      action: "DELETE",
      condition: { tagState: "UNTAGGED", olderThan: "1209600s" },
    },
    "keep-latest-10": { action: "KEEP", mostRecentVersions: { keepCount: 10 } },
  },
});

export const blobsBucketProps = (config: KvitbitStackConfig): BucketProps => ({
  bucketName: config.blobsBucket,
  location: Str.toUpperCase(config.region),
  storageClass: "STANDARD",
  versioning: true,
  uniformBucketLevelAccess: true,
  forceDestroy: false,
  labels: stackLabels(config),
});

export const mobileAssetsBucketProps = (config: KvitbitStackConfig): BucketProps => ({
  bucketName: config.mobileAssetsBucket,
  location: Str.toUpperCase(config.region),
  storageClass: "STANDARD",
  versioning: true,
  uniformBucketLevelAccess: true,
  forceDestroy: false,
  labels: stackLabels(config),
});

const serverServiceAccountProps = (config: KvitbitStackConfig): ServiceAccountProps => ({
  project: config.projectId,
  accountId: resourceNames(config).serverServiceAccountId,
  displayName: `Kvitbit ${config.stage} Cloud Run server`,
  description: "Least-privilege runtime identity for the Kvitbit Cloud Run HTTP/MCP server.",
});

const runnerServiceAccountProps = (config: KvitbitStackConfig): ServiceAccountProps => ({
  project: config.projectId,
  accountId: resourceNames(config).runnerServiceAccountId,
  displayName: `Kvitbit ${config.stage} Effect Cluster runner`,
  description: "Least-privilege runtime identity for the Kvitbit Compute Engine worker pool.",
});

export const secretDeclarations = (
  config: KvitbitStackConfig,
): ReadonlyArray<{
  readonly id: string;
  readonly secretId: string;
  readonly props: SecretProps;
}> => {
  const seen = new Set<string>();
  const declarations: Array<{
    readonly id: string;
    readonly secretId: string;
    readonly props: SecretProps;
  }> = [];
  for (const secret of config.secrets) {
    if (secret.managedExternally === true || seen.has(secret.secretId)) continue;
    seen.add(secret.secretId);
    declarations.push({
      id: `Secret-${secret.secretId}`,
      secretId: secret.secretId,
      props: {
        secretId: secret.secretId,
        labels: stackLabels(config),
        replication: { automatic: {} },
      },
    });
  }
  return declarations;
};

export interface SecretAccessorGrant {
  readonly id: string;
  readonly secretId: string;
  readonly workload: KvitbitWorkload;
  readonly props: MemberProps;
}

const accessorGrant = (
  config: KvitbitStackConfig,
  secretId: string,
  workload: "server" | "runner",
): SecretAccessorGrant => {
  const names = resourceNames(config);
  const accountId =
    workload === "server" ? names.serverServiceAccountId : names.runnerServiceAccountId;
  return {
    id: `SecretAccess-${secretId}-${workload}`,
    secretId,
    workload,
    props: {
      kind: "secretmanager.secret" as const,
      name: secretResourceName({ projectId: config.projectId, secretId }),
      role: "roles/secretmanager.secretAccessor",
      member: `serviceAccount:${serviceAccountEmail({ projectId: config.projectId, accountId })}`,
    },
  };
};

export const secretAccessorGrants = (
  config: KvitbitStackConfig,
): ReadonlyArray<SecretAccessorGrant> => {
  const seen = new Set<string>();
  const grants: Array<SecretAccessorGrant> = [];
  for (const secret of config.secrets) {
    for (const workload of secret.consumers) {
      if (workload !== "server" && workload !== "runner") continue;
      const key = `${secret.secretId}|${workload}`;
      if (seen.has(key)) continue;
      seen.add(key);
      grants.push(accessorGrant(config, secret.secretId, workload));
    }
  }
  return grants;
};

/**
 * The server's grant on the Cloudflare origin secret. The workload owns it, so an edge cutover
 * creates or retires it under the workload's edge-activation plan gate.
 */
export const edgeOriginSecretGrant = (config: KvitbitStackConfig): SecretAccessorGrant =>
  accessorGrant(config, edgeOriginSecretBinding(config.stage).secretId, "server");

export interface ProjectRoleGrant {
  readonly id: string;
  readonly workload: "server" | "runner";
  readonly props: MemberProps;
}

/** Project-level FCM send grants for Cloud Run (test pushes) and runners (alert dispatch). */
export const fcmSenderGrants = (config: KvitbitStackConfig): ReadonlyArray<ProjectRoleGrant> => {
  if (config.pushMode !== "fcm") return [];
  const names = resourceNames(config);
  const project = config.fcmProjectId ?? config.projectId;
  return [
    {
      id: "ServerFcmSender",
      workload: "server",
      props: {
        kind: "project",
        name: project,
        role: FCM_SEND_ROLE,
        member: `serviceAccount:${serviceAccountEmail({ projectId: config.projectId, accountId: names.serverServiceAccountId })}`,
      },
    },
    {
      id: "RunnerFcmSender",
      workload: "runner",
      props: {
        kind: "project",
        name: project,
        role: FCM_SEND_ROLE,
        member: `serviceAccount:${serviceAccountEmail({ projectId: config.projectId, accountId: names.runnerServiceAccountId })}`,
      },
    },
  ];
};

export const declareFoundation = Effect.fn("KvitbitStack.declareFoundation")(function* (
  config: KvitbitStackConfig,
) {
  const monitoringApi = yield* ProjectService(CLOUD_MONITORING_API_ID, {
    project: config.projectId,
    service: "monitoring.googleapis.com",
  });

  const repository = yield* ArtifactRegistry.Repository(
    "KvitbitImages",
    artifactRepositoryProps(config),
  );
  const blobsBucket = yield* Storage.Bucket("KvitbitBlobs", blobsBucketProps(config)).pipe(
    protect(),
  );
  const mobileAssetsBucket = yield* Storage.Bucket(
    "KvitbitMobileAssets",
    mobileAssetsBucketProps(config),
  ).pipe(protect());

  const serverSa = yield* IAM.ServiceAccount("KvitbitServerSa", serverServiceAccountProps(config));
  const runnerSa = yield* IAM.ServiceAccount("KvitbitRunnerSa", runnerServiceAccountProps(config));
  const storageGrants = yield* declareStorageAndRegistryGrants({
    projectId: config.projectId,
    blobsBucket,
    mobileAssetsBucket,
    repository,
    serverSa,
    runnerSa,
  });

  // The workload owns the edge origin secret's grant, so the foundation never depends on the edge.
  const edgeOrigin = edgeOriginSecretBinding(config.stage).secretId;
  const owned = {
    ...config,
    secrets: Arr.filter(config.secrets, (secret) => secret.secretId !== edgeOrigin),
  };
  const secretResources = yield* declareSecretResources(owned);
  const secrets = yield* declareSecretGrants(owned, secretResources, {
    server: serverSa,
    runner: runnerSa,
  });
  const fcmGrants = yield* declareFcmGrants(config, { server: serverSa, runner: runnerSa });
  const { prefix } = resourceNames(config);

  return {
    monitoringApi,
    repositoryName: repository.name,
    blobsBucketName: blobsBucket.bucketName,
    mobileAssetsBucketName: mobileAssetsBucket.bucketName,
    serverServiceAccountEmail: serverSa.email,
    runnerServiceAccountEmail: runnerSa.email,
    resendSecretName: secretResources.get(`${prefix}-resend-api-key`)?.name,
    turboCacheTokenSecretName: secretResources.get(`${prefix}-turbo-cache-token`)?.name,
    secretGrants: secrets.grants,
    secretResources,
    serverDependencies: [
      ...storageGrants.server,
      ...Arr.map(fcmGrants.server, (grant) => grant.member),
      ...Arr.map(secrets.byWorkload.server, (grant) => grant.member),
    ] as const,
    runnerDependencies: [
      ...storageGrants.runner,
      ...Arr.map(fcmGrants.runner, (grant) => grant.member),
      ...Arr.map(secrets.byWorkload.runner, (grant) => grant.member),
    ] as const,
  };
});

const declareStorageAndRegistryGrants = Effect.fnUntraced(function* ({
  projectId,
  blobsBucket,
  mobileAssetsBucket,
  repository,
  serverSa,
  runnerSa,
}: {
  readonly projectId: string;
  readonly blobsBucket: Storage.Bucket;
  readonly mobileAssetsBucket: Storage.Bucket;
  readonly repository: ArtifactRegistry.Repository;
  readonly serverSa: IAM.ServiceAccount;
  readonly runnerSa: IAM.ServiceAccount;
}) {
  // Least-privilege GCS bucket access (use Output.interpolate to avoid premature Output coercion)
  const serverBlobsAdmin = yield* IAM.Member("ServerBlobsAdmin", {
    kind: "storage.bucket",
    name: blobsBucket.bucketName,
    role: "roles/storage.objectAdmin",
    member: Output.interpolate`serviceAccount:${serverSa.email}`,
  });
  const runnerBlobsAdmin = yield* IAM.Member("RunnerBlobsAdmin", {
    kind: "storage.bucket",
    name: blobsBucket.bucketName,
    role: "roles/storage.objectAdmin",
    member: Output.interpolate`serviceAccount:${runnerSa.email}`,
  });
  const serverMobileAssetsViewer = yield* IAM.Member("ServerMobileAssetsViewer", {
    kind: "storage.bucket",
    name: mobileAssetsBucket.bucketName,
    role: "roles/storage.objectViewer",
    member: Output.interpolate`serviceAccount:${serverSa.email}`,
  });
  // Runner VMs pull the Kvitbit OCI image from Artifact Registry
  const runnerArtifactReader = yield* IAM.Member("RunnerArtifactReader", {
    kind: "artifactregistry.repository",
    name: repository.name,
    role: "roles/artifactregistry.reader",
    member: Output.interpolate`serviceAccount:${runnerSa.email}`,
  });
  // Runner VMs ship structured diagnostic logs directly to Cloud Logging (`entries:write`).
  const runnerLogWriter = yield* IAM.Member("RunnerLogWriter", {
    kind: "project",
    name: projectId,
    role: "roles/logging.logWriter",
    member: Output.interpolate`serviceAccount:${runnerSa.email}`,
  });
  return {
    server: [serverBlobsAdmin.member, serverMobileAssetsViewer.member] as const,
    runner: [runnerBlobsAdmin.member, runnerArtifactReader.member, runnerLogWriter.member] as const,
  };
});

const declareFcmGrants = Effect.fnUntraced(function* (
  config: KvitbitStackConfig,
  accounts: { readonly server: IAM.ServiceAccount; readonly runner: IAM.ServiceAccount },
) {
  const byWorkload = { server: Arr.empty<IAM.Member>(), runner: Arr.empty<IAM.Member>() };
  for (const grant of fcmSenderGrants(config)) {
    const member = yield* IAM.Member(grant.id, {
      ...grant.props,
      member: Output.interpolate`serviceAccount:${accounts[grant.workload].email}`,
    });
    byWorkload[grant.workload].push(member);
  }
  return byWorkload;
});

// Deploy adoption manages derived database versions. Operators populate the other required versions.
const declareSecretResources = Effect.fnUntraced(function* (config: KvitbitStackConfig) {
  const secrets = new Map<string, SecretManager.Secret>();
  for (const decl of secretDeclarations(config)) {
    const secret = yield* SecretManager.Secret(decl.id, decl.props).pipe(protect());
    secrets.set(decl.secretId, secret);
  }
  // Lookup externally-managed secret containers without bringing them under this stack's lifecycle.
  for (const binding of config.secrets) {
    if (binding.managedExternally === true && !secrets.has(binding.secretId)) {
      const secret = SecretManager.Secret.lookup({ secretId: binding.secretId });
      secrets.set(binding.secretId, secret);
    }
  }
  return secrets;
});

const declareSecretGrants = Effect.fnUntraced(function* (
  config: KvitbitStackConfig,
  secrets: ReadonlyMap<string, SecretManager.Secret>,
  accounts: { readonly server: IAM.ServiceAccount; readonly runner: IAM.ServiceAccount },
) {
  const grants = new Map<string, IAM.Member>();
  const byWorkload = { server: Arr.empty<IAM.Member>(), runner: Arr.empty<IAM.Member>() };
  for (const grant of secretAccessorGrants(config)) {
    const workload = grant.workload === "server" ? "server" : "runner";
    const secret = secrets.get(grant.secretId);
    const member = yield* IAM.Member(grant.id, {
      ...grant.props,
      name: secret !== undefined ? secret.name : grant.props.name,
      member: Output.interpolate`serviceAccount:${accounts[workload].email}`,
    });
    grants.set(`${grant.secretId}|${grant.workload}`, member);
    byWorkload[workload].push(member);
  }
  return { grants, byWorkload };
});
