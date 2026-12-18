import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { checkConsoleDrift, checkMigrationEndpoint, checkNeon } from "../src/release/drift";

const cloud = { stage: "prod", project: "test-project", region: "test-region" };

const noopHttp = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}))),
);

const check = (nameservers: string[], oauth: string, github: string) =>
  checkConsoleDrift(cloud, "example.test", {
    nameservers: () => Promise.resolve(nameservers),
    shell: (args: readonly [string, ...string[]]) => {
      if (args[1] === "dns") {
        return Effect.succeed('[{"dnsName":"example.test.","nameServers":["ns1.example.test."]}]');
      }
      if (args[1] === "secrets") return Effect.succeed(oauth);
      return Effect.succeed(`{"value":"${github}"}`);
    },
  }).pipe(
    Effect.provide([
      Layer.succeed(HttpClient.HttpClient, noopHttp),
      BunServices.layer,
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            KVITBIT_MANAGED_GITHUB_REPO: "test/repo",
            KVITBIT_GCP_PROJECT_NUMBER: "123",
            KVITBIT_GCP_ZONE: "test-zone",
            KVITBIT_ALCHEMY_STATE_BUCKET: "test-state",
          },
        }),
      ),
    ]),
    Effect.runPromise,
  );

test("reports mismatched nameservers, disabled OAuth versions, and GitHub variable drift", async () => {
  await expect(check(["old-ns.example.test."], "ENABLED", "test-project")).rejects.toThrow(
    "Registrar nameserver delegation differs",
  );
  await expect(check(["NS1.EXAMPLE.TEST"], "DISABLED", "test-project")).rejects.toThrow(
    "Latest OAuth version is disabled",
  );
  await expect(check(["NS1.EXAMPLE.TEST"], "ENABLED", "wrong-project")).rejects.toThrow(
    "GitHub variable GCP_PROJECT_ID differs",
  );
});

test("rejects Neon branch drift using a read-only request", async () => {
  const methods: string[] = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      methods.push(request.method);
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          branch: {
            id: "branch",
            project_id: "project",
            name: "main",
            current_state: "ready",
            state_changed_at: "2026-12-05T00:00:00Z",
            creation_source: "console",
            default: false,
            protected: false,
            cpu_used_sec: 0,
            compute_time_seconds: 0,
            active_time_seconds: 0,
            written_data_bytes: 0,
            data_transfer_bytes: 0,
            created_at: "2026-12-05T00:00:00Z",
            updated_at: "2026-12-05T00:00:00Z",
          },
        }),
      );
    }),
  );
  const run = checkNeon("project", "branch", "mock-token").pipe(
    Effect.provideService(HttpClient.HttpClient, client),
  );
  await expect(run.pipe(Effect.runPromise)).rejects.toThrow("Neon production branch differs");
  expect(methods).toEqual(["GET"]);
});

test("prevents migrating a different Neon branch than the snapshot branch", async () => {
  const client = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json({
          endpoints: [
            {
              host: "db.example.test",
              id: "ep-test",
              project_id: "project",
              branch_id: "branch",
              autoscaling_limit_min_cu: 1,
              autoscaling_limit_max_cu: 2,
              region_id: "aws-us-east-2",
              type: "read_write",
              current_state: "active",
              settings: {},
              pooler_enabled: false,
              pooler_mode: "transaction",
              disabled: false,
              passwordless_access: false,
              creation_source: "console",
              created_at: "2026-12-05T00:00:00Z",
              updated_at: "2026-12-05T00:00:00Z",
              proxy_host: "db.example.test",
              suspend_timeout_seconds: 0,
              provisioner: "k8s-neonvm",
            },
          ],
        }),
      ),
    ),
  );
  const mock = { project: "project", branch: "branch", apiKey: "mock-token" };
  await checkMigrationEndpoint({
    ...mock,
    database: Redacted.make("postgres://owner@db.example.test/app"),
  }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.runPromise);
  await expect(
    checkMigrationEndpoint({
      ...mock,
      database: Redacted.make("postgres://owner@wrong.example.test/app"),
    }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.runPromise),
  ).rejects.toThrow("outside the configured Neon snapshot branch");
});

test("rejects a string in the Neon default branch flag", async () => {
  const client = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json({ branch: { id: "branch", name: "main", default: "false" } }),
      ),
    ),
  );
  const run = checkNeon("project", "branch", "mock-token").pipe(
    Effect.provideService(HttpClient.HttpClient, client),
  );
  await expect(run.pipe(Effect.runPromise)).rejects.toThrow("Invalid Neon branch data");
});
