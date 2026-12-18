import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export interface ParsedFormalArgs {
  readonly wide: boolean;
  readonly mode: "all" | "check-digests" | "update-digests" | "selftest";
  readonly only: ReadonlyArray<string>;
  readonly formalArgs: ReadonlyArray<string>;
  readonly turboPassThrough: ReadonlyArray<string>;
}

export type FormalDispatchPlan =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "direct-uncached"; readonly formalArgs: ReadonlyArray<string> }
  | {
      readonly kind: "turbo";
      readonly skipped?: ReadonlyArray<string> | undefined;
      readonly tasks: ReadonlyArray<string>;
      readonly turboPassThrough: ReadonlyArray<string>;
    };

const FormalDispatchCheckSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  status: Schema.optionalKey(Schema.String),
  wideConfig: Schema.optionalKey(Schema.String),
  turboSlug: Schema.optionalKey(Schema.String),
});

const FormalDispatchManifestSchema = Schema.Struct({
  checks: Schema.Array(FormalDispatchCheckSchema),
});

export type FormalDispatchCheck = typeof FormalDispatchCheckSchema.Type;

const decodeFormalManifestRaw = Schema.decodeUnknownResult(
  Schema.fromJsonString(FormalDispatchManifestSchema),
);

export const parseFormalManifest = (text: string) => decodeFormalManifestRaw(text);

export const parseFormalCliArgs = (
  argv: ReadonlyArray<string>,
): Result.Result<ParsedFormalArgs, string> => {
  const sepIndex = argv.indexOf("--");
  const rawFormalArgs = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
  const turboPassThrough: Array<string> = sepIndex === -1 ? [] : [...argv.slice(sepIndex + 1)];
  const formalArgs: Array<string> = [];

  let wide = false;
  let mode: ParsedFormalArgs["mode"] = "all";
  const only: Array<string> = [];

  for (let i = 0; i < rawFormalArgs.length; i += 1) {
    const arg = rawFormalArgs[i];
    if (arg === undefined) continue;
    if (arg === "--wide") {
      wide = true;
      formalArgs.push(arg);
    } else if (arg === "--check-digests") {
      mode = "check-digests";
      formalArgs.push(arg);
    } else if (arg === "--update-digests") {
      mode = "update-digests";
      formalArgs.push(arg);
    } else if (arg === "--selftest") {
      mode = "selftest";
      formalArgs.push(arg);
    } else if (arg === "--only") {
      const id = rawFormalArgs[i + 1];
      if (id === undefined || id === "" || Str.startsWith("-")(id)) {
        return Result.fail("--only requires a check id");
      }
      only.push(id);
      formalArgs.push(arg, id);
      i += 1;
    } else if (Str.startsWith("--only=")(arg)) {
      const id = Str.slice("--only=".length)(arg);
      if (id === "") return Result.fail("--only= requires a check id");
      only.push(id);
      formalArgs.push("--only", id);
    } else {
      // Bun removes a leading separator. Let the installed Turbo parse its flags.
      turboPassThrough.push(arg);
    }
  }

  return Result.succeed({ wide, mode, only, formalArgs, turboPassThrough });
};

const isSkippedCheck = (check: FormalDispatchCheck): boolean =>
  check.status === "blocked" || (check.kind !== "tlc" && check.kind !== "replay");

const taskForCheck = (check: FormalDispatchCheck, wide: boolean): string | undefined => {
  if (check.turboSlug === undefined || check.turboSlug === "") return undefined;
  const taskKind =
    wide && check.kind === "tlc" && check.wideConfig !== undefined ? "wide" : check.kind;
  return `//#formal:${taskKind}:${check.turboSlug}`;
};

export const resolveFormalDispatch = (params: {
  readonly argv: ReadonlyArray<string>;
  readonly checks: ReadonlyArray<FormalDispatchCheck>;
}): FormalDispatchPlan => {
  const parsed = parseFormalCliArgs(params.argv);
  if (Result.isFailure(parsed)) {
    return { kind: "error", message: parsed.failure };
  }

  const args = parsed.success;
  if (args.mode === "update-digests") {
    if (args.turboPassThrough.length > 0) {
      return { kind: "error", message: "--update-digests does not accept Turbo arguments" };
    }
    return { kind: "direct-uncached", formalArgs: args.formalArgs };
  }
  if (args.mode === "check-digests") {
    return {
      kind: "turbo",
      tasks: ["//#formal:digests"],
      turboPassThrough: args.turboPassThrough,
    };
  }
  if (args.mode === "selftest") {
    return {
      kind: "turbo",
      tasks: ["//#formal:selftest"],
      turboPassThrough: args.turboPassThrough,
    };
  }

  const aggregateTask = args.wide ? "//#formal:wide" : "//#formal:all";
  if (args.only.length === 0) {
    return {
      kind: "turbo",
      tasks: [aggregateTask],
      turboPassThrough: args.turboPassThrough,
    };
  }

  const byId = new Map<string, FormalDispatchCheck>();
  for (const check of params.checks) {
    byId.set(check.id, check);
  }

  const tasks: Array<string> = [];
  const seen = new Set<string>();
  const unknown: Array<string> = [];
  const missingSlug: Array<string> = [];
  const skipped = new Set<string>();

  for (const id of args.only) {
    const check = byId.get(id);
    if (check === undefined) {
      unknown.push(id);
    } else if (isSkippedCheck(check)) {
      skipped.add(id);
    } else {
      const task = taskForCheck(check, args.wide);
      if (task === undefined) {
        missingSlug.push(id);
      } else if (!seen.has(task)) {
        seen.add(task);
        tasks.push(task);
      }
    }
  }

  if (tasks.length === 0 && skipped.size > 0 && args.turboPassThrough.length > 0) {
    return { kind: "error", message: "Turbo arguments require a runnable formal check" };
  }

  if (missingSlug.length > 0) {
    return {
      kind: "error",
      message: `--only: formal/manifest.json check missing turboSlug: ${Arr.join(missingSlug, ", ")}`,
    };
  }

  if (unknown.length > 0) {
    return {
      kind: "error",
      message: `--only: no Turbo-wired formal check named ${Arr.join(unknown, ", ")}`,
    };
  }

  return {
    kind: "turbo",
    tasks,
    skipped: skipped.size > 0 ? [...skipped] : undefined,
    turboPassThrough: args.turboPassThrough,
  };
};
