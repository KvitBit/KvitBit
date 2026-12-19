/**
 * Web PWA `KeyValue`: binds `@kvitbit/local-adapters/browser` to `PWA_NAMESPACE` so Metro
 * resolves `./key-value` to Web Storage on web and AsyncStorage on native.
 */

import {
  type KeyValueEnvironment,
  keyValueLayer,
  PWA_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import type { KeyValue } from "@kvitbit/ui-port/local";
import type * as Layer from "effect/Layer";

export const layer = (environment?: KeyValueEnvironment): Layer.Layer<KeyValue> =>
  keyValueLayer({ namespace: PWA_NAMESPACE, environment });

export const defaultLayer: Layer.Layer<KeyValue> = layer();
