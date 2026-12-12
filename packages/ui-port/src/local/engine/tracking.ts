import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";

import type { Engine } from "./context";

export const makeTracking = Effect.fn("LocalEngine.tracking")(function* (foreground: boolean) {
  return {
    foreground: yield* Ref.make(foreground),
    revision: yield* Ref.make(0),
    revoked: yield* Ref.make<ReadonlySet<string>>(new Set()),
    health: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
    wake: yield* Queue.sliding<void>(1),
  };
});

const wake = (engine: Engine) => Effect.asVoid(Queue.offer(engine.push.wake, undefined));

const restart = Effect.fn("LocalEngine.restart")(function* (engine: Engine) {
  yield* Ref.update(engine.push.revision, (n) => n + 1);
  yield* Ref.set(engine.push.health, new Map());
  yield* wake(engine);
});

const resume = Effect.fn("LocalEngine.resumePush")(function* (engine: Engine) {
  yield* Ref.set(engine.push.revoked, new Set());
  yield* restart(engine);
});

const track = Effect.fn("LocalEngine.track")(function* (engine: Engine, id: string) {
  if ((yield* Ref.get(engine.active)).has(id)) return;
  if ((yield* Ref.get(engine.push.revoked)).has(id)) return;
  yield* Ref.update(engine.active, (active) => new Set([...active, id]));
  yield* wake(engine);
});

const revoke = Effect.fn("LocalEngine.revokeWorkspace")(function* (engine: Engine, id: string) {
  yield* Ref.update(engine.push.revoked, (ids) => new Set([...ids, id]));
  yield* Ref.update(engine.active, (ids) => {
    const next = new Set(ids);
    next.delete(id);
    return next;
  });
  yield* Ref.update(engine.push.health, (health) => new Map(health).set(id, 0));
  yield* wake(engine);
});

export const Tracking = { make: makeTracking, restart, resume, track, revoke } as const;
