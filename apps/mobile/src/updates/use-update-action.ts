import * as Effect from "effect/Effect";
import { useRef, useState } from "react";
import { forkMobileEffect } from "../runtime/request-intent";
import type { UpdateActivity } from "./update-activity";

export function useUpdateAction() {
  const [activity, setActivity] = useState<UpdateActivity>({ kind: "idle" });
  const active = useRef<boolean>(false);
  const run = <A, E>(work: Effect.Effect<A, E>) => {
    if (active.current) return;
    active.current = true;
    setActivity({ kind: "working" });
    forkMobileEffect(
      work.pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            setActivity((current) => (current.kind === "permission" ? current : { kind: "idle" })),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Update action failed", cause).pipe(
            Effect.tap(() => Effect.sync(() => setActivity({ kind: "error" }))),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            active.current = false;
          }),
        ),
      ),
    );
  };
  return { activity, setActivity, run };
}
