import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { insertBeforeSeparator } from "./config";

const ResolvedTaskDefinitionSchema = Schema.Struct({
  cache: Schema.Boolean,
  outputs: Schema.Array(Schema.String),
});

const DryRunTaskSchema = Schema.Struct({
  taskId: Schema.String,
  hash: Schema.String,
  command: Schema.optionalKey(Schema.String),
  resolvedTaskDefinition: ResolvedTaskDefinitionSchema,
});

const DryRunOutputSchema = Schema.Struct({
  tasks: Schema.Array(DryRunTaskSchema),
});

export type DryRunOutput = typeof DryRunOutputSchema.Type;

const decodeDryRunOutput = Schema.decodeUnknownResult(Schema.fromJsonString(DryRunOutputSchema));

export type SingleflightPlan =
  | { readonly eligible: false; readonly reason: string }
  | {
      readonly eligible: true;
      readonly hashes: ReadonlyArray<string>;
      readonly outputs: ReadonlySet<string>;
    };

const safeHash = /^[a-zA-Z0-9_-]+$/;

export const analyzeDryRun = (dryRun: DryRunOutput): SingleflightPlan => {
  const cacheableHashes = new Set<string>();
  const outputs = new Set<string>();

  for (const task of dryRun.tasks) {
    if (task.command === "<NONEXISTENT>") continue;
    if (!safeHash.test(task.hash)) return { eligible: false, reason: "invalid hash" };
    if (!task.resolvedTaskDefinition.cache) {
      if (task.command !== ":") {
        return { eligible: false, reason: `non-cacheable task ${task.taskId}` };
      }
      continue;
    }
    cacheableHashes.add(task.hash);
    if (task.resolvedTaskDefinition.outputs.length > 0) {
      outputs.add(task.hash);
    }
  }

  if (cacheableHashes.size === 0) {
    return { eligible: false, reason: "no cacheable tasks" };
  }

  const hashes = Arr.sort([...cacheableHashes], Order.String);
  return { eligible: true, hashes, outputs };
};

export const parseDryRunJson = (stdout: string): DryRunOutput | undefined => {
  const jsonStart = Str.indexOf("{")(stdout);
  if (Option.isNone(jsonStart)) return undefined;
  const decoded = decodeDryRunOutput(Str.slice(jsonStart.value)(stdout));
  return Result.isSuccess(decoded) ? decoded.success : undefined;
};

export const runDryRun = Effect.fn("TurboRun.runDryRun")(function* (params: {
  readonly turboBin: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}) {
  const dryArgs = ["run", ...insertBeforeSeparator({ args: params.args, flag: "--dry=json" })];

  const result = yield* Effect.tryPromise({
    try: () => {
      const proc = Bun.spawn([params.turboBin, ...dryArgs], {
        cwd: params.cwd,
        env: params.env,
        stdout: "pipe",
        stderr: "ignore",
      });
      return Promise.all([new Response(proc.stdout).text(), proc.exited]).then(
        ([stdout, exitCode]) => ({ stdout, exitCode }),
      );
    },
    catch: () => ({ stdout: "", exitCode: 1 }),
  }).pipe(Effect.orElseSucceed(() => ({ stdout: "", exitCode: 1 })));

  if (result.exitCode !== 0) return;
  return parseDryRunJson(result.stdout);
});
