/**
 * Generates and verifies all `//#formal:*` tasks in `turbo.json` and `formal:*` scripts in
 * `package.json` from `formal/manifest.json` (Single Source of Truth).
 *
 *   bun scripts/generate-formal-tasks.ts          sync turbo.json and package.json
 *   bun scripts/generate-formal-tasks.ts --check  exit 0 when synced, 1 when drifted
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const FORMAL_TASK_PREFIX = "//#formal:";
const FORMAL_SCRIPT_PREFIX = "formal:";
const TURBO_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TRAILING_SLASH_PATTERN = /\/+$/;
const LEADING_DOT_SLASH_PATTERN = /^(\.\/)+/;

const TLC_PASS_THROUGH_ENV: ReadonlyArray<string> = ["JAVA_HOME"];
const TLC_ENV: ReadonlyArray<string> = ["FORMAL_JAVA", "TLA2TOOLS"];

const SELFTEST_TASK: FormalTurboTask = {
  inputs: [
    "formal/run-formal.ts",
    "formal/toolchain/**",
    "formal/selftest/**",
    "formal/manifest.json",
    "packages/core/src/**",
    "packages/domain/src/**",
  ],
  passThroughEnv: TLC_PASS_THROUGH_ENV,
  env: TLC_ENV,
  outputs: [],
};

const FormalMutantSchema = Schema.Struct({
  name: Schema.String,
  config: Schema.optionalKey(Schema.String),
  spec: Schema.optionalKey(Schema.String),
});

export const FormalManifestCheckSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  status: Schema.optionalKey(Schema.String),
  spec: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schema.String),
  wideConfig: Schema.optionalKey(Schema.String),
  mutants: Fn.pipe(Schema.Array(FormalMutantSchema), Schema.optionalKey),
  replay: Fn.pipe(Schema.Array(Schema.String), Schema.optionalKey),
  coveredFiles: Fn.pipe(Schema.Array(Schema.Struct({ path: Schema.String })), Schema.optionalKey),
  turboSlug: Schema.optionalKey(Schema.String),
  turboInputs: Fn.pipe(Schema.Array(Schema.String), Schema.optionalKey),
  needsTlc: Schema.optionalKey(Schema.Boolean),
});

export const FormalManifestSchema = Schema.Struct({
  checks: Schema.Array(FormalManifestCheckSchema),
});

export type FormalManifestCheck = typeof FormalManifestCheckSchema.Type;
export type FormalManifest = typeof FormalManifestSchema.Type;

export type FormalTurboTask =
  | {
      readonly inputs: ReadonlyArray<string>;
      readonly passThroughEnv: ReadonlyArray<string>;
      readonly env: ReadonlyArray<string>;
      readonly outputs: ReadonlyArray<string>;
    }
  | {
      readonly inputs: ReadonlyArray<string>;
      readonly outputs: ReadonlyArray<string>;
    }
  | {
      readonly dependsOn: ReadonlyArray<string>;
      readonly cache: false;
    };

export interface GeneratedFormalArtifacts {
  readonly tasks: Readonly<Record<string, FormalTurboTask>>;
  readonly scripts: Readonly<Record<string, string>>;
}

class GeneratorError extends Schema.TaggedError<
  GeneratorError,
  { readonly brand: unique symbol }
>()("GeneratorError", {
  code: Schema.Literals([1, 2]),
  message: Schema.String,
}) {}

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json);
const StringRecordSchema = Schema.Record(Schema.String, Schema.String);

const decodeFormalManifestJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(FormalManifestSchema),
);
const decodeJsonRecordText = Schema.decodeUnknownResult(Schema.fromJsonString(JsonRecordSchema));
const decodeJsonRecord = Schema.decodeUnknownResult(JsonRecordSchema);
const decodeStringRecord = Schema.decodeUnknownResult(StringRecordSchema);
const encodeCompactJsonResult = Schema.encodeResult(Schema.fromJsonString(Schema.Json));
const encodeCompactJson = Fn.flow(encodeCompactJsonResult, Result.getOrThrow);
const encodePrettyJsonEffect = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Json, { space: 2 }),
);

const normalizeRelPath = (value: string): string =>
  Str.replace(
    TRAILING_SLASH_PATTERN,
    "",
  )(Str.replace(LEADING_DOT_SLASH_PATTERN, "")(Str.replaceAll("\\", "/")(value)));

const dedupePreserveOrder = (values: ReadonlyArray<string>): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const value of values) {
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
};

const isActiveRunnerCheck = (check: FormalManifestCheck): boolean =>
  check.status !== "blocked" && (check.kind === "tlc" || check.kind === "replay");

const makeLeafTask = (inputs: ReadonlyArray<string>, needsTlc: boolean): FormalTurboTask =>
  needsTlc
    ? {
        inputs,
        passThroughEnv: TLC_PASS_THROUGH_ENV,
        env: TLC_ENV,
        outputs: [],
      }
    : {
        inputs,
        outputs: [],
      };

const buildTlcInputs = (
  check: FormalManifestCheck,
  configPath: string | undefined,
  needsTlc: boolean,
): ReadonlyArray<string> => {
  const inputs: Array<string> = ["formal/run-formal.ts"];
  if (needsTlc) inputs.push("formal/toolchain/**");
  inputs.push("formal/manifest.json");
  if (check.spec !== undefined) inputs.push(normalizeRelPath(check.spec));
  if (configPath !== undefined) inputs.push(normalizeRelPath(configPath));
  for (const mutant of check.mutants ?? []) {
    if (mutant.spec !== undefined) inputs.push(normalizeRelPath(mutant.spec));
    if (mutant.config !== undefined) inputs.push(normalizeRelPath(mutant.config));
  }
  for (const extra of check.turboInputs ?? []) {
    inputs.push(extra);
  }
  return dedupePreserveOrder(inputs);
};

const buildReplayInputs = (
  check: FormalManifestCheck,
  needsTlc: boolean,
): ReadonlyArray<string> => {
  const inputs: Array<string> = ["formal/run-formal.ts"];
  if (needsTlc) inputs.push("formal/toolchain/**");
  inputs.push("formal/manifest.json");
  for (const replayPath of check.replay ?? []) {
    inputs.push(normalizeRelPath(replayPath));
  }
  for (const extra of check.turboInputs ?? []) {
    inputs.push(extra);
  }
  return dedupePreserveOrder(inputs);
};

const buildDigestsTask = (manifest: FormalManifest): FormalTurboTask => {
  const externalCovered = new Set<string>();
  for (const check of manifest.checks) {
    for (const file of check.coveredFiles ?? []) {
      const normalized = normalizeRelPath(file.path);
      if (!Str.startsWith("formal/")(normalized)) {
        externalCovered.add(normalized);
      }
    }
  }
  return {
    inputs: [
      "formal/**",
      "!formal/.cache/**",
      "!formal/*.tsbuildinfo",
      ...Arr.sort([...externalCovered], Order.String),
    ],
    outputs: [],
  };
};

interface ResolvedRunnerCheck {
  readonly check: FormalManifestCheck;
  readonly slug: string;
  readonly baseScript: string;
  readonly baseTask: string;
  readonly wideScript?: string;
  readonly wideTask?: string;
}

const resolveActiveChecks = (
  manifest: FormalManifest,
): Result.Result<ReadonlyArray<ResolvedRunnerCheck>, string> => {
  const resolved: Array<ResolvedRunnerCheck> = [];
  const seenBaseScripts = new Set<string>();
  const seenWideScripts = new Set<string>();

  for (const check of manifest.checks) {
    if (!isActiveRunnerCheck(check)) continue;
    const slug = check.turboSlug;
    if (slug === undefined || !TURBO_SLUG_PATTERN.test(slug)) {
      return Result.fail(
        `formal/manifest.json: active ${check.kind} check "${check.id}" must declare a lowercase kebab-case turboSlug`,
      );
    }
    const baseScript = `${FORMAL_SCRIPT_PREFIX}${check.kind}:${slug}`;
    if (seenBaseScripts.has(baseScript)) {
      return Result.fail(
        `formal/manifest.json: duplicate formal script "${baseScript}" for check "${check.id}"`,
      );
    }
    seenBaseScripts.add(baseScript);

    const hasWide = check.kind === "tlc" && check.wideConfig !== undefined;
    if (hasWide) {
      const wideScript = `${FORMAL_SCRIPT_PREFIX}wide:${slug}`;
      if (seenWideScripts.has(wideScript)) {
        return Result.fail(
          `formal/manifest.json: duplicate wide script "${wideScript}" for check "${check.id}"`,
        );
      }
      seenWideScripts.add(wideScript);
      resolved.push({
        check,
        slug,
        baseScript,
        baseTask: `//#${baseScript}`,
        wideScript,
        wideTask: `//#${wideScript}`,
      });
    } else {
      resolved.push({ check, slug, baseScript, baseTask: `//#${baseScript}` });
    }
  }
  return Result.succeed(resolved);
};

export const buildFormalArtifacts = (
  manifest: FormalManifest,
): Result.Result<GeneratedFormalArtifacts, string> => {
  const resolvedResult = resolveActiveChecks(manifest);
  if (Result.isFailure(resolvedResult)) return Result.fail(resolvedResult.failure);
  const active = resolvedResult.success;

  const tasks: Record<string, FormalTurboTask> = {};
  tasks["//#formal:selftest"] = SELFTEST_TASK;
  tasks["//#formal:digests"] = buildDigestsTask(manifest);

  const scripts: Record<string, string> = {};
  scripts["formal:selftest"] = "bun formal/run-formal.ts --selftest";
  scripts["formal:digests"] = "bun formal/run-formal.ts --check-digests";

  for (const entry of active) {
    if (entry.check.kind !== "tlc") continue;
    const needsTlc = entry.check.needsTlc ?? true;
    const inputs = buildTlcInputs(entry.check, entry.check.config, needsTlc);
    tasks[entry.baseTask] = makeLeafTask(inputs, needsTlc);
    scripts[entry.baseScript] = `bun formal/run-formal.ts --only ${entry.check.id}`;
  }

  for (const entry of active) {
    if (entry.check.kind !== "replay") continue;
    const needsTlc = entry.check.needsTlc ?? false;
    const inputs = buildReplayInputs(entry.check, needsTlc);
    tasks[entry.baseTask] = makeLeafTask(inputs, needsTlc);
    scripts[entry.baseScript] = `bun formal/run-formal.ts --only ${entry.check.id}`;
  }

  tasks["//#formal:all"] = {
    dependsOn: [
      "//#formal:selftest",
      "//#formal:digests",
      ...Arr.map(active, (entry) => entry.baseTask),
    ],
    cache: false,
  };
  scripts["formal:all"] = ":";

  for (const entry of active) {
    if (entry.wideScript === undefined || entry.wideTask === undefined) continue;
    const needsTlc = entry.check.needsTlc ?? true;
    const inputs = buildTlcInputs(entry.check, entry.check.wideConfig, needsTlc);
    tasks[entry.wideTask] = makeLeafTask(inputs, needsTlc);
    scripts[entry.wideScript] = `bun formal/run-formal.ts --wide --only ${entry.check.id}`;
  }

  tasks["//#formal:wide"] = {
    dependsOn: [
      "//#formal:selftest",
      "//#formal:digests",
      ...Arr.map(active, (entry) => entry.wideTask ?? entry.baseTask),
    ],
    cache: false,
  };
  scripts["formal:wide"] = ":";

  return Result.succeed({ tasks, scripts });
};

export const replacePrefixedEntries = <V extends Schema.Json>(params: {
  readonly existing: Readonly<Record<string, Schema.Json>>;
  readonly prefix: string;
  readonly generated: Readonly<Record<string, V>>;
}): Record<string, Schema.Json> => {
  const next: Record<string, Schema.Json> = {};
  let inserted = false;

  for (const [key, value] of EffectRecord.toEntries(params.existing)) {
    if (Str.startsWith(params.prefix)(key)) {
      if (!inserted) {
        for (const [genKey, genValue] of EffectRecord.toEntries(params.generated)) {
          next[genKey] = genValue;
        }
        inserted = true;
      }
      continue;
    }
    next[key] = value;
  }

  if (!inserted) {
    for (const [genKey, genValue] of EffectRecord.toEntries(params.generated)) {
      next[genKey] = genValue;
    }
  }

  return next;
};

const diffPrefixedSection = <V extends Schema.Json>(params: {
  readonly label: string;
  readonly prefix: string;
  readonly expected: Readonly<Record<string, V>>;
  readonly actual: Readonly<Record<string, Schema.Json>>;
}): ReadonlyArray<string> => {
  const issues: Array<string> = [];
  const expectedKeys = EffectRecord.keys(params.expected);
  const actualKeys = Arr.filter(EffectRecord.keys(params.actual), Str.startsWith(params.prefix));
  const expectedSet = new Set(expectedKeys);
  const actualSet = new Set(actualKeys);

  for (const key of expectedKeys) {
    if (!actualSet.has(key)) {
      issues.push(`${params.label}: missing "${key}"`);
      continue;
    }
    const expectedJson = encodeCompactJson(params.expected[key] ?? null);
    const actualJson = encodeCompactJson(params.actual[key] ?? null);
    if (expectedJson !== actualJson) {
      issues.push(`${params.label}: "${key}" differs from formal/manifest.json`);
    }
  }

  for (const key of actualKeys) {
    if (!expectedSet.has(key)) {
      issues.push(`${params.label}: unexpected "${key}" (not in formal/manifest.json)`);
    }
  }

  if (issues.length === 0 && Arr.join(actualKeys, "\0") !== Arr.join(expectedKeys, "\0")) {
    issues.push(`${params.label}: key order differs from formal/manifest.json`);
  }

  return issues;
};

export const diffFormalArtifacts = (params: {
  readonly expected: GeneratedFormalArtifacts;
  readonly actualTasks: Readonly<Record<string, Schema.Json>>;
  readonly actualScripts: Readonly<Record<string, Schema.Json>>;
}): ReadonlyArray<string> => [
  ...diffPrefixedSection({
    label: "turbo.json tasks",
    prefix: FORMAL_TASK_PREFIX,
    expected: params.expected.tasks,
    actual: params.actualTasks,
  }),
  ...diffPrefixedSection({
    label: "package.json scripts",
    prefix: FORMAL_SCRIPT_PREFIX,
    expected: params.expected.scripts,
    actual: params.actualScripts,
  }),
];

const readDecodedFile = Effect.fn("FormalTasks.readDecodedFile")(function* <T>(
  filePath: string,
  decode: (text: string) => Result.Result<T, Schema.SchemaError>,
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(filePath)
    .pipe(Effect.mapError((error) => GeneratorError.make({ code: 1, message: error.message })));
  const decoded = decode(text);
  if (Result.isFailure(decoded)) {
    return yield* GeneratorError.make({
      code: 1,
      message: `${filePath}: ${decoded.failure.message}`,
    });
  }
  return decoded.success;
});

const readRepoState = Effect.fn("FormalTasks.readRepoState")(function* (rootDir: string) {
  const path = yield* Path.Path;
  const manifestPath = path.join(rootDir, "formal/manifest.json");
  const turboPath = path.join(rootDir, "turbo.json");
  const pkgPath = path.join(rootDir, "package.json");

  const manifest = yield* readDecodedFile(manifestPath, decodeFormalManifestJson);
  const turboDoc = yield* readDecodedFile(turboPath, decodeJsonRecordText);
  const pkgDoc = yield* readDecodedFile(pkgPath, decodeJsonRecordText);

  const tasksResult = decodeJsonRecord(turboDoc["tasks"] ?? {});
  if (Result.isFailure(tasksResult)) {
    return yield* GeneratorError.make({
      code: 1,
      message: `${turboPath}: tasks must be a JSON object`,
    });
  }
  const scriptsResult = decodeStringRecord(pkgDoc["scripts"] ?? {});
  if (Result.isFailure(scriptsResult)) {
    return yield* GeneratorError.make({
      code: 1,
      message: `${pkgPath}: scripts must be a string record`,
    });
  }

  const artifactsResult = buildFormalArtifacts(manifest);
  if (Result.isFailure(artifactsResult)) {
    return yield* GeneratorError.make({ code: 1, message: artifactsResult.failure });
  }

  return {
    turboPath,
    pkgPath,
    turboDoc,
    pkgDoc,
    actualTasks: tasksResult.success,
    actualScripts: scriptsResult.success,
    expected: artifactsResult.success,
  };
});

export const checkFormalTasksSync = Effect.fn("FormalTasks.check")(function* (rootDir: string) {
  const state = yield* readRepoState(rootDir);
  return diffFormalArtifacts({
    expected: state.expected,
    actualTasks: state.actualTasks,
    actualScripts: state.actualScripts,
  });
});

const formatWithBiome = Effect.fn("FormalTasks.formatWithBiome")(function* (
  rootDir: string,
  files: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const biome = path.join(rootDir, "node_modules/.bin/biome");
  if (!(yield* fs.exists(biome))) return;
  yield* spawner
    .exitCode(
      ChildProcess.make(biome, ["format", "--write", ...files], {
        cwd: rootDir,
        stdout: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(Effect.ignore);
});

export const syncFormalTasks = Effect.fn("FormalTasks.sync")(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const state = yield* readRepoState(rootDir);
  const issues = diffFormalArtifacts({
    expected: state.expected,
    actualTasks: state.actualTasks,
    actualScripts: state.actualScripts,
  });
  if (issues.length === 0) {
    return { changed: false } as const;
  }

  const nextTurboDoc = {
    ...state.turboDoc,
    tasks: replacePrefixedEntries({
      existing: state.actualTasks,
      prefix: FORMAL_TASK_PREFIX,
      generated: state.expected.tasks,
    }),
  };
  const nextPkgDoc = {
    ...state.pkgDoc,
    scripts: replacePrefixedEntries({
      existing: state.actualScripts,
      prefix: FORMAL_SCRIPT_PREFIX,
      generated: state.expected.scripts,
    }),
  };

  const turboText = yield* encodePrettyJsonEffect(nextTurboDoc).pipe(
    Effect.mapError((error) => GeneratorError.make({ code: 1, message: error.message })),
  );
  const pkgText = yield* encodePrettyJsonEffect(nextPkgDoc).pipe(
    Effect.mapError((error) => GeneratorError.make({ code: 1, message: error.message })),
  );

  yield* fs
    .writeFileString(state.turboPath, `${turboText}\n`)
    .pipe(Effect.mapError((error) => GeneratorError.make({ code: 1, message: error.message })));
  yield* fs
    .writeFileString(state.pkgPath, `${pkgText}\n`)
    .pipe(Effect.mapError((error) => GeneratorError.make({ code: 1, message: error.message })));
  yield* formatWithBiome(rootDir, [state.turboPath, state.pkgPath]);
  return { changed: true } as const;
});

const runCli = Effect.fn("FormalTasks.cli")(function* (argv: ReadonlyArray<string>) {
  const path = yield* Path.Path;
  const rootDir = yield* path.fromFileUrl(new URL("..", import.meta.url));
  let checkOnly = false;
  for (const arg of argv) {
    if (arg === "--check") checkOnly = true;
    else {
      return yield* GeneratorError.make({
        code: 2,
        message: `Unknown argument "${arg}". Usage: bun scripts/generate-formal-tasks.ts [--check]`,
      });
    }
  }

  if (checkOnly) {
    const issues = yield* checkFormalTasksSync(rootDir);
    if (issues.length > 0) {
      return yield* GeneratorError.make({
        code: 1,
        message: Arr.join(
          [
            "Formal tasks are out of sync with formal/manifest.json:",
            ...Arr.map(issues, (issue) => `  - ${issue}`),
            "Run `bun run generate:formal-tasks` to regenerate turbo.json and package.json.",
          ],
          "\n",
        ),
      });
    }
    yield* Console.log("ok   turbo.json and package.json match formal/manifest.json");
    return;
  }

  const { changed } = yield* syncFormalTasks(rootDir);
  yield* Console.log(
    changed
      ? "updated turbo.json and package.json from formal/manifest.json"
      : "turbo.json and package.json already match formal/manifest.json",
  );
});

if (import.meta.main) {
  BunRuntime.runMain(
    runCli(Arr.drop(Bun.argv, 2)).pipe(
      Effect.catchTag("GeneratorError", (error) =>
        Console.error(error.message).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              process.exitCode = error.code;
            }),
          ),
        ),
      ),
      Effect.provide(BunServices.layer),
    ),
  );
}
