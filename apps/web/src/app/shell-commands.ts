/**
 * Commands for the shell only (root, session, sign-out, sync status): they may also use
 * `LocalSession`, which pages never see. Pages use `apiCommand` from `commands.ts`.
 */

import { Command } from "@effect/ui";
import { LocalSession, LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ViewerPreferences } from "./viewer-preferences";

export type ShellServices = LocalStore | LocalSession | ViewerPreferences;

class ShellOperation {
  readonly effect: Effect.Effect<unknown, never, ShellServices>;

  constructor(effect: Effect.Effect<unknown, never, ShellServices>) {
    this.effect = effect;
  }
}

export class RunShell extends Command.Service<RunShell>()("@kvitbit/web/RunShell", {
  args: { name: Schema.String, operation: Schema.instanceOf(ShellOperation) },
  group: ["name"],
  success: Schema.Unknown,
}) {
  static readonly fromServices = this.toLayer(
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const session = yield* LocalSession;
      const prefs = yield* ViewerPreferences;
      return ({ operation }) =>
        operation.effect.pipe(
          Effect.provideService(LocalStore, store),
          Effect.provideService(LocalSession, session),
          Effect.provideService(ViewerPreferences, prefs),
        );
    }),
  );
}

export type ShellCommand<Message> = Command.Command<Message, RunShell>;

const shellCommandImpl = <Message>(
  message: Schema.Codec<Message, unknown, never, never>,
  name: string,
  effect: Effect.Effect<NoInfer<Message>, never, ShellServices>,
) => {
  const decode = Schema.decodeUnknownOption(Schema.toType(message));
  return Command.map(RunShell.make({ name, operation: new ShellOperation(effect) }), (result) =>
    Option.getOrThrowWith(decode(result), () => new Error(`Invalid ${name} message`)),
  );
};

export const shellCommand: {
  <Message>(
    name: string,
    effect: Effect.Effect<NoInfer<Message>, never, ShellServices>,
  ): (
    message: Schema.Codec<Message, unknown, never, never>,
  ) => ReturnType<typeof shellCommandImpl<Message>>;
  <Message>(
    message: Schema.Codec<Message, unknown, never, never>,
    name: string,
    effect: Effect.Effect<NoInfer<Message>, never, ShellServices>,
  ): ReturnType<typeof shellCommandImpl<Message>>;
} = Fn.dual(3, shellCommandImpl);
