// Plans a Cloudflare -> GCP cutback against state shaped like production after #887: the
// foundation stack holds the origin-secret grant. GCP answers reads only; nothing is applied.
import { describe, expect, test } from "bun:test";
import {
  Credentials,
  GcpEnvironment,
  providers as gcpProviders,
  Providers,
} from "@alchemy.run/gcp";
import * as ArtifactRegistry from "@alchemy.run/gcp/ArtifactRegistry";
import * as IAM from "@alchemy.run/gcp/IAM";
import * as Logging from "@alchemy.run/gcp/Logging";
import * as SecretManager from "@alchemy.run/gcp/SecretManager";
import * as ServiceUsage from "@alchemy.run/gcp/ServiceUsage";
import * as Storage from "@alchemy.run/gcp/Storage";
import * as Alchemist from "alchemy/Alchemist";
import * as Output from "alchemy/Output";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type { ResourceState } from "alchemy/State";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import {
  declareEdgeOriginGrant,
  declareKvitbitFoundationStack,
  declareKvitbitStack,
  KVITBIT_FOUNDATION_STACK_NAME,
  KVITBIT_STACK_NAME,
  workloadEdgeFqns,
} from "../src/bootstrap";
import { type KvitbitStackConfig, loadFoundationStackConfig, loadStackConfig } from "../src/config";
import { handBackWorkloadRows } from "../src/foundation-deploy";
import {
  gateFoundationPlan,
  gateNativeDeploymentPlan,
  type NativeDeploymentPlan,
} from "../src/release/plan-gate";
import { edgeOriginSecretGrant } from "../src/resources/foundation";

const GRANT = "SecretAccess-kvitbit-prod-edge-origin-secret-server";
// Secret Manager returns names with the project number, and the stored grant keeps that form.
const PROJECT_NUMBER = "449188423567";
const SERVER_SA = "kvitbit-prod-server@kvitbit-prod.iam.gserviceaccount.com";
const CUTBACK_ENV = {
  KVITBIT_APP_ORIGIN: "https://kvitbit.com",
  KVITBIT_EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
  KVITBIT_EDGE_PROVIDER: "gcp",
  KVITBIT_EDGE_DOMAINS: "kvitbit.com",
  KVITBIT_DNS_ZONES: "kvitbit.com",
  KVITBIT_ENABLE_RESEND_SECRET: "true",
  KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
  KVITBIT_IMAGE_DIGEST: `sha256:${Str.repeat(64)("a")}`,
  // The serving Worker still receives the origin secret while GCP is staged.
  KVITBIT_EDGE_ORIGIN_SECRET: "test-origin-secret",
} as const;

const withEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: CUTBACK_ENV }))));

const resourceRow = (
  fqn: string,
  resourceType: string,
  props: NonNullable<ResourceState["props"]>,
): ResourceState => ({
  kind: "resource",
  resourceType,
  namespace: undefined,
  fqn,
  logicalId: fqn,
  instanceId: `instance-${fqn}`,
  providerVersion: 1,
  status: "created",
  downstream: [],
  bindings: [],
  props,
  attr: {},
});

type Rows = Record<string, Record<string, Record<string, ResourceState>>>;

/** Production after #887: the foundation stack owns the Cloudflare origin-secret grant. */
const productionRows = (
  config: KvitbitStackConfig,
  extra: Record<string, ResourceState> = {},
): Rows => {
  const grant = edgeOriginSecretGrant(config);
  const props = {
    ...grant.props,
    name: `projects/${PROJECT_NUMBER}/secrets/${grant.secretId}`,
    member: `serviceAccount:${SERVER_SA}`,
  };
  return {
    [KVITBIT_STACK_NAME]: { prod: {} },
    [KVITBIT_FOUNDATION_STACK_NAME]: {
      prod: { [GRANT]: resourceRow(GRANT, "GCP.IAM.Member", props), ...extra },
    },
  };
};

const EXTERNAL_SECRET = /\/secrets\/kvitbit-prod-(?:google-client|edge-origin)/;
const API_PROJECT = /^\/v1\/projects\/[^/]+/;

// Every resource reads as absent except the pre-provisioned secrets the foundation looks up.
const readOnlyGcp = (config: KvitbitStackConfig, writes: Array<string>) => {
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      if (request.method !== "GET") writes.push(`${request.method} ${url.pathname}`);
      const external = EXTERNAL_SECRET.test(url.pathname);
      return HttpClientResponse.fromWeb(
        request,
        external
          ? Response.json({
              name: Str.replace(API_PROJECT, `projects/${PROJECT_NUMBER}`)(url.pathname),
            })
          : Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 }),
      );
    }),
  );
  const accessToken = Redacted.make("test-token");
  const { projectId: project, region } = config;
  return Layer.effect(
    Providers,
    Provider.collection([
      ServiceUsage.ProjectService,
      ArtifactRegistry.Repository,
      Storage.Bucket,
      IAM.ServiceAccount,
      IAM.Member,
      SecretManager.Secret,
      Logging.Exclusion,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ServiceUsage.ProjectServiceProvider(),
        ArtifactRegistry.RepositoryProvider(),
        Storage.BucketProvider(),
        IAM.ServiceAccountProvider(),
        IAM.MemberProvider(),
        SecretManager.SecretProvider(),
        Logging.ExclusionProvider(),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(GcpEnvironment, Effect.succeed({ accessToken, project, region })),
        Layer.succeed(Credentials, Effect.succeed({ accessToken, project })),
        Layer.succeed(HttpClient.HttpClient, client),
      ),
    ),
    Layer.provide(gcpProviders()),
  );
};

const planStack = <A>(
  stack: string,
  config: KvitbitStackConfig,
  rows: Rows,
  program: Effect.Effect<A, never, Providers | Stage>,
) => {
  const writes: Array<string> = [];
  const state = State.inMemoryState(rows);
  return Effect.gen(function* () {
    const compiled = yield* Stack.Stack(
      stack,
      { state, providers: readOnlyGcp(config, writes) },
      program,
    );
    const plan = yield* Plan.make(compiled).pipe(
      Effect.provideContext(compiled.services),
      Effect.provide(state),
    );
    return { plan, writes };
  }).pipe(
    Effect.provideService(Stage, config.stage),
    Effect.provide(Alchemist.layer()),
    Effect.scoped,
    Effect.runPromise,
  );
};

const planFoundation = (config: KvitbitStackConfig, rows: Rows) =>
  planStack(
    KVITBIT_FOUNDATION_STACK_NAME,
    config,
    rows,
    declareKvitbitFoundationStack(config).pipe(Effect.orDie),
  );

const deletions = (plan: Pick<NativeDeploymentPlan, "deletions">) =>
  Arr.filter(Record.keys(plan.deletions), (fqn) => plan.deletions[fqn] !== undefined);

const handBack = (rows: Rows, config: KvitbitStackConfig) =>
  State.InMemoryService(rows).pipe(
    Effect.flatMap((state) => handBackWorkloadRows(state, "prod", workloadEdgeFqns(config))),
    Effect.runPromise,
  );

const compileWorkload = (config: KvitbitStackConfig, servingEdge: KvitbitStackConfig["edge"]) =>
  Stack.Stack(
    KVITBIT_STACK_NAME,
    { state: State.inMemoryState(), providers: Layer.empty },
    declareKvitbitStack(config, servingEdge).pipe(Effect.orDie),
  ).pipe(Effect.provideService(Stage, config.stage), Effect.scoped, withEnv, Effect.runPromise);

describe("Cloudflare -> GCP edge cutback", () => {
  test("the foundation plan removes the grant until the deploy hands its row back", async () => {
    const config = await loadFoundationStackConfig.pipe(withEnv, Effect.runPromise);
    const rows = productionRows(config);

    const blocked = await planFoundation(config, rows);
    expect(deletions(blocked.plan)).toEqual([GRANT]);
    await expect(gateFoundationPlan(blocked.plan).pipe(Effect.runPromise)).rejects.toThrow(
      "replace or remove a foundation resource",
    );

    expect(await handBack(rows, config)).toEqual([GRANT]);
    const { plan, writes } = await planFoundation(config, rows);
    expect(deletions(plan)).toEqual([]);
    await gateFoundationPlan(plan).pipe(Effect.runPromise);
    expect(rows[KVITBIT_STACK_NAME]?.["prod"]?.[GRANT]?.instanceId).toBe(`instance-${GRANT}`);
    expect(writes).toEqual([]);
  });

  test("the foundation gate still refuses a genuine foundation deletion", async () => {
    const config = await loadFoundationStackConfig.pipe(withEnv, Effect.runPromise);
    const retired = "Secret-kvitbit-prod-retired";
    const rows = productionRows(config, {
      [retired]: resourceRow(retired, "GCP.SecretManager.Secret", {
        secretId: "kvitbit-prod-retired",
      }),
    });

    expect(await handBack(rows, config)).toEqual([GRANT]);
    const { plan } = await planFoundation(config, rows);
    expect(deletions(plan)).toEqual([retired]);
    await expect(gateFoundationPlan(plan).pipe(Effect.runPromise)).rejects.toThrow(
      "replace or remove a foundation resource",
    );
  });

  test("the workload declares the grant while Cloudflare serves and drops it at GCP activation", async () => {
    const config = await loadStackConfig.pipe(withEnv, Effect.runPromise);
    const target = Option.getOrThrow(Option.fromNullishOr(config.edge));
    const staged = await compileWorkload(config, { ...target, provider: "cloudflare" });
    expect(staged.resources[GRANT]).toBeDefined();
    // Cloud Run starts a revision that mounts the origin secret only after the grant exists.
    expect(Record.keys(Output.upstreamAny(staged.resources["KvitbitServer"]?.Props))).toContain(
      GRANT,
    );
    expect(staged.resources["CloudDnsApi"]).toBeUndefined();

    const activated = await compileWorkload(config, target);
    expect(activated.resources[GRANT]).toBeUndefined();
    expect(activated.resources["CloudDnsApi"]).toBeDefined();
  });

  test("the handed-back grant plans as a no-op while staged and a gated removal at activation", async () => {
    const config = await loadStackConfig.pipe(withEnv, Effect.runPromise);
    const target = Option.getOrThrow(Option.fromNullishOr(config.edge));
    const rows = productionRows(config);
    await handBack(rows, config);
    const planGrant = (servingEdge: KvitbitStackConfig["edge"]) =>
      planStack(
        KVITBIT_STACK_NAME,
        config,
        rows,
        declareEdgeOriginGrant(config, servingEdge, SERVER_SA).pipe(Effect.orDie),
      );

    const staged = await planGrant({ ...target, provider: "cloudflare" });
    expect(staged.plan.resources[GRANT]?.action).toBe("noop");
    expect(deletions(staged.plan)).toEqual([]);
    await gateNativeDeploymentPlan(staged.plan).pipe(Effect.runPromise);

    const activation = await planGrant(target);
    expect(deletions(activation.plan)).toEqual([GRANT]);
    await gateNativeDeploymentPlan(activation.plan, "gcp").pipe(Effect.runPromise);
    await expect(gateNativeDeploymentPlan(activation.plan).pipe(Effect.runPromise)).rejects.toThrow(
      "protected or unrecognized resource",
    );
    expect([...staged.writes, ...activation.writes]).toEqual([]);
  });
});
