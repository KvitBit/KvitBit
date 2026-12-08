import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { PaletteDialog } from "../../src/app/palette/view.etsx";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, Model } from "../../src/app/root";
import { href } from "../../src/app/routing";
import { init, update } from "../../src/main.etsx";
import { observeDismissOutside } from "../../src/ui/command-palette-mounts";
import { signedIn, WS } from "../support";

const INPUT_TAG = /<input[^>]*>/;
const CONFIRM_BUTTONS = /<button[^>]*data-variant="(?:secondary|danger|primary)"[^>]*>/g;
const DISABLED_ATTRIBUTE = /\sdisabled(?=[\s>=])/;

const render = async (model: Model): Promise<string> => {
  const fixture = Html.component({
    name: "PaletteViewFixture",
    model: Model,
    message: Message,
  }).make({
    init: () => model,
    update: ($) => $.model,
    view: (h, current) =>
      renderActions(h, PaletteDialog({ model: current, send: createSend<Message>(Symbol("t")) })),
  });
  const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
  return html;
};

const opened = (): Model => {
  const boot = init({
    path: href({ _tag: "Dashboard", ws: WS }),
    prefs: defaultPrefs("en"),
    session: signedIn,
    today: "2026-11-26",
  }).model;
  const start = update(boot, Message.PressedPaletteShortcut()).model;
  return update(
    start,
    Message.LoadedPalette({
      seq: start.palette.loadSeq,
      snapshot: null,
      recents: [],
      online: true,
    }),
  ).model;
};

const typed = (model: Model, value: string): Model =>
  update(model, Message.ChangedPaletteInput({ value })).model;

describe("palette markup", () => {
  test("browsing: the field is a combobox over the listbox", async () => {
    const field = INPUT_TAG.exec(await render(opened()))?.[0] ?? "";
    expect(field).toContain('role="combobox"');
    expect(field).toContain('aria-controls="kb-palette-list"');
    expect(field).toContain('aria-activedescendant="kb-palette-row-0"');
  });

  test("a free-text parameter is a plain text field named by the parameter", async () => {
    const searching = typed(opened(), ">ico");
    const asking = update(searching, Message.PressedPaletteKey({ key: "Enter" })).model;
    expect(asking.palette.step._tag).toBe("Params");
    const html = await render(asking);
    const field = INPUT_TAG.exec(html)?.[0] ?? "";
    expect(field).not.toContain("combobox");
    expect(field).toContain("aria-label=");
    expect(html).not.toContain('role="listbox"');
  });

  test("while a run is in flight its buttons stay focusable (aria-disabled)", async () => {
    const asking = update(
      typed(opened(), ">ico"),
      Message.PressedPaletteKey({ key: "Enter" }),
    ).model;
    const running = update(
      typed(asking, "27074358"),
      Message.PressedPaletteKey({ key: "Enter" }),
    ).model;
    expect(running.palette.step._tag).toBe("Running");
    const buttons = Arr.map(
      Arr.fromIterable(Str.matchAll(CONFIRM_BUTTONS)(await render(running))),
      (match) => match[0],
    );
    expect(buttons.length).toBe(2);
    for (const button of buttons) {
      expect(button).toContain('aria-disabled="true"');
      expect(button).not.toMatch(DISABLED_ATTRIBUTE);
    }
  });
});

describe("observeDismissOutside", () => {
  const fakeDialog = () => {
    const listeners = new Map<string, Set<(event: { clientX: number; clientY: number }) => void>>();
    const node = {
      getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 200 }),
      addEventListener: (
        type: string,
        fn: (event: { clientX: number; clientY: number }) => void,
      ) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (
        type: string,
        fn: (event: { clientX: number; clientY: number }) => void,
      ) => {
        listeners.get(type)?.delete(fn);
      },
    };
    const fire = (type: string, clientX: number, clientY: number) => {
      for (const fn of listeners.get(type) ?? []) fn({ clientX, clientY });
    };
    return { node, fire, listenerCount: (type: string) => listeners.get(type)?.size ?? 0 };
  };

  test("emits only when a press both starts and ends outside the dialog box", async () => {
    const { node, fire, listenerCount } = fakeDialog();
    let count = 0;
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Stream.runForEach(observeDismissOutside(node), () =>
          Effect.sync(() => {
            count += 1;
          }),
        ).pipe(Effect.forkScoped);
        yield* Effect.yieldNow;

        // Inside-to-outside drag does not dismiss.
        fire("pointerdown", 150, 150);
        fire("pointerup", 50, 50);
        // Outside-to-inside drag does not dismiss.
        fire("pointerdown", 50, 50);
        fire("pointerup", 150, 150);
        // Press and release outside dismisses once.
        fire("pointerdown", 50, 50);
        fire("pointerup", 350, 250);
        yield* Effect.yieldNow;
        expect(count).toBe(1);
        expect(listenerCount("pointerdown")).toBe(1);
        yield* Fiber.interrupt(fiber);
      }).pipe(Effect.scoped),
    );
    expect(listenerCount("pointerdown")).toBe(0);
    expect(listenerCount("pointerup")).toBe(0);
  });
});
