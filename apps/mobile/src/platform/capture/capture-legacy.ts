import type * as Effect from "effect/Effect";

// Web uses IndexedDB and Web Locks. Metro selects the native fence on Android.
export const legacyCapture = <A, E>(work: Effect.Effect<A, E>) => work;
