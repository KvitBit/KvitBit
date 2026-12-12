import { type CoreError, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";

const isUnavailable = Schema.is(Unavailable);

// Observe a final failure once, before HTTP or a native MCP tool encodes it.
// HTTP-backed MCP tools already pass through SchemaErrorsLive.
export const logUnavailable = Effect.fnUntraced(function* (error: CoreError | Types.unhandled) {
  if (!isUnavailable(error)) return;
  yield* Effect.logError("Dependency unavailable").pipe(
    Effect.annotateLogs({ event: "dependency_unavailable", dependency: error.dependency }),
  );
});
