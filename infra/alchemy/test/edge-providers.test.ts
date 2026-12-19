import { describe, expect, test } from "bun:test";
import { Credentials, fromAccessToken } from "@alchemy.run/gcp";
import * as Apply from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  declareEdgeBackendService,
  type EdgeBackendServiceProps,
  EdgeBackendServiceProvider,
} from "../src/resources/edge-backend-service";
import {
  computeResourcePath,
  computeRoot,
  EdgeComputeRequestFailed,
  isAdmitted,
  isAmbiguousFailure,
  makeEdgeComputeApi,
  ownedDescription,
  parseOwnedDescription,
  requireAdmittedTarget,
  requirePresent,
} from "../src/resources/edge-compute-api";
import {
  declareEdgeSecurityPolicy,
  type EdgeSecurityPolicyProps,
  EdgeSecurityPolicyProvider,
  type EdgeSecurityPolicyRule,
} from "../src/resources/edge-security-policy";

const project = "kvitbit-test";
const stackName = "KvitbitEdgeTest";
const stageName = "staging";

type JsonObj = Record<string, Schema.Json>;

const decodeJsonObj = Fn.flow(
  Schema.decodeResult(Schema.fromJsonString(Schema.JsonObject)),
  Result.getOrThrow,
);

const readRequestBody = (request: HttpClientRequest.HttpClientRequest): JsonObj => {
  if (request.body._tag !== "Uint8Array") return {};
  const text = new TextDecoder().decode(request.body.body);
  return text.length > 0 ? decodeJsonObj(text) : {};
};

const jsonReply = (request: HttpClientRequest.HttpClientRequest, body: Schema.Json, status = 200) =>
  HttpClientResponse.fromWeb(request, Response.json(body, { status }));

const edgeProviders = Layer.mergeAll(EdgeBackendServiceProvider, EdgeSecurityPolicyProvider);

type EdgeResourceEffect<A> = Effect.Effect<
  A,
  never,
  Effect.Services<
    | ReturnType<ReturnType<typeof declareEdgeBackendService>>
    | ReturnType<ReturnType<typeof declareEdgeSecurityPolicy>>
  >
>;

const makeDeployer = (
  client: HttpClient.HttpClient,
  state: Layer.Layer<State.State> = State.inMemoryState(),
) => {
  const authenticated = edgeProviders.pipe(
    Layer.provideMerge(
      Layer.merge(
        fromAccessToken({ accessToken: Redacted.make("test-gcp-token"), project }),
        Layer.succeed(HttpClient.HttpClient, client),
      ),
    ),
  );
  return <A>(resources: EdgeResourceEffect<A>) =>
    Effect.gen(function* () {
      const compiled = yield* Stack.Stack(
        stackName,
        { state, providers: authenticated },
        resources,
      );
      return yield* Effect.gen(function* () {
        const plan = yield* Plan.make(compiled);
        const output = yield* Apply.apply(plan);
        return { plan, output };
      }).pipe(Effect.provideContext(compiled.services), Effect.provide(state));
    }).pipe(
      Effect.provideService(Stage, stageName),
      Effect.provideService(References.MinimumLogLevel, "None"),
      Effect.scoped,
    );
};

const ownershipPrefix = (id: string) =>
  `[alchemy alchemy-stack=${Str.toLowerCase(stackName)} alchemy-stage=${stageName} alchemy-id=${Str.toLowerCase(id)}]`;

describe("edge-compute-api helpers and operation settler", () => {
  test("parses ownership descriptions, resource paths, admission, and error helpers", async () => {
    const stackLayer = Layer.mergeAll(
      Layer.succeed(Stack.Stack, {
        name: stackName,
        stage: stageName,
        bindings: {},
        resources: {},
        actions: {},
      }),
      Layer.succeed(Stage, stageName),
    );
    const withDesc = await ownedDescription({
      id: "EdgeDynamicBackend",
      description: "Dynamic backend",
    }).pipe(Effect.provide(stackLayer), Effect.runPromise);
    expect(withDesc).toBe(`${ownershipPrefix("EdgeDynamicBackend")}\nDynamic backend`);
    expect(parseOwnedDescription(withDesc).description).toBe("Dynamic backend");

    const withoutDesc = await ownedDescription({
      id: "EdgeDynamicBackend",
      description: "",
    }).pipe(Effect.provide(stackLayer), Effect.runPromise);
    expect(withoutDesc).toBe(ownershipPrefix("EdgeDynamicBackend"));
    expect(parseOwnedDescription(withoutDesc).description).toBeUndefined();
    expect(parseOwnedDescription(undefined)).toEqual({ labels: {}, description: undefined });
    expect(parseOwnedDescription("plain text")).toEqual({ labels: {}, description: "plain text" });
    expect(parseOwnedDescription("[alchemy unclosed")).toEqual({
      labels: {},
      description: "[alchemy unclosed",
    });

    expect(computeResourcePath(undefined)).toBeUndefined();
    expect(
      computeResourcePath(
        "https://www.googleapis.com/compute/v1/projects/p/global/securityPolicies/pol",
      ),
    ).toBe("projects/p/global/securityPolicies/pol");
    expect(computeResourcePath("relative/path")).toBe("relative/path");

    const admittedById = await isAdmitted({
      id: "EdgeDynamicBackend",
      admittedId: "123",
      live: { id: "123", description: "foreign" },
    }).pipe(Effect.provide(stackLayer), Effect.runPromise);
    expect(admittedById).toBe(true);

    const admittedByMarker = await isAdmitted({
      id: "EdgeDynamicBackend",
      admittedId: undefined,
      live: { id: "456", description: withDesc },
    }).pipe(Effect.provide(stackLayer), Effect.runPromise);
    expect(admittedByMarker).toBe(true);

    const unowned = await isAdmitted({
      id: "EdgeDynamicBackend",
      admittedId: "123",
      live: { id: "999", description: "someone else" },
    }).pipe(Effect.provide(stackLayer), Effect.runPromise);
    expect(unowned).toBe(false);

    await expect(
      requireAdmittedTarget({
        resource: "Backend b",
        admittedId: "123",
        settled: { targetId: "999" },
      }).pipe(Effect.runPromise),
    ).rejects.toThrow("not owned by this stack");
    await expect(
      requireAdmittedTarget({
        resource: "Backend b",
        admittedId: "123",
        settled: { targetId: "123" },
      }).pipe(Effect.runPromise),
    ).resolves.toBeUndefined();

    expect(
      await requirePresent({ resource: "Backend b", operation: "get", live: { id: "1" } }).pipe(
        Effect.runPromise,
      ),
    ).toEqual({ id: "1" });
    await expect(
      requirePresent({ resource: "Backend b", operation: "get", live: undefined }).pipe(
        Effect.runPromise,
      ),
    ).rejects.toThrow("missing after the change");

    expect(
      isAmbiguousFailure(
        EdgeComputeRequestFailed.make({
          resource: "r",
          operation: "op",
          status: 503,
          reason: "unavailable",
        }),
      ),
    ).toBe(true);
    expect(
      isAmbiguousFailure(
        EdgeComputeRequestFailed.make({
          resource: "r",
          operation: "op",
          status: null,
          reason: "unreachable",
        }),
      ),
    ).toBe(true);
    expect(
      isAmbiguousFailure(
        EdgeComputeRequestFailed.make({
          resource: "r",
          operation: "op",
          status: 400,
          reason: "bad request",
        }),
      ),
    ).toBe(false);
  });

  test("makeEdgeComputeApi handles get, insert conflict, delete gone, mutateOnce, and error decoding", async () => {
    const seenRequestIds: Array<string | null> = [];
    const client = HttpClient.make((request, url) =>
      Effect.suspend(() => {
        seenRequestIds.push(url.searchParams.get("requestId"));
        if (Str.endsWith("/missing")(url.pathname)) {
          return Effect.succeed(jsonReply(request, {}, 404));
        }
        if (Str.endsWith("/bad-json")(url.pathname)) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("not-json", { status: 200 })),
          );
        }
        if (Str.endsWith("/refused-json")(url.pathname)) {
          return Effect.succeed(jsonReply(request, { error: { message: "Quota exceeded" } }, 403));
        }
        if (Str.endsWith("/refused-plain")(url.pathname)) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("forbidden", { status: 403 })),
          );
        }
        if (Str.endsWith("/conflict")(url.pathname)) {
          return Effect.succeed(jsonReply(request, {}, 409));
        }
        if (Str.endsWith("/network-down")(url.pathname)) {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("socket closed"),
              }),
            }),
          );
        }
        if (Str.endsWith("/transient")(url.pathname)) {
          return Effect.succeed(jsonReply(request, {}, 503));
        }
        return Effect.succeed(jsonReply(request, { name: "op-1", status: "DONE", targetId: "7" }));
      }),
    );

    const apiLayer = Layer.merge(
      fromAccessToken({ accessToken: Redacted.make("token"), project }),
      Layer.succeed(HttpClient.HttpClient, client),
    );

    await Effect.gen(function* () {
      const api = yield* makeEdgeComputeApi();
      const missing = yield* api.get("r", `${computeRoot}/missing`, Schema.Struct({}));
      expect(missing).toBeUndefined();

      const badJson = yield* api
        .get("r", `${computeRoot}/bad-json`, Schema.Struct({ ok: Schema.Boolean }))
        .pipe(Effect.flip);
      expect(badJson.reason).toBe("unreadable Compute answer");

      const refusedJson = yield* api
        .get("r", `${computeRoot}/refused-json`, Schema.Struct({}))
        .pipe(Effect.flip);
      expect(refusedJson.status).toBe(403);
      expect(refusedJson.reason).toBe("Quota exceeded");

      const refusedPlain = yield* api
        .get("r", `${computeRoot}/refused-plain`, Schema.Struct({}))
        .pipe(Effect.flip);
      expect(refusedPlain.reason).toBe("request refused");

      const conflict = yield* api.insert("r", `${computeRoot}/conflict`, {
        name: "a",
        description: "b",
      });
      expect(conflict).toBe("conflict");

      const gone = yield* api.delete("r", `${computeRoot}/missing`);
      expect(gone).toBe("gone");

      const mutated = yield* api.mutate("r", "patch", HttpClientRequest.patch(`${computeRoot}/ok`));
      expect(mutated.name).toBe("op-1");

      const onceErr = yield* api
        .mutateOnce("r", "addRule", HttpClientRequest.post(`${computeRoot}/transient`))
        .pipe(Effect.flip);
      expect(onceErr.status).toBe(503);
      expect(isAmbiguousFailure(onceErr)).toBe(true);

      const netErr = yield* api
        .mutateOnce("r", "addRule", HttpClientRequest.post(`${computeRoot}/network-down`))
        .pipe(Effect.flip);
      expect(netErr.status).toBeNull();
      expect(netErr.reason).toBe("Compute API unreachable");
    }).pipe(Effect.provide(apiLayer), Effect.runPromise);

    // insert, delete, mutate attach requestId; mutateOnce does not.
    expect(Arr.filter(seenRequestIds, (id) => id !== null).length).toBeGreaterThanOrEqual(3);
    expect(seenRequestIds.at(-1)).toBeNull();

    // Unavailable credentials surface a clear request failure.
    const noCreds = Layer.merge(
      Effect.die("missing credentials").pipe((eff) => Layer.succeed(Credentials, eff)),
      Layer.succeed(HttpClient.HttpClient, client),
    );
    const credErr = await Effect.gen(function* () {
      const api = yield* makeEdgeComputeApi();
      return yield* api.get("r", `${computeRoot}/missing`, Schema.Struct({}));
    }).pipe(Effect.flip, Effect.provide(noCreds), Effect.runPromise);
    expect(credErr.reason).toBe("credentials unavailable");
  });

  test("makeOperationSettler polls 404/RUNNING until DONE, handles errors, ignores codes, and times out", async () => {
    let polls = 0;
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        if (Str.endsWith("/global/operations/op-poll")(url.pathname)) {
          polls++;
          if (polls === 1) return jsonReply(request, {}, 404);
          if (polls === 2) return jsonReply(request, { name: "op-poll", status: "RUNNING" });
          return jsonReply(request, { name: "op-poll", status: "DONE", targetId: "target-42" });
        }
        if (Str.endsWith("/global/operations/op-unreadable")(url.pathname)) {
          return jsonReply(request, { error: { message: "Permission denied" } }, 403);
        }
        if (Str.endsWith("/global/operations/op-stuck")(url.pathname)) {
          return jsonReply(request, { name: "op-stuck", status: "RUNNING" });
        }
        return jsonReply(request, {}, 404);
      }),
    );

    const apiLayer = Layer.mergeAll(
      fromAccessToken({ accessToken: Redacted.make("token"), project }),
      Layer.succeed(HttpClient.HttpClient, client),
      TestClock.layer(),
    );

    await Effect.gen(function* () {
      const api = yield* makeEdgeComputeApi();

      // 1. Unfinished without name -> unreadable.
      const unnamed = yield* api
        .settle("Backend b", project, { status: "RUNNING" })
        .pipe(Effect.flip);
      expect(unnamed._tag).toBe("EdgeComputeOperationUnreadable");
      expect(unnamed.message).toContain("without a name");

      // 2. DONE with error -> EdgeComputeOperationFailed.
      const failed = yield* api
        .settle("Backend b", project, {
          name: "op-err",
          status: "DONE",
          error: {
            code: 400,
            errors: [{ code: "INVALID_FIELD", message: "bad value" }],
          },
        })
        .pipe(Effect.flip);
      expect(failed._tag).toBe("EdgeComputeOperationFailed");
      expect(failed.message).toContain("INVALID_FIELD");

      // 3. DONE with ignored error code -> succeeds.
      const ignored = yield* api.settle(
        "Backend b",
        project,
        {
          name: "op-gone",
          status: "DONE",
          targetId: "t-1",
          error: { errors: [{ code: "RESOURCE_NOT_FOUND", message: "already gone" }] },
        },
        { ignore: ["RESOURCE_NOT_FOUND"] },
      );
      expect(ignored.targetId).toBe("t-1");

      // 4. Poll recovers from initial 404, waits through RUNNING, and returns DONE.
      const pollFiber = yield* Effect.forkChild(
        api.settle("Backend b", project, { name: "op-poll", status: "PENDING" }),
      );
      yield* TestClock.adjust("5 seconds");
      const settled = yield* Fiber.join(pollFiber);
      expect(settled).toEqual({ name: "op-poll", status: "DONE", targetId: "target-42" });
      expect(polls).toBe(3);

      // 5. Non-404 poll failure -> EdgeComputeOperationUnreadable.
      const unreadable = yield* api
        .settle("Backend b", project, { name: "op-unreadable", status: "RUNNING" })
        .pipe(Effect.flip);
      expect(unreadable._tag).toBe("EdgeComputeOperationUnreadable");
      expect(unreadable.message).toContain("Permission denied");

      // 6. Stuck operation exceeds 15-minute budget -> EdgeComputeOperationTimedOut.
      const stuckFiber = yield* Effect.forkChild(
        api.settle("Backend b", project, { name: "op-stuck", status: "RUNNING" }).pipe(Effect.flip),
      );
      yield* TestClock.adjust("16 minutes");
      const timedOut = yield* Fiber.join(stuckFiber);
      expect(timedOut._tag).toBe("EdgeComputeOperationTimedOut");
      expect(timedOut.message).toContain("did not finish");
    }).pipe(Effect.provide(apiLayer), Effect.runPromise);
  });
});

interface FakeBackendState {
  id: string;
  name: string;
  selfLink: string;
  creationTimestamp: string;
  description: string;
  fingerprint: string;
  loadBalancingScheme: string;
  protocol: string;
  backends: Array<{ group: string }>;
  securityPolicy?: string | undefined;
  enableCDN: boolean;
  cdnPolicy?:
    | {
        cacheMode?: string;
        negativeCaching?: boolean;
        cacheKeyPolicy?: {
          includeHost?: boolean;
          includeProtocol?: boolean;
          includeQueryString?: boolean;
        };
      }
    | undefined;
  logConfig: { enable: boolean; sampleRate?: number };
}

function makeFakeBackendApi(initial?: FakeBackendState) {
  const store = new Map<string, FakeBackendState>();
  if (initial !== undefined) store.set(initial.name, initial);
  let staleNextPatch = false;
  let ignorePatchWrite = false;
  let ignoreSecurityPolicyWrite = false;
  let patchTargetIdOverride: string | undefined;
  let conflictOnInsert = false;
  let nextId = 100;
  const requests: Array<{ method: string; path: string; body: JsonObj }> = [];

  const nameFromPath = (pathname: string) => {
    const marker = "/global/backendServices/";
    const idx = Option.getOrElse(Str.indexOf(marker)(pathname), () => -1);
    if (idx < 0) return "";
    return Str.split(Str.slice(idx + marker.length)(pathname), "/")[0] ?? "";
  };

  const parseCdn = (raw: Schema.Json | undefined): FakeBackendState["cdnPolicy"] => {
    if (!Schema.is(Schema.JsonObject)(raw)) return undefined;
    const rawKey = raw["cacheKeyPolicy"];
    return {
      cacheMode: String(raw["cacheMode"] ?? ""),
      negativeCaching: raw["negativeCaching"] === true,
      cacheKeyPolicy: Schema.is(Schema.JsonObject)(rawKey)
        ? {
            includeHost: rawKey["includeHost"] === true,
            includeProtocol: rawKey["includeProtocol"] === true,
            includeQueryString: rawKey["includeQueryString"] === true,
          }
        : {},
    };
  };

  const parseLogConfig = (raw: Schema.Json | undefined): FakeBackendState["logConfig"] => {
    if (!Schema.is(Schema.JsonObject)(raw)) return { enable: false };
    const sampleRate = raw["sampleRate"];
    if (Predicate.isNumber(sampleRate)) {
      return { enable: raw["enable"] === true, sampleRate };
    }
    return { enable: raw["enable"] === true };
  };

  const toJson = (b: FakeBackendState): Schema.Json => {
    const entries: Array<[string, Schema.Json]> = [
      ["id", b.id],
      ["name", b.name],
      ["selfLink", b.selfLink],
      ["creationTimestamp", b.creationTimestamp],
      ["description", b.description],
      ["fingerprint", b.fingerprint],
      ["loadBalancingScheme", b.loadBalancingScheme],
      ["protocol", b.protocol],
      ["backends", b.backends],
      ["enableCDN", b.enableCDN],
      ["logConfig", b.logConfig],
    ];
    if (b.securityPolicy !== undefined) entries.push(["securityPolicy", b.securityPolicy]);
    if (b.cdnPolicy !== undefined) entries.push(["cdnPolicy", b.cdnPolicy]);
    return EffectRecord.fromEntries(entries);
  };

  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const body = readRequestBody(request);
      requests.push({ method: request.method, path: url.pathname, body });

      if (request.method === "GET" && Str.includes("/global/backendServices/")(url.pathname)) {
        const current = store.get(nameFromPath(url.pathname));
        return current !== undefined
          ? jsonReply(request, toJson(current))
          : jsonReply(request, {}, 404);
      }
      if (request.method === "POST" && Str.endsWith("/global/backendServices")(url.pathname)) {
        if (conflictOnInsert) {
          conflictOnInsert = false;
          return jsonReply(request, {}, 409);
        }
        const name = String(body["name"] ?? "");
        const created: FakeBackendState = {
          id: `be-${nextId++}`,
          name,
          selfLink: `${computeRoot}/projects/${project}/global/backendServices/${name}`,
          creationTimestamp: "2026-12-18T00:00:00Z",
          description: String(body["description"] ?? ""),
          fingerprint: "fp-1",
          loadBalancingScheme: String(body["loadBalancingScheme"] ?? ""),
          protocol: String(body["protocol"] ?? ""),
          backends: Arr.isArray(body["backends"])
            ? Arr.map(body["backends"], (item) => ({
                group:
                  Schema.is(Schema.JsonObject)(item) && Predicate.isString(item["group"])
                    ? item["group"]
                    : "",
              }))
            : [],
          enableCDN: body["enableCDN"] === true,
          cdnPolicy: parseCdn(body["cdnPolicy"]),
          logConfig: parseLogConfig(body["logConfig"]),
        };
        store.set(name, created);
        return jsonReply(request, { name: "op-insert", status: "DONE", targetId: created.id });
      }
      if (request.method === "PATCH" && Str.includes("/global/backendServices/")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        if (staleNextPatch) {
          staleNextPatch = false;
          store.set(name, { ...live, fingerprint: "fp-2" });
          return jsonReply(request, { error: { message: "Fingerprint mismatch" } }, 412);
        }
        if (!ignorePatchWrite) {
          store.set(name, {
            ...live,
            description: Predicate.isString(body["description"])
              ? body["description"]
              : live.description,
            protocol: Predicate.isString(body["protocol"]) ? body["protocol"] : live.protocol,
            backends: Arr.isArray(body["backends"])
              ? Arr.map(body["backends"], (item) => ({
                  group:
                    Schema.is(Schema.JsonObject)(item) && Predicate.isString(item["group"])
                      ? item["group"]
                      : "",
                }))
              : live.backends,
            enableCDN: Predicate.isBoolean(body["enableCDN"]) ? body["enableCDN"] : live.enableCDN,
            cdnPolicy: parseCdn(body["cdnPolicy"]) ?? live.cdnPolicy,
            logConfig:
              body["logConfig"] !== undefined ? parseLogConfig(body["logConfig"]) : live.logConfig,
            fingerprint: "fp-patched",
          });
        }
        return jsonReply(request, {
          name: "op-patch",
          status: "DONE",
          targetId: patchTargetIdOverride ?? live.id,
        });
      }
      if (request.method === "POST" && Str.endsWith("/setSecurityPolicy")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        if (!ignoreSecurityPolicyWrite) {
          store.set(name, {
            ...live,
            securityPolicy: Predicate.isString(body["securityPolicy"])
              ? body["securityPolicy"]
              : undefined,
          });
        }
        return jsonReply(request, { name: "op-sec", status: "DONE", targetId: live.id });
      }
      if (request.method === "DELETE" && Str.includes("/global/backendServices/")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        store.delete(name);
        return jsonReply(request, { name: "op-del", status: "DONE", targetId: live.id });
      }
      return jsonReply(request, {}, 404);
    }),
  );

  return {
    client,
    requests,
    getLive: (name = "kvitbit-staging-static") => store.get(name),
    size: () => store.size,
    setLive: (next: FakeBackendState) => {
      store.set(next.name, next);
    },
    setStaleNextPatch: (v: boolean) => {
      staleNextPatch = v;
    },
    setIgnorePatchWrite: (v: boolean) => {
      ignorePatchWrite = v;
    },
    setIgnoreSecurityPolicyWrite: (v: boolean) => {
      ignoreSecurityPolicyWrite = v;
    },
    setPatchTargetIdOverride: (id: string | undefined) => {
      patchTargetIdOverride = id;
    },
    setConflictOnInsert: (v: boolean) => {
      conflictOnInsert = v;
    },
  };
}

const baseBackendProps = (
  overrides: Partial<EdgeBackendServiceProps> & {
    readonly omitCdn?: boolean;
    readonly omitDescription?: boolean;
  } = {},
): EdgeBackendServiceProps => {
  const { omitCdn, omitDescription, ...rest } = overrides;
  const base: EdgeBackendServiceProps = {
    project,
    name: "kvitbit-staging-static",
    loadBalancingScheme: "EXTERNAL_MANAGED",
    protocol: "HTTPS",
    backendGroup: `https://www.googleapis.com/compute/v1/projects/${project}/regions/europe-west3/networkEndpointGroups/neg-1`,
    securityPolicy: `https://www.googleapis.com/compute/v1/projects/${project}/global/securityPolicies/waf-1`,
    logConfig: { enable: true, sampleRate: 0.5 },
    ...rest,
  };
  const withDescription =
    omitDescription === true || base.description !== undefined
      ? base
      : { ...base, description: "Static edge backend" };
  return omitCdn === true || withDescription.cdnPolicy !== undefined
    ? withDescription
    : {
        ...withDescription,
        cdnPolicy: {
          cacheMode: "USE_ORIGIN_HEADERS",
          negativeCaching: false,
          cacheKeyPolicy: {
            includeHost: true,
            includeProtocol: true,
            includeQueryString: false,
          },
        },
      };
};

describe("EdgeBackendServiceProvider", () => {
  test("creates, detects all drift dimensions, retries stale 412 patch, updates security policy, replaces on name change, and deletes", async () => {
    const api = makeFakeBackendApi();
    const deploy = makeDeployer(api.client);

    // 1. Create with CDN + securityPolicy attachment.
    const props1 = baseBackendProps();
    const created = await deploy(declareEdgeBackendService("EdgeStaticBackend")(props1)).pipe(
      Effect.runPromise,
    );
    expect(created.output?.id).toBe("be-100");
    expect(created.output?.enableCDN).toBe(true);
    expect(created.output?.cdnPolicy?.cacheMode).toBe("USE_ORIGIN_HEADERS");
    expect(created.output?.description).toBe("Static edge backend");
    expect(created.output?.securityPolicy).toBe(props1.securityPolicy);
    expect(
      Arr.map(
        api.requests,
        ({ method, path }) =>
          `${method} ${Str.replace(path, `/compute/v1/projects/${project}/global/`, "")}`,
      ),
    ).toEqual([
      "GET backendServices/kvitbit-staging-static",
      "GET backendServices/kvitbit-staging-static",
      "POST backendServices",
      "GET backendServices/kvitbit-staging-static",
      "POST backendServices/kvitbit-staging-static/setSecurityPolicy",
      "GET backendServices/kvitbit-staging-static",
    ]);

    // 2. Introduce live drift across EVERY field checked by backendServiceDrift + stale 412 on first PATCH.
    const current = api.getLive();
    expect(current).toBeDefined();
    if (current !== undefined) {
      api.setLive({
        ...current,
        description: "drifted description",
        protocol: "HTTP2",
        backends: [
          { group: `projects/${project}/regions/us-central1/networkEndpointGroups/wrong` },
        ],
        logConfig: { enable: true, sampleRate: 0.1 },
        enableCDN: false,
        cdnPolicy: {
          cacheMode: "CACHE_ALL_STATIC",
          negativeCaching: true,
          cacheKeyPolicy: { includeHost: false, includeProtocol: false, includeQueryString: true },
        },
        securityPolicy: `projects/${project}/global/securityPolicies/old-waf`,
      });
    }
    api.setStaleNextPatch(true);
    api.requests.length = 0;

    const props2 = baseBackendProps({
      description: "Updated static backend",
      logConfig: { enable: false },
      cdnPolicy: {
        cacheMode: "USE_ORIGIN_HEADERS",
        negativeCaching: true,
        cacheKeyPolicy: { includeHost: true, includeProtocol: true, includeQueryString: true },
      },
      securityPolicy: `https://www.googleapis.com/compute/v1/projects/${project}/global/securityPolicies/waf-2`,
    });
    const updated = await deploy(declareEdgeBackendService("EdgeStaticBackend")(props2)).pipe(
      Effect.runPromise,
    );
    expect(updated.output?.description).toBe("Updated static backend");
    expect(updated.output?.logConfig).toEqual({ enable: false });
    expect(updated.output?.cdnPolicy?.negativeCaching).toBe(true);
    expect(updated.output?.securityPolicy).toBe(props2.securityPolicy);
    // Two PATCH calls: first 412 stale fingerprint, second succeeded under fp-2.
    expect(Arr.filter(api.requests, (r) => r.method === "PATCH")).toHaveLength(2);
    expect(
      Arr.some(
        api.requests,
        (r) => r.method === "POST" && Str.endsWith("/setSecurityPolicy")(r.path),
      ),
    ).toBe(true);

    // 3. Disable CDN (no cdnPolicy sent) and verify convergence.
    const propsNoCdn = baseBackendProps({ omitCdn: true, omitDescription: true });
    const noCdn = await deploy(declareEdgeBackendService("EdgeStaticBackend")(propsNoCdn)).pipe(
      Effect.runPromise,
    );
    expect(noCdn.output?.enableCDN).toBe(false);
    expect(noCdn.output?.cdnPolicy).toBeUndefined();
    expect(noCdn.output?.description).toBeUndefined();

    // 4. Changing name triggers replace (diffBackendService).
    const renamedProps = baseBackendProps({ name: "kvitbit-staging-static-v2" });
    const renamed = await deploy(declareEdgeBackendService("EdgeStaticBackend")(renamedProps)).pipe(
      Effect.runPromise,
    );
    expect(renamed.output?.name).toBe("kvitbit-staging-static-v2");

    // 5. Destroy deletes the owned backend cleanly.
    await deploy(Effect.void).pipe(Effect.runPromise);
    expect(api.size()).toBe(0);
  });

  test("refuses unowned backend, handles insert conflict, scheme mismatch, and non-convergence", async () => {
    // 1. Existing unowned backend -> EdgeComputeResourceUnowned on reconcile and skipped on delete.
    const foreign: FakeBackendState = {
      id: "foreign-1",
      name: "kvitbit-staging-static",
      selfLink: `${computeRoot}/projects/${project}/global/backendServices/kvitbit-staging-static`,
      creationTimestamp: "2026-12-18T00:00:00Z",
      description: "Created manually",
      fingerprint: "fp-foreign",
      loadBalancingScheme: "EXTERNAL_MANAGED",
      protocol: "HTTPS",
      backends: [{ group: baseBackendProps().backendGroup }],
      securityPolicy: baseBackendProps().securityPolicy,
      enableCDN: false,
      logConfig: { enable: true, sampleRate: 0.5 },
    };
    const foreignApi = makeFakeBackendApi(foreign);
    await expect(
      makeDeployer(foreignApi.client)(
        declareEdgeBackendService("EdgeStaticBackend")(baseBackendProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("not owned by this stack");

    // 2. Insert 409 conflict where live object is owned -> admits via ownership marker.
    const marker = `${ownershipPrefix("EdgeStaticBackend")}\nStatic edge backend`;
    const conflictApi = makeFakeBackendApi(undefined);
    conflictApi.setConflictOnInsert(true);
    let gets = 0;
    const conflictClient = HttpClient.make((request, url) => {
      if (request.method === "GET" && Str.includes("/global/backendServices/")(url.pathname)) {
        gets++;
        if (gets === 3) {
          conflictApi.setLive({ ...foreign, id: "be-conflict", description: marker });
        }
      }
      return conflictApi.client.execute(request);
    });
    const adopted = await makeDeployer(conflictClient)(
      declareEdgeBackendService("EdgeStaticBackend")(baseBackendProps({ omitCdn: true })),
    ).pipe(Effect.runPromise);
    expect(adopted.output?.id).toBe("be-conflict");

    // 3. Immutable loadBalancingScheme mismatch -> EdgeComputeResourceNotConverged.
    const wrongSchemeApi = makeFakeBackendApi({
      ...foreign,
      description: marker,
      loadBalancingScheme: "INTERNAL_SELF_MANAGED",
    });
    await expect(
      makeDeployer(wrongSchemeApi.client)(
        declareEdgeBackendService("EdgeStaticBackend")(baseBackendProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("did not converge: loadBalancingScheme");

    // 4. Patch does not converge all drifted fields + securityPolicy -> reports all remaining fields.
    const stuckApi = makeFakeBackendApi({
      ...foreign,
      description: marker,
      protocol: "HTTP",
      backends: [],
      enableCDN: false,
      logConfig: { enable: false },
      securityPolicy: undefined,
    });
    stuckApi.setIgnorePatchWrite(true);
    stuckApi.setIgnoreSecurityPolicyWrite(true);
    await expect(
      makeDeployer(stuckApi.client)(
        declareEdgeBackendService("EdgeStaticBackend")(baseBackendProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow(
      "did not converge: protocol, backends, logConfig, enableCDN, cdnPolicy, securityPolicy",
    );

    // 5. Patch settled with wrong targetId -> EdgeComputeResourceUnowned.
    const hijackedApi = makeFakeBackendApi({
      ...foreign,
      description: marker,
      protocol: "HTTP",
    });
    hijackedApi.setPatchTargetIdOverride("different-id");
    await expect(
      makeDeployer(hijackedApi.client)(
        declareEdgeBackendService("EdgeStaticBackend")(baseBackendProps({ omitCdn: true })),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("not owned by this stack");
  });
});

interface FakePolicyRule {
  priority: number;
  action: string;
  description?: string;
  preview?: boolean;
  match?: Schema.Json;
  preconfiguredWafConfig?: { exclusions?: Array<Schema.Json> };
  rateLimitOptions?: Schema.Json;
}

interface FakePolicyState {
  id: string;
  name: string;
  selfLink: string;
  creationTimestamp: string;
  description: string;
  fingerprint: string;
  type: string;
  rules: Array<FakePolicyRule>;
}

function makeFakeSecurityPolicyApi(initial?: FakePolicyState) {
  const store = new Map<string, FakePolicyState>();
  if (initial !== undefined) store.set(initial.name, initial);
  let failNextRuleWith503 = false;
  let ignoreRuleWrites = false;
  let conflictOnInsert = false;
  let nextId = 200;
  const requests: Array<{ method: string; path: string; priority: string | null; body: JsonObj }> =
    [];

  const nameFromPath = (pathname: string) => {
    const marker = "/global/securityPolicies/";
    const idx = Option.getOrElse(Str.indexOf(marker)(pathname), () => -1);
    if (idx < 0) return "";
    return Str.split(Str.slice(idx + marker.length)(pathname), "/")[0] ?? "";
  };

  const toRuleJson = (r: FakePolicyRule): Schema.Json => {
    const entries: Array<[string, Schema.Json]> = [
      ["priority", r.priority],
      ["action", r.action],
    ];
    if (r.description !== undefined) entries.push(["description", r.description]);
    if (r.preview !== undefined) entries.push(["preview", r.preview]);
    if (r.match !== undefined) entries.push(["match", r.match]);
    if (r.preconfiguredWafConfig !== undefined) {
      entries.push(["preconfiguredWafConfig", r.preconfiguredWafConfig]);
    }
    if (r.rateLimitOptions !== undefined) entries.push(["rateLimitOptions", r.rateLimitOptions]);
    return EffectRecord.fromEntries(entries);
  };

  const toJson = (p: FakePolicyState): Schema.Json => ({
    id: p.id,
    name: p.name,
    selfLink: p.selfLink,
    creationTimestamp: p.creationTimestamp,
    description: p.description,
    fingerprint: p.fingerprint,
    type: p.type,
    rules: Arr.map(p.rules, toRuleJson),
  });

  const parseRule = (obj: JsonObj): FakePolicyRule => {
    const out: FakePolicyRule = {
      priority: Predicate.isNumber(obj["priority"]) ? obj["priority"] : 0,
      action: String(obj["action"] ?? ""),
    };
    if (Predicate.isString(obj["description"])) out.description = obj["description"];
    if (Predicate.isBoolean(obj["preview"])) out.preview = obj["preview"];
    if (obj["match"] !== undefined) out.match = obj["match"];
    const wafConfig = obj["preconfiguredWafConfig"];
    if (Schema.is(Schema.JsonObject)(wafConfig)) {
      const exclusions = wafConfig["exclusions"];
      if (Arr.isArray(exclusions)) {
        out.preconfiguredWafConfig = {
          exclusions: Arr.filter(exclusions, Schema.is(Schema.Json)),
        };
      }
    }
    if (obj["rateLimitOptions"] !== undefined) out.rateLimitOptions = obj["rateLimitOptions"];
    return out;
  };

  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const body = readRequestBody(request);
      const priority = url.searchParams.get("priority");
      requests.push({ method: request.method, path: url.pathname, priority, body });

      if (request.method === "GET" && Str.includes("/global/securityPolicies/")(url.pathname)) {
        const live = store.get(nameFromPath(url.pathname));
        return live !== undefined ? jsonReply(request, toJson(live)) : jsonReply(request, {}, 404);
      }
      if (request.method === "POST" && Str.endsWith("/global/securityPolicies")(url.pathname)) {
        if (conflictOnInsert) {
          conflictOnInsert = false;
          return jsonReply(request, {}, 409);
        }
        const name = String(body["name"] ?? "");
        const rawRules = Arr.isArray(body["rules"]) ? body["rules"] : [];
        const created: FakePolicyState = {
          id: `sp-${nextId++}`,
          name,
          selfLink: `${computeRoot}/projects/${project}/global/securityPolicies/${name}`,
          creationTimestamp: "2026-12-18T00:00:00Z",
          description: String(body["description"] ?? ""),
          fingerprint: "sp-fp-1",
          type: String(body["type"] ?? ""),
          rules: Arr.flatMap(rawRules, (r) =>
            Schema.is(Schema.JsonObject)(r) ? [parseRule(r)] : [],
          ),
        };
        store.set(name, created);
        return jsonReply(request, { name: "op-sp-insert", status: "DONE", targetId: created.id });
      }
      if (request.method === "PATCH" && Str.includes("/global/securityPolicies/")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        store.set(name, {
          ...live,
          description: Predicate.isString(body["description"])
            ? body["description"]
            : live.description,
          fingerprint: "sp-fp-2",
        });
        return jsonReply(request, { name: "op-sp-patch", status: "DONE", targetId: live.id });
      }
      if (request.method === "POST" && Str.endsWith("/addRule")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        if (failNextRuleWith503) {
          failNextRuleWith503 = false;
          // Simulate lost answer where mutation applied before returning 503.
          store.set(name, { ...live, rules: [...live.rules, parseRule(body)] });
          return jsonReply(request, {}, 503);
        }
        if (!ignoreRuleWrites) {
          store.set(name, { ...live, rules: [...live.rules, parseRule(body)] });
        }
        return jsonReply(request, { name: "op-add-rule", status: "DONE", targetId: live.id });
      }
      if (request.method === "POST" && Str.endsWith("/patchRule")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        const prio = Number(priority);
        if (!ignoreRuleWrites) {
          const nextRule = parseRule({ ...body, priority: prio });
          store.set(name, {
            ...live,
            rules: Arr.map(live.rules, (r) => (r.priority === prio ? nextRule : r)),
          });
        }
        return jsonReply(request, { name: "op-patch-rule", status: "DONE", targetId: live.id });
      }
      if (request.method === "POST" && Str.endsWith("/removeRule")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        const prio = Number(priority);
        if (!ignoreRuleWrites) {
          store.set(name, { ...live, rules: Arr.filter(live.rules, (r) => r.priority !== prio) });
        }
        return jsonReply(request, { name: "op-rem-rule", status: "DONE", targetId: live.id });
      }
      if (request.method === "DELETE" && Str.includes("/global/securityPolicies/")(url.pathname)) {
        const name = nameFromPath(url.pathname);
        const live = store.get(name);
        if (live === undefined) return jsonReply(request, {}, 404);
        store.delete(name);
        return jsonReply(request, { name: "op-sp-del", status: "DONE", targetId: live.id });
      }
      return jsonReply(request, {}, 404);
    }),
  );

  return {
    client,
    requests,
    getLive: (name = "kvitbit-staging-waf") => store.get(name),
    size: () => store.size,
    setLive: (next: FakePolicyState) => {
      store.set(next.name, next);
    },
    setFailNextRuleWith503: (v: boolean) => {
      failNextRuleWith503 = v;
    },
    setIgnoreRuleWrites: (v: boolean) => {
      ignoreRuleWrites = v;
    },
    setConflictOnInsert: (v: boolean) => {
      conflictOnInsert = v;
    },
  };
}

const defaultRule: EdgeSecurityPolicyRule = {
  priority: 2147483647,
  action: "allow",
  description: "Default allow",
  preview: false,
  match: { versionedExpr: "SRC_IPS_V1", config: { srcIpRanges: ["*"] } },
};

const sqliRule = (preview: boolean): EdgeSecurityPolicyRule => ({
  priority: 1000,
  action: "deny(403)",
  description: "OWASP SQLi",
  preview,
  match: { expr: { expression: "evaluatePreconfiguredWaf('sqli-v33-stable')" } },
});

const rateLimitRule: EdgeSecurityPolicyRule = {
  priority: 2000,
  action: "throttle",
  description: "Auth rate limit",
  preview: false,
  match: { expr: { expression: "request.path.matches('^/api/auth/')" } },
  rateLimitOptions: {
    conformAction: "allow",
    exceedAction: "deny(429)",
    enforceOnKey: "IP",
    rateLimitThreshold: { count: 60, intervalSec: 60 },
  },
};

const basePolicyProps = (
  overrides: Partial<EdgeSecurityPolicyProps> = {},
): EdgeSecurityPolicyProps => ({
  project,
  name: "kvitbit-staging-waf",
  description: "Edge Cloud Armor policy",
  type: "CLOUD_ARMOR",
  rules: [sqliRule(true), defaultRule],
  ...overrides,
});

describe("EdgeSecurityPolicyProvider", () => {
  test("creates, patches description & rules (add/patch/remove + WAF exclusion clear), recovers from ambiguous 503 rule pass, replaces, and deletes", async () => {
    const api = makeFakeSecurityPolicyApi();
    const deploy = makeDeployer(api.client);

    // 1. Create security policy.
    const created = await deploy(
      declareEdgeSecurityPolicy("EdgeSecurityPolicy")(basePolicyProps()),
    ).pipe(Effect.runPromise);
    expect(created.output?.id).toBe("sp-200");
    expect(created.output?.rules).toHaveLength(2);
    expect(created.output?.description).toBe("Edge Cloud Armor policy");

    // 2. Inject live drift: undeclared rule 3000, WAF exclusions on rule 1000, drifted description.
    const current = api.getLive();
    expect(current).toBeDefined();
    if (current !== undefined) {
      const [firstRule, secondRule] = current.rules;
      if (firstRule !== undefined && secondRule !== undefined) {
        api.setLive({
          ...current,
          description: "drifted policy description",
          rules: [
            {
              ...firstRule,
              preconfiguredWafConfig: { exclusions: [{ targetRuleSet: "sqli-v33-stable" }] },
            },
            {
              priority: 3000,
              action: "deny(403)",
              description: "Stale manual rule",
              preview: false,
              match: { versionedExpr: "SRC_IPS_V1", config: { srcIpRanges: ["10.0.0.0/8"] } },
            },
            secondRule,
          ],
        });
      }
    }
    // Simulate a lost 503 on the first addRule so syncSecurityPolicyRules rereads and finishes on pass 2!
    api.setFailNextRuleWith503(true);
    api.requests.length = 0;

    const updated = await deploy(
      declareEdgeSecurityPolicy("EdgeSecurityPolicy")(
        basePolicyProps({
          description: "Enforced Cloud Armor policy",
          rules: [sqliRule(false), rateLimitRule, defaultRule],
        }),
      ),
    ).pipe(Effect.runPromise);
    expect(updated.output?.description).toBe("Enforced Cloud Armor policy");
    expect(updated.output?.rules).toHaveLength(3);

    const methods = Arr.map(api.requests, (r) => `${r.method} ${Str.split(r.path, "/").at(-1)}`);
    expect(methods).toContain("PATCH kvitbit-staging-waf");
    expect(methods).toContain("POST addRule");
    expect(methods).toContain("POST patchRule");
    expect(methods).toContain("POST removeRule");
    // Patch rule cleared preconfiguredWafConfig.exclusions and sent preview: false!
    const patchReq = Option.getOrUndefined(
      Arr.findFirst(api.requests, (r) => Str.endsWith("/patchRule")(r.path)),
    );
    expect(patchReq?.body["preview"]).toBe(false);
    expect(patchReq?.body["preconfiguredWafConfig"]).toEqual({ exclusions: [] });
    // Undeclared rule 3000 was removed, default rule 2147483647 was never removed.
    const removedPriorities = Arr.map(
      Arr.filter(api.requests, (r) => Str.endsWith("/removeRule")(r.path)),
      (r) => r.priority,
    );
    expect(removedPriorities).toEqual(["3000"]);

    // 3. Name change replaces policy (diffSecurityPolicy).
    const renamed = await deploy(
      declareEdgeSecurityPolicy("EdgeSecurityPolicy")(
        basePolicyProps({ name: "kvitbit-staging-waf-v2" }),
      ),
    ).pipe(Effect.runPromise);
    expect(renamed.output?.name).toBe("kvitbit-staging-waf-v2");

    // 4. Destroy removes owned policy cleanly.
    await deploy(Effect.void).pipe(Effect.runPromise);
    expect(api.size()).toBe(0);
  });

  test("refuses unowned policy, type mismatch, and non-converging rules", async () => {
    const marker = `${ownershipPrefix("EdgeSecurityPolicy")}\nEdge Cloud Armor policy`;
    const baseLive: FakePolicyState = {
      id: "sp-300",
      name: "kvitbit-staging-waf",
      selfLink: `${computeRoot}/projects/${project}/global/securityPolicies/kvitbit-staging-waf`,
      creationTimestamp: "2026-12-18T00:00:00Z",
      description: "Foreign policy",
      fingerprint: "fp-1",
      type: "CLOUD_ARMOR",
      rules: [],
    };

    // 1. Unowned existing policy -> EdgeComputeResourceUnowned.
    const foreignApi = makeFakeSecurityPolicyApi(baseLive);
    await expect(
      makeDeployer(foreignApi.client)(
        declareEdgeSecurityPolicy("EdgeSecurityPolicy")(basePolicyProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("not owned by this stack");

    // 2. Immutable type mismatch -> EdgeComputeResourceNotConverged.
    const wrongTypeApi = makeFakeSecurityPolicyApi({
      ...baseLive,
      description: marker,
      type: "CLOUD_ARMOR_EDGE",
    });
    await expect(
      makeDeployer(wrongTypeApi.client)(
        declareEdgeSecurityPolicy("EdgeSecurityPolicy")(basePolicyProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow("did not converge: type");

    // 3. Non-converging rule writes -> reports missing/differing/undeclared rules.
    const stuckApi = makeFakeSecurityPolicyApi({
      ...baseLive,
      description: marker,
      rules: [
        {
          priority: 1000,
          action: "allow",
          description: "wrong",
          preview: false,
          match: { expr: { expression: "true" } },
        },
        {
          priority: 4000,
          action: "deny(403)",
          description: "extra",
          preview: false,
          match: { versionedExpr: "SRC_IPS_V1", config: { srcIpRanges: ["*"] } },
        },
      ],
    });
    stuckApi.setIgnoreRuleWrites(true);
    await expect(
      makeDeployer(stuckApi.client)(
        declareEdgeSecurityPolicy("EdgeSecurityPolicy")(basePolicyProps()),
      ).pipe(Effect.runPromise),
    ).rejects.toThrow(
      "did not converge: rule 2147483647 missing, rule 1000 differs, rule 4000 undeclared",
    );
    // 4. Insert 409 conflict where live policy is owned -> admits via ownership marker.
    const conflictApi = makeFakeSecurityPolicyApi(undefined);
    conflictApi.setConflictOnInsert(true);
    let gets = 0;
    const conflictClient = HttpClient.make((request, url) => {
      if (request.method === "GET" && Str.includes("/global/securityPolicies/")(url.pathname)) {
        gets++;
        if (gets === 3) {
          conflictApi.setLive({ ...baseLive, id: "sp-conflict", description: marker });
        }
      }
      return conflictApi.client.execute(request);
    });
    const adopted = await makeDeployer(conflictClient)(
      declareEdgeSecurityPolicy("EdgeSecurityPolicy")(basePolicyProps()),
    ).pipe(Effect.runPromise);
    expect(adopted.output?.id).toBe("sp-conflict");
  });
});
