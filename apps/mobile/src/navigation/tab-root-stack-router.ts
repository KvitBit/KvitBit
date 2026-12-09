import * as Predicate from "effect/Predicate";
import type { StackRouter } from "expo-router";

type StackRouterInstance = ReturnType<typeof StackRouter>;
type StackState = Parameters<StackRouterInstance["getStateForAction"]>[0];
type StackRouterOptions = Parameters<StackRouterInstance["getStateForAction"]>[2];
type StackActionResult = ReturnType<StackRouterInstance["getStateForAction"]> | null;

const isNavigateToIndex = (action: {
  readonly type: string;
  readonly payload?: unknown;
}): boolean => {
  if (action.type !== "NAVIGATE") return false;
  const payload = action.payload;
  return Predicate.isObject(payload) && "name" in payload && payload["name"] === "index";
};

/**
 * Nested stack router override for stack-backed workspace tabs (`contacts`, `documents`,
 * `expenses`, `templates`). When `NAVIGATE` targets `"index"`, collapses any deeper stack
 * (`[index, [id]]`) or stranded non-index root (`[[id]]`, `[new]`) atomically to `[index]`
 * at `index: 0` without emitting `POP_TO_TOP` (which would bubble to the root stack or
 * rewind web browserHistory).
 */
export const tabRootStackRouterOverride = <
  Action extends { readonly type: string; readonly payload?: unknown },
>(original: {
  readonly getStateForAction: (
    state: StackState,
    action: Action,
    options: StackRouterOptions,
  ) => StackActionResult;
}) => ({
  getStateForAction: (
    state: StackState,
    action: Action,
    options: StackRouterOptions,
  ): StackActionResult => {
    const result = original.getStateForAction(state, action, options);
    if (!(Predicate.isObject(result) && isNavigateToIndex(action))) {
      return result;
    }

    const nextState = result.state;
    const nextIndex = nextState.index;
    if (nextIndex === undefined || nextIndex === 0) {
      return result;
    }

    const topRoute = nextState.routes[nextIndex];
    if (topRoute === undefined || topRoute.name !== "index") {
      return result;
    }

    const preloadedRoutes = nextState.routes.slice(nextIndex + 1);
    return {
      ...result,
      state: {
        ...nextState,
        index: 0,
        routes: [topRoute, ...preloadedRoutes],
      },
    };
  },
});
