/**
 * DOM work the palette's native `<dialog>` needs that markup cannot say: moving focus to a
 * control inserted while the modal is already open (`autofocus` only applies when it opens),
 * and light dismiss where `closedby="any"` is unsupported.
 */

import { Component, Mount } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/** Focuses the element once it is in the document (the search field, the safe Cancel). */
export const FocusOnMount = Mount.make("PaletteFocus", { args: {} }, (node: HTMLElement) =>
  Effect.sync(() => {
    node.focus({ preventScroll: true });
    return Component.noop;
  }),
);

const reveal = (list: HTMLElement, id: string): void => {
  list.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: "nearest" });
};

/** Keeps the selected option visible (`aria-activedescendant` does not scroll). */
export const RevealSelected = Mount.make(
  "PaletteRevealSelected",
  { args: { id: Schema.String } },
  (node: HTMLElement, initial, changes) =>
    Effect.sync(() => reveal(node, initial.id)).pipe(
      Effect.andThen(Stream.runForEach(changes, ({ id }) => Effect.sync(() => reveal(node, id)))),
      Effect.as(Component.noop),
    ),
);

interface Point {
  readonly clientX: number;
  readonly clientY: number;
}

const outside = (event: Point, dialog: HTMLElement): boolean => {
  const r = dialog.getBoundingClientRect();
  return (
    event.clientX < r.left ||
    event.clientX > r.right ||
    event.clientY < r.top ||
    event.clientY > r.bottom
  );
};

const supportsClosedBy = (): boolean =>
  globalThis.HTMLDialogElement !== undefined && "closedBy" in HTMLDialogElement.prototype;

/**
 * Emits when a press both starts and ends outside the dialog's box, in browsers without
 * `closedby`. The pointer position decides, not the target: the dialog is also the target of
 * its own padding. Requiring both ends outside keeps a text-selection drag from dismissing.
 */
export const DismissOutside = Mount.makeStream(
  "PaletteDismissOutside",
  { args: {} },
  (node: HTMLElement) =>
    supportsClosedBy()
      ? Stream.empty
      : Stream.callback<void>(
          Effect.fn("PaletteDismissOutside.observe")(function* (queue) {
            let pressedOutside = false;
            const down = (event: PointerEvent) => {
              pressedOutside = outside(event, node);
            };
            const up = (event: PointerEvent) => {
              if (pressedOutside && outside(event, node)) Queue.offerUnsafe(queue, undefined);
              pressedOutside = false;
            };
            node.addEventListener("pointerdown", down);
            node.addEventListener("pointerup", up);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                node.removeEventListener("pointerdown", down);
                node.removeEventListener("pointerup", up);
              }),
            );
          }),
        ),
);
