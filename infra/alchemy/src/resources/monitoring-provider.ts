import { createInternalLabels, sanitizeLabelValue } from "@alchemy.run/gcp";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Str from "effect/String";
import { makeGoogleApi } from "../google-api";

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const projectsPattern = /^projects\/[^/]+\/([^/]+)\/([^/]+)$/;

type JsonObject = Schema.JsonObject;
type UptimePeriod = "60s" | "300s" | "600s" | "900s";

interface MonitoringProps {
  readonly project: string;
  readonly displayName: string;
  /** Upstream dependencies that must settle before the first Monitoring API call. */
  readonly apiReady?: string;
}

export interface UptimeCheckProps extends MonitoringProps {
  readonly host: string;
  readonly port: number;
  readonly period: UptimePeriod;
}

export type MetricAggregation = {
  readonly alignmentPeriod: "300s" | "1200s";
  readonly perSeriesAligner: "ALIGN_DELTA" | "ALIGN_NEXT_OLDER" | "ALIGN_SUM";
  readonly groupByFields?: ReadonlyArray<string>;
  readonly crossSeriesReducer: "REDUCE_SUM" | "REDUCE_COUNT_FALSE";
};

type MetricThreshold = {
  readonly filter: string;
  readonly aggregations: ReadonlyArray<MetricAggregation>;
  readonly denominatorFilter?: string;
  readonly denominatorAggregations?: ReadonlyArray<MetricAggregation>;
  readonly comparison: "COMPARISON_GT";
  readonly thresholdValue: number;
  readonly duration: "0s" | "120s";
  readonly trigger: { readonly count: 1 };
};

export interface AlertPolicyProps extends MonitoringProps {
  readonly condition: {
    readonly displayName: string;
    readonly conditionThreshold: MetricThreshold;
  };
  readonly notificationChannels: ReadonlyArray<string>;
}

export interface NotificationChannelProps extends MonitoringProps {
  readonly email: string;
}

interface MonitoringAttributes {
  readonly project: string;
  readonly name: string;
  readonly resourceId: string;
  readonly body: JsonObject;
}

type MonitoringResource<Type extends string, Props extends MonitoringProps> = Resource<
  Type,
  Props,
  MonitoringAttributes
>;

export const UptimeCheck = Resource<
  MonitoringResource<"Kvitbit.Monitoring.UptimeCheck", UptimeCheckProps>
>("Kvitbit.Monitoring.UptimeCheck");
export const AlertPolicy = Resource<
  MonitoringResource<"Kvitbit.Monitoring.AlertPolicy", AlertPolicyProps>
>("Kvitbit.Monitoring.AlertPolicy");
export const NotificationChannel = Resource<
  MonitoringResource<"Kvitbit.Monitoring.NotificationChannel", NotificationChannelProps>
>("Kvitbit.Monitoring.NotificationChannel");

class MonitoringRequestFailed extends Schema.TaggedError<
  MonitoringRequestFailed,
  { readonly brand: unique symbol }
>()("MonitoringRequestFailed", {
  operation: Schema.String,
  resource: Schema.String,
  reason: Schema.String,
  serviceDisabled: Schema.optionalKey(Schema.Boolean),
}) {
  override get message() {
    return `Cloud Monitoring ${this.operation} ${this.resource}: ${this.reason}`;
  }
}

const root = "https://monitoring.googleapis.com/v3";
const generationLabel = "alchemy-instance";
const object = Fn.flow(
  Schema.decodeUnknownOption(Schema.JsonObject),
  Option.getOrElse<JsonObject>(() => ({})),
);

type MonitoringFailure = (reason: string, serviceDisabled?: boolean) => MonitoringRequestFailed;

function monitoringErrorResponse(
  method: HttpClientRequest.HttpClientRequest["method"],
  response: HttpClientResponse.HttpClientResponse,
  failed: MonitoringFailure,
) {
  const { status } = response;
  return response.json.pipe(
    Effect.orElseSucceed(() => ({})),
    Effect.flatMap((body) => {
      const { message, details } = object(object(body)["error"]);
      const serviceDisabled =
        method === "GET" &&
        status === 403 &&
        Arr.isArray(details) &&
        Arr.some(details, (detail) => object(detail)["reason"] === "SERVICE_DISABLED");
      return Effect.fail(
        failed(
          Predicate.isString(message) ? `HTTP ${status}: ${message}` : `HTTP ${status}`,
          serviceDisabled,
        ),
      );
    }),
  );
}

function monitoringResponse(
  method: HttpClientRequest.HttpClientRequest["method"],
  response: HttpClientResponse.HttpClientResponse,
  failed: MonitoringFailure,
): Effect.Effect<JsonObject | undefined, MonitoringRequestFailed> {
  const { status } = response;
  if (status === 404 && (method === "DELETE" || method === "GET")) return Effect.undefined;
  if (status >= 200 && status < 300) {
    return method === "DELETE"
      ? Effect.succeed({})
      : response.json.pipe(
          Effect.mapBoth({
            onSuccess: object,
            onFailure: (error) => failed(`invalid JSON response: ${error.message}`),
          }),
        );
  }
  return monitoringErrorResponse(method, response, failed);
}

const makeMonitoringApi = Effect.fnUntraced(function* () {
  const api = yield* makeGoogleApi();

  const send = (
    request: HttpClientRequest.HttpClientRequest,
    resource: string,
  ): Effect.Effect<JsonObject | undefined, MonitoringRequestFailed> => {
    const failed = (reason: string, serviceDisabled = false) =>
      MonitoringRequestFailed.make({
        operation: request.method,
        resource,
        reason,
        serviceDisabled,
      });

    return api.call({
      request: request.pipe(HttpClientRequest.acceptJson),
      tokenLookup: "once",
      // POST assigns a new ID every time. A later reconcile lists before creating.
      policy: {
        attemptTimeout: "20 seconds",
        backoff: "500 millis",
        retries: request.method === "POST" ? 0 : 3,
      },
      handle: (response) => monitoringResponse(request.method, response, failed),
      retryHandledFailure: (failure) => failure.serviceDisabled === true,
      transientStatus: (status) => failed(`HTTP ${status}`),
      noAnswer: (cause) => failed(cause),
      credentialsUnavailable: () => failed("credentials unavailable"),
    });
  };

  return { send };
});

type MonitoringCollection = "uptimeCheckConfigs" | "alertPolicies" | "notificationChannels";
type MonitoringApi = Effect.Success<ReturnType<typeof makeMonitoringApi>>;

interface MonitoringDefinition<P extends MonitoringProps> {
  readonly collection: MonitoringCollection;
  readonly mutable: (props: P, live?: JsonObject) => JsonObject;
  readonly createFields?: (props: P) => JsonObject;
  readonly immutableMatches?: (props: P, live: JsonObject) => boolean;
  readonly immutableChanged?: (current: P, next: JsonObject) => boolean;
  readonly verifyReadback?: boolean;
}

interface MonitoringIdentity {
  readonly fqn: string;
  readonly instanceId: string;
}

interface MonitoringSearch<P extends MonitoringProps> {
  readonly props: P;
  readonly labels: Record<string, string>;
  readonly generation: string;
  readonly previous?: MonitoringAttributes | undefined;
}

type MatchKind = "exact" | "owned" | "foreign";

const collectionUrl = (project: string, collection: MonitoringCollection) =>
  `${root}/projects/${project}/${collection}`;

function attributes(
  collection: MonitoringCollection,
  project: string,
  body: JsonObject,
): Effect.Effect<MonitoringAttributes, MonitoringRequestFailed> {
  const { name } = body;
  if (Predicate.isString(name)) {
    const match = projectsPattern.exec(name);
    const resourceId = match?.[2];
    if (match?.[1] === collection && resourceId !== undefined && resourceId !== "") {
      return Effect.succeed({ project, name, resourceId, body });
    }
  }
  return Effect.fail(
    MonitoringRequestFailed.make({
      operation: "read",
      resource: collection,
      reason: "invalid resource name in response",
    }),
  );
}

function matchKind<P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  { props, labels, generation, previous }: MonitoringSearch<P>,
  body: JsonObject,
): MatchKind | undefined {
  if (
    (previous !== undefined && body["name"] === previous.name) ||
    definition.immutableMatches?.(props, body) === false
  ) {
    return;
  }
  const liveLabels = object(body["userLabels"]);
  if (Arr.every(EffectRecord.toEntries(labels), ([key, value]) => liveLabels[key] === value)) {
    if (liveLabels[generationLabel] === generation) return "exact";
    return previous === undefined ? "owned" : undefined;
  }
  if (body["displayName"] === props.displayName) return "foreign";
}

function selectMatch(
  displayName: string,
  { exact, owned, foreign }: Record<MatchKind, MonitoringAttributes[]>,
) {
  const matching = exact.length > 0 ? exact : [...owned, ...foreign];
  if (matching.length > 1) {
    return Effect.fail(
      MonitoringRequestFailed.make({
        operation: "list",
        resource: displayName,
        reason: "multiple resources match the desired identity",
      }),
    );
  }
  const resource = matching[0];
  return Effect.succeed(
    resource === undefined
      ? undefined
      : { resource, exact: exact.includes(resource), owned: !foreign.includes(resource) },
  );
}

const listMonitoringPage = Effect.fnUntraced(function* (
  api: MonitoringApi,
  collection: MonitoringCollection,
  { project, displayName }: MonitoringProps,
  pageToken: string | undefined,
) {
  const request = HttpClientRequest.get(collectionUrl(project, collection));
  const page = yield* api.send(
    pageToken !== undefined && pageToken !== ""
      ? HttpClientRequest.setUrlParam(request, "pageToken", pageToken)
      : request,
    displayName,
  );
  if (page === undefined) {
    return yield* MonitoringRequestFailed.make({
      operation: "list",
      resource: collection,
      reason: "collection not found",
    });
  }
  return page;
});

const findMonitoring = Effect.fnUntraced(function* <P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  search: MonitoringSearch<P>,
) {
  const { collection } = definition;
  const api = yield* makeMonitoringApi();
  let pageToken: string | undefined;
  const candidates = {
    exact: Arr.empty<MonitoringAttributes>(),
    owned: Arr.empty<MonitoringAttributes>(),
    foreign: Arr.empty<MonitoringAttributes>(),
  };
  do {
    const page: JsonObject = yield* listMonitoringPage(api, collection, search.props, pageToken);
    const entries = page[collection];
    for (const entry of Arr.isArray(entries) ? entries : []) {
      const body = object(entry);
      const kind = matchKind(definition, search, body);
      if (kind !== undefined) {
        const resource = yield* attributes(collection, search.props.project, body);
        candidates[kind].push(resource);
      }
    }
    pageToken = Predicate.isString(page["nextPageToken"]) ? page["nextPageToken"] : undefined;
  } while (pageToken);
  return yield* selectMatch(search.props.displayName, candidates);
});

const readByName = Effect.fnUntraced(function* (
  collection: MonitoringCollection,
  output: MonitoringAttributes,
) {
  const api = yield* makeMonitoringApi();
  const body = yield* api.send(HttpClientRequest.get(`${root}/${output.name}`), output.name);
  return body === undefined ? undefined : yield* attributes(collection, output.project, body);
});

const readMonitoring = <P extends MonitoringProps>(definition: MonitoringDefinition<P>) =>
  Effect.fnUntraced(function* ({
    olds,
    output,
    previous,
    fqn,
    instanceId,
  }: MonitoringIdentity & {
    olds: P;
    output: MonitoringAttributes | undefined;
    previous?: MonitoringAttributes;
  }) {
    if (output !== undefined) return yield* readByName(definition.collection, output);
    const labels = yield* createInternalLabels(fqn);
    const found = yield* findMonitoring(definition, {
      props: olds,
      labels,
      generation: sanitizeLabelValue(instanceId),
      previous,
    });
    if (found === undefined) return;
    return found.owned ? found.resource : Unowned(found.resource);
  });

const mutable = <P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  props: P,
  live?: JsonObject,
) => ({
  displayName: props.displayName,
  ...definition.mutable(props, live),
});

const drifted = <P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  props: P,
  live: JsonObject,
) =>
  Arr.filter(
    EffectRecord.toEntries(mutable(definition, props, live)),
    ([field, value]) => !matches(value, live[field]),
  );

const invalid = <P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  body: JsonObject,
) =>
  definition.verifyReadback === true &&
  body["validity"] !== undefined &&
  object(body["validity"])["code"] !== 0;

function verifyReadback<P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  resource: MonitoringAttributes,
  expected: JsonObject,
): Effect.Effect<MonitoringAttributes, MonitoringRequestFailed> {
  const body = resource.body;
  if (
    definition.verifyReadback === true &&
    (invalid(definition, body) ||
      !Arr.every(EffectRecord.toEntries(expected), ([key, value]) => matches(value, body[key])))
  ) {
    return Effect.fail(
      MonitoringRequestFailed.make({
        operation: "reconcile",
        resource: resource.name,
        reason:
          "alert policy is invalid or its returned configuration differs from the requested policy",
      }),
    );
  }
  return Effect.succeed(resource);
}

const diffMonitoring =
  <P extends MonitoringProps>(definition: MonitoringDefinition<P>) =>
  ({ olds, news, output }: { olds: P; news: Input<P>; output: MonitoringAttributes | undefined }) =>
    Effect.sync(() => {
      const next = object(news);
      if (
        (Predicate.isString(next["project"]) && next["project"] !== olds.project) ||
        definition.immutableChanged?.(olds, next) === true ||
        (isResolved(news) &&
          output !== undefined &&
          definition.immutableMatches?.(news, output.body) === false)
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      if (!isResolved(news)) return;
      return output !== undefined &&
        (invalid(definition, output.body) || drifted(definition, news, output.body).length > 0)
        ? { action: "update" as const }
        : undefined;
    });

const createMonitoring = Effect.fnUntraced(function* <P extends MonitoringProps>(
  api: MonitoringApi,
  definition: MonitoringDefinition<P>,
  { props, labels, generation }: MonitoringSearch<P>,
) {
  const created = yield* api.send(
    HttpClientRequest.post(collectionUrl(props.project, definition.collection)).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        ...mutable(definition, props),
        ...definition.createFields?.(props),
        userLabels: { ...labels, [generationLabel]: generation },
      }),
    ),
    props.displayName,
  );
  const resource = yield* attributes(definition.collection, props.project, created ?? {});
  return yield* verifyReadback(definition, resource, mutable(definition, props, resource.body));
});

const updateMonitoring = Effect.fnUntraced(function* <P extends MonitoringProps>(
  api: MonitoringApi,
  definition: MonitoringDefinition<P>,
  props: P,
  existing: MonitoringAttributes,
) {
  const changed = drifted(definition, props, existing.body);
  const expected = mutable(definition, props, existing.body);
  if (changed.length === 0) return yield* verifyReadback(definition, existing, expected);
  const patched = yield* api.send(
    HttpClientRequest.patch(`${root}/${existing.name}`).pipe(
      HttpClientRequest.setUrlParam(
        "updateMask",
        Arr.join(
          Arr.map(changed, ([field]) => field),
          ",",
        ),
      ),
      HttpClientRequest.bodyJsonUnsafe({
        name: existing.name,
        ...EffectRecord.fromEntries(changed),
      }),
    ),
    existing.name,
  );
  const resource = yield* attributes(definition.collection, props.project, patched ?? {});
  return yield* verifyReadback(definition, resource, expected);
});

const reconcileMonitoring = Effect.fnUntraced(function* <P extends MonitoringProps>(
  definition: MonitoringDefinition<P>,
  {
    fqn,
    instanceId,
    news,
    output,
  }: MonitoringIdentity & {
    news: P;
    output: MonitoringAttributes | undefined;
  },
) {
  const api = yield* makeMonitoringApi();
  const labels = yield* createInternalLabels(fqn);
  const generation = sanitizeLabelValue(instanceId);
  const search = { props: news, labels, generation };
  const known = output === undefined ? undefined : yield* readByName(definition.collection, output);
  const found = known === undefined ? yield* findMonitoring(definition, search) : undefined;
  const existing = known ?? found?.resource;

  if (existing === undefined) return yield* createMonitoring(api, definition, search);
  if (
    (found !== undefined && !found.exact) ||
    definition.immutableMatches?.(news, existing.body) === false
  ) {
    return yield* MonitoringRequestFailed.make({
      operation: "reconcile",
      resource: existing.name,
      reason: "resource does not match the admitted identity",
    });
  }
  return yield* updateMonitoring(api, definition, news, existing);
});

// Monitoring requires alert-policy writes and channel writes to be serialized per project.
// Each stack invocation operates on a single project and holds the Alchemy state lease.
const mutations = Semaphore.makeUnsafe(1);

function monitoringLifecycle<P extends MonitoringProps>(definition: MonitoringDefinition<P>) {
  return {
    stables: ["project", "name", "resourceId"] satisfies Array<keyof MonitoringAttributes>,
    read: readMonitoring(definition),
    diff: diffMonitoring(definition),
    reconcile: (input: Parameters<typeof reconcileMonitoring<P>>[1]) =>
      mutations.withPermit(reconcileMonitoring(definition, input)),
    delete: ({ output }: { output: MonitoringAttributes }) =>
      mutations.withPermit(
        Effect.gen(function* () {
          const api = yield* makeMonitoringApi();
          yield* api.send(HttpClientRequest.delete(`${root}/${output.name}`), output.name);
        }),
      ),
  };
}

// Protobuf can omit empty repeated fields and emit optional defaults.
const protobufDefault = (value: Schema.Json | undefined) =>
  value === undefined ||
  value === "" ||
  value === false ||
  value === 0 ||
  (Predicate.isString(value) && Str.endsWith("_UNSPECIFIED")(value)) ||
  (Arr.isArray(value) && value.length === 0) ||
  (Predicate.isObject(value) && EffectRecord.keys(value).length === 0);

const isJsonArray = Schema.is(Schema.Array(Schema.Json));

// Monitoring omits zero-valued double thresholds from protobuf JSON responses.
const liveField = (current: JsonObject, key: string) =>
  key === "thresholdValue" && current[key] === undefined ? 0 : current[key];

const matches = (desired: Schema.Json | undefined, live: Schema.Json | undefined): boolean => {
  if (isJsonArray(desired)) {
    return isJsonArray(live)
      ? desired.length === live.length &&
          Arr.every(desired, (item, index) => matches(item, live[index]))
      : desired.length === 0 && live === undefined;
  }
  if (Predicate.isObject(desired)) {
    const expected = object(desired);
    const current = object(live);
    return (
      Arr.every(EffectRecord.toEntries(expected), ([key, value]) =>
        matches(value, liveField(current, key)),
      ) &&
      Arr.every(
        EffectRecord.toEntries(current),
        ([key, value]) =>
          EffectRecord.has<string, Schema.Json>(expected, key) || protobufDefault(value),
      )
    );
  }
  return Object.is(desired, live);
};

export const UptimeCheckProvider = Provider.succeed(
  UptimeCheck,
  monitoringLifecycle<UptimeCheckProps>({
    collection: "uptimeCheckConfigs",
    createFields: ({ project, host, period }) => ({
      monitoredResource: { type: "uptime_url", labels: { project_id: project, host } },
      period,
    }),
    immutableChanged: (current, next) =>
      (Predicate.isString(next["host"]) && current.host !== next["host"]) ||
      (Predicate.isString(next["period"]) && current.period !== next["period"]),
    immutableMatches: ({ host, period }, live) => {
      const target = object(live["monitoredResource"]);
      return (
        target["type"] === "uptime_url" &&
        object(target["labels"])["host"] === host &&
        (live["period"] ?? "60s") === period
      );
    },
    mutable: ({ port }) => ({
      httpCheck: {
        requestMethod: "GET",
        // Google returns 404 for public /healthz before Cloud Run. Keep uptime probes off Postgres.
        path: "/ops/liveness",
        port,
        useSsl: true,
        validateSsl: true,
        acceptedResponseStatusCodes: [{ statusValue: 200 }],
      },
      timeout: "10s",
      contentMatchers: [
        {
          matcher: "MATCHES_JSON_PATH",
          // Cloud Monitoring parses MATCHES_JSON_PATH + EXACT_MATCH content as a JSON value.
          content: encodeJson("ok"),
          jsonPathMatcher: { jsonPath: "$.status", jsonMatcher: "EXACT_MATCH" },
        },
      ],
    }),
  }),
);

export const AlertPolicyProvider = Provider.succeed(
  AlertPolicy,
  monitoringLifecycle<AlertPolicyProps>({
    collection: "alertPolicies",
    verifyReadback: true,
    mutable: ({ condition, notificationChannels }, live) => {
      // Each policy owns one condition. Its generated name preserves identity across edits.
      const conditions = live?.["conditions"];
      const name = Arr.isArray(conditions) ? object(conditions[0])["name"] : undefined;
      return {
        combiner: "OR",
        enabled: true,
        conditions: [Predicate.isString(name) ? { ...condition, name } : condition],
        notificationChannels,
      };
    },
  }),
);

export const NotificationChannelProvider = Provider.succeed(
  NotificationChannel,
  monitoringLifecycle<NotificationChannelProps>({
    collection: "notificationChannels",
    createFields: () => ({ type: "email" }),
    immutableMatches: (_props, live) => live["type"] === "email",
    mutable: ({ email }) => ({ enabled: true, labels: { email_address: email } }),
  }),
);
