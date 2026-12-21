import { Command } from "@effect/ui";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type PageServices, RecoveryLocks, StartupConfig } from "./api";
import { ViewerPreferences } from "./viewer-preferences";

class ApiOperation {
  readonly effect: Effect.Effect<unknown, never, PageServices>;

  constructor(effect: Effect.Effect<unknown, never, PageServices>) {
    this.effect = effect;
  }
}

/**
 * Runs page operations with `LocalStore` (and the startup config / recovery locks when the app has
 * them) and nothing else: a page cannot reach the transport (ADR-0014 guarding layer 1).
 */
export class RunApi extends Command.Service<RunApi>()("@kvitbit/web/RunApi", {
  args: { name: Schema.String, operation: Schema.instanceOf(ApiOperation) },
  group: ["name"],
  success: Schema.Unknown,
}) {
  static readonly fromClient = this.toLayer(
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const prefs = yield* ViewerPreferences;
      const config = yield* Effect.serviceOption(StartupConfig);
      const recoveryLocks = yield* Effect.serviceOption(RecoveryLocks);
      return ({ operation }) => {
        const withBase = operation.effect.pipe(
          Effect.provideService(LocalStore, store),
          Effect.provideService(ViewerPreferences, prefs),
        );
        const withConfig = Option.isSome(config)
          ? Effect.provideService(withBase, StartupConfig, config.value)
          : withBase;
        return Option.isSome(recoveryLocks)
          ? Effect.provideService(withConfig, RecoveryLocks, recoveryLocks.value)
          : withConfig;
      };
    }),
  );
}

export type PageCommand<Message> = Command.Command<Message, RunApi>;

const apiCommandImpl = <Message>(
  message: Schema.Codec<Message, unknown, never, never>,
  name: string,
  effect: Effect.Effect<NoInfer<Message>, never, PageServices>,
) => {
  const decode = Schema.decodeUnknownOption(Schema.toType(message));
  return Command.map(RunApi.make({ name, operation: new ApiOperation(effect) }), (result) =>
    Option.getOrThrowWith(decode(result), () => new Error(`Invalid ${name} message`)),
  );
};

export const apiCommand: {
  <Message>(
    name: string,
    effect: Effect.Effect<NoInfer<Message>, never, PageServices>,
  ): (
    message: Schema.Codec<Message, unknown, never, never>,
  ) => ReturnType<typeof apiCommandImpl<Message>>;
  <Message>(
    message: Schema.Codec<Message, unknown, never, never>,
    name: string,
    effect: Effect.Effect<NoInfer<Message>, never, PageServices>,
  ): ReturnType<typeof apiCommandImpl<Message>>;
} = Fn.dual(3, apiCommandImpl);

const browserCommandImpl = <Message>(name: string, effect: Effect.Effect<Message>) =>
  Command.make(name, { args: {} }, () => effect).make();

export const browserCommand: {
  <Message>(
    effect: Effect.Effect<Message>,
  ): (name: string) => ReturnType<typeof browserCommandImpl<Message>>;
  <Message>(
    name: string,
    effect: Effect.Effect<Message>,
  ): ReturnType<typeof browserCommandImpl<Message>>;
} = Fn.dual(2, browserCommandImpl);

export const defineApiCommand =
  <const Fields extends Schema.Struct.Fields, Message>(options: {
    readonly message: Schema.Codec<Message, unknown, never, never>;
    readonly name: string;
    readonly args: Fields;
    readonly execute: (
      args: Schema.Struct<Fields>["Type"],
    ) => Effect.Effect<NoInfer<Message>, never, PageServices>;
  }) =>
  (args: Schema.Struct<Fields>["Type"]) =>
    apiCommand(options.message, options.name, options.execute(args));
