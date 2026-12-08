import "./styles/index.css";
import * as Effect from "effect/Effect";
import { holdEarlyClicks } from "./ui/early-clicks";

// A browser evaluates a module and its static imports in one task that input cannot interrupt.
// The app loads in layers, each imported after the one before has run, so no single task
// evaluates the whole graph.
const evaluate = <A>(load: () => Promise<A>) =>
  Effect.andThen(Effect.yieldNow, Effect.promise(load));

// Registered before the first stage, so a tap on a server-rendered UI SDK button, checkbox,
// select, menu, tab, toggle or segmented control is replayed rather than lost while the layers
// load. Plain controls and typing before hydration stay unhandled, as before (ui/early-clicks.ts).
holdEarlyClicks(globalThis);

Effect.gen(function* () {
  // The typed API client is the largest layer: domain schemas, the HTTP modules, the contract's
  // endpoints, then the client wiring. A stage keeps every export of the module it imports in the
  // bundle, so the contract stage imports a module that re-exports `Api` alone.
  yield* evaluate(() => import("@kvitbit/domain/contract"));
  yield* evaluate(() => import("effect/http-api/HttpApiClient"));
  yield* evaluate(() => import("./app/contract"));
  yield* evaluate(() => import("./app/api"));
  // The local-first store (ADR-0014) wires the typed client into IndexedDB and the outbox.
  yield* evaluate(() => import("./local"));
  yield* evaluate(() => import("./ui/sdk"));
  yield* evaluate(() => import("./app/i18n"));
  yield* evaluate(() => import("./main.etsx"));
  const { start } = yield* evaluate(() => import("./start"));
  return yield* start;
}).pipe(Effect.runFork);
