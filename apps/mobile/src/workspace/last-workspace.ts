/** Workspace selection helper paired with ViewerPreferences' `last-workspace` slot (spec 5.4). */

import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";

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
