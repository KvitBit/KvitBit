/**
 * Mobile `LocalStore` compositions: `LocalEngine.layer` from `@kvitbit/ui-port/local` over the
 * platform persistence/coordination/key-value adapters (`.web.ts` IndexedDB + Web Locks +
 * BroadcastChannel on PWA, `.ts` AsyncStorage + in-process locks on native).
 */

import type { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import { LocalEngine, type LocalSession, type LocalStore } from "@kvitbit/ui-port/local";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { mobileApiFetch } from "../updates/app-version";

import { ClockLive } from "./clock";
import * as Coordination from "./coordination";
import * as KeyValueStorage from "./key-value";
import * as Persistence from "./persistence";
import { LocalRemoteLive, SiteOrigin } from "./remote";

export type MobileLocalLayer = Layer.Layer<
  LocalStore | LocalSession,
  never,
  KvitbitApi | HttpClient.HttpClient
>;

export const makeMobileLocalLayer = (origin: string): MobileLocalLayer =>
  LocalEngine.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        // Background workers inherit the layer context before any interactive request.
        Layer.effect(FetchHttpClient.Fetch)(mobileApiFetch),
        Persistence.defaultLayer,
        Coordination.defaultLayer,
        KeyValueStorage.defaultLayer,
        LocalRemoteLive.pipe(Layer.provide(Layer.succeed(SiteOrigin)(origin))),
        ClockLive,
      ),
    ),
  );
