import { type CoreError, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";
import { RequestLogContext } from "./trace";

const isUnavailable = Schema.is(Unavailable);

// Observe a final failure once, before HTTP or a native MCP tool encodes it.
// HTTP-backed MCP tools already pass through SchemaErrorsLive.
export const logUnavailable = Effect.fnUntraced(function* (error: CoreError | Types.unhandled) {
  if (!isUnavailable(error)) return;
  const correlation = yield* RequestLogContext;
  const annotations = Object.assign(EffectRecord.empty<string, string>(), {
    event: "dependency_unavailable",
    dependency: error.dependency,
  });
  if (correlation?.operation !== undefined) annotations["operation"] = correlation.operation;
  if (correlation?.route !== undefined) annotations["http.route"] = correlation.route;
  if (correlation?.channel !== undefined) annotations["channel"] = correlation.channel;
  yield* Effect.logError("Dependency unavailable").pipe(Effect.annotateLogs(annotations));
});
