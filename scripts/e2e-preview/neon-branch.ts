#!/usr/bin/env bun
/**
 * Disposable Neon branch manager for Kvitbit preview E2E runs.
 *
 * Commands:
 * - `create`: creates a schema-only branch from `PREVIEW_NEON_PARENT_BRANCH_ID` and writes
 *   `branch_id`, `database_url`, and `database_direct_url` to `GITHUB_OUTPUT`.
 * - `delete`: deletes `NEON_BRANCH_ID`.
 * - `reap`: deletes all `preview-*` branches older than `MAX_AGE_MINUTES` (default 120).
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const NEON_API = "https://console.neon.tech/api/v2";

class NeonApiError extends Schema.TaggedError<NeonApiError, { readonly brand: unique symbol }>()(
  "NeonApiError",
  { message: Schema.String },
) {}

const CreatedBranchSchema = Schema.Struct({
  branch: Schema.Struct({ id: Schema.String, name: Schema.String }),
});
const ConnectionUriSchema = Schema.Struct({ uri: Schema.String });
const BranchListSchema = Schema.Struct({
  branches: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      created_at: Schema.String,
      default: Schema.optional(Schema.Boolean),
      protected: Schema.optional(Schema.Boolean),
    }),
  ),
});

const neonGet = Effect.fn("NeonBranch.get")(function* <A>(
  apiKey: string,
  path: string,
  schema: Schema.Codec<A, unknown>,
) {
  const client = yield* HttpClient.HttpClient;
  const req = HttpClientRequest.get(`${NEON_API}${path}`).pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${apiKey}`),
    HttpClientRequest.setHeader("accept", "application/json"),
  );
  const res = yield* client
    .execute(req)
    .pipe(Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })));
  if (res.status < 200 || res.status >= 300) {
    const body = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
    return yield* NeonApiError.make({ message: `Neon GET ${path} (${res.status}): ${body}` });
  }
  const json = yield* res.json.pipe(
    Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })),
  );
  return yield* Schema.decodeEffect(schema)(json).pipe(
    Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })),
  );
});

interface CreateBranchPayload {
  readonly branch: {
    readonly name: string;
    readonly parent_id: string;
    readonly init_source: "schema-only";
  };
  readonly endpoints: ReadonlyArray<{ readonly type: "read_write" }>;
}

const neonPost = Effect.fn("NeonBranch.post")(function* <A>(
  apiKey: string,
  path: string,
  payload: CreateBranchPayload,
  schema: Schema.Codec<A, unknown>,
) {
  const client = yield* HttpClient.HttpClient;
  const req = yield* HttpClientRequest.post(`${NEON_API}${path}`).pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${apiKey}`),
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.bodyJson(payload),
    Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })),
  );
  const res = yield* client
    .execute(req)
    .pipe(Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })));
  if (res.status < 200 || res.status >= 300) {
    const body = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
    return yield* NeonApiError.make({ message: `Neon POST ${path} (${res.status}): ${body}` });
  }
  const json = yield* res.json.pipe(
    Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })),
  );
  return yield* Schema.decodeEffect(schema)(json).pipe(
    Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })),
  );
});

const neonDelete = Effect.fn("NeonBranch.del")(function* (apiKey: string, path: string) {
  const client = yield* HttpClient.HttpClient;
  const req = HttpClientRequest.delete(`${NEON_API}${path}`).pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${apiKey}`),
    HttpClientRequest.setHeader("accept", "application/json"),
  );
  const res = yield* client
    .execute(req)
    .pipe(Effect.mapError((cause) => NeonApiError.make({ message: String(cause) })));
  if (res.status < 200 || res.status >= 300) {
    const body = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
    return yield* NeonApiError.make({ message: `Neon DELETE ${path} (${res.status}): ${body}` });
  }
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

const createBranch = Effect.fn("NeonBranch.create")(function* (apiKey: string, projectId: string) {
  const previewId = yield* Config.String("KVITBIT_PREVIEW_ID");
  const parentBranchId = yield* Config.String("PREVIEW_NEON_PARENT_BRANCH_ID");
  const branchName = `preview-${previewId}`;

  const created = yield* neonPost(
    apiKey,
    `/projects/${projectId}/branches`,
    {
      branch: {
        name: branchName,
        parent_id: parentBranchId,
        init_source: "schema-only",
      },
      endpoints: [{ type: "read_write" }],
    },
    CreatedBranchSchema,
  );

  const branchId = created.branch.id;
  const baseQuery = `branch_id=${encodeURIComponent(branchId)}&database_name=neondb&role_name=neondb_owner`;
  const direct = yield* neonGet(
    apiKey,
    `/projects/${projectId}/connection_uri?${baseQuery}&pooled=false`,
    ConnectionUriSchema,
  );
  const pooled = yield* neonGet(
    apiKey,
    `/projects/${projectId}/connection_uri?${baseQuery}&pooled=true`,
    ConnectionUriSchema,
  );

  yield* maskIfCi(direct.uri);
  yield* maskIfCi(pooled.uri);
  yield* writeGithubOutput([
    ["branch_id", branchId],
    ["database_url", pooled.uri],
    ["database_direct_url", direct.uri],
  ]);
  yield* Console.log(`Created schema-only Neon preview branch ${branchName} (${branchId})`);
});

const deleteBranch = Effect.fn("NeonBranch.delete")(function* (apiKey: string, projectId: string) {
  const branchId = yield* Config.String("NEON_BRANCH_ID");
  yield* neonDelete(apiKey, `/projects/${projectId}/branches/${encodeURIComponent(branchId)}`);
  yield* Console.log(`Deleted Neon preview branch ${branchId}`);
});

const reapBranches = Effect.fn("NeonBranch.reap")(function* (apiKey: string, projectId: string) {
  const maxAgeMinutes = yield* Config.Int("MAX_AGE_MINUTES").pipe(Config.withDefault(120));
  const nowMs = yield* Clock.currentTimeMillis;
  const cutoffMs = nowMs - maxAgeMinutes * 60_000;
  const { branches } = yield* neonGet(apiKey, `/projects/${projectId}/branches`, BranchListSchema);

  const stale = Arr.filter(branches, (branch) => {
    if (branch.default === true || branch.protected === true) return false;
    if (!Str.startsWith("preview-")(branch.name)) return false;
    const createdAtMs = Date.parse(branch.created_at);
    return Number.isFinite(createdAtMs) && createdAtMs <= cutoffMs;
  });

  yield* Effect.forEach(
    stale,
    (branch) =>
      neonDelete(apiKey, `/projects/${projectId}/branches/${encodeURIComponent(branch.id)}`).pipe(
        Effect.tap(() =>
          Console.log(`Reaped stale Neon preview branch ${branch.name} (${branch.id})`),
        ),
      ),
    { concurrency: 3, discard: true },
  );
  yield* Console.log(`Neon preview branch reap complete (deleted ${stale.length} stale branches).`);
});

const program = Effect.gen(function* () {
  const command = process.argv[2];
  const apiKey = yield* Config.String("NEON_PREVIEW_API_KEY");
  const projectId = yield* Config.String("PREVIEW_NEON_PROJECT_ID");

  if (command === "create") {
    yield* createBranch(apiKey, projectId);
  } else if (command === "delete") {
    yield* deleteBranch(apiKey, projectId);
  } else if (command === "reap") {
    yield* reapBranches(apiKey, projectId);
  } else {
    return yield* NeonApiError.make({ message: "Usage: neon-branch.ts <create|delete|reap>" });
  }
});

const main = program.pipe(Effect.provide([BunServices.layer, FetchHttpClient.layer]));

BunRuntime.runMain(main);
