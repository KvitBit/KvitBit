import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import type { StackRouter } from "expo-router";

type StackRouterInstance = ReturnType<typeof StackRouter>;
type StackState = Parameters<StackRouterInstance["getStateForAction"]>[0];
type StackRouterOptions = Parameters<StackRouterInstance["getStateForAction"]>[2];
type StackActionResult = ReturnType<StackRouterInstance["getStateForAction"]> | null;

const navigateTargetName = (action: {
  readonly type: string;
  readonly payload?: unknown;
}): string | undefined => {
  if (action.type !== "NAVIGATE") return undefined;
  const payload = action.payload;
  if (!(Predicate.isObject(payload) && "name" in payload && Predicate.isString(payload["name"]))) {
    return undefined;
  }
  return payload["name"];
};

/**
 * Factory for nested stack router overrides on stack-backed workspace tabs (`contacts`,
 * `documents`, `expenses`, `templates`, `account`).
 * - When `NAVIGATE` targets `"index"`, collapses any deeper stack (`[index, [id]]`) or
 *   stranded non-index root (`[[id]]`, `[new]`, `[[tab]]`) atomically to `[index]` at
 *   `index: 0` without emitting `POP_TO_TOP`.
 * - When `singularRouteName` is set (e.g. `"[tab]"` for `account`), `NAVIGATE` to that
 *   route replaces any earlier instances of the same route in the stack instead of stacking
 *   `[[tab]{old}, [tab]{new}]`, while preserving `[index]` underneath on wide screens.
 */
export const createTabRootStackRouterOverride =
  (options?: { readonly singularRouteName?: string }) =>
  <Action extends { readonly type: string; readonly payload?: unknown }>(original: {
    readonly getStateForAction: (
      state: StackState,
      action: Action,
      routerOptions: StackRouterOptions,
    ) => StackActionResult;
  }) => ({
    getStateForAction: (
      state: StackState,
      action: Action,
      routerOptions: StackRouterOptions,
    ): StackActionResult => {
      const result = original.getStateForAction(state, action, routerOptions);
      if (!Predicate.isObject(result)) return result;

      const targetName = navigateTargetName(action);
      if (targetName === undefined) return result;

      const nextState = result.state;
      const nextIndex = nextState.index;
      if (nextIndex === undefined || nextIndex === 0) return result;

      const topRoute = nextState.routes[nextIndex];
      if (topRoute === undefined || topRoute.name !== targetName) return result;

      const preloadedRoutes = nextState.routes.slice(nextIndex + 1);
      if (targetName === "index") {
        return {
          ...result,
          state: {
            ...nextState,
            index: 0,
            routes: [topRoute, ...preloadedRoutes],
          },
        };
      }

      if (options?.singularRouteName !== targetName) return result;

      const keptBefore = Arr.filter(
        nextState.routes.slice(0, nextIndex),
        (route) => route.name !== targetName,
      );
      if (keptBefore.length === nextIndex) return result;

      return {
        ...result,
        state: {
          ...nextState,
          index: keptBefore.length,
          routes: [...keptBefore, topRoute, ...preloadedRoutes],
        },
      };
    },
  });

export const tabRootStackRouterOverride = createTabRootStackRouterOverride();

export const accountTabRootStackRouterOverride = createTabRootStackRouterOverride({
  singularRouteName: "[tab]",
});

export const settingsTabRootStackRouterOverride = createTabRootStackRouterOverride({
  singularRouteName: "[section]",
});
