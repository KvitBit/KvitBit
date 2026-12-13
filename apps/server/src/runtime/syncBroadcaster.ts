import { PgClient } from "@effect/sql-pg";
import { Unavailable } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RcRef from "effect/RcRef";
import type * as Redacted from "effect/Redacted";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import type * as SqlError from "effect/sql/SqlError";

export const syncChannel = "kvitbit_sync";

type Listen<R> = Effect.Effect<
  { readonly take: Effect.Effect<string, SqlError.SqlError> },
  SqlError.SqlError,
  Scope.Scope | R
>;
export type Subscription = {
  readonly changes: Queue.Dequeue<"change">;
  readonly connected: Effect.Effect<boolean>;
};

export class SyncBroadcaster extends Context.Service<
  SyncBroadcaster,
  {
    readonly subscribe: (
      workspace: string,
    ) => Effect.Effect<Subscription, Unavailable, Scope.Scope>;
  }
>()("@kvitbit/server/runtime/syncBroadcaster") {}

export const syncBroadcaster = <R>(listen: Listen<R>) =>
  Layer.effect(
    SyncBroadcaster,
    Effect.gen(function* () {
      const subscribers = new Map<string, Set<Queue.Queue<"change">>>();
      const notify = (workspace: string) => {
        const queues = subscribers.get(workspace);
        if (queues !== undefined) for (const queue of queues) Queue.offerUnsafe(queue, "change");
      };

      const listener = yield* RcRef.make({
        idleTimeToLive: "10 seconds",
        acquire: Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          let connected = false;
          const pump = Effect.scoped(
            Effect.gen(function* () {
              const { take } = yield* listen;
              connected = true;
              // LISTEN is acknowledged. Resume every open feed across the gap in delivery.
              for (const workspace of subscribers.keys()) notify(workspace);
              yield* Deferred.succeed(ready, undefined);
              return yield* take.pipe(Effect.map(notify), Effect.forever);
            }),
          );
          yield* pump.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                connected = false;
              }),
            ),
            Effect.retry(
              Schedule.min([Schedule.exponential("1 second"), Schedule.spaced("30 seconds")]),
            ),
            Effect.forkScoped,
          );
          return { ready, connected: Effect.sync(() => connected) };
        }),
      });
      return SyncBroadcaster.of({
        subscribe: Effect.fn("SyncBroadcaster.subscribe")(function* (workspace) {
          const { ready, connected } = yield* RcRef.get(listener);
          yield* Deferred.await(ready).pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.fail(Unavailable.make({ dependency: "database" })),
            }),
          );
          if (!(yield* connected)) return yield* Unavailable.make({ dependency: "database" });
          // Only a dirty bit is needed even when many writes land during a slow send.
          const changes = yield* Queue.dropping<"change">(1);
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const group = subscribers.get(workspace) ?? new Set<Queue.Queue<"change">>();
              group.add(changes);
              subscribers.set(workspace, group);
              return group;
            }),
            (group) =>
              Effect.sync(() => {
                group.delete(changes);
                if (group.size === 0) subscribers.delete(workspace);
              }),
          );
          return { changes, connected };
        }),
      });
    }),
  );

export const pgSyncBroadcaster = (url: Redacted.Redacted<string>) =>
  syncBroadcaster(
    Effect.gen(function* () {
      const pg = yield* PgClient.make({ url, maxConnections: 1, applicationName: "kvitbit-sync" });
      const notifications = yield* pg.listen(syncChannel);
      return { take: Queue.take(notifications).pipe(Effect.map((message) => message.payload)) };
    }),
  ).pipe(Layer.provide(Reactivity.layer));
