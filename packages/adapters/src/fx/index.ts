/**
 * `ExchangeRates` adapters (core-ports.md section 6).
 *
 * - `CnbDaily`: the live JSON API with `CnbDailyTxt` as fallback.
 * - `FixtureRates`: fixed fixings for tests and offline development.
 * - `MemoryCache`: in-memory read-through cache that wraps another `ExchangeRates`
 *   (SQL persistence lives in core's `FxFixingCacheSql` over `fx_fixings` + `fx_fixing_requests`).
 */
export * as CnbDaily from "./CnbDaily";
export * as CnbDailyTxt from "./CnbDailyTxt";
export * as FixtureRates from "./FixtureRates";
export * as MemoryCache from "./MemoryCache";
export { MalformedFeed, parseDailyTxt } from "./parse";
