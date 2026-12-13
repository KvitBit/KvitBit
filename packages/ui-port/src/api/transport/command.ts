/**
 * Presenter commands over the typed client (ui-port-contracts 2.3). They require `KvitbitApi`,
 * so they live behind the transport subpath with the client (ADR-0014, guarding layer 2).
 */

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import type * as Scope from "effect/Scope";

import { fromCause, UiError } from "../errors";
import { type ApiResult, attempt, type CallOptions, err } from "../result";
import { KvitbitApi, type KvitbitApiClient } from "./client";

export interface ApiCommand<Msg> {
  readonly name: string;
  readonly key?: string;
  readonly effect: Effect.Effect<Msg, never, KvitbitApi>;
  /**
   * The Message for this command when the runner interrupts it (superseded by key, screen left):
   * an interrupted fiber cannot return a value, so the runner dispatches this instead (T2).
   */
  readonly cancelled: Msg;
  /** The Message for a fiber that ended without a value for another reason (a defect). */
  readonly failed: (error: UiError) => Msg;
}

/**
 * The one Message a finished command fiber stands for: its value on success, `cancelled` when it
 * was interrupted (before or while running), else `failed` with the mapped error.
 */
const messageFor: {
  <Msg>(exit: Exit.Exit<Msg, never>): (command: ApiCommand<Msg>) => Msg;
  <Msg>(command: ApiCommand<Msg>, exit: Exit.Exit<Msg, never>): Msg;
} = Fn.dual(2, <Msg>(command: ApiCommand<Msg>, exit: Exit.Exit<Msg, never>): Msg => {
  if (Exit.isSuccess(exit)) return exit.value;
  const error = fromCause(exit.cause);
  return error._tag === "Cancelled" ? command.cancelled : command.failed(error);
});

/**
 * Runner side of a command (T2): forks it in the current scope and dispatches exactly one Message
 * from its actual Exit. Interrupting the returned fiber, or closing the scope, delivers
 * `cancelled`, even when the fiber had not started yet.
 */
export const runCommand: {
  <Msg>(
    dispatch: (msg: Msg) => void,
  ): (command: ApiCommand<Msg>) => Effect.Effect<Fiber.Fiber<Msg>, never, KvitbitApi | Scope.Scope>;
  <Msg>(
    command: ApiCommand<Msg>,
    dispatch: (msg: Msg) => void,
  ): Effect.Effect<Fiber.Fiber<Msg>, never, KvitbitApi | Scope.Scope>;
} = Fn.dual(
  2,
  <Msg>(
    command: ApiCommand<Msg>,
    dispatch: (msg: Msg) => void,
  ): Effect.Effect<Fiber.Fiber<Msg>, never, KvitbitApi | Scope.Scope> =>
    // Fork and observer registration are one uninterruptible step: interrupting the runner between
    // them would leave a forked command nobody dispatches for. Only the command itself is restored
    // to interruptible, so superseding or closing the scope still cancels it.
    Effect.uninterruptibleMask(
      Effect.fnUntraced(function* (restore) {
        const fiber = yield* Effect.forkScoped(restore(command.effect));
        // Detached and uninterruptible: the observer outlives the scope just long enough to see the
        // command's Exit, and it ends with it.
        yield* Effect.forkDetach(
          fiber.pipe(
            Fiber.await,
            Effect.flatMap((exit) => Effect.sync(() => dispatch(messageFor(command, exit)))),
          ),
          { startImmediately: true, uninterruptible: true },
        );
        return fiber;
      }),
    ),
);

/** The one way a presenter talks to the server. */
export const call: {
  <A, E, Msg>(
    run: (api: KvitbitApiClient) => Effect.Effect<A, E>,
    toMsg: (result: ApiResult<A>) => Msg,
    options?: CallOptions,
  ): (name: string) => ApiCommand<Msg>;
  <A, E, Msg>(
    name: string,
    run: (api: KvitbitApiClient) => Effect.Effect<A, E>,
    toMsg: (result: ApiResult<A>) => Msg,
    options?: CallOptions,
  ): ApiCommand<Msg>;
} = Fn.dual(
  (args) => Predicate.isString(args[0]),
  <A, E, Msg>(
    name: string,
    run: (api: KvitbitApiClient) => Effect.Effect<A, E>,
    toMsg: (result: ApiResult<A>) => Msg,
    options?: CallOptions,
  ): ApiCommand<Msg> => {
    const command = {
      name,
      effect: KvitbitApi.pipe(Effect.flatMap(run), attempt(options), Effect.map(toMsg)),
      cancelled: toMsg(err(UiError.cancelled)),
      failed: (error: UiError) => toMsg(err(error)),
    };
    return options?.key === undefined ? command : { ...command, key: options.key };
  },
);
