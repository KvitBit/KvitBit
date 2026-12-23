import { createContext, type ReactNode } from "react";

export const ScreenTitleContext = createContext<string | undefined>(undefined);

export interface ScreenHeaderActionEntry {
  readonly id: string;
  readonly node: ReactNode;
}

export interface ScreenHeaderActionsSlot {
  readonly set: (id: string, node: ReactNode) => void;
  readonly remove: (id: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ReadonlyArray<ScreenHeaderActionEntry>;
}

/**
 * Per-Screen store for actions hoisted from a child Section whose title matches the Screen title.
 * Kept outside Screen state so updating an action re-renders only AppBarActions, never ScreenBody.
 */
export const createScreenHeaderActionsSlot = (): ScreenHeaderActionsSlot => {
  const entries = new Map<string, ReactNode>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyArray<ScreenHeaderActionEntry> = [];

  const emit = () => {
    snapshot = Array.from(entries, ([id, node]) => ({ id, node }));
    for (const listener of listeners) listener();
  };

  return {
    set: (id, node) => {
      entries.set(id, node);
      emit();
    },
    remove: (id) => {
      if (!entries.delete(id)) return;
      emit();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
  };
};

export const hasActionNode = (node: ReactNode): boolean =>
  node !== undefined && node !== null && node !== false;

export const ScreenHeaderActionsContext = createContext<ScreenHeaderActionsSlot | undefined>(
  undefined,
);
