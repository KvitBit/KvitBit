import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class TaskError extends Schema.TaggedError<TaskError, { readonly brand: unique symbol }>()(
  "TaskError",
  { cause: Schema.Unknown },
) {}

// The shell folds signals and normal high exit codes into the same number.
// Publish a status only when the package manager actually exited normally.
const main = Effect.gen(function* () {
  const [file, ...args] = process.argv.slice(2);
  if (file === undefined) return 1;
  const child = yield* Effect.try({
    try: () =>
      Bun.spawn([process.execPath, ...args], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    catch: (cause) => TaskError.make({ cause }),
  });
  const status = yield* Effect.tryPromise({
    try: () => child.exited,
    catch: (cause) => TaskError.make({ cause }),
  });
  if (child.signalCode !== null) return status;
  yield* Effect.tryPromise({
    try: () => Bun.write(file, String(status)),
    catch: (cause) => TaskError.make({ cause }),
  });
  return status;
});
process.exitCode = await Effect.runPromise(main);
