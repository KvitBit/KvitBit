#!/usr/bin/env bun
/**
 * Disposable Neon branch manager for Kvitbit preview E2E runs.
 *
 * Commands:
 * - `create`: verifies `PREVIEW_NEON_PROJECT_ID` (failing closed on production) and that
 *   `PREVIEW_NEON_PARENT_BRANCH_ID` names the `e2e-template` branch, forks a `parent-data`
 *   child branch (preserving migration history), rotates `neondb_owner`'s password on the
 *   validated new child only, waits for all Neon operations, verifies the connection URIs carry
 *   the rotated password, and writes `branch_id`, `database_url`, and `database_direct_url` to
 *   `GITHUB_OUTPUT`.
 * - `runtime`: after migrations, verifies preview target config and provisions the disposable
 *   runtime login, writing its URLs to `GITHUB_OUTPUT`.
 * - `delete`: verifies the preview project, `e2e-template` parent, and target child branch, then
 *   deletes `NEON_BRANCH_ID`.
 * - `reap`: verifies the preview project and `e2e-template` parent, then deletes stale
 *   `preview-r<run>-<attempt>` children older than `MAX_AGE_MINUTES` (default 120).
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
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const PRODUCTION_NEON_PROJECT_ID = "hidden-hall-00717862";
export const PREVIEW_TEMPLATE_BRANCH_NAME = "e2e-template";

const DENIED_NEON_PROJECT_IDS: ReadonlySet<string> = new Set([PRODUCTION_NEON_PROJECT_ID]);
const PREVIEW_DATABASE_NAME = "neondb";
const PREVIEW_OWNER_ROLE = "neondb_owner";
const previewBranchName = /^preview-r[0-9]+-[0-9]+$/;

class NeonApiError extends Schema.TaggedError<NeonApiError, { readonly brand: unique symbol }>()(
  "NeonApiError",
  { message: Schema.String },
) {}

const OperationRef = Schema.Struct({
  id: Schema.NonEmptyString,
});

const BranchRecord = Schema.Struct({
  id: Schema.NonEmptyString,
  project_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  parent_id: Schema.String.pipe(Schema.NullOr, Schema.optional),
  default: Schema.Boolean,
  protected: Schema.Boolean,
  created_at: Schema.String,
});

type VerifiedBranch = typeof BranchRecord.Type;

interface PreviewTarget {
  readonly projectId: string;
  readonly parentBranchId: string;
}

const decodeCreatedBranchId = Schema.decodeUnknownOption(
  Schema.Struct({ branch: Schema.Struct({ id: Schema.NonEmptyString }) }),
);

const decodeBranchRecord = Schema.decodeUnknownOption(BranchRecord);

const decodeBranchEnvelope = Schema.decodeUnknownOption(Schema.Struct({ branch: BranchRecord }));

const decodeOperations = Schema.decodeUnknownOption(Schema.Array(OperationRef));

const decodeResetRoleEnvelope = Schema.decodeUnknownOption(
  Schema.Struct({
    role: Schema.Struct({
      branch_id: Schema.NonEmptyString,
      name: Schema.NonEmptyString,
    }),
    operations: Schema.Array(OperationRef),
  }),
);

const decodeNonEmptyString = Schema.decodeUnknownOption(Schema.NonEmptyString);

const normalizeNeonUri = (rawUri: string): string => {
  const parsed = new URL(rawUri);
  // Strip channel_binding so JS Postgres clients that don't implement SCRAM-SHA-256-PLUS connect over TLS.
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
};

const validateIdentifier = Effect.fn("NeonBranch.validateIdentifier")(function* (
  name: string,
  rawValue: string,
) {
  const trimmed = Str.trim(rawValue);
  if (trimmed === "") {
    return yield* NeonApiError.make({
      message: `${name} is required and must be non-empty`,
    });
  }
  if (trimmed !== rawValue) {
    return yield* NeonApiError.make({
      message: `${name} must not contain leading or trailing whitespace`,
    });
  }
  return trimmed;
});

const assertPreviewProjectId = Effect.fn("NeonBranch.assertPreviewProjectId")(function* (
  rawProjectId: string,
) {
  const trimmed = Str.trim(rawProjectId);
  if (DENIED_NEON_PROJECT_IDS.has(trimmed)) {
    return yield* NeonApiError.make({
      message: `Refusing to target denied production Neon project ${PRODUCTION_NEON_PROJECT_ID}`,
    });
  }
  return yield* validateIdentifier("PREVIEW_NEON_PROJECT_ID", rawProjectId);
});

const loadPreviewTargetConfig = Effect.fn("NeonBranch.loadPreviewTargetConfig")(function* (
  rawProjectId: string,
): Effect.fn.Return<PreviewTarget, NeonApiError | Config.ConfigError> {
  const projectId = yield* assertPreviewProjectId(rawProjectId);
  const rawParentBranchId = yield* Config.String("PREVIEW_NEON_PARENT_BRANCH_ID");
  const parentBranchId = yield* validateIdentifier(
    "PREVIEW_NEON_PARENT_BRANCH_ID",
    rawParentBranchId,
  );
  return { projectId, parentBranchId };
});

const requireBranchEnvelope = Effect.fn("NeonBranch.requireBranchEnvelope")(function* (
  payload: Neon.GetProjectBranchResponse | Neon.CreateProjectBranchResponse,
  context: string,
) {
  const decoded = decodeBranchEnvelope(payload);
  if (Option.isNone(decoded)) {
    return yield* NeonApiError.make({
      message: `Neon ${context} response has invalid branch metadata`,
    });
  }
  return decoded.value.branch;
});

const verifyPreviewParent = Effect.fn("NeonBranch.verifyPreviewParent")(function* (
  target: PreviewTarget,
) {
  const response = yield* Neon.getProjectBranch({
    project_id: target.projectId,
    branch_id: target.parentBranchId,
  });
  const parent = yield* requireBranchEnvelope(response, "parent branch");
  if (DENIED_NEON_PROJECT_IDS.has(parent.project_id) || parent.project_id !== target.projectId) {
    return yield* NeonApiError.make({
      message: `Neon parent branch ${target.parentBranchId} does not belong to configured preview project ${target.projectId}`,
    });
  }
  if (parent.id !== target.parentBranchId) {
    return yield* NeonApiError.make({
      message: `Neon parent branch lookup returned unexpected branch ID ${parent.id}`,
    });
  }
  if (parent.name !== PREVIEW_TEMPLATE_BRANCH_NAME) {
    return yield* NeonApiError.make({
      message: `Preview parent branch ${target.parentBranchId} must be named ${PREVIEW_TEMPLATE_BRANCH_NAME}, got ${parent.name}`,
    });
  }
  return parent;
});

const isDisposablePreviewChild = (branch: VerifiedBranch, target: PreviewTarget): boolean =>
  branch.project_id === target.projectId &&
  !DENIED_NEON_PROJECT_IDS.has(branch.project_id) &&
  branch.id !== target.parentBranchId &&
  branch.name !== PREVIEW_TEMPLATE_BRANCH_NAME &&
  branch.default === false &&
  branch.protected === false &&
  branch.parent_id === target.parentBranchId &&
  previewBranchName.test(branch.name);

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

const waitForOperations = Effect.fn("NeonBranch.waitForOperations")(function* (
  projectId: string,
  operations: ReadonlyArray<{ readonly id: string }>,
) {
  yield* Effect.forEach(operations, (op) => waitForOperation(projectId, op.id), {
    concurrency: 1,
    discard: true,
  });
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

const extractRolePassword = (
  rawPassword: Redacted.Redacted<string> | undefined,
): Option.Option<string> => {
  if (rawPassword === undefined) return Option.none();
  const unwrapped: unknown = Redacted.isRedacted(rawPassword)
    ? Redacted.value(rawPassword)
    : rawPassword;
  return decodeNonEmptyString(unwrapped);
};

const verifyRotatedUriPassword = Effect.fn("NeonBranch.verifyRotatedUriPassword")(function* (
  uri: string,
  expectedPassword: string,
) {
  const parsed = yield* Effect.try({
    try: () => new URL(uri),
    catch: () => NeonApiError.make({ message: "Neon returned an invalid connection URI" }),
  });
  const uriPassword = yield* Effect.try({
    try: () => decodeURIComponent(parsed.password),
    catch: () =>
      NeonApiError.make({ message: "Neon connection URI contains an unreadable password" }),
  });
  if (uriPassword !== expectedPassword) {
    return yield* NeonApiError.make({
      message: "Neon connection URI password does not match rotated child role password",
    });
  }
});

const rotateChildOwnerPassword = Effect.fn("NeonBranch.rotateChildOwnerPassword")(function* (
  target: PreviewTarget,
  child: VerifiedBranch,
) {
  // Belt-and-suspenders: never rotate credentials on the template parent or any non-preview branch.
  if (!isDisposablePreviewChild(child, target)) {
    return yield* NeonApiError.make({
      message: `Refusing to rotate ${PREVIEW_OWNER_ROLE} password on unverified branch ${child.id}`,
    });
  }
  const reset = yield* Neon.resetProjectBranchRolePassword({
    project_id: target.projectId,
    branch_id: child.id,
    role_name: PREVIEW_OWNER_ROLE,
  }).pipe(Neon.Retry.none);

  const decoded = decodeResetRoleEnvelope(reset);
  if (Option.isNone(decoded)) {
    return yield* NeonApiError.make({
      message: "Neon role password reset response is missing role or operations metadata",
    });
  }
  if (decoded.value.role.branch_id !== child.id || decoded.value.role.name !== PREVIEW_OWNER_ROLE) {
    return yield* NeonApiError.make({
      message: `Neon role password reset targeted unexpected role ${decoded.value.role.name} on branch ${decoded.value.role.branch_id}`,
    });
  }
  const rotatedPassword = extractRolePassword(reset.role.password);
  if (Option.isNone(rotatedPassword)) {
    return yield* NeonApiError.make({
      message: "Neon role password reset response did not include a new password",
    });
  }
  yield* maskIfCi(rotatedPassword.value);
  yield* waitForOperations(target.projectId, decoded.value.operations);
  return rotatedPassword.value;
});

export const createBranch = Effect.fn("NeonBranch.create")(function* (project_id: string) {
  const target = yield* loadPreviewTargetConfig(project_id);
  const rawPreviewId = yield* Config.String("KVITBIT_PREVIEW_ID");
  const previewId = yield* validateIdentifier("KVITBIT_PREVIEW_ID", rawPreviewId);
  const branchName = `preview-${previewId}`;
  if (!previewBranchName.test(branchName)) {
    return yield* NeonApiError.make({
      message: `KVITBIT_PREVIEW_ID '${previewId}' must produce a branch name matching ${previewBranchName.source}`,
    });
  }

  yield* verifyPreviewParent(target);

  const created = yield* Neon.createProjectBranch({
    project_id: target.projectId,
    branch: {
      name: branchName,
      parent_id: target.parentBranchId,
      init_source: "parent-data",
    },
    endpoints: [{ type: "read_write" }],
  }).pipe(Neon.Retry.none);

  if (Option.isNone(decodeCreatedBranchId(created))) {
    return yield* NeonApiError.make({ message: "Neon create response has no valid branch ID" });
  }
  const child = yield* requireBranchEnvelope(created, "branch create");
  if (!isDisposablePreviewChild(child, target) || child.name !== branchName) {
    return yield* NeonApiError.make({
      message: `Neon created unexpected branch ${child.name} (${child.id}) instead of preview child ${branchName}`,
    });
  }
  const createOps = decodeOperations(created.operations);
  if (Option.isNone(createOps)) {
    return yield* NeonApiError.make({
      message: "Neon create response has invalid operations metadata",
    });
  }

  // Record the validated child branch ID immediately so workflow teardown can delete it on later errors.
  yield* writeGithubOutput([["branch_id", child.id]]);
  yield* waitForOperations(target.projectId, createOps.value);

  // parent-data inherits the template's owner password; rotate it on the new child before reading URIs.
  const rotatedPassword = yield* rotateChildOwnerPassword(target, child);

  const connection = {
    project_id: target.projectId,
    branch_id: child.id,
    database_name: PREVIEW_DATABASE_NAME,
    role_name: PREVIEW_OWNER_ROLE,
  };
  const direct = yield* Neon.getConnectionURI({ ...connection, pooled: false });
  const pooled = yield* Neon.getConnectionURI({ ...connection, pooled: true });
  const directUrl = normalizeNeonUri(direct.uri);
  const pooledUrl = normalizeNeonUri(pooled.uri);

  yield* maskIfCi(directUrl);
  yield* maskIfCi(pooledUrl);

  yield* verifyRotatedUriPassword(directUrl, rotatedPassword);
  yield* verifyRotatedUriPassword(pooledUrl, rotatedPassword);

  yield* writeGithubOutput([
    ["database_url", pooledUrl],
    ["database_direct_url", directUrl],
  ]);
  yield* Console.log(
    `Created parent-data Neon preview branch ${branchName} (${child.id}) from ${PREVIEW_TEMPLATE_BRANCH_NAME}`,
  );
});

// The disposable preview branch is destroyed with its login. Never pass the migration
// owner's direct URI to the preview server or the worker.
export const provisionRuntime = Effect.fn("NeonBranch.runtime")(function* () {
  const rawProjectId = yield* Config.String("PREVIEW_NEON_PROJECT_ID");
  yield* loadPreviewTargetConfig(rawProjectId);
  if ((yield* Config.String("GITHUB_ACTIONS")) !== "true") {
    return yield* NeonApiError.make({
      message: "Preview runtime provisioning requires GitHub Actions",
    });
  }
  const pooled = yield* Config.String("DATABASE_URL");
  const direct = yield* Config.String("DATABASE_URL_UNPOOLED");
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

export const deleteBranch = Effect.fn("NeonBranch.delete")(function* (project_id: string) {
  const target = yield* loadPreviewTargetConfig(project_id);
  const rawBranchId = yield* Config.String("NEON_BRANCH_ID");
  const branchId = yield* validateIdentifier("NEON_BRANCH_ID", rawBranchId);
  if (branchId === target.parentBranchId) {
    return yield* NeonApiError.make({
      message: `Refusing to delete preview template parent branch ${target.parentBranchId}`,
    });
  }

  yield* verifyPreviewParent(target);

  const response = yield* Neon.getProjectBranch({
    project_id: target.projectId,
    branch_id: branchId,
  });
  const branch = yield* requireBranchEnvelope(response, "delete target branch");
  if (branch.id !== branchId || !isDisposablePreviewChild(branch, target)) {
    return yield* NeonApiError.make({
      message: `Refusing to delete branch ${branch.name} (${branch.id}): not a disposable preview child of ${PREVIEW_TEMPLATE_BRANCH_NAME}`,
    });
  }

  yield* Neon.deleteProjectBranch({ project_id: target.projectId, branch_id: branch.id });
  yield* Console.log(`Deleted Neon preview branch ${branch.name} (${branch.id})`);
});

export const reapBranches = Effect.fn("NeonBranch.reap")(function* (project_id: string) {
  const target = yield* loadPreviewTargetConfig(project_id);
  const maxAgeMinutes = yield* Config.Int("MAX_AGE_MINUTES").pipe(Config.withDefault(120));
  if (maxAgeMinutes < 0) {
    return yield* NeonApiError.make({ message: "MAX_AGE_MINUTES must be non-negative" });
  }

  yield* verifyPreviewParent(target);

  const nowMs = yield* Clock.currentTimeMillis;
  const cutoffMs = nowMs - maxAgeMinutes * 60_000;
  const branches: VerifiedBranch[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  do {
    const page = yield* Neon.listProjectBranches({ project_id: target.projectId, cursor });
    for (const rawBranch of page.branches) {
      const decoded = decodeBranchRecord(rawBranch);
      if (Option.isNone(decoded)) {
        return yield* NeonApiError.make({
          message: "Neon branch list response contains invalid branch metadata",
        });
      }
      branches.push(decoded.value);
    }
    cursor = page.pagination?.next || undefined;
    if (cursor !== undefined && seenCursors.has(cursor)) {
      return yield* NeonApiError.make({ message: "Neon repeated the branch pagination cursor" });
    }
    if (cursor !== undefined) seenCursors.add(cursor);
  } while (cursor !== undefined);

  const stale = Arr.filter(branches, (branch) => {
    if (!isDisposablePreviewChild(branch, target)) return false;
    const createdAtMs = Date.parse(branch.created_at);
    return Number.isFinite(createdAtMs) && createdAtMs <= cutoffMs;
  });

  yield* Effect.forEach(
    stale,
    (branch) =>
      Neon.deleteProjectBranch({ project_id: target.projectId, branch_id: branch.id }).pipe(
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
      return yield* NeonApiError.make({
        message: "Usage: neon-branch.ts <create|runtime|delete|reap>",
      });
  }
});

const program = Effect.gen(function* () {
  if (process.argv[2] === "runtime") return yield* provisionRuntime();
  if (process.argv[2] !== "create" && process.argv[2] !== "delete" && process.argv[2] !== "reap") {
    return yield* NeonApiError.make({
      message: "Usage: neon-branch.ts <create|runtime|delete|reap>",
    });
  }
  const rawProjectId = yield* Config.String("PREVIEW_NEON_PROJECT_ID");
  const projectId = yield* assertPreviewProjectId(rawProjectId);
  const apiKey = yield* Config.Redacted("NEON_PREVIEW_API_KEY");

  // @effect-diagnostics-next-line strictEffectProvide:off -- The CLI owns its Neon credentials.
  yield* runCommand(projectId).pipe(Effect.provide(Neon.fromApiKey({ apiKey })));
});

if (import.meta.main) {
  BunRuntime.runMain(program.pipe(Effect.provide([BunServices.layer, FetchHttpClient.layer])));
}
