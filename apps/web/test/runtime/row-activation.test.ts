import { afterEach, beforeEach, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { Window } from "happy-dom";
import { listenForRowActivation } from "../../src/runtime/row-activation";

const window = new Window({ url: "http://localhost/" });
const globals = [
  "Element",
  "HTMLElement",
  "HTMLAnchorElement",
  "HTMLButtonElement",
  "MouseEvent",
] as const;
const previous = Arr.map(globals, (key) => Object.getOwnPropertyDescriptor(globalThis, key));

beforeEach(() => {
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  }
});

afterEach(() => {
  Arr.forEach(globals, (key, index) => {
    const descriptor = previous[index];
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
    else Object.defineProperty(globalThis, key, descriptor);
  });
});

const fixture = () => {
  const root = window.document.createElement("main");
  const table = window.document.createElement("table");
  root.append(table);
  const primary = table.insertRow();
  const link = window.document.createElement("a");
  link.href = "#primary";
  link.setAttribute("data-row-primary", "true");
  primary.insertCell().append(link);
  const text = primary.insertCell();
  text.id = "text";
  text.textContent = "Selectable text";

  const secondary = window.document.createElement("a");
  secondary.href = "#secondary";
  const label = window.document.createElement("span");
  label.id = "secondary";
  secondary.append(label);
  primary.insertCell().append(secondary);
  const checkbox = window.document.createElement("label");
  checkbox.id = "label";
  checkbox.append(window.document.createElement("input"));
  primary.insertCell().append(checkbox);

  const editor = table.insertRow();
  editor.insertCell().id = "edit";
  const editButton = window.document.createElement("button");
  editButton.setAttribute("data-row-primary", "true");
  editor.insertCell().append(editButton);
  table.insertRow().insertCell().id = "plain";
  const events: boolean[] = [];
  for (const control of root.querySelectorAll("[data-row-primary]")) {
    control.addEventListener("click", (event) => {
      event.preventDefault();
      events.push(event instanceof window.MouseEvent && event.ctrlKey);
    });
  }
  const mouse = (target: string, button = 0, detail = 1, ctrlKey = false) =>
    root.querySelector(target)?.dispatchEvent(
      new window.MouseEvent(button === 1 ? "auxclick" : "click", {
        bubbles: true,
        button,
        detail,
        ctrlKey,
      }),
    );
  return { root, events, mouse };
};

test("only forwards eligible mouse activation and removes its listeners on release", () => {
  const { root, events, mouse } = fixture();
  if (!(root instanceof HTMLElement)) throw new Error("Missing test root");
  Effect.gen(function* () {
    yield* listenForRowActivation(root);
    mouse("#secondary");
    mouse("#label");
    mouse("#plain");
    mouse("#text", 2);
    mouse("#text", 0, 0);
    expect(events).toHaveLength(0);
    mouse("#text");
    mouse("#text", 0, 1, true);
    mouse("#text", 1);
    mouse("#edit");
    mouse("#edit", 1);
    expect(events).toEqual([false, true, false]);
  }).pipe(Effect.scoped, Effect.runSync);
  mouse("#text");
  expect(events).toHaveLength(3);
});
