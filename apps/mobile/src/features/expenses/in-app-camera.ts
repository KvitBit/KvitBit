/** Bridge between the receipt picker and the mounted in-app camera host. */
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export type PhotoRequest = Deferred.Deferred<string | null>;
type Listener = (request: PhotoRequest | null) => void;

let current: PhotoRequest | null = null;
const listeners = new Set<Listener>();

const publish = (request: PhotoRequest | null) => {
  current = request;
  for (const listener of listeners) listener(request);
};

const settle = (request: PhotoRequest | null) => {
  if (request !== null) Deferred.doneUnsafe(request, Effect.succeed(null));
};

/** Registers a host; the returned function unregisters it and closes any open request. */
export const attachCameraHost = (listener: Listener): (() => void) => {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
    settle(current);
  };
};

/** Opens the in-app camera through the mounted host and yields the photo URI, or null. */
export const takeInAppPhoto = Effect.fn("InAppCamera.take")(function* () {
  if (listeners.size === 0) return null;
  settle(current);
  const request = yield* Deferred.make<string | null>();
  yield* Effect.sync(() => publish(request));
  return yield* Deferred.await(request).pipe(Effect.ensuring(Effect.sync(() => publish(null))));
});
