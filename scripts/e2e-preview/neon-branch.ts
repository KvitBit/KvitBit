#!/usr/bin/env bun
/**
 * Disposable Neon branch manager for Kvitbit preview E2E runs.
 *
 * Commands:
 * - `create`: creates a schema-only branch from `PREVIEW_NEON_PARENT_BRANCH_ID`, waits for
 *   Neon operations and compute readiness, resets schemas for a clean migration run, and writes
 *   `branch_id`, `database_url`, and `database_direct_url` to `GITHUB_OUTPUT`.
 * - `runtime`: after migrations, provision the disposable runtime login and output its URLs.
 * - `delete`: deletes `NEON_BRANCH_ID`.
 * - `reap`: deletes all `preview-*` branches older than `MAX_AGE_MINUTES` (default 120).
 */
import * as Neon from "@distilled.cloud/neon";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { SQL } from "bun";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

class NeonApiError extends Schema.TaggedError<NeonApiError, { readonly brand: unique symbol }>()(
  "NeonApiError",
  { message: Schema.String },
) {}

const createdBranchId = Schema.decodeUnknownOption(
  Schema.Struct({ branch: Schema.Struct({ id: Schema.NonEmptyString }) }),
);

const normalizeNeonUri = (rawUri: string): string => {
  const parsed = new URL(rawUri);
  // Strip channel_binding so JS Postgres clients that don't implement SCRAM-SHA-256-PLUS connect over TLS.
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
};

const waitForOperation = Effect.fn("NeonBranch.waitForOperation")(function* (
  project_id: string,
  operation_id: string,
) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const { operation } = yield* Neon.getProjectOperation({ project_id, operation_id });
    if (operation.status === "finished" || operation.status === "skipped") {
      return;
    }
    if (operation.status === "failed" || operation.status === "cancelled") {
      return yield* NeonApiError.make({
        message: `Neon operation ${operation.id} (${operation.action ?? "unknown"}) ended with ${operation.status}`,
      });
    }
    yield* Effect.sleep(Duration.seconds(2));
  }
  return yield* NeonApiError.make({
    message: `Timed out waiting for Neon operation ${operation_id}`,
  });
});

const resetPreviewSchemasOnce = (directUrl: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new SQL(directUrl)),
    (db) =>
      Effect.tryPromise({
        try: () =>
          db.unsafe(
            `DROP SCHEMA IF EXISTS "auth" CASCADE; DROP SCHEMA IF EXISTS "drizzle" CASCADE; DROP SCHEMA IF EXISTS "public" CASCADE; CREATE SCHEMA "public";`,
          ),
        catch: (cause) => NeonApiError.make({ message: `Schema reset failed: ${String(cause)}` }),
      }),
    (db) => Effect.promise(() => db.close()).pipe(Effect.ignore),
  );

const resetPreviewSchemas = Effect.fn("NeonBranch.resetPreviewSchemas")(function* (
  directUrl: string,
) {
  yield* resetPreviewSchemasOnce(directUrl).pipe(
    Effect.retry({ schedule: Schedule.spaced(Duration.seconds(3)), times: 12 }),
  );
});

const writeGithubOutput = Effect.fn("NeonBranch.writeGithubOutput")(function* (
  entries: ReadonlyArray<readonly [string, string]>,
) {
  const outFile = yield* Config.option(Config.String("GITHUB_OUTPUT"));
  if (Option.isNone(outFile) || outFile.value === "") return;
  const fs = yield* FileSystem.FileSystem;
  const content = Arr.join(
    Arr.map(entries, ([k, v]) => `${k}=${v}\n`),
    "",
  );
  yield* fs.writeFileString(outFile.value, content, { flag: "a" });
});

const maskIfCi = Effect.fn("NeonBranch.maskIfCi")(function* (value: string) {
  const isGha = yield* Config.option(Config.String("GITHUB_ACTIONS"));
  if (Option.isSome(isGha) && isGha.value === "true") {
    yield* Console.log(`::add-mask::${value}`);
  }
});

export const createBranch = Effect.fn("NeonBranch.create")(function* (
  project_id: string,
  resetSchemas: (url: string) => Effect.Effect<void, NeonApiError> = resetPreviewSchemas,
) {
  const previewId = yield* Config.String("KVITBIT_PREVIEW_ID");
  const parentBranchId = yield* Config.String("PREVIEW_NEON_PARENT_BRANCH_ID");
  const branchName = `preview-${previewId}`;

  const created = yield* Neon.createProjectBranch({
    project_id,
    branch: {
      name: branchName,
      parent_id: parentBranchId,
      init_source: "schema-only",
    },
    endpoints: [{ type: "read_write" }],
  }).pipe(Neon.Retry.none);

  const decoded = createdBranchId(created);
  if (Option.isNone(decoded)) {
    return yield* NeonApiError.make({ message: "Neon create response has no valid branch ID" });
  }
  const branchId = decoded.value.branch.id;
  yield* writeGithubOutput([["branch_id", branchId]]);

  yield* Effect.forEach(created.operations, (op) => waitForOperation(project_id, op.id), {
    concurrency: 1,
    discard: true,
  });

  const connection = {
    project_id,
    branch_id: branchId,
    database_name: "neondb",
    role_name: "neondb_owner",
  };
  const direct = yield* Neon.getConnectionURI({ ...connection, pooled: false });
  const pooled = yield* Neon.getConnectionURI({ ...connection, pooled: true });
  const directUrl = normalizeNeonUri(direct.uri);
  const pooledUrl = normalizeNeonUri(pooled.uri);

  yield* maskIfCi(directUrl);
  yield* maskIfCi(pooledUrl);

  // schema-only branches clone empty DDL without drizzle.__drizzle_migrations rows; reset so migrate.ts runs cleanly.
  yield* resetSchemas(directUrl);

  yield* writeGithubOutput([
    ["database_url", pooledUrl],
    ["database_direct_url", directUrl],
  ]);
  yield* Console.log(`Created schema-only Neon preview branch ${branchName} (${branchId})`);
});

// The schema-only branch is destroyed with its login. Never pass the migration
// owner's direct URI to the preview server or the worker.
const provisionRuntime = Effect.fn("NeonBranch.runtime")(function* () {
  const pooled = yield* Config.String("DATABASE_URL");
  const direct = yield* Config.String("DATABASE_URL_UNPOOLED");
  if ((yield* Config.String("GITHUB_ACTIONS")) !== "true") {
    return yield* NeonApiError.make({
      message: "Preview runtime provisioning requires GitHub Actions",
    });
  }
  const password = yield* Effect.acquireUseRelease(
    Effect.sync(() => new SQL(direct)),
    (db) =>
      Effect.tryPromise({
        try: () =>
          db.begin((tx) =>
            tx
              .unsafe(`
          DO $runtime$
          DECLARE pwd text := replace(gen_random_uuid()::text, '-', '');
          BEGIN
            EXECUTE format('CREATE ROLE preview_runtime LOGIN NOINHERIT PASSWORD %L', pwd);
            PERFORM set_config('kvitbit.preview_password', pwd, true);
          END
          $runtime$;
          GRANT USAGE ON SCHEMA public, auth TO preview_runtime;
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, auth TO preview_runtime;
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public, auth TO preview_runtime;
        `)
              .then(() => tx`SELECT current_setting('kvitbit.preview_password') AS password`),
          ),
        catch: () => NeonApiError.make({ message: "Failed to provision preview runtime" }),
      }),
    (db) => Effect.promise(() => db.close()).pipe(Effect.ignore),
  ).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Tuple([Schema.Struct({ password: Schema.NonEmptyString })]),
      ),
    ),
    // Report only the failure kind: a decode message could quote the generated password.
    Effect.catchTag("SchemaError", () =>
      NeonApiError.make({
        message: "Failed to provision preview runtime: unexpected password row",
      }),
    ),
  );
  const runtime = (source: string) => {
    const url = new URL(source);
    url.username = "preview_runtime";
    url.password = password[0].password;
    return url.href;
  };
  yield* maskIfCi(password[0].password);
  yield* maskIfCi(runtime(pooled));
  yield* maskIfCi(runtime(direct));
  yield* writeGithubOutput([
    ["database_url", runtime(pooled)],
    ["database_direct_url", runtime(direct)],
  ]);
});

const deleteBranch = Effect.fn("NeonBranch.delete")(function* (project_id: string) {
  const branchId = yield* Config.String("NEON_BRANCH_ID");
  yield* Neon.deleteProjectBranch({ project_id, branch_id: branchId });
  yield* Console.log(`Deleted Neon preview branch ${branchId}`);
});

const previewBranchName = /^preview-r[0-9]+-[0-9]+$/;

export const reapBranches = Effect.fn("NeonBranch.reap")(function* (project_id: string) {
  const maxAgeMinutes = yield* Config.Int("MAX_AGE_MINUTES").pipe(Config.withDefault(120));
  const nowMs = yield* Clock.currentTimeMillis;
  const cutoffMs = nowMs - maxAgeMinutes * 60_000;
  const parentBranchId = yield* Config.String("PREVIEW_NEON_PARENT_BRANCH_ID");
  const branches: Neon.ListProjectBranchesResponse["branches"] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  do {
    const page = yield* Neon.listProjectBranches({ project_id, cursor });
    branches.push(...page.branches);
    cursor = page.pagination?.next || undefined;
    if (cursor !== undefined && seenCursors.has(cursor)) {
      return yield* NeonApiError.make({ message: "Neon repeated the branch pagination cursor" });
    }
    if (cursor !== undefined) seenCursors.add(cursor);
  } while (cursor !== undefined);

  const stale = Arr.filter(branches, (branch) => {
    if (branch.default === true || branch.protected === true) return false;
    if (branch.parent_id !== parentBranchId || !previewBranchName.test(branch.name)) return false;
    const createdAtMs = Date.parse(branch.created_at);
    return Number.isFinite(createdAtMs) && createdAtMs <= cutoffMs;
  });

  yield* Effect.forEach(
    stale,
    (branch) =>
      Neon.deleteProjectBranch({ project_id, branch_id: branch.id }).pipe(
        Effect.tap(() =>
          Console.log(`Reaped stale Neon preview branch ${branch.name} (${branch.id})`),
        ),
      ),
    { concurrency: 3, discard: true },
  );
  yield* Console.log(`Neon preview branch reap complete (deleted ${stale.length} stale branches).`);
});

const runCommand = Effect.fn("NeonBranch.runCommand")(function* (projectId: string) {
  switch (process.argv[2]) {
    case "create":
      return yield* createBranch(projectId);
    case "delete":
      return yield* deleteBranch(projectId);
    case "reap":
      return yield* reapBranches(projectId);
    default:
      return yield* NeonApiError.make({ message: "Usage: neon-branch.ts <create|delete|reap>" });
  }
});

const program = Effect.gen(function* () {
  if (process.argv[2] === "runtime") return yield* provisionRuntime();
  const apiKey = yield* Config.Redacted("NEON_PREVIEW_API_KEY");
  const projectId = yield* Config.String("PREVIEW_NEON_PROJECT_ID");

  // @effect-diagnostics-next-line strictEffectProvide:off -- The CLI owns its Neon credentials.
  yield* runCommand(projectId).pipe(Effect.provide(Neon.fromApiKey({ apiKey })));
});

if (import.meta.main) {
  BunRuntime.runMain(program.pipe(Effect.provide([BunServices.layer, FetchHttpClient.layer])));
}
