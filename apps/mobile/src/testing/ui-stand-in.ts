import { mock } from "bun:test";
import { uiShim } from "./test-ui-shim";

export { uiShim } from "./test-ui-shim";

const realUi = { ...(await import("../ui")) };

type UiShimModule = typeof uiShim;
type RealUiModule = typeof realUi;

/** Replaces `src/ui` with the DOM-safe `uiShim`, optionally overriding individual components. */
export const installUiShim = <Overrides extends Partial<UiShimModule> = Partial<UiShimModule>>(
  overrides?: Overrides,
): void => {
  mock.module("../ui", () => (overrides === undefined ? uiShim : { ...uiShim, ...overrides }));
};

/** Replaces `src/ui` with the real UI kit merged with selective shim overrides. */
export const installPartialUiShim = <
  Overrides extends Partial<UiShimModule> | Partial<RealUiModule>,
>(
  overrides: Overrides,
): void => {
  mock.module("../ui", () => ({ ...realUi, ...overrides }));
};

/** Restores the real `src/ui` module after a suite that installed `uiShim`. */
export const restoreRealUi = (): void => {
  mock.module("../ui", () => realUi);
};
