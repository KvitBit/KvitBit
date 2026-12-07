import { expect, test } from "bun:test";
import { Credentials } from "@alchemy.run/gcp";
import * as Apply from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { BucketLifecycleProvider, declareBucketLifecycle } from "../src/resources/bucket-lifecycle";
import { CloudflareRuleProvider, declareCloudflareRule } from "../src/resources/cloudflare-rule";
import { declareResendDomain, ResendDomainProvider } from "../src/resources/resend";
import { declareSecretVersion, SecretVersionProvider } from "../src/resources/secret-version";
import { turboCacheLifecycleJson } from "../src/resources/turbo-cache";

const name = "projects/test/secrets/example";
const version = { name: `${name}/versions/1` };
const domain = { id: "target", name: "example.com" };
const records = [{ record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=example" }];
const lifecycle = { rule: [{ action: { type: "Delete" }, condition: { age: 30 } }] };

test.each(["enabled", "disabled", "lost", "forbidden", "credentials"] as const)(
  "reconciles declarative providers with latest secret version %s",
  async (mode) => {
    let visible = mode === "enabled";
    let lifecycleApplied = false;
    let permitted = mode !== "forbidden";
    let credentialsRestored = mode !== "credentials";
    const writes: string[] = [];
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        const reply = (body: Schema.Json) =>
          HttpClientResponse.fromWeb(request, Response.json(body));
        if (request.method !== "GET") writes.push(`${request.method} ${url.pathname}`);
        if (url.pathname === "/storage/v1/b/cache") {
          if (request.method === "PATCH") lifecycleApplied = true;
          return lifecycleApplied ? reply({ lifecycle }) : reply({});
        }
        if (url.pathname === `/v1/${name}:addVersion`) {
          if (!permitted)
            return HttpClientResponse.fromWeb(request, Response.json({}, { status: 403 }));
          return mode === "lost"
            ? HttpClientResponse.fromWeb(request, Response.json({}, { status: 503 }))
            : reply(version);
        }
        if (url.pathname === `/v1/${name}/versions/latest:access`) {
          if (!visible) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ error: { status: "FAILED_PRECONDITION" } }, { status: 400 }),
            );
          }
          return reply({ ...version, payload: { data: "dmFsdWU=" } });
        }
        if (url.pathname === "/domains") {
          return url.searchParams.get("after") === "first"
            ? reply({ data: [domain], has_more: false })
            : reply({ data: [{ id: "first", name: "other.example" }], has_more: true });
        }
        if (url.pathname === "/domains/target") return reply({ ...domain, records });
        return HttpClientResponse.fromWeb(request, Response.json({}, { status: 500 }));
      }),
    );
    const rows: Record<string, Record<string, Record<string, State.ResourceState>>> = {};
    const state = Layer.succeed(State.State, State.InMemoryService(rows));
    const credentials = Layer.succeed(
      Credentials,
      Effect.suspend(() => {
        const secretRow = Record.get(rows, "CustomProvidersTest").pipe(
          Option.flatMap((stages) => Record.get(stages, "test")),
          Option.flatMap((byFqn) => Record.get(byFqn, "Secret")),
          Option.getOrUndefined,
        );
        if (!credentialsRestored && secretRow?.attr?.["pendingAppend"] !== undefined) {
          return Effect.forkChild(TestClock.adjust("15 seconds")).pipe(
            Effect.andThen(Effect.never),
          );
        }
        return Effect.succeed({ accessToken: Redacted.make("test-key"), project: "test" });
      }),
    );
    const providers = Layer.mergeAll(
      BucketLifecycleProvider,
      SecretVersionProvider,
      ResendDomainProvider,
    ).pipe(
      Layer.provideMerge(Layer.merge(credentials, Layer.succeed(HttpClient.HttpClient, client))),
    );
    const resources = Effect.gen(function* () {
      yield* declareBucketLifecycle("Lifecycle")({
        bucketName: "cache",
        lifecycleJson: turboCacheLifecycleJson(30),
      });
      const secret = yield* declareSecretVersion("Secret")({
        secretName: name,
        value: Redacted.make("value"),
      });
      const resend = yield* declareResendDomain("Resend")({
        name: domain.name,
      });
      return { version: secret.name, records: resend.records };
    });
    const deploy = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const compiled = yield* Stack.Stack(
            "CustomProvidersTest",
            { state, providers },
            resources,
          );
          return yield* Effect.gen(function* () {
            const plan = yield* Plan.make(compiled);
            return yield* Apply.apply(plan);
          }).pipe(Effect.provideContext(compiled.services), Effect.provide(state));
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Stage, "test"),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ RESEND_API_KEY: "test-key" }),
          ),
          Effect.provideService(References.MinimumLogLevel, "Warn"),
          Effect.scoped,
        ),
      );

    const failedWrites: string[] = [];
    const failureMessage = (cause: Error) => {
      failedWrites.push(cause.message);
    };
    if (mode === "lost") {
      await deploy().catch(failureMessage);
      await deploy().catch(failureMessage);
      visible = true;
    }
    if (mode === "forbidden") {
      await deploy().catch(failureMessage);
      permitted = true;
    }
    if (mode === "credentials") {
      await deploy().catch(failureMessage);
      credentialsRestored = true;
    }
    const expectedFailures = {
      enabled: [],
      disabled: [],
      lost: [
        "Secret Manager version request returned 503",
        "Awaiting visibility of a previous Secret Manager version write",
      ],
      forbidden: ["Secret Manager rejected the version write (403)"],
      credentials: ["Secret Manager version request returned no answer"],
    };
    expect(failedWrites).toEqual(expectedFailures[mode]);
    const result = await deploy();
    expect(result).toEqual({ version: version.name, records });
    expect(writes.sort((first, second) => Str.localeCompare(second)(first))).toEqual([
      "PATCH /storage/v1/b/cache",
      ...Array.from(
        { length: mode === "forbidden" ? 2 : Number(mode !== "enabled") },
        () => `POST /v1/${name}:addVersion`,
      ),
    ]);
  },
);

test("Cloudflare rule reconciliation preserves the existing phase and other rules", async () => {
  const unrelated = { id: "another-rule", ref: "another-project" };
  const managed = { id: "owned-rule", ref: "kvitbit_prod_auth_rate_limit" };
  const mutations: string[] = [];
  let installed = false;
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      if (request.method !== "GET") mutations.push(`${request.method} ${url.pathname}`);
      if (request.method === "POST") installed = true;
      if (request.method === "DELETE") installed = false;
      const rules = installed ? [unrelated, managed] : [unrelated];
      return HttpClientResponse.fromWeb(request, Response.json({ result: { id: "phase", rules } }));
    }),
  );
  const state = State.inMemoryState();
  const providers = CloudflareRuleProvider.pipe(
    Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
  );
  const resource = (count: number) =>
    declareCloudflareRule("TestRateLimit")({
      zoneId: "test-zone",
      phase: "http_ratelimit",
      rule: {
        ref: managed.ref,
        description: "Test authentication rate limit",
        expression: 'starts_with(http.request.uri.path, "/api/auth/")',
        action: "block",
        ratelimit: {
          characteristics: ["cf.colo.id", "ip.src"],
          period: 10,
          requests_per_period: count,
          mitigation_timeout: 10,
        },
      },
    }).pipe(Effect.asVoid);
  const apply = (resources: ReturnType<typeof resource>) =>
    Effect.gen(function* () {
      const compiled = yield* Stack.Stack("CloudflareRules", { state, providers }, resources);
      return yield* Plan.make(compiled).pipe(
        Effect.flatMap(Apply.apply),
        Effect.asVoid,
        Effect.provideContext(compiled.services),
        Effect.provide(state),
      );
    });
  await Effect.gen(function* () {
    yield* apply(resource(10));
    yield* apply(resource(20));
    yield* apply(Effect.void);
  }).pipe(
    Effect.provideService(Stage, "test"),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        CLOUDFLARE_API_TOKEN: "test-key",
      }),
    ),
    Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.scoped,
    Effect.runPromise,
  );
  expect(mutations).toEqual([
    "POST /client/v4/zones/test-zone/rulesets/phase/rules",
    "PATCH /client/v4/zones/test-zone/rulesets/phase/rules/owned-rule",
    "DELETE /client/v4/zones/test-zone/rulesets/phase/rules/owned-rule",
  ]);
});
