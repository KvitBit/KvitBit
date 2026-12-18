/** Remembers the last opened Workspace, so launch opens it again (KeyValue cache, spec 5.4). */

import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import { defaultKeyValueStorage, type KeyValueStorage } from "../platform/key-value-storage";
import { runMobileEffect } from "../runtime/request-intent";

const KEY = "kvitbit.last-workspace";

export const makeLastWorkspace = (storage: KeyValueStorage) => ({
  read: (): Promise<string | null> =>
    runMobileEffect(
      storage.get(KEY).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      ),
    ),
  write: (slug: string): Promise<void> =>
    runMobileEffect(storage.set(KEY, slug).pipe(Effect.ignore)),
});

export const lastWorkspace = makeLastWorkspace(defaultKeyValueStorage);

/** The Workspace to open: the remembered one while still a member, else the first open one. */
interface WorkspaceChoice {
  readonly slug: string;
  readonly closed: boolean;
}

export const pickWorkspace: {
  (
    remembered: string | null,
  ): <W extends WorkspaceChoice>(workspaces: ReadonlyArray<W>) => W | null;
  <W extends WorkspaceChoice>(workspaces: ReadonlyArray<W>, remembered: string | null): W | null;
} = Fn.dual(
  2,
  <W extends WorkspaceChoice>(workspaces: ReadonlyArray<W>, remembered: string | null): W | null =>
    Option.getOrUndefined(EffectArray.findFirst(workspaces, (w) => w.slug === remembered)) ??
    Option.getOrUndefined(EffectArray.findFirst(workspaces, (w) => !w.closed)) ??
    workspaces[0] ??
    null,
);
