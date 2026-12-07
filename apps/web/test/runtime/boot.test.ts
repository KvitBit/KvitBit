import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { Window } from "happy-dom";
import { mountFresh, readBootstrap } from "../../src/runtime/boot";

const App = Html.component({
  name: "App",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.div.attr("class", "kb-root").children(h.p("client")),
});

// A raw BigDecimal object is what broke share pages before Flags used its JSON codec (#390).
const rawBigDecimal =
  '{"flags":{"path":"/s/token","today":"2026-12-07","initialData":{"value":{"scale":2}}},"state":{}}';

const globalKeys = [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "Text",
  "Comment",
  "DocumentFragment",
  "Event",
  "CustomEvent",
  "MutationObserver",
] as const;
const saved = new Map<string, unknown>();
let window: Window;

beforeAll(() => {
  for (const key of globalKeys) saved.set(key, Reflect.get(globalThis, key));
  window = new Window({ url: "http://localhost/" });
  for (const key of globalKeys) {
    Reflect.set(globalThis, key, key === "window" ? window : Reflect.get(window, key));
  }
});

afterAll(async () => {
  for (const key of globalKeys) Reflect.set(globalThis, key, saved.get(key));
  await window.happyDOM.close();
});

const element = (tag: string, attrs: Record<string, string>, ...children: Array<Node | string>) => {
  const node = document.createElement(tag);
  for (const [name, value] of Rec.toEntries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

// The server-rendered page: an SSR app tree in `#root`, plus `#kb-state` when given.
const page = (bootstrap: string | null) => {
  const container = element(
    "div",
    { id: "root" },
    element("div", { class: "kb-root" }, element("p", {}, "server")),
  );
  const state = element("script", { id: "kb-state", type: "application/json" }, bootstrap ?? "");
  document.body.replaceChildren(container, ...(bootstrap === null ? [] : [state]));
  return container;
};

describe("client mount without hydration state", () => {
  test.each([
    ["missing", null],
    ["not JSON", "{oops"],
    ["raw BigDecimal flags", rawBigDecimal],
  ])("#kb-state %s replaces the server tree with one client tree", async (_, bootstrap) => {
    const container = page(bootstrap);
    expect(readBootstrap(document).pipe(Option.isNone)).toBe(true);
    const roots = await Effect.gen(function* () {
      yield* Layer.build(mountFresh(App, {}, container));
      yield* Effect.sleep(20);
      return Array.from(container.querySelectorAll(".kb-root"), (root) => root.textContent);
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(roots).toEqual(["client"]);
  });
});
