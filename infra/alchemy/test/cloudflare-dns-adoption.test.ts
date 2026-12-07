import { expect, test } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { adopt } from "alchemy/AdoptPolicy";
import * as Apply from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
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
import { formatCloudDnsTxt } from "../src/resources/dns";

const zone = { id: "test-zone", name: "example.com" };
const dkim = `p=${Str.repeat("A", 300)}`;

// Cloudflare stores TXT content in whatever form it was written, and refuses a
// create whose character strings match an existing record's.
const adoptTxt = async (name: string, value: string, stored: string) => {
  const mutations: string[] = [];
  const existing = { id: "existing-txt", zone_id: zone.id, name, type: "TXT", ttl: 1 };
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const reply = (body: { readonly [key: string]: Schema.Json }, status = 200) =>
        HttpClientResponse.fromWeb(
          request,
          Response.json({ success: status === 200, errors: [], messages: [], ...body }, { status }),
        );
      const records = `/client/v4/zones/${zone.id}/dns_records`;
      if (request.method !== "GET") mutations.push(`${request.method} ${url.pathname}`);
      if (url.pathname === `/client/v4/zones/${zone.id}`) return reply({ result: zone });
      if (request.method === "GET" && url.pathname === records) {
        const hit = url.searchParams.get("name.exact") === name;
        return reply({
          result: hit ? [{ ...existing, content: stored }] : [],
          result_info: { page: 1, per_page: 100, count: Number(hit), total_count: Number(hit) },
        });
      }
      if (request.method === "GET" && url.pathname === `${records}/${existing.id}`) {
        return reply({ result: { ...existing, content: stored } });
      }
      if (request.method === "PUT" && url.pathname === `${records}/${existing.id}`) {
        return reply({ result: { ...existing, ttl: 300, content: formatCloudDnsTxt(value) } });
      }
      return reply(
        {
          success: false,
          errors: [{ code: 81058, message: "An identical record already exists." }],
        },
        400,
      );
    }),
  );
  const environment = {
    type: "apiToken" as const,
    apiToken: Redacted.make("test-token"),
    accountId: "test-account",
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    source: { type: "env" as const },
  };
  const providers = Layer.effect(
    Cloudflare.Providers,
    Provider.collection([Cloudflare.DNS.Record]),
  ).pipe(
    Layer.provide(Cloudflare.DNS.RecordProvider()),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Cloudflare.CloudflareEnvironment, Effect.succeed(environment)),
        Layer.succeed(Cloudflare.Credentials, Effect.succeed(environment)),
        Layer.succeed(HttpClient.HttpClient, client),
      ),
    ),
  );
  const state = State.inMemoryState();
  const result = await Effect.gen(function* () {
    const compiled = yield* Stack.Stack(
      "CloudflareDnsAdoption",
      { state, providers },
      Cloudflare.DNS.Record("Txt", {
        zoneId: zone.id,
        name,
        type: "TXT",
        ttl: 300,
        content: formatCloudDnsTxt(value),
      }).pipe(adopt()),
    );
    return yield* Plan.make(compiled).pipe(
      Effect.flatMap(Apply.apply),
      Effect.provideContext(compiled.services),
      Effect.provide(state),
    );
  }).pipe(
    Effect.provideService(Stage, "test"),
    Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.scoped,
    Effect.runPromiseExit,
  );
  return { result, mutations };
};

test.each([
  ["an unquoted", "example.com", "v=spf1 -all", "v=spf1 -all"],
  ["a quoted", "_dmarc.example.com", "v=DMARC1; p=reject", '"v=DMARC1; p=reject"'],
  ["an unsplit long", "resend._domainkey.example.com", dkim, `"${dkim}"`],
  ["an unquoted long", "resend._domainkey.example.com", dkim, dkim],
])(
  "a Cloudflare TXT record stored as %s string is adopted, not recreated",
  async (_, name, value, stored) => {
    const { result, mutations } = await adoptTxt(name, value, stored);

    expect(result._tag).toBe("Success");
    expect(mutations).not.toContain(`POST /client/v4/zones/${zone.id}/dns_records`);
    expect(mutations).toEqual([`PUT /client/v4/zones/${zone.id}/dns_records/existing-txt`]);
  },
);

test("a Cloudflare TXT record with other text stays a sibling", async () => {
  const { result, mutations } = await adoptTxt("example.com", "v=spf1 -all", '"v=spf1 ~all"');

  expect(result._tag).toBe("Failure");
  expect(mutations).toEqual([`POST /client/v4/zones/${zone.id}/dns_records`]);
});
