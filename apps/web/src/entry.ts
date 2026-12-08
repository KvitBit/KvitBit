import "./styles/index.css";
import * as Effect from "effect/Effect";

// A browser evaluates a module and its static imports in one task that input cannot interrupt.
// The app loads in layers, each imported after the one before has run, so no single task
// evaluates the whole graph.
const evaluate = <A>(load: () => Promise<A>) =>
  Effect.andThen(Effect.yieldNow, Effect.promise(load));

Effect.gen(function* () {
  yield* evaluate(() => import("./app/api"));
  yield* evaluate(() => import("./ui/sdk"));
  yield* evaluate(() => import("./app/i18n"));
  yield* evaluate(() => import("./main.etsx"));
  const { start } = yield* evaluate(() => import("./start"));
  return yield* start;
}).pipe(Effect.runFork);
