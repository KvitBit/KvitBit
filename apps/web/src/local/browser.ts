/**
 * Reads one browser object when an adapter needs it. Some accessors throw (Safari's
 * `SecurityError` on storage, a sandboxed iframe refusing `indexedDB`), so a throw reads as
 * absent and the adapter degrades rather than failing `LocalLive` at startup.
 */

import * as Effect from "effect/Effect";

export const readBrowser = <A>(read: () => A | undefined): Effect.Effect<A | undefined> =>
  Effect.try({ try: read, catch: () => "unreadable" }).pipe(Effect.orElseSucceed(() => undefined));
