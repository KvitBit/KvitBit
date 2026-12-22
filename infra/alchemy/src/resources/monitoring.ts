import { Metric } from "@alchemy.run/gcp/Logging";
import {
  WORKER_DIAGNOSTIC_RESOURCE_TYPE,
  workerDiagnosticLogId,
  workerDiagnosticLogName,
} from "@kvitbit/config-contract";
import * as Output from "alchemy/Output";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type KvitbitStackConfig, resourceNames } from "../config";
import {
  AlertPolicy,
  type MetricAggregation,
  NotificationChannel,
  UptimeCheck,
} from "./monitoring-provider";

interface MonitoringContext {
  readonly project: string;
  readonly apiReady: Output.Output<string | undefined>;
  readonly prefix: string;
  readonly serverServiceId: Output.Output<string>;
  readonly notificationChannels: Output.Output<Array<string>> | ReadonlyArray<string>;
}

export const declareMonitoring = Effect.fn("KvitbitStack.declareMonitoring")(function* (
  config: KvitbitStackConfig,
  monitoringApiReady: Output.Output<string | undefined>,
  serverServiceId: Output.Output<string>,
  edgeHttpsForwardingRule?: Output.Output<string | undefined>,
) {
  const target = uptimeTarget(config);
  if (target === null && config.alertEmail === undefined) return;

  // Delay the providers' first read until Service Usage has enabled the API.
  const project = config.projectId;
  const apiReady = monitoringApiReady;
  const { prefix } = resourceNames(config);
  const channel =
    config.alertEmail === undefined
      ? undefined
      : yield* NotificationChannel("MonitoringEmail", {
          project,
          apiReady,
          displayName: `${prefix} operations email`,
          email: config.alertEmail,
        });
  const notificationChannels = channel?.name.pipe(Output.map((name) => [name])) ?? [];
  const ctx: MonitoringContext = {
    project,
    apiReady,
    prefix,
    serverServiceId,
    notificationChannels,
  };

  yield* AlertPolicy("MonitoringCloudRunErrors", {
    project,
    apiReady,
    displayName: `${prefix} Cloud Run 5xx rate`,
    condition: serverServiceId.pipe(Output.map(errorRateCondition)),
    notificationChannels,
  });

  yield* declareDependencyMonitoring(ctx);
  yield* declareDiagnosticMonitoring(ctx);

  if (target !== null) {
    yield* declareReadinessMonitoring(ctx, target, edgeHttpsForwardingRule);
  }
});

const declareDependencyMonitoring = Effect.fn("KvitbitStack.declareDependencyMonitoring")(
  function* ({
    project,
    apiReady,
    prefix,
    serverServiceId,
    notificationChannels,
  }: MonitoringContext) {
    const failures = yield* Metric("DependencyFailures", {
      metricId: `${prefix}-dependency-failures`,
      filter: cloudRunLogFilter(serverServiceId, [
        "severity=ERROR",
        'jsonPayload.annotations.event="dependency_unavailable"',
        "jsonPayload.annotations.dependency:*",
      ]),
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        labels: [{ key: "dependency", valueType: "STRING" }],
      },
      labelExtractors: { dependency: "EXTRACT(jsonPayload.annotations.dependency)" },
    });
    yield* AlertPolicy("MonitoringDependencyFailures", {
      project,
      apiReady,
      displayName: `${prefix} dependency unavailable`,
      condition: userMetricThreshold({
        displayName: "Three failures of the same dependency in twenty minutes",
        metricId: failures.metricId,
        alignmentPeriod: "1200s",
        groupByFields: ["metric.label.dependency"],
        thresholdValue: 2,
      }),
      notificationChannels,
    });
  },
);

const declareDiagnosticMonitoring = Effect.fn("KvitbitStack.declareDiagnosticMonitoring")(
  function* ({
    project,
    apiReady,
    prefix,
    serverServiceId,
    notificationChannels,
  }: MonitoringContext) {
    const signals = yield* Metric("DiagnosticSignals", {
      metricId: `${prefix}-diagnostic-signals`,
      filter: cloudRunLogFilter(serverServiceId, [
        "severity=ERROR",
        'jsonPayload.annotations.event="diagnostic_signal"',
        "jsonPayload.annotations.signal:*",
      ]),
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        labels: [
          { key: "signal", valueType: "STRING" },
          { key: "event_kind", valueType: "STRING" },
          { key: "operation", valueType: "STRING" },
          { key: "provider", valueType: "STRING" },
          { key: "phase", valueType: "STRING" },
          { key: "reason", valueType: "STRING" },
        ],
      },
      labelExtractors: {
        signal: "EXTRACT(jsonPayload.annotations.signal)",
        event_kind: "EXTRACT(jsonPayload.annotations.eventKind)",
        operation: "EXTRACT(jsonPayload.annotations.operation)",
        provider: "EXTRACT(jsonPayload.annotations.provider)",
        phase: "EXTRACT(jsonPayload.annotations.phase)",
        reason: "EXTRACT(jsonPayload.annotations.reason)",
      },
    });

    yield* AlertPolicy("MonitoringDiagnosticDeliveryFailures", {
      project,
      apiReady,
      displayName: `${prefix} diagnostic delivery failure`,
      condition: userMetricThreshold({
        displayName: "Any diagnostic sink delivery failure in five minutes",
        metricId: signals.metricId,
        extraFilter: 'metric.label.signal="sink_delivery_failed"',
        alignmentPeriod: "300s",
        groupByFields: ["metric.label.operation", "metric.label.reason"],
        thresholdValue: 0,
      }),
      notificationChannels,
    });

    yield* AlertPolicy("MonitoringUnknownClassifications", {
      project,
      apiReady,
      displayName: `${prefix} unknown failure classification`,
      condition: userMetricThreshold({
        displayName: "Any unknown failure classification in five minutes",
        metricId: signals.metricId,
        extraFilter: 'metric.label.signal="unknown_classification"',
        alignmentPeriod: "300s",
        groupByFields: ["metric.label.operation", "metric.label.provider", "metric.label.reason"],
        thresholdValue: 0,
      }),
      notificationChannels,
    });

    yield* AlertPolicy("MonitoringMissingTerminalEvidence", {
      project,
      apiReady,
      displayName: `${prefix} unresolved or missing import terminal evidence`,
      condition: userMetricThreshold({
        displayName: "Any unresolved import attempt or missing terminal evidence in five minutes",
        metricId: signals.metricId,
        extraFilter:
          '(metric.label.signal="attempt_unresolved" OR metric.label.signal="missing_terminal_evidence")',
        alignmentPeriod: "300s",
        groupByFields: [
          "metric.label.signal",
          "metric.label.operation",
          "metric.label.provider",
          "metric.label.phase",
        ],
        thresholdValue: 0,
      }),
      notificationChannels,
    });

    const attempts = yield* Metric("ImportAttemptEvents", {
      metricId: `${prefix}-import-attempt-events`,
      filter: cloudRunLogFilter(serverServiceId, [
        'jsonPayload.annotations.event=~"^diagnostic\\.(attempt_started|attempt_terminal|attempt_unresolved|attempt_reconciled|operation_failure)$"',
        'jsonPayload.annotations.operation="imports.execute"',
        'jsonPayload.annotations.eventKind=~"^(attempt_started|attempt_terminal|attempt_unresolved|attempt_reconciled|operation_failure)$"',
      ]),
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        labels: [
          { key: "event_kind", valueType: "STRING" },
          { key: "operation", valueType: "STRING" },
          { key: "provider", valueType: "STRING" },
          { key: "phase", valueType: "STRING" },
          { key: "failure_class", valueType: "STRING" },
          { key: "reason", valueType: "STRING" },
        ],
      },
      labelExtractors: {
        event_kind: "EXTRACT(jsonPayload.annotations.eventKind)",
        operation: "EXTRACT(jsonPayload.annotations.operation)",
        provider: "EXTRACT(jsonPayload.annotations.provider)",
        phase: "EXTRACT(jsonPayload.annotations.phase)",
        failure_class: "EXTRACT(jsonPayload.annotations.failureClass)",
        reason: "EXTRACT(jsonPayload.annotations.reason)",
      },
    });

    yield* AlertPolicy("MonitoringImportAttemptFailures", {
      project,
      apiReady,
      displayName: `${prefix} import attempt failures`,
      condition: userMetricThreshold({
        displayName: "Three failed import attempts of the same class in twenty minutes",
        metricId: attempts.metricId,
        extraFilter:
          'metric.label.event_kind="attempt_terminal" AND metric.label.failure_class!=""',
        alignmentPeriod: "1200s",
        groupByFields: [
          "metric.label.provider",
          "metric.label.phase",
          "metric.label.failure_class",
          "metric.label.reason",
        ],
        thresholdValue: 2,
      }),
      notificationChannels,
    });

    const workerLogName = workerDiagnosticLogName({
      projectId: project,
      logId: workerDiagnosticLogId(prefix),
    });
    const workerSignals = yield* Metric("WorkerDiagnosticSignals", {
      metricId: `${prefix}-worker-diagnostic-signals`,
      filter: workerLogFilter(workerLogName, [
        "severity=ERROR",
        'jsonPayload.annotations.event="diagnostic_signal"',
        "jsonPayload.annotations.signal:*",
      ]),
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        labels: [
          { key: "signal", valueType: "STRING" },
          { key: "event_kind", valueType: "STRING" },
          { key: "operation", valueType: "STRING" },
          { key: "provider", valueType: "STRING" },
          { key: "phase", valueType: "STRING" },
          { key: "reason", valueType: "STRING" },
        ],
      },
      labelExtractors: {
        signal: "EXTRACT(jsonPayload.annotations.signal)",
        event_kind: "EXTRACT(jsonPayload.annotations.eventKind)",
        operation: "EXTRACT(jsonPayload.annotations.operation)",
        provider: "EXTRACT(jsonPayload.annotations.provider)",
        phase: "EXTRACT(jsonPayload.annotations.phase)",
        reason: "EXTRACT(jsonPayload.annotations.reason)",
      },
    });

    yield* Metric("WorkerImportAttemptEvents", {
      metricId: `${prefix}-worker-import-attempt-events`,
      filter: workerLogFilter(workerLogName, [
        'jsonPayload.annotations.event=~"^diagnostic\\.(attempt_started|attempt_terminal|attempt_unresolved|attempt_reconciled|operation_failure)$"',
        'jsonPayload.annotations.operation="imports.execute"',
        'jsonPayload.annotations.eventKind=~"^(attempt_started|attempt_terminal|attempt_unresolved|attempt_reconciled|operation_failure)$"',
      ]),
      metricDescriptor: {
        metricKind: "DELTA",
        valueType: "INT64",
        labels: [
          { key: "event_kind", valueType: "STRING" },
          { key: "operation", valueType: "STRING" },
          { key: "provider", valueType: "STRING" },
          { key: "phase", valueType: "STRING" },
          { key: "failure_class", valueType: "STRING" },
          { key: "reason", valueType: "STRING" },
        ],
      },
      labelExtractors: {
        event_kind: "EXTRACT(jsonPayload.annotations.eventKind)",
        operation: "EXTRACT(jsonPayload.annotations.operation)",
        provider: "EXTRACT(jsonPayload.annotations.provider)",
        phase: "EXTRACT(jsonPayload.annotations.phase)",
        failure_class: "EXTRACT(jsonPayload.annotations.failureClass)",
        reason: "EXTRACT(jsonPayload.annotations.reason)",
      },
    });

    yield* AlertPolicy("MonitoringWorkerDiagnosticDeliveryFailures", {
      project,
      apiReady,
      displayName: `${prefix} worker diagnostic delivery failure`,
      condition: userMetricThreshold({
        displayName: "Any worker diagnostic sink delivery failure in five minutes",
        metricId: workerSignals.metricId,
        resourceType: WORKER_DIAGNOSTIC_RESOURCE_TYPE,
        extraFilter: 'metric.label.signal="sink_delivery_failed"',
        alignmentPeriod: "300s",
        groupByFields: ["metric.label.operation", "metric.label.reason"],
        thresholdValue: 0,
      }),
      notificationChannels,
    });

    yield* AlertPolicy("MonitoringWorkerMissingTerminalEvidence", {
      project,
      apiReady,
      displayName: `${prefix} worker unresolved or missing import terminal evidence`,
      condition: userMetricThreshold({
        displayName:
          "Any worker-reported unresolved import attempt or missing terminal evidence in five minutes",
        metricId: workerSignals.metricId,
        resourceType: WORKER_DIAGNOSTIC_RESOURCE_TYPE,
        extraFilter:
          '(metric.label.signal="attempt_unresolved" OR metric.label.signal="missing_terminal_evidence")',
        alignmentPeriod: "300s",
        groupByFields: [
          "metric.label.signal",
          "metric.label.operation",
          "metric.label.provider",
          "metric.label.phase",
        ],
        thresholdValue: 0,
      }),
      notificationChannels,
    });
  },
);

const declareReadinessMonitoring = Effect.fn("KvitbitStack.declareReadinessMonitoring")(function* (
  { project, apiReady, prefix, serverServiceId, notificationChannels }: MonitoringContext,
  target: URL,
  edgeHttpsForwardingRule?: Output.Output<string | undefined>,
) {
  const readinessDependencies =
    edgeHttpsForwardingRule === undefined
      ? [serverServiceId]
      : [serverServiceId, edgeHttpsForwardingRule];
  const uptime = yield* UptimeCheck("MonitoringReadinessCheck", {
    project,
    apiReady: Output.all(apiReady, ...readinessDependencies).pipe(Output.map(([state]) => state)),
    displayName: `${prefix} HTTPS readiness`,
    host: target.hostname,
    port: target.port === "" ? 443 : Number(target.port),
    period: "60s",
  });
  yield* AlertPolicy("MonitoringReadinessFailure", {
    project,
    apiReady,
    displayName: `${prefix} HTTPS readiness failure`,
    condition: uptime.resourceId.pipe(Output.map(uptimeFailureCondition)),
    notificationChannels,
  });
});

const uptimeTarget = ({ appOrigin, edge }: KvitbitStackConfig) => {
  const origin = appOrigin === undefined ? null : URL.parse(appOrigin);
  if (origin?.protocol === "https:") return origin;
  const edgeDomain = edge?.enableHttps !== undefined ? edge.domains[0] : undefined;
  return edgeDomain === undefined ? null : new URL(`https://${edgeDomain}`);
};

const errorRateCondition = (serviceName: string) => {
  const denominatorFilter = Arr.join(
    [
      'metric.type="run.googleapis.com/request_count"',
      'resource.type="cloud_run_revision"',
      `resource.label.service_name="${serviceName}"`,
    ],
    " AND ",
  );
  // Sum the same five-minute request window across revisions and response codes on both sides.
  const aggregations = [
    {
      alignmentPeriod: "300s",
      perSeriesAligner: "ALIGN_DELTA",
      crossSeriesReducer: "REDUCE_SUM",
    },
  ] satisfies Array<MetricAggregation>;

  return {
    displayName: "HTTP 5xx ratio exceeds 5% over five minutes",
    conditionThreshold: {
      filter: `${denominatorFilter} AND metric.label.response_code_class="5xx"`,
      aggregations,
      denominatorFilter,
      denominatorAggregations: aggregations,
      comparison: "COMPARISON_GT",
      thresholdValue: 0.05,
      duration: "0s",
      trigger: { count: 1 },
    },
  } as const;
};

const cloudRunLogFilter = (
  serverServiceId: Output.Output<string>,
  predicates: ReadonlyArray<string>,
) =>
  serverServiceId.pipe(
    Output.map((service) =>
      Arr.join(
        [
          'resource.type="cloud_run_revision"',
          `resource.labels.service_name="${service}"`,
          ...predicates,
        ],
        " AND ",
      ),
    ),
  );

const workerLogFilter = (logName: string, predicates: ReadonlyArray<string>) =>
  Arr.join(
    [`resource.type="${WORKER_DIAGNOSTIC_RESOURCE_TYPE}"`, `logName="${logName}"`, ...predicates],
    " AND ",
  );

const userMetricThreshold = ({
  displayName,
  metricId,
  resourceType = "cloud_run_revision",
  extraFilter,
  alignmentPeriod,
  groupByFields,
  thresholdValue,
}: {
  readonly displayName: string;
  readonly metricId: Output.Output<string>;
  readonly resourceType?: "cloud_run_revision" | typeof WORKER_DIAGNOSTIC_RESOURCE_TYPE;
  readonly extraFilter?: string;
  readonly alignmentPeriod: "300s" | "1200s";
  readonly groupByFields: ReadonlyArray<string>;
  readonly thresholdValue: number;
}) =>
  ({
    displayName,
    conditionThreshold: {
      filter: metricId.pipe(
        Output.map((id) =>
          extraFilter === undefined
            ? `metric.type="logging.googleapis.com/user/${id}" AND resource.type="${resourceType}"`
            : `metric.type="logging.googleapis.com/user/${id}" AND resource.type="${resourceType}" AND ${extraFilter}`,
        ),
      ),
      aggregations: [
        {
          alignmentPeriod,
          perSeriesAligner: "ALIGN_SUM",
          crossSeriesReducer: "REDUCE_SUM",
          groupByFields,
        },
      ],
      comparison: "COMPARISON_GT",
      thresholdValue,
      duration: "0s",
      trigger: { count: 1 },
    },
  }) as const;

const uptimeFailureCondition = (checkId: string) =>
  ({
    displayName: "Readiness check fails from multiple locations",
    conditionThreshold: {
      filter: Arr.join(
        [
          'metric.type="monitoring.googleapis.com/uptime_check/check_passed"',
          'resource.type="uptime_url"',
          `metric.label.check_id="${checkId}"`,
        ],
        " AND ",
      ),
      aggregations: [
        {
          alignmentPeriod: "300s",
          perSeriesAligner: "ALIGN_NEXT_OLDER",
          crossSeriesReducer: "REDUCE_COUNT_FALSE",
        },
      ],
      comparison: "COMPARISON_GT",
      thresholdValue: 1,
      duration: "120s",
      trigger: { count: 1 },
    },
  }) as const;
