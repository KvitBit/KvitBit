/**
 * Mobile `LocalStore` compositions: `LocalEngine.layer` from `@kvitbit/ui-port/local` over the
 * platform persistence/coordination/key-value adapters (`.web.ts` IndexedDB + Web Locks +
 * BroadcastChannel on PWA via `@kvitbit/local-adapters/browser`, native SQLite + OS locks
 * on Android/iOS).
 */

import { LocalRemoteLive, SiteOrigin } from "@kvitbit/local-adapters/remote";
import type { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import {
  ClockLive,
  LocalCoordination,
  LocalEngine,
  LocalPersistence,
  type LocalPersistenceService,
  type LocalSession,
  type LocalStore,
  type StorageError,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type CaptureBinding, CaptureRuntime } from "../platform/capture/capture-binding";
import { streamFetch } from "../platform/stream-fetch";
import { mobileApiFetch } from "../runtime/app-version";
import * as Coordination from "./coordination";
import * as KeyValueStorage from "./key-value";
import { nativeDatabaseOpener } from "./native-database-slot";
import * as Persistence from "./persistence";

export type MobileLocalLayer = Layer.Layer<
  LocalStore | LocalSession | CaptureRuntime,
  never,
  KvitbitApi | HttpClient.HttpClient
>;

const failedPersistence = (error: StorageError): LocalPersistenceService => ({
  open: () => Effect.fail(error),
  drop: () => Effect.fail(error),
  scopes: Effect.fail(error),
  events: Stream.empty,
  persist: Effect.void,
});

const platformStorageLayer = (): Layer.Layer<
  LocalPersistence | LocalCoordination | CaptureRuntime
> => {
  const open = nativeDatabaseOpener();
  if (open === null) {
    return Layer.mergeAll(
      Persistence.defaultLayer,
      Coordination.defaultLayer,
      Layer.succeed(CaptureRuntime, Option.none<CaptureBinding>()),
    );
  }
  return Layer.unwrap(
    Effect.gen(function* () {
      const baseCoord = yield* LocalCoordination;
      const opened = yield* open().pipe(Effect.result);
      if (opened._tag === "Failure") {
        const persistence = failedPersistence(opened.failure);
        return Layer.mergeAll(
          Layer.succeed(LocalPersistence, persistence),
          Layer.succeed(LocalCoordination, baseCoord),
          Layer.succeed(CaptureRuntime, Option.none<CaptureBinding>()),
        );
      }
      const { persistence, capture, coordinate } = opened.success;
      return Layer.mergeAll(
        Layer.succeed(LocalPersistence, persistence),
        Layer.succeed(LocalCoordination, coordinate(baseCoord)),
        Layer.succeed(CaptureRuntime, Option.some(capture)),
      );
    }),
  ).pipe(Layer.provide(Coordination.defaultLayer));
};

export const makeMobileLocalLayer = (origin: string): MobileLocalLayer => {
  const storage = platformStorageLayer();
  const base = Layer.mergeAll(
    // Background workers inherit the layer context before any interactive request.
    Layer.effect(FetchHttpClient.Fetch)(mobileApiFetch),
    storage,
    KeyValueStorage.defaultLayer,
    LocalRemoteLive({ streamFetch }).pipe(Layer.provide(Layer.succeed(SiteOrigin)(origin))),
    ClockLive,
  );
  return Layer.merge(LocalEngine.layer.pipe(Layer.provide(base)), storage);
};
