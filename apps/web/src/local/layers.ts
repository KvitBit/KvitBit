/**
 * The local store's compositions: `LocalEngine.layer` from `@kvitbit/ui-port/local` over the
 * shared `@kvitbit/local-adapters` or the in-memory ports. Each takes the browser objects it
 * binds, so tests run the same composition over fakes; `index.ts` passes the browser's own.
 */

import {
  type CoordinationEnvironment,
  coordinationLayer,
  type IdbEnvironment,
  type KeyValueEnvironment,
  keyValueLayer,
  persistenceLayer,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import { LocalRemoteLive } from "@kvitbit/local-adapters/remote";
import type { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import {
  ClockLive,
  type KeyValue,
  LocalCoordination,
  LocalEngine,
  LocalMemory,
  type LocalSession,
  type LocalStore,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { type RecoveryLockService, RecoveryLocks } from "../app/api";

export type LocalLayer = Layer.Layer<
  LocalStore | LocalSession | RecoveryLocks,
  never,
  KvitbitApi | HttpClient.HttpClient
>;

const recoveryLocksLayer = LocalCoordination.pipe(
  Effect.map(
    (coordination): RecoveryLockService => ({
      withLock: (name, effect, unavailable) =>
        coordination.locksAvailable
          ? coordination
              .withLock(name, { wait: true }, effect)
              .pipe(
                Effect.flatMap((outcome) =>
                  outcome._tag === "Acquired" ? Effect.succeed(outcome.value) : unavailable,
                ),
              )
          : unavailable,
    }),
  ),
  Layer.effect(RecoveryLocks),
);

interface BrowserEnvironment {
  readonly persistence?: IdbEnvironment;
  readonly coordination?: CoordinationEnvironment;
  readonly keyValue?: KeyValueEnvironment;
}

/** IndexedDB, Web Locks, BroadcastChannel, Web Storage and the typed client. */
const live = (environment: BrowserEnvironment = {}): LocalLayer =>
  Layer.merge(LocalEngine.layer, recoveryLocksLayer).pipe(
    Layer.provide(
      Layer.mergeAll(
        persistenceLayer({ namespace: WEB_NAMESPACE, environment: environment.persistence }),
        coordinationLayer({ namespace: WEB_NAMESPACE, environment: environment.coordination }),
        keyValueLayer({ namespace: WEB_NAMESPACE, environment: environment.keyValue }),
        LocalRemoteLive(),
        ClockLive,
      ),
    ),
  );

/**
 * Memory databases, locks and notices of one fresh origin per build. A given `keyValue` layer
 * replaces the memory key-value (merged after the tab's ports, so its service wins).
 */
const memory = (
  options: { readonly locksAvailable: boolean },
  keyValue: Layer.Layer<KeyValue> | null,
): LocalLayer =>
  LocalMemory.makeOrigin.pipe(
    Effect.flatMap((origin) => LocalMemory.tab(origin, options)),
    Effect.map((ports) =>
      Layer.merge(LocalEngine.layer, recoveryLocksLayer).pipe(
        Layer.provide(
          Layer.mergeAll(
            keyValue === null ? ports : Layer.merge(ports, keyValue),
            LocalRemoteLive(),
            ClockLive,
          ),
        ),
      ),
    ),
    Layer.unwrap,
  );

/** Demo mode: memory storage with Web Locks semantics, Web Storage preferences, faked fetch. */
const demo = (environment?: KeyValueEnvironment): LocalLayer =>
  memory({ locksAvailable: true }, keyValueLayer({ namespace: WEB_NAMESPACE, environment }));

/** SSR: read-through (no locks, nothing queued), memory storage and preferences. */
const server = (): LocalLayer => memory({ locksAvailable: false }, null);

export const LocalLayers = { live, demo, server } as const;
