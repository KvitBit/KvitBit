#!/usr/bin/env bun
/**
 * Builds the GCM investigation store rows for past `kvitbit-alert-triage` runs, so later alerts of
 * the same incident or policy/project/resource group join an investigation already being worked.
 *
 *   bun scripts/alert-inbox/workflow/seed-gcm-investigation.ts --since 2026-12-20T00:00:00Z
 *     [--until <iso>] [--triage-dedup-key <dedupKey>] [--apply]
 *
 * Reads the T3 state database read-only and each original with the pinned gcloud configuration.
 * Prints `{key, value}` lines; --apply writes them with `t3 workflow store set`, index last, and
 * refuses when any GCM row already exists. --triage-dedup-key points the investigation at an
 * existing triage run (key `alert/<dedupKey>`) instead of the first firing alert's.
 */
import { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import {
  emptyIndex,
  type GcmInput,
  gcmCandidate,
  type Investigation,
  parseGcmLinks,
  planBatch,
} from "./kvitbit-alert-inbox-lib/gcm";

class SeedError extends Schema.TaggedError<SeedError, { readonly brand: unique symbol }>()(
  "SeedError",
  { message: Schema.String },
) {}

const PREFIX = "kvitbit-alert-inbox/gcm/";
const GCLOUD_TIMEOUT = "60 seconds";

const TRIAGE_INPUTS_SQL = `
  SELECT input_json FROM workflow_runs
   WHERE workflow = 'kvitbit-alert-triage' AND started_at >= ? AND started_at < ?
     AND input_json IS NOT NULL
   ORDER BY started_at`;

// The triage payload fields the grouping reads; the rest of the stored payload is ignored.
const TriageInput = Schema.Struct({
  dedupKey: Schema.String,
  objectKey: Schema.String,
  archiveUri: Schema.String,
  sourceDomain: Schema.String,
  signingDomain: Schema.String,
  fromAddress: Schema.String,
  signedSubject: Schema.NullOr(Schema.String),
  signedDate: Schema.NullOr(Schema.String),
  sensitive: Schema.Boolean,
});
const TriageRows = Schema.Array(Schema.Struct({ input_json: Schema.fromJsonString(TriageInput) }));

interface Options {
  readonly since: string;
  readonly until: string;
  readonly triageDedupKey: string | undefined;
  readonly apply: boolean;
  readonly db: string;
  readonly gcloud: string;
  readonly configuration: string;
}

const readOptions = Effect.fn("SeedGcm.readOptions")(function* () {
  const home = yield* Config.String("HOME").pipe(Config.withDefault("/home/dev"));
  const gcloud = yield* Config.String("KVITBIT_GCLOUD_BIN").pipe(
    Config.withDefault(`${home}/.local/bin/gcloud`),
  );
  const configuration = yield* Config.String("KVITBIT_GCLOUD_CONFIG").pipe(
    Config.withDefault("kvitbit"),
  );
  const { values } = yield* Effect.try({
    try: () =>
      parseArgs({
        options: {
          since: { type: "string" },
          until: { type: "string" },
          "triage-dedup-key": { type: "string" },
          apply: { type: "boolean", default: false },
          db: { type: "string", default: `${home}/.t3/userdata/statev2.sqlite` },
          gcloud: { type: "string", default: gcloud },
          configuration: { type: "string", default: configuration },
        },
      }),
    catch: (cause) => SeedError.make({ message: String(cause) }),
  });
  if (values.since === undefined) return yield* SeedError.make({ message: "--since is required" });
  const options: Options = {
    since: values.since,
    until: values.until ?? "9999",
    triageDedupKey: values["triage-dedup-key"],
    apply: values.apply,
    db: values.db,
    gcloud: values.gcloud,
    configuration: values.configuration,
  };
  return options;
});

const readTriageInputs = Effect.fn("SeedGcm.readTriageInputs")(function* (options: Options) {
  const rows = yield* Effect.acquireUseRelease(
    Effect.try({
      try: () => new Database(options.db, { readonly: true, strict: true }),
      catch: (cause) => SeedError.make({ message: `cannot open ${options.db}: ${String(cause)}` }),
    }),
    (db) =>
      Effect.try({
        try: () => db.query(TRIAGE_INPUTS_SQL).all(options.since, options.until),
        catch: (cause) => SeedError.make({ message: `cannot read triage runs: ${String(cause)}` }),
      }),
    (db) => Effect.sync(() => db.close()),
  );
  const decoded = yield* Schema.decodeUnknownEffect(TriageRows)(rows);
  return Arr.map(decoded, (row) => row.input_json);
});

const concatBytes = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const bytes = new Uint8Array(Arr.reduce(chunks, 0, (total, chunk) => total + chunk.length));
  Arr.reduce(chunks, 0, (offset, chunk) => {
    bytes.set(chunk, offset);
    return offset + chunk.length;
  });
  return bytes;
};

// Runs a command and returns its stdout bytes, failing on a non-zero exit.
const run = Effect.fn("SeedGcm.run")(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const result = yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(ChildProcess.make(command, args));
    return yield* Effect.all(
      {
        stdout: child.stdout.pipe(Stream.runCollect),
        stderr: child.stderr.pipe(Stream.decodeText, Stream.mkString),
        exitCode: child.exitCode,
      },
      { concurrency: "unbounded" },
    );
  }).pipe(
    Effect.scoped,
    Effect.mapError((cause) => SeedError.make({ message: `${command}: ${String(cause)}` })),
  );
  const stdout = concatBytes(result.stdout);
  if (result.exitCode !== 0) {
    const detail = Str.slice(-500)(Str.trim(result.stderr));
    return yield* SeedError.make({
      message: `${command} ${Arr.join(Arr.take(args, 3), " ")} exited with ${result.exitCode}: ${detail}`,
    });
  }
  return stdout;
});

// An unparsable date compares equal, so the stable sort keeps such an alert in run order.
const bySignedDate = Order.mapInput(Order.Number, (input: GcmInput) =>
  Date.parse(input.alert.signedDate ?? ""),
);

const gcmInputs = Effect.fn("SeedGcm.gcmInputs")(function* (options: Options) {
  const alerts = yield* readTriageInputs(options);
  const inputs: Array<GcmInput> = [];
  for (const alert of alerts) {
    const candidate = gcmCandidate(alert);
    if (candidate === null) continue;
    const raw = yield* run(options.gcloud, [
      `--configuration=${options.configuration}`,
      "--quiet",
      "storage",
      "cat",
      alert.archiveUri,
    ]).pipe(Effect.timeout(GCLOUD_TIMEOUT));
    const links = yield* Effect.try({
      try: () => parseGcmLinks(raw),
      catch: (cause) => SeedError.make({ message: `${alert.dedupKey}: ${String(cause)}` }),
    });
    inputs.push({ alert, candidate, links });
  }
  return Arr.sort(inputs, bySignedDate);
});

const pinTriage = (
  investigations: ReadonlyArray<Investigation>,
  forced: string,
): ReadonlyArray<Investigation> =>
  Arr.map(investigations, (investigation) =>
    Arr.some(investigation.evidence, (evidence) => evidence.dedupKey === forced)
      ? { ...investigation, triageRunKey: `alert/${forced}`, triageDedupKey: forced }
      : investigation,
  );

const describe = (investigation: Investigation): string =>
  `investigation ${investigation.id}: policy ${investigation.policyId}, ` +
  `${investigation.incidentIds.length} incidents, ${investigation.evidenceCount} alerts, ` +
  `triage ${investigation.triageRunKey ?? "none"}, ${investigation.openedAt} .. ${investigation.lastSeenAt}`;

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decoder = new TextDecoder();

const applyWrites = Effect.fn("SeedGcm.applyWrites")(function* (
  writes: ReadonlyArray<{ readonly key: string; readonly value: unknown }>,
) {
  const listing = yield* run("t3", ["workflow", "store", "list", PREFIX]);
  const listed = decoder.decode(listing);
  const existing = new Set(Arr.map(Str.split(listed, "\n"), Str.trim));
  const clash = Arr.findFirst(writes, (write) => existing.has(write.key));
  if (clash._tag === "Some") {
    return yield* SeedError.make({
      message: `${clash.value.key} already exists; delete it first or merge by hand`,
    });
  }
  // The index goes last, so a failure part-way leaves no index row pointing at a missing record.
  for (const write of writes) {
    const json = yield* encodeJson(write.value);
    const output = yield* run("t3", ["workflow", "store", "set", write.key, json]);
    yield* Console.error(Str.trimEnd(decoder.decode(output)));
  }
});

const program = Effect.gen(function* () {
  const options = yield* readOptions();
  const inputs = yield* gcmInputs(options);
  const now = yield* Clock.currentTimeMillis;
  const planned = planBatch(emptyIndex(), inputs, () => undefined, now);
  const forced = options.triageDedupKey;
  const investigations =
    forced === undefined ? planned.investigations : pinTriage(planned.investigations, forced);
  if (
    forced !== undefined &&
    !Arr.some(investigations, (investigation) => investigation.triageDedupKey === forced)
  ) {
    return yield* SeedError.make({
      message: `--triage-dedup-key ${forced} is not evidence of any seeded investigation`,
    });
  }
  const writes = [
    ...Arr.map(investigations, (value) => ({ key: `${PREFIX}investigations/${value.id}`, value })),
    { key: `${PREFIX}index`, value: planned.index },
  ];
  yield* Effect.forEach(investigations, (investigation) => Console.error(describe(investigation)), {
    concurrency: 1,
    discard: true,
  });
  if (options.apply) return yield* applyWrites(writes);
  yield* Effect.forEach(writes, (write) => Effect.flatMap(encodeJson(write), Console.log), {
    concurrency: 1,
    discard: true,
  });
});

// Errors go to stderr, so stdout carries only the `{key, value}` lines.
program.pipe(
  Effect.catch((error) =>
    Console.error(`seed-gcm-investigation: ${error.message}`).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.exitCode = 1;
        }),
      ),
    ),
  ),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
);
