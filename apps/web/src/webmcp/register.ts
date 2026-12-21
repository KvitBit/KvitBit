import type { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ModelContext, ModelContextTool, RunTool } from "./context";

export interface ToolLockRegistry {
  readonly lockFor: (name: string) => Semaphore.Semaphore;
}

/** Per-session lock table so parallel runs, SSR, and tests share no global lock state. */
export const makeToolLockRegistry = (): ToolLockRegistry => {
  const locks = new Map<string, Semaphore.Semaphore>();
  return {
    lockFor: (name) => {
      const existing = locks.get(name);
      if (existing !== undefined) return existing;
      const created = Semaphore.makeUnsafe(1);
      locks.set(name, created);
      return created;
    },
  };
};

export const registerTool = <Input, Failure>({
  context,
  run,
  locks,
  definition,
}: {
  readonly context: ModelContext;
  readonly run: RunTool;
  readonly locks: ToolLockRegistry;
  readonly definition: {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly input: Schema.Codec<Input, unknown, never, never>;
    readonly inputSchema?: ModelContextTool["inputSchema"];
    readonly annotations: NonNullable<ModelContextTool["annotations"]>;
    readonly execute: (input: Input) => Effect.Effect<unknown, Failure, LocalStore>;
  };
}) =>
  locks.lockFor(definition.name).withPermit(
    Effect.scoped(
      Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      ).pipe(
        Effect.tap((controller) =>
          Effect.tryPromise({
            try: () => {
              const codec = Schema.toCodecJson(definition.input);
              const schemaOptions = { onExcessProperty: "error" } as const;
              const decode = Schema.decodeUnknownEffect(codec, schemaOptions);
              const { schema, definitions } = Schema.toJsonSchemaDocument(codec, schemaOptions);
              return context.registerTool(
                {
                  name: definition.name,
                  title: definition.title,
                  description: definition.description,
                  inputSchema: definition.inputSchema ?? { ...schema, $defs: definitions },
                  annotations: definition.annotations,
                  execute: (input, options) => {
                    const signal =
                      options?.signal === undefined
                        ? controller.signal
                        : AbortSignal.any([controller.signal, options.signal]);
                    return run(
                      Effect.suspend(() => {
                        if (signal.aborted) return Effect.interrupt;
                        return Effect.flatMap(decode(input), definition.execute);
                      }),
                      { signal },
                    );
                  },
                },
                { signal: controller.signal },
              );
            },
            catch: () => "webmcp-registration-failed" as const,
          }),
        ),
        Effect.andThen(Effect.never),
      ),
    ),
  );
