import { expect, test } from "bun:test";
import {
  Credentials,
  GcpEnvironment,
  providers as gcpProviders,
  Providers,
} from "@alchemy.run/gcp";
import * as Run from "@alchemy.run/gcp/Run";
import * as Alchemist from "alchemy/Alchemist";
import * as Apply from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as Schema from "effect/Schema";
import { imageReference, loadStackConfig, resourceNames } from "../src/config";
import { serverServiceProps } from "../src/resources/server";

const allocation = "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION";
const historic = "kvitbit-prod-server-historic";
const active = "kvitbit-prod-server-current";
const targetTraffic = [{ type: allocation, revision: historic, percent: 100 }];
const configEnv = ConfigProvider.fromEnv({
  env: {
    KVITBIT_IMAGE_DIGEST: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    KVITBIT_APP_ORIGIN: "https://kvitbit.com",
    KVITBIT_EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
    KVITBIT_EDGE_DOMAINS: "kvitbit.cz, kvitbit.app",
    KVITBIT_ENABLE_RESEND_SECRET: "true",
    KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
    KVITBIT_SERVER_REVISION: historic,
  },
});

const reconcileRevision = async (
  mode: "restore" | "staging" | "missing" | "unready" | "wrong image",
) => {
  const baseline = await Effect.runPromise(
    loadStackConfig.pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.orElse(
            ConfigProvider.fromEnv({
              env: {
                KVITBIT_SERVER_ACTIVE_REVISION: mode === "staging" ? active : historic,
                KVITBIT_SERVER_STAGED_REVISION: mode === "staging" ? historic : "",
              },
            }),
            configEnv,
          ),
        ),
      ),
    ),
  );
  const names = resourceNames(baseline);
  const props = serverServiceProps({
    config: baseline,
    deps: {
      networkName: names.networkName,
      subnetworkName: names.subnetworkName,
      blobsBucketName: baseline.blobsBucket,
      mobileAssetsBucketName: baseline.mobileAssetsBucket,
    },
  });

  const { projectId: project, region } = baseline;
  const name = `projects/${project}/locations/${region}/services/${names.serverServiceId}`;
  const image = imageReference(baseline);
  const template = {
    revision: active,
    serviceAccount: props.template?.serviceAccount ?? "",
    containers: [{ name: "kvitbit", image: "current", resources: { cpuIdle: false } }],
  };
  const writes: { mask: string | null; body: unknown }[] = [];
  let revisionReads = 0;
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const reply = (body: Schema.Json, status = 200) =>
        HttpClientResponse.fromWeb(request, Response.json(body, { status }));
      if (url.hostname === "iam.googleapis.com") return reply({ uniqueId: "12345" });
      if (url.pathname === `/v2/${name}/revisions/${historic}`) {
        revisionReads++;
        if (mode === "missing") return reply({ error: { status: "NOT_FOUND" } }, 404);
        return reply({
          conditions: [
            {
              type: "Ready",
              state: mode === "unready" ? "CONDITION_FAILED" : "CONDITION_SUCCEEDED",
            },
          ],
          containers: [
            {
              name: "kvitbit",
              image: mode === "wrong image" ? "other" : image,
              resources: { cpuIdle: false },
              env: [{ name: "KVITBIT_TRUSTED_PROXY_HOPS", value: "2" }],
            },
          ],
        });
      }
      if (url.pathname !== `/v2/${name}`) return reply({}, 400);
      if (request.method === "GET") {
        return reply({
          name,
          labels: {
            "alchemy-stack": "serverrevisionrestoretest",
            "alchemy-stage": "prod",
            "alchemy-id": "kvitbitserver",
          },
          template,
          ingress: "INGRESS_TRAFFIC_ALL",
          traffic: [{ type: allocation, revision: active, percent: 100 }],
          terminalCondition: { state: "CONDITION_SUCCEEDED" },
        });
      }
      if (request.method === "PATCH" && request.body._tag === "Uint8Array") {
        const body: unknown = JSON.parse(new TextDecoder().decode(request.body.body));
        writes.push({ body, mask: url.searchParams.get("updateMask") });
        return reply({ done: true });
      }
      return reply({}, 400);
    }),
  );

  const accessToken = Redacted.make("test-key");
  const providers = Layer.effect(Providers, Provider.collection([Run.Service])).pipe(
    Layer.provide(Run.ServiceProvider()),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(GcpEnvironment, Effect.succeed({ accessToken, project, region })),
        Layer.succeed(Credentials, Effect.succeed({ accessToken, project })),
        Layer.succeed(HttpClient.HttpClient, client),
      ),
    ),
    Layer.provide(gcpProviders()),
  );
  const state = State.inMemoryState();
  const result = await Effect.gen(function* () {
    const compiled = yield* Stack.Stack(
      "ServerRevisionRestoreTest",
      { state, providers },
      Run.Service("KvitbitServer", props),
    );
    return yield* Plan.make(compiled).pipe(
      Effect.flatMap(Apply.apply),
      Effect.provideContext(compiled.services),
      Effect.provide(state),
    );
  }).pipe(
    Effect.provideService(Stage, "prod"),
    Effect.provide(Alchemist.layer()),
    Effect.scoped,
    Effect.runPromiseExit,
  );

  return { result, revisionReads, writes };
};

test("restores traffic to a historic Cloud Run revision without changing its template", async () => {
  const { result, revisionReads, writes } = await reconcileRevision("restore");
  expect(result._tag).toBe("Success");
  expect(revisionReads).toBe(1);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.mask).toBe("labels,description,ingress,traffic");
  expect(writes[0]?.body).toMatchObject({
    ingress: "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER",
    traffic: targetTraffic,
  });
  expect(writes[0]?.body).not.toHaveProperty("template");
});

test("stages a Cloud Run revision with its template and zero traffic", async () => {
  const { result, revisionReads, writes } = await reconcileRevision("staging");
  expect(result._tag).toBe("Success");
  expect(revisionReads).toBe(0);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.mask).toBe("labels,description,ingress,traffic,template");
  expect(writes[0]?.body).toMatchObject({
    template: {
      revision: historic,
      containers: [
        expect.objectContaining({ resources: expect.objectContaining({ cpuIdle: true }) }),
      ],
    },
    traffic: [
      { type: allocation, revision: active, percent: 100 },
      { type: allocation, revision: historic, percent: 0, tag: "candidate" },
    ],
  });
});

test.each(["missing", "unready", "wrong image"] as const)(
  "rejects a historic Cloud Run revision that is %s before changing traffic",
  async (mode) => {
    const { result, revisionReads, writes } = await reconcileRevision(mode);
    expect(result._tag).toBe("Failure");
    expect(revisionReads).toBe(1);
    expect(writes).toEqual([]);
  },
);
