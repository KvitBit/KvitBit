import * as Neon from "@distilled.cloud/neon";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Order from "effect/Order";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { neonRequest } from "./neon-http";
import type { NeonSnapshotPort } from "./orchestrator";
import { decode, failure } from "./support";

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
const operationStatus = decode(
  Schema.Struct({ operation: Schema.Struct({ status: Schema.String }) }),
  "Invalid Neon operation status",
);
const newestFirst = Order.make<typeof Snapshot.Type>((left, right) =>
  Order.String(right.created_at, left.created_at),
);
const prefix = "kvitbit-release-";

export interface NeonSnapshotOptions {
  readonly project: string;
  readonly branch: string;
  readonly apiKey: string;
  readonly retention: number;
}

export const makeNeonSnapshots = Effect.fn(function* (
  options: NeonSnapshotOptions,
): Effect.fn.Return<NeonSnapshotPort, never, HttpClient.HttpClient> {
  const http = yield* HttpClient.HttpClient;
  const call = neonRequest(options);
  return {
    create: (release) =>
      createReleaseSnapshot(call, options, release.releaseId).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      ),
  };
});

function createReleaseSnapshot(
  call: ReturnType<typeof neonRequest>,
  options: NeonSnapshotOptions,
  releaseId: string,
) {
  return Effect.gen(function* () {
    if (!Number.isSafeInteger(options.retention) || options.retention < 1) {
      return yield* failure("Neon snapshot retention must be a positive integer");
    }
    // Free projects need their single manual snapshot slot cleared before creation.
    if (options.retention === 1) {
      yield* pruneReleaseSnapshots(call, options, 0);
    }

    const now = yield* Clock.currentTimeMillis;
    const name = `${prefix}${releaseId}-${now}`;
    const { snapshot, operations } = yield* call(
      Neon.createSnapshot({ project_id: options.project, branch_id: options.branch, name }),
      "create snapshot",
    ).pipe(Effect.flatMap(createdSnapshot));
    if (snapshot.source_branch_id !== options.branch || snapshot.name !== name) {
      return yield* failure("Neon returned an unexpected snapshot");
    }

    yield* Effect.forEach(
      operations,
      ({ id }) => waitForSnapshotOperation(call, options.project, id),
      { discard: true, concurrency: 1 },
    );

    if (options.retention > 1) {
      yield* pruneReleaseSnapshots(call, options, options.retention - 1, snapshot.id);
    }
  });
}

function waitForSnapshotOperation(
  call: ReturnType<typeof neonRequest>,
  project_id: string,
  operation_id: string,
) {
  return call(
    Neon.getProjectOperation({ project_id, operation_id }),
    "get snapshot operation",
  ).pipe(
    Effect.flatMap(operationStatus),
    Effect.flatMap(({ operation }) =>
      operation.status === "finished"
        ? Effect.void
        : failure("Neon snapshot operation has not finished"),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
  );
}

function pruneReleaseSnapshots(
  call: ReturnType<typeof neonRequest>,
  { project, branch }: { readonly project: string; readonly branch: string },
  keepCount: number,
  keepId?: string,
) {
  return Effect.gen(function* () {
    const { snapshots } = yield* call(
      Neon.listSnapshots({ project_id: project }),
      "list snapshots",
    ).pipe(Effect.flatMap(listSnapshots));
    const older = Arr.filter(
      snapshots,
      (entry) =>
        entry.id !== keepId &&
        entry.source_branch_id === branch &&
        Str.startsWith(entry.name, prefix),
    );
    yield* Effect.forEach(
      Arr.drop(Arr.sort(older, newestFirst), keepCount),
      (entry) =>
        call(
          Neon.deleteSnapshot({ project_id: project, snapshot_id: entry.id }),
          "delete snapshot",
        ),
      { discard: true, concurrency: 1 },
    );
  });
}
