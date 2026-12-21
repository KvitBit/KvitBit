import { describe, expect, test } from "bun:test";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import type { ResourceState } from "alchemy/State";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import {
  declareKvitbitStack,
  KVITBIT_FOUNDATION_STACK_NAME,
  KVITBIT_STACK_NAME,
} from "../src/bootstrap";
import { loadFoundationStackConfig, loadStackConfig } from "../src/config";
import {
  copyFoundationRows,
  dropMovedRows,
  foundationDeployed,
  foundationFqns,
} from "../src/foundation-deploy";
import {
  gateFoundationPlan,
  gateNativeDeploymentPlan,
  type NativeDeploymentPlan,
} from "../src/release/plan-gate";

const DIGEST = `sha256:${Str.repeat(64)("a")}`;
const ENV = {
  KVITBIT_APP_ORIGIN: "https://kvitbit.com",
  KVITBIT_EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
  KVITBIT_EDGE_DOMAINS: "kvitbit.cz, kvitbit.app",
  KVITBIT_ENABLE_RESEND_SECRET: "true",
  KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
  KVITBIT_ENABLE_TURBO_CACHE: "true",
  KVITBIT_ENABLE_SECRETS_KEYS_SECRET: "true",
  KVITBIT_SECRETS_ACTIVE_KID: "k1",
  ALCHEMY_STATE_PASSPHRASE: "test-passphrase",
} as const;

const withEnv = <A, E>(effect: Effect.Effect<A, E>, env: Record<string, string> = {}) =>
  effect.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...ENV, ...env } }))),
  );

const foundationConfig = () => loadFoundationStackConfig.pipe(withEnv, Effect.runPromise);

const workloadFqns = async () => {
  const config = await Effect.runPromise(
    withEnv(loadStackConfig, { KVITBIT_IMAGE_DIGEST: DIGEST }),
  );
  const compiled = await Stack.Stack(
    KVITBIT_STACK_NAME,
    { state: State.inMemoryState(), providers: Layer.empty },
    declareKvitbitStack(config).pipe(Effect.orDie),
  ).pipe(Effect.provideService(Stage, config.stage), Effect.scoped, withEnv, Effect.runPromise);
  return Record.keys(compiled.resources);
};

const row = (
  fqn: string,
  overrides: {
    readonly instanceId?: string;
    readonly status?: "created" | "updated";
    readonly downstream?: Array<string>;
  } = {},
): ResourceState => ({
  kind: "resource",
  resourceType: "GCP.Storage.Bucket",
  namespace: undefined,
  fqn,
  logicalId: fqn,
  instanceId: overrides.instanceId ?? `instance-${fqn}`,
  providerVersion: 1,
  status: overrides.status ?? "created",
  downstream: overrides.downstream ?? [],
  bindings: [],
  props: { name: fqn },
  attr: { name: fqn },
});

const updating = (fqn: string): ResourceState => ({
  kind: "resource",
  resourceType: "GCP.Storage.Bucket",
  namespace: undefined,
  fqn,
  logicalId: fqn,
  instanceId: `instance-${fqn}`,
  providerVersion: 1,
  status: "updating",
  downstream: [],
  bindings: [],
  props: { name: fqn },
  old: { props: { name: fqn }, bindings: [], attr: { name: fqn } },
});

const store = (
  workload: Record<string, ResourceState>,
  foundation: Record<string, ResourceState> = {},
  outputs: Record<string, Record<string, { readonly stage: string }>> = {},
) => {
  const rows = {
    [KVITBIT_STACK_NAME]: { prod: { ...workload } },
    [KVITBIT_FOUNDATION_STACK_NAME]: { prod: { ...foundation } },
  };
  const service = Effect.runSync(State.InMemoryService(rows, outputs));
  return { rows, outputs, service };
};

describe("foundation stack split", () => {
  test("the foundation and workload programs never declare the same FQN", async () => {
    const foundation = await foundationFqns(await foundationConfig()).pipe(Effect.runPromise);
    const workload = new Set(await workloadFqns());
    expect(foundation).toContain("KvitbitImages");
    expect(foundation).toContain("KvitbitServerSa");
    expect(workload.has("KvitbitServer")).toBe(true);
    expect(Arr.filter(foundation, (fqn) => workload.has(fqn))).toEqual([]);
  });

  test("copies settled rows, narrows downstream edges, and leaves workload rows in place", async () => {
    const { rows, service } = store({
      KvitbitServerSa: row("KvitbitServerSa", {
        downstream: ["KvitbitServer", "ServerBlobsAdmin"],
      }),
      ServerBlobsAdmin: row("ServerBlobsAdmin"),
      KvitbitServer: row("KvitbitServer"),
    });
    const fqns = ["KvitbitServerSa", "ServerBlobsAdmin", "KvitbitImages"];

    const copied = await copyFoundationRows(service, "prod", fqns).pipe(Effect.runPromise);

    expect(copied).toEqual(["KvitbitServerSa", "ServerBlobsAdmin"]);
    const moved = rows[KVITBIT_FOUNDATION_STACK_NAME].prod;
    expect(moved["KvitbitServerSa"]?.instanceId).toBe("instance-KvitbitServerSa");
    expect(moved["KvitbitServerSa"]?.downstream).toEqual(["ServerBlobsAdmin"]);
    expect(moved["KvitbitImages"]).toBeUndefined();
    expect(Arr.sort(Record.keys(rows[KVITBIT_STACK_NAME].prod), Order.String)).toEqual([
      "KvitbitServer",
      "KvitbitServerSa",
      "ServerBlobsAdmin",
    ]);
    // A rerun after an interrupted deploy copies nothing new.
    expect(await copyFoundationRows(service, "prod", fqns).pipe(Effect.runPromise)).toEqual([]);
  });

  test("refuses rows that are mid-operation or owned by another instance", async () => {
    const busy = store({
      KvitbitImages: updating("KvitbitImages"),
    });
    await expect(
      copyFoundationRows(busy.service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise),
    ).rejects.toThrow("while its state is 'updating'");

    const conflict = store(
      { KvitbitImages: row("KvitbitImages") },
      { KvitbitImages: row("KvitbitImages", { instanceId: "other" }) },
    );
    await expect(
      copyFoundationRows(conflict.service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise),
    ).rejects.toThrow("different instances of KvitbitImages");
  });

  test("drops moved workload rows only after the foundation deploy recorded its output", async () => {
    const { rows, outputs, service } = store(
      { KvitbitImages: row("KvitbitImages"), KvitbitServer: row("KvitbitServer") },
      { KvitbitImages: row("KvitbitImages", { status: "updated" }) },
    );
    expect(await foundationDeployed(service, "prod").pipe(Effect.runPromise)).toBe(false);
    await expect(
      dropMovedRows(service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise),
    ).rejects.toThrow("Deploy the foundation stack");
    expect(rows[KVITBIT_STACK_NAME].prod["KvitbitImages"]).toBeDefined();

    outputs[KVITBIT_FOUNDATION_STACK_NAME] = { prod: { stage: "prod" } };
    expect(await foundationDeployed(service, "prod").pipe(Effect.runPromise)).toBe(true);
    const dropped = await dropMovedRows(service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise);
    expect(dropped).toEqual(["KvitbitImages"]);
    expect(Record.keys(rows[KVITBIT_STACK_NAME].prod)).toEqual(["KvitbitServer"]);
    expect(await dropMovedRows(service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise)).toEqual(
      [],
    );
  });

  test("keeps a workload row the foundation stack does not own", async () => {
    const { rows, service } = store(
      { KvitbitImages: row("KvitbitImages") },
      { KvitbitImages: row("KvitbitImages", { instanceId: "other" }) },
      { [KVITBIT_FOUNDATION_STACK_NAME]: { prod: { stage: "prod" } } },
    );
    await expect(
      dropMovedRows(service, "prod", ["KvitbitImages"]).pipe(Effect.runPromise),
    ).rejects.toThrow("does not own");
    expect(rows[KVITBIT_STACK_NAME].prod["KvitbitImages"]).toBeDefined();
  });
});

const plan = (params: Partial<NativeDeploymentPlan>): NativeDeploymentPlan => ({
  resources: {},
  deletions: {},
  actionDeletions: {},
  ...params,
});

describe("plan gates", () => {
  test("the foundation gate allows creates and updates only", async () => {
    await gateFoundationPlan(
      plan({
        resources: {
          KvitbitImages: {
            action: "update",
            resource: { Type: "GCP.ArtifactRegistry.Repository" },
          },
          CloudDnsApi: { action: "create", resource: { Type: "GCP.ServiceUsage.ProjectService" } },
        },
      }),
    ).pipe(Effect.runPromise);
    await expect(
      gateFoundationPlan(
        plan({
          resources: {
            KvitbitBlobs: { action: "replace", resource: { Type: "GCP.Storage.Bucket" } },
          },
        }),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("replace or remove a foundation resource");
    await expect(
      gateFoundationPlan(
        plan({ deletions: { KvitbitRunner0: { resource: { Type: "GCP.Compute.Instance" } } } }),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("replace or remove a foundation resource");
  });

  test("deployments may remove the runner's retired pooled database URL grant and nothing near it", async () => {
    const member = { resource: { Type: "GCP.IAM.Member" } };
    await gateNativeDeploymentPlan(
      plan({ deletions: { "SecretAccess-kvitbit-prod-database-url-runner": member } }),
    ).pipe(Effect.runPromise);
    for (const id of [
      "SecretAccess-kvitbit-prod-database-url-server",
      "SecretAccess-kvitbit-prod-runner-database-url-unpooled-runner",
    ]) {
      const exit = Effect.runSyncExit(
        gateNativeDeploymentPlan(plan({ deletions: { [id]: member } })),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }
    await expect(
      gateNativeDeploymentPlan(
        plan({
          deletions: {
            "SecretAccess-kvitbit-prod-database-url-runner": {
              resource: { Type: "GCP.Storage.Bucket" },
            },
          },
        }),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("protected or unrecognized resource");
  });
});
