import { expect, test } from "bun:test";
import { fromAccessToken } from "@alchemy.run/gcp";
import * as Apply from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { BucketLifecycleProvider, declareBucketLifecycle } from "../src/resources/bucket-lifecycle";
import { declareResendDomain, ResendDomainProvider } from "../src/resources/resend";
import { declareSecretVersion, SecretVersionProvider } from "../src/resources/secret-version";
import { turboCacheLifecycleJson } from "../src/resources/turbo-cache";

const name = "projects/test/secrets/example";
const version = { name: `${name}/versions/1` };
const domain = { id: "target", name: "example.com" };
const records = [{ record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=example" }];
const lifecycle = { rule: [{ action: { type: "Delete" }, condition: { age: 30 } }] };

test.each([false, true])(
  "reconciles declarative providers with disabled latest secret version = %s",
  async (disabled) => {
    const writes: string[] = [];
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        const reply = (body: Schema.Json) =>
          HttpClientResponse.fromWeb(request, Response.json(body));
        if (request.method !== "GET") writes.push(`${request.method} ${url.pathname}`);
        if (url.pathname === "/storage/v1/b/cache") {
          return request.method === "PATCH" ? reply({ lifecycle }) : reply({});
        }
        if (url.pathname === `/v1/${name}:addVersion`) return reply(version);
        if (url.pathname === `/v1/${name}/versions/latest:access`) {
          if (disabled) {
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
    const state = State.inMemoryState();
    const providers = Layer.mergeAll(
      BucketLifecycleProvider,
      SecretVersionProvider,
      ResendDomainProvider,
    ).pipe(
      Layer.provideMerge(
        Layer.merge(
          fromAccessToken({ accessToken: Redacted.make("test-key"), project: "test" }),
          Layer.succeed(HttpClient.HttpClient, client),
        ),
      ),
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
        apiKey: Redacted.make("test-key"),
      });
      return { version: secret.name, records: resend.records };
    });
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const compiled = yield* Stack.Stack("CustomProvidersTest", { state, providers }, resources);
        return yield* Effect.gen(function* () {
          const plan = yield* Plan.make(compiled);
          return yield* Apply.apply(plan);
        }).pipe(Effect.provideContext(compiled.services), Effect.provide(state));
      }).pipe(
        Effect.provideService(Stage, "test"),
        Effect.provideService(References.MinimumLogLevel, "Warn"),
        Effect.scoped,
      ),
    );

    expect(result).toEqual({ version: version.name, records });
    expect(writes.sort((first, second) => Str.localeCompare(second)(first))).toEqual(
      disabled
        ? ["PATCH /storage/v1/b/cache", `POST /v1/${name}:addVersion`]
        : ["PATCH /storage/v1/b/cache"],
    );
  },
);
