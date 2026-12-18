/**
 * Web PWA `LocalPersistence`: binds `@kvitbit/local-adapters/browser` to `PWA_NAMESPACE`
 * (`kvitbit-pwa:*` databases) so Metro resolves `./persistence` to IndexedDB on web and
 * SQLite/AsyncStorage on native.
 */

import {
  type IdbEnvironment,
  PWA_NAMESPACE,
  persistenceLayer,
} from "@kvitbit/local-adapters/browser";
import type { LocalPersistence } from "@kvitbit/ui-port/local";
import type * as Layer from "effect/Layer";

export const layer = (environment?: IdbEnvironment): Layer.Layer<LocalPersistence> =>
  persistenceLayer({ namespace: PWA_NAMESPACE, environment });

export const defaultLayer: Layer.Layer<LocalPersistence> = layer();
