/**
 * The local store's compositions: `LocalEngine.layer` from `@kvitbit/ui-port/local` over the
 * adapters of this directory or the in-memory ports. Each takes the browser objects it binds,
 * so tests run the same composition over fakes; `index.ts` passes the browser's own.
 */

import type { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import {
  type KeyValue,
  LocalEngine,
  LocalMemory,
  type LocalSession,
  type LocalStore,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

import { ClockLive } from "./clock";
import * as Coordination from "./coordination";
import * as Persistence from "./idb/persistence";
import * as KeyValueStorage from "./key-value";
import { LocalRemoteLive } from "./remote";

export type LocalLayer = Layer.Layer<
  LocalStore | LocalSession,
  never,
  KvitbitApi | HttpClient.HttpClient
>;

export interface BrowserEnvironment {
  readonly persistence?: Persistence.IdbEnvironment;
  readonly coordination?: Coordination.CoordinationEnvironment;
  readonly keyValue?: KeyValueStorage.KeyValueEnvironment;
}

/** IndexedDB, Web Locks, BroadcastChannel, Web Storage and the typed client. */
const live = (environment: BrowserEnvironment = {}): LocalLayer =>
  LocalEngine.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Persistence.layer(environment.persistence),
        Coordination.layer(environment.coordination),
        KeyValueStorage.layer(environment.keyValue),
        LocalRemoteLive,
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
  Layer.unwrap(
    Effect.map(
      Effect.flatMap(LocalMemory.makeOrigin, (origin) => LocalMemory.tab(origin, options)),
      (ports) =>
        LocalEngine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              keyValue === null ? ports : Layer.merge(ports, keyValue),
              LocalRemoteLive,
              ClockLive,
            ),
          ),
        ),
    ),
  );

/** Demo mode: memory storage with Web Locks semantics, Web Storage preferences, faked fetch. */
const demo = (environment?: KeyValueStorage.KeyValueEnvironment): LocalLayer =>
  memory({ locksAvailable: true }, KeyValueStorage.layer(environment));

/** SSR: read-through (no locks, nothing queued), memory storage and preferences. */
const server = (): LocalLayer => memory({ locksAvailable: false }, null);

export const LocalLayers = { live, demo, server } as const;
