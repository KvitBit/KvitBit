import { afterAll, beforeAll } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as Effect from "effect/Effect";
import { act } from "react";
import type { Root } from "react-dom/client";

const bunFetchGlobals = {
  AbortController,
  AbortSignal,
  Headers,
  Request,
  Response,
  fetch,
};

let domRegistered = false;

export const ensureDom = () => {
  if (!domRegistered) {
    GlobalRegistrator.register();
    // Keep Bun's HTTP globals together so fetch accepts the abort signals and Cookie headers.
    Object.assign(globalThis, bunFetchGlobals);
    domRegistered = true;
  }
};

/**
 * A React client root for one test file, so rendered components run their
 * effects. Happy DOM is registered once per process so `react-dom/client` keeps
 * a live `window`/`MessageChannel` scheduler across test files; each file gets
 * a fresh root container that is unmounted in `afterAll`.
 */
export const clientRoot = () => {
  let root: Root;
  let container: HTMLElement;
  beforeAll(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        ensureDom();
        // React reads the act environment flag only once a DOM exists.
        Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
        const { createRoot } = yield* Effect.promise(() => import("react-dom/client"));
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
      }),
    ),
  );
  const unmount = () => act(() => Effect.runPromise(Effect.sync(() => root.unmount())));
  afterAll(() =>
    Effect.runPromise(
      Effect.promise(() => Promise.resolve(unmount())).pipe(
        Effect.andThen(Effect.sync(() => container.remove())),
      ),
    ),
  );
  return {
    render: (element: Parameters<Root["render"]>[0]) =>
      act(() => Effect.runPromise(Effect.sync(() => root.render(element)))),
    /** The element the root renders into. */
    container: () => container,
  };
};

interface RenderCheck {
  readonly check: () => boolean;
  readonly attempts: number;
  readonly label?: string | undefined;
}

const flushRender = () => Promise.resolve(act(() => Effect.runPromise(Effect.sleep(5))));

export const waitForRender = ({ check, attempts, label = "condition" }: RenderCheck) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (check()) return;
      yield* Effect.promise(flushRender);
    }
    return yield* Effect.die(new Error(`Timed out waiting for ${label}`));
  }).pipe(Effect.runPromise);
