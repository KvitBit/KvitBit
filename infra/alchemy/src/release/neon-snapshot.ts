import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { NeonSnapshotPort } from "./orchestrator";
import { decode, failure, request, responseJson } from "./support";

const Snapshot = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  source_branch_id: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
});
const listSnapshots = decode(
  Schema.Struct({ snapshots: Schema.Array(Snapshot) }),
  "Invalid Neon snapshot list",
);
const createdSnapshot = decode(
  Schema.Struct({
    snapshot: Snapshot,
    operations: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
  "Invalid Neon snapshot response",
);
const encodeSnapshot = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
);
const operationStatus = decode(
  Schema.Struct({ operation: Schema.Struct({ status: Schema.String }) }),
  "Invalid Neon operation status",
);
const newestFirst = Order.make<typeof Snapshot.Type>((left, right) =>
  Order.String(right.created_at, left.created_at),
);
const prefix = "kvitbit-release-";

export function makeNeonSnapshots(options: {
  readonly project: string;
  readonly branch: string;
  readonly apiKey: string;
  readonly retention: number;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}): NeonSnapshotPort {
  const base = `https://console.neon.tech/api/v2/projects/${encodeURIComponent(options.project)}`;
  const headers = { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" };
  const branch = encodeURIComponent(options.branch);
  const call = (path: string, method: string, body?: string) =>
    request(`${base}${path}`, { method, headers, body }, options.fetch);

  return {
    create: Effect.fn(function* (release) {
      if (!Number.isSafeInteger(options.retention) || options.retention < 1) {
        return yield* failure("Neon snapshot retention must be a positive integer");
      }
      const now = yield* Clock.currentTimeMillis;
      const name = `${prefix}${release.releaseId}-${now}`;
      const body = yield* encodeSnapshot({ name }).pipe(
        Effect.mapError(() => failure("Invalid Neon snapshot name")),
      );
      const { snapshot, operations } = yield* call(
        `/branches/${branch}/snapshot`,
        "POST",
        body,
      ).pipe(Effect.flatMap(responseJson), Effect.flatMap(createdSnapshot));
      if (snapshot.source_branch_id !== options.branch || snapshot.name !== name) {
        return yield* failure("Neon returned an unexpected snapshot");
      }

      for (const operation of operations) {
        const status = call(`/operations/${encodeURIComponent(operation.id)}`, "GET").pipe(
          Effect.flatMap(responseJson),
          Effect.flatMap(operationStatus),
          Effect.flatMap(({ operation: state }) =>
            state.status === "finished"
              ? Effect.void
              : failure("Neon snapshot operation has not finished"),
          ),
        );
        yield* status.pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }));
      }

      const { snapshots } = yield* call("/snapshots", "GET").pipe(
        Effect.flatMap(responseJson),
        Effect.flatMap(listSnapshots),
      );
      const older = Arr.filter(
        snapshots,
        (entry) =>
          entry.id !== snapshot.id &&
          entry.source_branch_id === options.branch &&
          Str.startsWith(entry.name, prefix),
      );
      yield* Effect.forEach(
        Arr.drop(Arr.sort(older, newestFirst), options.retention - 1),
        (entry) => call(`/snapshots/${encodeURIComponent(entry.id)}`, "DELETE"),
        { discard: true, concurrency: 1 },
      );
    }),
  };
}
