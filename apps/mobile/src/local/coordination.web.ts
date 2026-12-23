/**
 * Web PWA `LocalCoordination`: binds `@kvitbit/local-adapters/browser` to `PWA_NAMESPACE`
 * (`kvitbit-pwa:store-notices`, `kvitbit-pwa:lock:*`) so Metro resolves `./coordination` to
 * Web Locks + BroadcastChannel on web and in-process locks on native.
 */

import {
  type CoordinationEnvironment,
  coordinationLayer,
  PWA_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import type { LocalCoordination } from "@kvitbit/ui-port/local";
import type * as Layer from "effect/Layer";

export const layer = (environment?: CoordinationEnvironment): Layer.Layer<LocalCoordination> =>
  coordinationLayer({ namespace: PWA_NAMESPACE, environment });

export const defaultLayer: Layer.Layer<LocalCoordination> = layer();
