import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GCP from "@alchemy.run/gcp";
import * as GitHub from "@alchemy.run/github";
import * as Neon from "@alchemy.run/neon";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  assertTargetedSecretSelection,
  declareKvitbitStack,
  KVITBIT_STACK_NAME,
} from "./src/bootstrap";
import {
  type KvitbitStackConfig,
  loadStackConfig,
  readAlchemyRawEnv,
  StackEnv,
} from "./src/config";
import { BucketLifecycleProvider } from "./src/resources/bucket-lifecycle";
import { CloudflareRuleProvider } from "./src/resources/cloudflare-rule";
import { EdgeBackendServiceProvider } from "./src/resources/edge-backend-service";
import { EdgeSecurityPolicyProvider } from "./src/resources/edge-security-policy";
import {
  AlertPolicyProvider,
  NotificationChannelProvider,
  UptimeCheckProvider,
} from "./src/resources/monitoring-provider";
import { NeonProductionProvider } from "./src/resources/neon";
import { ResendDomainProvider } from "./src/resources/resend";
import { SecretVersionProvider } from "./src/resources/secret-version";
import { encryptedState } from "./src/state-encryption";

// Provide ONLY `StackEnv` (never overwriting Alchemy CLI's `ConfigProvider` from `--env-file` / `.env`)
// so both CLI file overrides and exact shell key presence are preserved for state selection and stack declaration.
export const loadAlchemyStackConfig = loadStackConfig.pipe(
  Effect.provideServiceEffect(
    StackEnv,
    Effect.suspend(() =>
      readAlchemyRawEnv({ argv: process.argv, env: process.env, cwd: process.cwd() }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Config.ConfigError(
            new ConfigProvider.SourceError({
              message: "Unable to read the Alchemy environment file",
              cause,
            }),
          ),
      ),
      Effect.provide(BunServices.layer),
    ),
  ),
  Effect.tap((config) => assertTargetedSecretSelection(config, process.argv)),
);

export const stackConfig = loadAlchemyStackConfig.pipe(Effect.orDie);

const gcsStateLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* stackConfig;
    const state = GCP.state({ bucketName: config.stateBucket });
    const passphrase = yield* Config.option(Config.Redacted("ALCHEMY_STATE_PASSPHRASE"));
    if (Option.isSome(passphrase)) {
      return encryptedState(passphrase.value).pipe(Layer.provide(state));
    }
    if (config.manageNeonProject === true || config.edge?.provider === "cloudflare") {
      return yield* Effect.die("ALCHEMY_STATE_PASSPHRASE is required to manage Neon or Cloudflare");
    }
    return encryptedState().pipe(Layer.provide(state));
  }).pipe(Effect.orDie),
);

/**
 * Pure-Alchemy GCP stack for Kvitbit (zero Terraform).
 *
 * Provisions:
 * 1. Foundation: Artifact Registry, GCS blobs + mobile assets buckets,
 *    least-privilege runtime service accounts, Secret Manager secret containers & accessor grants.
 * 2. Networking & Effect Cluster Runner Pool (#908): custom VPC, private subnet, Cloud Router/NAT,
 *    internal TCP 34431 firewall, and Container-Optimized OS Compute Engine instances running
 *    `docker run --network host <kvitbit image> worker` with Chromium and Secret Manager boot fetch.
 * 3. Cloud Run Server: runs the same Kvitbit OCI image in `server` mode (`KVITBIT_RUNNER_MODE=cluster`)
 *    with Direct VPC egress to the runner pool and `/healthz` probes.
 * 4. Optional Edge (when `KVITBIT_EDGE_DOMAINS` is set, e.g. `kvitbit.cz,kvitbit.app`):
 *    External HTTPS Load Balancer, Serverless NEG, Cloud Armor WAF + auth rate limiting,
 *    Cloud CDN, and managed SSL, or a Cloudflare Worker and proxied Cloudflare DNS.
 * 5. Cloud Monitoring for HTTPS readiness and Cloud Run 5xx rate, with optional email delivery.
 *
 * Safety: `KVITBIT_BOOTSTRAP_FOUNDATION=true` inspects the GCS Alchemy state before planning and
 * hard-fails if any non-foundation workload exists, preventing accidental production deletions.
 */
const declareServingStack = Effect.fn(function* (config: KvitbitStackConfig) {
  const edge = config.edge;
  if (config.serverStagedRevision === undefined || edge === undefined) {
    return yield* declareKvitbitStack(config);
  }
  const servingProvider = yield* Config.option(
    Config.schema(Schema.Literals(["gcp", "cloudflare"]), "KVITBIT_STAGED_SERVING_EDGE_PROVIDER"),
  );
  if (Option.isNone(servingProvider)) return yield* declareKvitbitStack(config);
  const restrictDirectIngress = yield* Config.Boolean(
    "KVITBIT_STAGED_RESTRICT_DIRECT_INGRESS",
  ).pipe(Config.withDefault(true));
  return yield* declareKvitbitStack(config, {
    ...edge,
    provider: servingProvider.value,
    // Keep a GCP candidate tag private even if this starts the cutback outage.
    restrictDirectIngress:
      servingProvider.value === "gcp" ? restrictDirectIngress : edge.restrictDirectIngress,
  });
});

export default Alchemy.Stack(
  KVITBIT_STACK_NAME,
  {
    providers: Layer.mergeAll(
      CloudflareRuleProvider,
      EdgeBackendServiceProvider,
      EdgeSecurityPolicyProvider,
      AlertPolicyProvider,
      NotificationChannelProvider,
      UptimeCheckProvider,
      BucketLifecycleProvider,
      ResendDomainProvider,
      SecretVersionProvider,
    ).pipe(
      Layer.provideMerge(GCP.providers()),
      Layer.provideMerge(Cloudflare.providers()),
      Layer.provideMerge(GitHub.providers()),
      Layer.provideMerge(NeonProductionProvider.pipe(Layer.provideMerge(Neon.providers()))),
    ),
    state: gcsStateLayer,
  },
  stackConfig.pipe(Effect.flatMap(declareServingStack), Effect.orDie),
);
