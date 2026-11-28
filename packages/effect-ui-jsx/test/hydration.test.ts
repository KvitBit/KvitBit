import { expect, test } from "bun:test";
import { ssr } from "@effect/ui/html/testing";
import { TestHost } from "@effect/ui/testing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { Window } from "happy-dom";
import { Analytics, Page, TrackLike } from "./app.etsx";

test("hydrates reflected custom-element state with both ARIA values", async () => {
  const window = new Window();
  const previousParser = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  Object.defineProperty(globalThis, "DOMParser", { value: window.DOMParser, configurable: true });

  try {
    const tracked: Array<string> = [];
    const analytics = Layer.succeed(Analytics, {
      track: (event) =>
        Effect.sync(() => {
          tracked.push(event);
        }),
    });
    const services = TrackLike.layer.pipe(Layer.provideMerge(analytics));
    await Effect.runPromise(
      Effect.gen(function* () {
        const hydrated = yield* ssr(Page, {});
        yield* TestHost.settle;
        const state = Arr.map(
          [...hydrated.container.querySelectorAll("ui-separator")],
          (element) => ({
            orientation: element.getAttribute("orientation"),
            orientationProp: Reflect.get(element, "orientation"),
            decorative: element.hasAttribute("decorative"),
            decorativeProp: Reflect.get(element, "decorative"),
            ariaHidden: element.getAttribute("aria-hidden"),
          }),
        );
        expect(state).toEqual([
          {
            orientation: "vertical",
            orientationProp: "vertical",
            decorative: true,
            decorativeProp: true,
            ariaHidden: "true",
          },
          {
            orientation: "horizontal",
            orientationProp: "horizontal",
            decorative: false,
            decorativeProp: false,
            ariaHidden: "false",
          },
        ]);
        expect(tracked).toEqual(["mount:filter"]);
        const mounts = Arr.flatMap(hydrated.root.log(), (entry) =>
          entry._tag === "MountStarted" ? [entry.name] : [],
        );
        expect(mounts).toEqual(["MountFilter", "MountLike"]);
      }).pipe(Effect.scoped, Effect.provide([services, TestHost.layer(), TestClock.layer()])),
    );
  } finally {
    if (previousParser === undefined) Reflect.deleteProperty(globalThis, "DOMParser");
    else Object.defineProperty(globalThis, "DOMParser", previousParser);
    await window.happyDOM.close();
  }
});
