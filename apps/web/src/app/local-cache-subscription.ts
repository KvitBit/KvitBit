import { type LocalChange, LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Stream from "effect/Stream";

type CacheChangeStream = Stream.Stream<void, never, LocalStore>;

const matchesWorkspaceCache = (
  change: LocalChange,
  workspaceId: string,
  collections: ReadonlyArray<string>,
): boolean =>
  change._tag === "Cache" &&
  change.scope._tag === "Workspace" &&
  change.scope.workspaceId === workspaceId &&
  (change.collections.length === 0 ||
    Arr.some(change.collections, (collection) => collections.includes(collection)));

/** Emits committed cache changes for the viewed Workspace. */
const localCacheChangesImpl = (
  workspaceId: string,
  collections: ReadonlyArray<string>,
): CacheChangeStream =>
  LocalStore.pipe(
    Effect.map((store) =>
      Stream.filter(store.changes, (change) =>
        matchesWorkspaceCache(change, workspaceId, collections),
      ).pipe(Stream.map(() => undefined)),
    ),
    Stream.unwrap,
  );

export const localCacheChanges: {
  (workspaceId: string, collections: ReadonlyArray<string>): CacheChangeStream;
  (collections: ReadonlyArray<string>): (workspaceId: string) => CacheChangeStream;
} = Fn.dual(2, localCacheChangesImpl);
