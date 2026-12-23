import * as Compute from "@alchemy.run/gcp/Compute";
import * as IAM from "@alchemy.run/gcp/IAM";
import * as Run from "@alchemy.run/gcp/Run";
import * as Storage from "@alchemy.run/gcp/Storage";
import { DATABASE_ROLE_ENV_VARS } from "@kvitbit/config-contract";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { COS_STABLE_IMAGE } from "./resources/network";

export const KVITBIT_PREVIEW_STACK_NAME = "KvitbitPreview";
const MAILPIT_IMAGE = "docker.io/axllent/mailpit:v1.24";
const PREVIEW_VPC_NAME = "kvitbit-preview-vpc";
const PREVIEW_SUBNET_NAME = "kvitbit-preview-subnet";
const PREVIEW_RUNNER_TAG = "kvitbit-preview-runner";
const PREVIEW_RUNTIME_SA = "kvitbit-preview-runtime";

export interface PreviewStackConfig {
  readonly previewId: string;
  readonly projectId: string;
  readonly projectNumber: string;
  readonly region: string;
  readonly zone: string;
  readonly stateBucket: string;
  readonly imageRef: string;
  readonly databaseUrl: string;
  readonly runnerDatabaseUrlUnpooled: string;
  readonly betterAuthSecret: string;
  readonly altchaHmacKey: string;
  readonly secretsKeys: string;
  readonly mailpitPassword: string;
  readonly sweepIntervalSeconds: number;
  readonly bankMailDomain?: string | undefined;
  readonly bankMailWebhookSecret?: string | undefined;
}

const previewIdPattern = /^[a-z0-9][a-z0-9-]{1,20}$/;

export const loadPreviewStackConfig: Effect.Effect<PreviewStackConfig, Config.ConfigError> =
  Effect.gen(function* () {
    const previewId = yield* Config.String("KVITBIT_PREVIEW_ID");
    if (!previewIdPattern.test(previewId)) {
      return yield* Effect.die(
        new Error(
          `KVITBIT_PREVIEW_ID '${previewId}' must match ${previewIdPattern.source} (lowercase alphanumeric/hyphen, max 21 chars).`,
        ),
      );
    }
    const projectId = yield* Config.String("GCP_PROJECT_ID").pipe(
      Config.withDefault("kvitbit-preview"),
    );
    const projectNumber = yield* Config.String("GCP_PROJECT_NUMBER");
    const region = yield* Config.String("GCP_REGION").pipe(Config.withDefault("europe-west3"));
    const zone = yield* Config.String("GCP_ZONE").pipe(Config.withDefault("europe-west3-a"));
    const stateBucket = yield* Config.String("ALCHEMY_STATE_BUCKET").pipe(
      Config.withDefault("alchemy-state-kvitbit-preview"),
    );
    const imageRef = yield* Config.String("KVITBIT_PREVIEW_IMAGE_REF");
    const databaseUrl = yield* Config.option(Config.String(DATABASE_ROLE_ENV_VARS.APP_POOL)).pipe(
      Effect.flatMap((primary) =>
        Option.isSome(primary) ? Effect.succeed(primary.value) : Config.String("DATABASE_URL"),
      ),
    );
    const runnerDatabaseUrlUnpooled = yield* Config.option(
      Config.String(DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT),
    ).pipe(
      Effect.flatMap((primary) =>
        Option.isSome(primary)
          ? Effect.succeed(primary.value)
          : Config.String("RUNNER_DATABASE_URL_UNPOOLED"),
      ),
    );
    const betterAuthSecret = yield* Config.String("BETTER_AUTH_SECRET");
    const altchaHmacKey = yield* Config.String("ALTCHA_HMAC_KEY");
    const secretsKeys = yield* Config.String("KVITBIT_SECRETS_KEYS");
    const mailpitPassword = yield* Config.String("MAILPIT_UI_PASSWORD");
    const sweepIntervalSeconds = yield* Config.option(
      Config.Int("KVITBIT_PREVIEW_SWEEP_INTERVAL_SECONDS"),
    ).pipe(Effect.map(Option.getOrElse(() => 15)));
    const bankMailDomain = yield* Config.option(Config.String("KVITBIT_BANK_MAIL_DOMAIN")).pipe(
      Effect.map(Option.getOrUndefined),
    );
    const bankMailWebhookSecret = yield* Config.option(
      Config.String("KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
    ).pipe(Effect.map(Option.getOrUndefined));

    return {
      previewId,
      projectId,
      projectNumber,
      region,
      zone,
      stateBucket,
      imageRef,
      databaseUrl,
      runnerDatabaseUrlUnpooled,
      betterAuthSecret,
      altchaHmacKey,
      secretsKeys,
      mailpitPassword,
      sweepIntervalSeconds,
      bankMailDomain,
      bankMailWebhookSecret,
    };
  });

export const previewResourceNames = (config: PreviewStackConfig) => {
  const prefix = `kvitbit-p-${config.previewId}`;
  const serverServiceId = `${prefix}-srv`;
  return {
    prefix,
    blobsBucket: `${prefix}-blobs`,
    runnerInstanceName: `${prefix}-runner`,
    serverServiceId,
    serverOrigin: `https://${serverServiceId}-${config.projectNumber}.${config.region}.run.app`,
    runtimeServiceAccount: `${PREVIEW_RUNTIME_SA}@${config.projectId}.iam.gserviceaccount.com`,
    networkLink: `projects/${config.projectId}/global/networks/${PREVIEW_VPC_NAME}`,
    subnetworkLink: `projects/${config.projectId}/regions/${config.region}/subnetworks/${PREVIEW_SUBNET_NAME}`,
  };
};

const previewLabels = (config: PreviewStackConfig) => ({
  app: "kvitbit",
  env: "preview",
  "preview-id": config.previewId,
  "managed-by": "alchemy",
});

/**
 * Container-Optimized OS startup script for the disposable preview VM:
 * 1. Opens host iptables for Effect Cluster RPC (34431), VPC SMTP (1025), and binds Mailpit HTTP to loopback.
 * 2. Starts Mailpit (`axllent/mailpit`) on `--network host` with Basic Auth (`e2e:<password>`).
 * 3. Authenticates Docker to Artifact Registry and starts `kvitbit worker` (`cluster` mode) pointing at local Mailpit SMTP.
 */
export const buildPreviewRunnerStartupScript = ({
  config,
  blobsBucket,
}: {
  config: PreviewStackConfig;
  blobsBucket: string;
}) => {
  const names = previewResourceNames(config);
  const arHost = `${config.region}-docker.pkg.dev`;
  return `#!/bin/bash
set -euo pipefail

install -d -m 0700 /run/kvitbit
HOST_IP="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/ip)"

# Open COS host firewall for cluster RPC, private SMTP, and authenticated Mailpit HTTP API.
iptables -C INPUT -p tcp -s 10.20.0.0/20 --dport 34431 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp -s 10.20.0.0/20 --dport 34431 -j ACCEPT
iptables -C INPUT -p tcp -s 10.20.0.0/20 --dport 1025 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp -s 10.20.0.0/20 --dport 1025 -j ACCEPT

# Start Mailpit (SMTP sink + authenticated HTTP inspection API)
docker rm -f kvitbit-mailpit 2>/dev/null || true
docker run -d --name kvitbit-mailpit --restart unless-stopped --network host \\
  -e "MP_SMTP_BIND_ADDR=0.0.0.0:1025" \\
  -e "MP_UI_BIND_ADDR=127.0.0.1:8025" \\
  -e "MP_UI_AUTH=e2e:${config.mailpitPassword}" \\
  -e "MP_SMTP_AUTH_ACCEPT_ANY=1" \\
  -e "MP_SMTP_AUTH_ALLOW_INSECURE=1" \\
  -e "MP_MAX_MESSAGES=1000" \\
  "${MAILPIT_IMAGE}"

# Authenticate Docker to Artifact Registry via instance SA token
export DOCKER_CONFIG="/run/kvitbit/docker"
install -d -m 0700 "$DOCKER_CONFIG"
ACCESS_TOKEN="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | sed -n 's/.*"access_token":"\\([^"]*\\)".*/\\1/p')"
printf '%s' "$ACCESS_TOKEN" | docker login -u oauth2accesstoken --password-stdin "https://${arHost}"

cat <<'ENVEOF' > /run/kvitbit/worker.env
NODE_ENV=production
KVITBIT_ENV=preview
KVITBIT_RUNNER_MODE=cluster
KVITBIT_RUNNER_COUNT=1
KVITBIT_EMAIL_MODE=smtp
KVITBIT_SMTP_URL=smtp://127.0.0.1:1025
EMAIL_FROM=Kvitbit Preview <noreply@kvitbit.test>
KVITBIT_BLOB_DRIVER=gcs
KVITBIT_BLOB_BUCKET=${blobsBucket}
KVITBIT_PUSH_MODE=disabled
KVITBIT_WEBHOOK_MODE=capture
KVITBIT_SECRETS_ACTIVE_KID=k1
KVITBIT_SECRETS_KEYS=${config.secretsKeys}
KVITBIT_PREVIEW_SWEEP_INTERVAL_SECONDS=${config.sweepIntervalSeconds}
${config.bankMailDomain !== undefined ? `KVITBIT_BANK_MAIL_DOMAIN=${config.bankMailDomain}\n` : ""}APP_ORIGIN=${names.serverOrigin}
${DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT}=${config.runnerDatabaseUrlUnpooled}
BETTER_AUTH_SECRET=${config.betterAuthSecret}
ENVEOF
printf 'HOST=%s\n' "$HOST_IP" >> /run/kvitbit/worker.env
chmod 0600 /run/kvitbit/worker.env

docker pull "${config.imageRef}"
docker rm -f kvitbit-worker 2>/dev/null || true
docker run -d --name kvitbit-worker --restart unless-stopped --network host \\
  --env-file /run/kvitbit/worker.env \\
  "${config.imageRef}" worker
`;
};

export const declarePreviewStack = Effect.fn("KvitbitPreviewStack.declare")(function* (
  config: PreviewStackConfig,
) {
  const names = previewResourceNames(config);
  const labels = previewLabels(config);

  const blobsBucket = yield* Storage.Bucket("PreviewBlobsBucket", {
    bucketName: names.blobsBucket,
    location: Str.toUpperCase(config.region),
    storageClass: "STANDARD",
    versioning: false,
    uniformBucketLevelAccess: true,
    forceDestroy: true,
    labels,
  });

  const runner = yield* Compute.Instance("PreviewRunner", {
    instanceName: names.runnerInstanceName,
    zone: config.zone,
    machineType: "e2-standard-2",
    description: `Disposable Kvitbit preview E2E runner + Mailpit (${config.previewId}).`,
    labels: { ...labels, workload: "runner" },
    tags: [PREVIEW_RUNNER_TAG],
    sourceImage: COS_STABLE_IMAGE,
    diskSizeGb: 30,
    bootDiskType: "pd-balanced",
    network: names.networkLink,
    subnetwork: names.subnetworkLink,
    associatePublicIp: true,
    automaticRestart: false,
    serviceAccount: names.runtimeServiceAccount,
    oauthScopes: ["https://www.googleapis.com/auth/cloud-platform"],
    metadata: {
      "startup-script": buildPreviewRunnerStartupScript({ config, blobsBucket: names.blobsBucket }),
    },
  });

  const smtpUrl = runner.networkIP.pipe(Output.map((ip) => `smtp://${ip ?? "127.0.0.1"}:1025`));

  const server = yield* Run.Service("PreviewServer", {
    serviceId: names.serverServiceId,
    location: config.region,
    description: `Disposable Kvitbit preview E2E Cloud Run server (${config.previewId}).`,
    labels: { ...labels, workload: "server" },
    ingress: "INGRESS_TRAFFIC_ALL",
    template: {
      serviceAccount: names.runtimeServiceAccount,
      timeout: "300s",
      scaling: {
        minInstanceCount: 1,
        maxInstanceCount: 2,
      },
      vpcAccess: {
        networkInterfaces: [
          {
            network: PREVIEW_VPC_NAME,
            subnetwork: PREVIEW_SUBNET_NAME,
          },
        ],
        egress: "PRIVATE_RANGES_ONLY",
      },
      containers: [
        {
          name: "kvitbit",
          image: config.imageRef,
          args: ["server"],
          ports: [{ containerPort: 8080 }],
          resources: {
            limits: {
              cpu: "2",
              memory: "2Gi",
            },
          },
          env: [
            { name: "NODE_ENV", value: "production" },
            { name: "KVITBIT_ENV", value: "preview" },
            { name: "KVITBIT_RUNNER_MODE", value: "cluster" },
            { name: "KVITBIT_RUNNER_COUNT", value: "1" },
            { name: "KVITBIT_EMAIL_MODE", value: "smtp" },
            { name: "KVITBIT_SMTP_URL", value: smtpUrl },
            { name: "EMAIL_FROM", value: "Kvitbit Preview <noreply@kvitbit.test>" },
            { name: "KVITBIT_BLOB_DRIVER", value: "gcs" },
            { name: "KVITBIT_BLOB_BUCKET", value: blobsBucket.bucketName },
            { name: "KVITBIT_BOT_PROTECTION_MODE", value: "altcha" },
            { name: "KVITBIT_PUSH_MODE", value: "disabled" },
            { name: "KVITBIT_WEBHOOK_MODE", value: "capture" },
            { name: "KVITBIT_SECRETS_ACTIVE_KID", value: "k1" },
            { name: "KVITBIT_SECRETS_KEYS", value: config.secretsKeys },
            { name: "APP_ORIGIN", value: names.serverOrigin },
            { name: DATABASE_ROLE_ENV_VARS.APP_POOL, value: config.databaseUrl },
            {
              name: DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN,
              value: config.runnerDatabaseUrlUnpooled,
            },
            { name: "BETTER_AUTH_SECRET", value: config.betterAuthSecret },
            { name: "ALTCHA_HMAC_KEY", value: config.altchaHmacKey },
            ...(config.bankMailDomain !== undefined && config.bankMailWebhookSecret !== undefined
              ? [
                  { name: "KVITBIT_BANK_MAIL_DOMAIN", value: config.bankMailDomain },
                  {
                    name: "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
                    value: config.bankMailWebhookSecret,
                  },
                ]
              : []),
          ],
          startupProbe: {
            httpGet: { path: "/healthz", port: 8080 },
            periodSeconds: 5,
            timeoutSeconds: 3,
            failureThreshold: 12,
          },
          livenessProbe: {
            httpGet: { path: "/healthz", port: 8080 },
            periodSeconds: 30,
            timeoutSeconds: 5,
            failureThreshold: 3,
          },
        },
      ],
    },
  });

  yield* IAM.Member("PreviewServerPublicInvoker", {
    kind: "run.service",
    name: server.name,
    role: "roles/run.invoker",
    member: "allUsers",
  });

  return {
    previewId: config.previewId,
    serverUrl: server.uri,
    serverOrigin: names.serverOrigin,
    runnerInternalIp: runner.networkIP,
    runnerExternalIp: runner.natIP,
    blobsBucket: blobsBucket.bucketName,
  };
});
