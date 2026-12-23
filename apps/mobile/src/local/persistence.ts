/**
 * Native `LocalPersistence`: uses the native SQLite opener registered at app boot
 * (`native-bootstrap.native.ts`), or falls back to a shared in-memory origin when running
 * under non-native test runners (e.g. Bun) without the native SQLite driver.
 */

import {
  LocalMemory,
  LocalPersistence,
  type LocalPersistenceService,
  type StorageError,
} from "@kvitbit/ui-port/local";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { nativeDatabaseOpener } from "./native-database-slot";

let sharedMemoryOrigin: Effect.Success<typeof LocalMemory.makeOrigin> | null = null;

const getSharedMemoryOrigin = Effect.fn("Persistence.memoryOrigin")(function* () {
  if (sharedMemoryOrigin === null) {
    sharedMemoryOrigin = yield* LocalMemory.makeOrigin;
  }
  return sharedMemoryOrigin;
});

const failedPersistence = (error: StorageError): LocalPersistenceService => ({
  open: () => Effect.fail(error),
  drop: () => Effect.fail(error),
  scopes: Effect.fail(error),
  events: Stream.empty,
  persist: Effect.void,
});

export const defaultLayer: Layer.Layer<LocalPersistence> = Layer.effect(LocalPersistence)(
  Effect.gen(function* () {
    const open = nativeDatabaseOpener();
    if (open === null) {
      const origin = yield* getSharedMemoryOrigin();
      const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
      const services = yield* Layer.build(ports);
      return Context.get(services, LocalPersistence);
    }
    const opened = yield* open().pipe(Effect.result);
    return opened._tag === "Success"
      ? opened.success.persistence
      : failedPersistence(opened.failure);
  }),
);
