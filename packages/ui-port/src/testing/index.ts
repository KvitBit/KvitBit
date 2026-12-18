/**
 * Test-only engine hooks, deterministic test clock, codec helpers, and local-store testkits for
 * `@kvitbit/ui-port`. Banned in production `src/**` via `lint/no-ui-port-testing-in-prod.grit`.
 */

export * from "../../test/local/backfill.testkit";
export * from "../../test/local/support";
export { decodeList, decodeRecord, KIND_OPS, type KindOps } from "../local/engine/codecs";
export { LocalEngineTesting } from "../local/engine/layer";
export { clock, clockLayer, type TestClock } from "../local/memory";
