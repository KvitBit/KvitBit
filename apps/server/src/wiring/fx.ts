/**
 * Live `ExchangeRates` port: in-memory cache over CNB JSON and text feeds.
 * Persistent SQL caching lives in core's `FxFixingCacheSql` (`fx_fixings` + `fx_fixing_requests`).
 */
import { CnbDaily, MemoryCache } from "@kvitbit/adapters/fx";
import type { ExchangeRates } from "@kvitbit/domain/ports";
import * as Layer from "effect/Layer";

export const ExchangeRatesLive: Layer.Layer<ExchangeRates> = MemoryCache.layer.pipe(
  Layer.provide(CnbDaily.layerFetch),
);
