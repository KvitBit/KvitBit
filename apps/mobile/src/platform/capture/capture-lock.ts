import { StorageAborted } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import type { SqliteLocks } from "../../local/sqlite-lock-factory";
export const captureLock =
  (locks: SqliteLocks) =>
  <A, E>(work: Effect.Effect<A, E>) =>
    locks
      .withLock("receipt-capture", { wait: true }, work)
      .pipe(
        Effect.flatMap((result) =>
          result._tag === "Acquired"
            ? Effect.succeed(result.value)
            : Effect.fail(StorageAborted.make({ reason: "Receipt lock unavailable" })),
        ),
      );
