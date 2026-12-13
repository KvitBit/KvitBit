import type { UiError } from "@kvitbit/ui-port/api";
import type { IntentKind, Written } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";

// Keep durable rows for outbox recovery, including conflicts. Only a receipt confirms the write.
export function queueableWrite<K extends IntentKind>(
  written: Written<K>,
): Effect.Effect<Extract<Written<K>, { readonly _tag: "Queued" | "Confirmed" }>, UiError> {
  if (written._tag === "Stale" || written._tag === "Rejected") return Effect.fail(written.error);
  return Effect.succeed(written);
}
