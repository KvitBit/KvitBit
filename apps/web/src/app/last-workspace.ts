/**
 * Remembers the last opened Workspace so a signed-in visit to `/` or a fresh sign-in opens its
 * dashboard again (user flows 1.1, KeyValue "lastWorkspace"). Same key and choice as the mobile app.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";

const LAST_WORKSPACE_STORAGE_KEY = "kvitbit.last-workspace";

interface WorkspaceChoice {
  readonly slug: string;
  readonly closed: boolean;
}

const pickWorkspaceImpl = <W extends WorkspaceChoice>(
  workspaces: ReadonlyArray<W>,
  remembered: string | null,
): Option.Option<W> =>
  Arr.findFirst(workspaces, (w) => w.slug === remembered).pipe(
    Option.orElse(() => Arr.findFirst(workspaces, (w) => !w.closed)),
    Option.orElse(() => Arr.head(workspaces)),
  );

/** The remembered Workspace while still a member, else the first open one, else the first. */
export const pickWorkspace: {
  (
    remembered: string | null,
  ): <W extends WorkspaceChoice>(workspaces: ReadonlyArray<W>) => Option.Option<W>;
  <W extends WorkspaceChoice>(
    workspaces: ReadonlyArray<W>,
    remembered: string | null,
  ): Option.Option<W>;
} = Fn.dual(2, pickWorkspaceImpl);

/** Browser-only: the stored slug, or null when absent or storage is blocked. Never fails. */
export const loadLastWorkspace: Effect.Effect<string | null> = Effect.try({
  try: () => globalThis.localStorage?.getItem(LAST_WORKSPACE_STORAGE_KEY) ?? null,
  catch: () => "storage-unavailable" as const,
}).pipe(Effect.orElseSucceed(() => null));

/** Browser-only: stores the slug. Never fails. */
export const persistLastWorkspace = (slug: string): Effect.Effect<void> =>
  Effect.ignore(
    Effect.try({
      try: () => globalThis.localStorage?.setItem(LAST_WORKSPACE_STORAGE_KEY, slug),
      catch: () => "storage-unavailable" as const,
    }),
  );
