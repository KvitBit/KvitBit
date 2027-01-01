import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { makeMigrations } from "../src/release/migrations";
import { makeNeonSnapshots } from "../src/release/neon-snapshot";
import {
  gateNativeAdoptionPlan,
  gateNativeDeploymentPlan,
  type NativeDeploymentPlan,
  RESOURCE_GROUP_METADATA,
} from "../src/release/plan-gate";
import { command } from "../src/release/support";

const makeNativePlan = (params: {
  readonly resources?: NativeDeploymentPlan["resources"];
  readonly deletions?: NativeDeploymentPlan["deletions"];
}): NativeDeploymentPlan => ({
  resources: params.resources ?? {},
  deletions: params.deletions ?? {},
  actionDeletions: {},
});

test("declarative native adoption gate accepts create/update and rejects replacements or deletions", async () => {
  expect(RESOURCE_GROUP_METADATA.replaceableInstances.length).toBeGreaterThan(0);
  await gateNativeAdoptionPlan(makeNativePlan({})).pipe(Effect.runPromise);
  await expect(
    gateNativeAdoptionPlan(
      makeNativePlan({
        deletions: {
          KvitbitBlobs: {
            resource: { Type: "GCP.Storage.Bucket" },
          },
        },
      }),
    ).pipe(Effect.runPromise),
  ).rejects.toThrow("Adoption requires an Alchemy plan");
});

test("declarative native deployment gate allows only replaceable instances and retiring edge resources", async () => {
  await gateNativeDeploymentPlan(
    makeNativePlan({
      resources: {
        KvitbitRunner1: {
          action: "replace",
          resource: { Type: "GCP.Compute.Instance" },
        },
      },
    }),
  ).pipe(Effect.runPromise);

  await expect(
    gateNativeDeploymentPlan(
      makeNativePlan({
        resources: {
          KvitbitBlobs: {
            action: "replace",
            resource: { Type: "GCP.Storage.Bucket" },
          },
        },
      }),
    ).pipe(Effect.runPromise),
  ).rejects.toThrow("protected or unrecognized resource");

  await gateNativeDeploymentPlan(
    makeNativePlan({
      deletions: {
        EdgeAddress: {
          resource: { Type: "GCP.Compute.GlobalAddress" },
        },
      },
    }),
    "cloudflare",
  ).pipe(Effect.runPromise);
});

const snapshotName = /^kvitbit-release-test-[0-9]+$/;
const release = { releaseId: "test", revision: "server-test", imageDigest: "test", inputs: {} };
const neon = { project: "project", branch: "main", apiKey: "test", retention: 2 };

test("snapshot retention waits for creation and only prunes release snapshots on the selected branch", async () => {
  const calls: {
    url: URL;
    request: HttpClientRequest.HttpClientRequest;
    redirect: string | undefined;
  }[] = [];
  const snapshot = (id: string, name: string, branch: string, day: string) => ({
    id,
    name,
    source_branch_id: branch,
    expires_at: null,
    created_at: `2026-12-${day}T00:00:00Z`,
  });
  const operation = {
    id: "create",
    project_id: "project",
    action: "create_branch",
    status: "finished",
    failures_count: 0,
    created_at: "2026-12-05T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    total_duration_ms: 10,
  };
  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
      const path = Str.replace(url.pathname, "/api/v2/projects/project", "");
      calls.push({ url, request, redirect: Option.getOrUndefined(init)?.redirect });
      switch (path) {
        case "/branches/main/snapshot": {
          const name = url.searchParams.get("name") ?? "";
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              snapshot: snapshot("new", name, "main", "05"),
              operations: [operation],
            }),
          );
        }
        case "/operations/create":
          return HttpClientResponse.fromWeb(request, Response.json({ operation }));
        case "/snapshots":
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              snapshots: [
                {
                  id: "detached",
                  name: "kvitbit-release-detached",
                  created_at: "2026-12-01T00:00:00Z",
                },
                snapshot("recent", "kvitbit-release-recent", "main", "04"),
                snapshot("old", "kvitbit-release-old", "main", "01"),
                snapshot("other", "kvitbit-release-other", "preview", "01"),
                snapshot("manual", "before-data-fix", "main", "01"),
              ],
            }),
          );
        default:
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ operations: [] }, { status: 202 }),
          );
      }
    }),
  );
  const snapshots = await makeNeonSnapshots(neon).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.runPromise,
  );
  await snapshots.create(release).pipe(Effect.runPromise);
  expect(Arr.map(calls, ({ url, request }) => `${request.method} ${url.pathname}`)).toEqual([
    "POST /api/v2/projects/project/branches/main/snapshot",
    "GET /api/v2/projects/project/operations/create",
    "GET /api/v2/projects/project/snapshots",
    "DELETE /api/v2/projects/project/snapshots/old",
  ]);
  const create = calls[0];
  const createdName = create?.url.searchParams.get("name") ?? "";
  expect(create?.url.origin).toBe("https://console.neon.tech");
  expect(createdName).toMatch(snapshotName);
  expect([...(create?.url.searchParams ?? [])]).toEqual([["name", createdName]]);
  expect(create?.request.body._tag).toBe("Empty");
  expect(create?.request.headers["authorization"]).toBe("Bearer test");
  expect(create?.redirect).toBe("error");
});

test.each([
  [
    "server error",
    (request: HttpClientRequest.HttpClientRequest) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({ message: "Unavailable" }, { status: 503 }),
        ),
      ),
  ],
  [
    "network error",
    (request: HttpClientRequest.HttpClientRequest) =>
      Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: new TypeError("Connection reset"),
          }),
        }),
      ),
  ],
] as const)("snapshot creation does not retry after a transient %s", async (_label, respond) => {
  const methods: string[] = [];
  const client = HttpClient.make((request) =>
    Effect.suspend(() => {
      methods.push(request.method);
      return respond(request);
    }),
  );
  const snapshots = await makeNeonSnapshots(neon).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.runPromise,
  );
  await expect(snapshots.create(release).pipe(Effect.runPromise)).rejects.toThrow(
    "Neon could not create snapshot",
  );
  expect(methods).toEqual(["POST"]);
});

test("snapshot creation rejects a response without an ID before listing snapshots", async () => {
  const methods: string[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      methods.push(request.method);
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          snapshot: {
            name: url.searchParams.get("name"),
            source_branch_id: neon.branch,
            created_at: "2026-12-05T00:00:00Z",
          },
          operations: [],
        }),
      );
    }),
  );
  const snapshots = await makeNeonSnapshots(neon).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.runPromise,
  );
  await expect(snapshots.create(release).pipe(Effect.runPromise)).rejects.toThrow(
    "Invalid Neon snapshot response",
  );
  expect(methods).toEqual(["POST"]);
});

test("single-slot retention frees the release snapshot slot before creation", async () => {
  const calls: string[] = [];
  const snapshot = {
    id: "prior",
    name: "kvitbit-release-prior",
    source_branch_id: "main",
    created_at: "2026-12-01T00:00:00Z",
  };
  const client = HttpClient.make((request, url) =>
    Effect.suspend(() => {
      const path = Str.replace(url.pathname, "/api/v2/projects/project", "");
      calls.push(`${request.method} ${path}`);
      switch (path) {
        case "/snapshots":
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                snapshots: [
                  snapshot,
                  { ...snapshot, id: "manual", name: "manual" },
                  { ...snapshot, id: "preview", source_branch_id: "preview" },
                ],
              }),
            ),
          );
        case "/snapshots/prior":
          return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({})));
        case "/branches/main/snapshot":
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                snapshot: { ...snapshot, id: "new", name: url.searchParams.get("name") },
                operations: [],
              }),
            ),
          );
        default:
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("Unexpected Neon request"),
              }),
            }),
          );
      }
    }),
  );
  const snapshots = await makeNeonSnapshots({ ...neon, retention: 1 }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.runPromise,
  );
  await snapshots.create(release).pipe(Effect.runPromise);
  expect(calls).toEqual([
    "GET /snapshots",
    "DELETE /snapshots/prior",
    "POST /branches/main/snapshot",
  ]);
});

const snapshotLimitError =
  /Neon could not create snapshot \(\w+(?: HTTP 422)?\): Manual snapshot limit reached \(Bearer \[redacted\]\)/;

test("snapshot failures include the Neon message with the configured API key redacted", async () => {
  const apiKey = "test-neon-api-key";
  const client = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(
          {
            message: `Manual snapshot limit reached (Bearer ${apiKey})`,
          },
          { status: 422 },
        ),
      ),
    ),
  );
  const snapshots = await makeNeonSnapshots({ ...neon, apiKey }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.runPromise,
  );

  await expect(snapshots.create(release).pipe(Effect.runPromise)).rejects.toThrow(
    snapshotLimitError,
  );
});

const withEnvironment = (env: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env }));

const noop = () => {
  /* intentionally empty */
};

const makeCaptureConsole = (written: Array<string>): Console.Console => ({
  assert: noop,
  clear: noop,
  count: noop,
  countReset: noop,
  debug: noop,
  dir: noop,
  dirxml: noop,
  error: (...args) => {
    written.push(`${Arr.join(Arr.map(args, String), " ")}\n`);
  },
  group: noop,
  groupCollapsed: noop,
  groupEnd: noop,
  info: noop,
  log: noop,
  table: noop,
  time: noop,
  timeEnd: noop,
  timeLog: noop,
  trace: noop,
  warn: noop,
});

const captureStderr = async <A, E>(effect: Effect.Effect<A, E>) => {
  const written: Array<string> = [];
  const result = await effect.pipe(
    Effect.provideService(Console.Console, makeCaptureConsole(written)),
    Effect.runPromise,
  );
  return { result, written: Arr.join(written, "") };
};

test("a failing subprocess surfaces its exit code and redacted stderr tail", async () => {
  const token = "cf-token-value-1234";
  const passphrase = "state-passphrase-5678";
  const lowerKey = "lower-key-value-4321";
  const script = Arr.join(
    [
      'for (let i = 0; i < 70; i++) console.error("noise " + i);',
      `console.error("token=${token} pass=" + process.env.STATE_PASSPHRASE + " lower=${lowerKey}");`,
      'console.error("Authorization: Bearer abc.def.ghi");',
      'console.error("authorization: basic dXNlcjpwYXNz postgres://app:db-pass-9012@db.example/app ya29.a0Af-token_x");',
      'console.log("stdout stays out");',
      "process.exit(3);",
    ],
    "\n",
  );
  const { result: failure } = await captureStderr(
    command(["env", `STATE_PASSPHRASE=${passphrase}`, "bun", "-e", script], {
      cwd: process.cwd(),
      label: "Alchemy release stage apply",
    }).pipe(
      withEnvironment({
        CF_API_TOKEN: token,
        lower_api_key: lowerKey,
        SHORT_KEY: "true",
        ODD_99999999: "array-shaped name",
      }),
      Effect.provide(BunServices.layer),
      Effect.flip,
    ),
  );

  expect(failure.message).toStartWith(
    "Alchemy release stage apply failed with exit code 3\nlast stderr lines:\n",
  );
  expect(failure.message).toContain("token=[redacted] pass=[redacted] lower=[redacted]");
  expect(failure.message).toContain(
    "authorization: basic [redacted] postgres://[redacted]@db.example/app [redacted]",
  );
  expect(failure.message).toContain("Authorization: Bearer [redacted]");
  expect(failure.message).not.toContain(token);
  expect(failure.message).not.toContain(passphrase);
  expect(failure.message).not.toContain("abc.def.ghi");
  expect(failure.message).not.toContain("noise 12\n");
  expect(failure.message).toContain("noise 13\n");
  expect(failure.message).not.toContain("stdout stays out");
  expect(Str.split(failure.message, "\n")).toHaveLength(62);
});

// Alchemy and Effect's logger write progress and failures to stdout, not stderr.
const stdoutOnlyFailure = (token: string) =>
  Arr.join(
    [
      'for (let i = 0; i < 70; i++) console.log("progress " + i);',
      `console.log("Error: CloudflareEdgeWorker failed token=${token}");`,
      "process.exit(1);",
    ],
    "\n",
  );

test("a failing subprocess that writes only to stdout echoes and reports its redacted tail", async () => {
  const token = "cf-token-value-1234";
  const { result: failure, written } = await captureStderr(
    command(["bun", "-e", stdoutOnlyFailure(token)], {
      cwd: process.cwd(),
      label: "Alchemy release activate apply",
      diagnosticStdout: true,
    }).pipe(
      withEnvironment({ CF_API_TOKEN: token }),
      Effect.provide(BunServices.layer),
      Effect.flip,
    ),
  );

  expect(written).toContain("progress 0\n");
  expect(written).toContain("Error: CloudflareEdgeWorker failed token=[redacted]\n");
  expect(written).not.toContain(token);
  expect(failure.message).toStartWith(
    "Alchemy release activate apply failed with exit code 1\nlast stdout lines:\nprogress 11\n",
  );
  expect(failure.message).toEndWith("\nError: CloudflareEdgeWorker failed token=[redacted]");
  expect(failure.message).not.toContain(token);
  expect(failure.message).not.toContain("last stderr lines");
  expect(Str.split(failure.message, "\n")).toHaveLength(62);
});

// `migrate.ts` logs its cause to stdout and exits 1. A stub keeps the test off any real database.
const failingMigrationRunner = ChildProcessSpawner.make(() => {
  const code = ChildProcessSpawner.ExitCode(1);
  const reref: ChildProcessSpawner.Reref = Effect.void;
  const stdout = Stream.make(
    new TextEncoder().encode('{"message":"Server process failed","cause":"ConnectionError"}\n'),
  );
  return Effect.succeed(
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(1),
      exitCode: Effect.succeed(code),
      exitStatus: Effect.succeed({ _tag: "Exited", code }),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: Sink.drain,
      stdout,
      stderr: Stream.empty,
      all: stdout,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(reref),
    }),
  );
});

test("a failed pending migration check reports the runner's cause", async () => {
  const { result: failure } = await captureStderr(
    FileSystem.FileSystem.pipe(
      Effect.flatMap(makeMigrations),
      Effect.flatMap((migrations) => migrations.pending(release)),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, failingMigrationRunner),
      withEnvironment({}),
      Effect.provide(BunServices.layer),
      Effect.flip,
    ),
  );

  expect(failure.message).toBe(
    'Check pending migrations failed with exit code 1\nlast stdout lines:\n{"message":"Server process failed","cause":"ConnectionError"}',
  );
});

test("diagnostic stdout is echoed only on request and returned unredacted", async () => {
  const token = "cf-token-value-1234";
  const script = `console.log(" ${token} ")`;
  const quiet = await captureStderr(
    command(["bun", "-e", script], { cwd: process.cwd() }).pipe(
      withEnvironment({ CF_API_TOKEN: token }),
      Effect.provide(BunServices.layer),
    ),
  );
  const echoed = await captureStderr(
    command(["bun", "-e", script], { cwd: process.cwd(), diagnosticStdout: true }).pipe(
      withEnvironment({ CF_API_TOKEN: token }),
      Effect.provide(BunServices.layer),
    ),
  );

  expect(quiet).toEqual({ result: token, written: "" });
  expect(echoed).toEqual({ result: token, written: " [redacted] \n" });
});

test("a successful subprocess returns its exact trimmed stdout", async () => {
  const { result: output } = await captureStderr(
    command(["bun", "-e", 'console.error("warn"); console.log(" sha256:abc ")'], {
      cwd: process.cwd(),
    }).pipe(withEnvironment({}), Effect.provide(BunServices.layer)),
  );

  expect(output).toBe("sha256:abc");
});
