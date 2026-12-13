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

/**
 * Focuses the field on mount and again whenever `key` changes: a step back removes the focused
 * back button, and focus must not fall to the page behind the modal.
 */
export const FocusOnStep = Mount.make(
  "PaletteFocusOnStep",
  { args: { key: Schema.String } },
  // `changes` starts with the current args, so this also focuses on mount.
  (node: HTMLElement, _initial, changes) =>
    changes.pipe(
      Stream.map(({ key }) => key),
      Stream.changes,
      Stream.runForEach(() => Effect.sync(() => node.focus({ preventScroll: true }))),
      Effect.as(Component.noop),
    ),
);

const reveal = (list: HTMLElement, id: string): void => {
  if (id === "") return;
  list.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: "nearest" });
};

/** Keeps the selected option visible (`aria-activedescendant` does not scroll); `""`: none. */
export const RevealSelected = Mount.make(
  "PaletteRevealSelected",
  { args: { id: Schema.String } },
  (node: HTMLElement, _initial, changes) =>
    Stream.runForEach(changes, ({ id }) => Effect.sync(() => reveal(node, id))).pipe(
      Effect.as(Component.noop),
    ),
);

interface Point {
  readonly clientX: number;
  readonly clientY: number;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface DismissTarget {
  readonly getBoundingClientRect: () => Box;
  readonly addEventListener: (
    type: "pointerdown" | "pointerup",
    listener: (event: Point) => void,
  ) => void;
  readonly removeEventListener: (
    type: "pointerdown" | "pointerup",
    listener: (event: Point) => void,
  ) => void;
}

const outside = (event: Point, dialog: DismissTarget): boolean => {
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

const observeOutsidePointer = (node: DismissTarget): Stream.Stream<void> =>
  Stream.callback<void>(
    Effect.fn("PaletteDismissOutside.observe")(function* (queue) {
      let pressedOutside = false;
      const down = (event: Point) => {
        pressedOutside = outside(event, node);
      };
      const up = (event: Point) => {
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
  );

/**
 * Emits when a press both starts and ends outside the dialog's box, in browsers without
 * `closedby`. The pointer position decides, not the target: the dialog is also the target of
 * its own padding. Requiring both ends outside keeps a text-selection drag from dismissing.
 */
export const observeDismissOutside = (node: DismissTarget): Stream.Stream<void> =>
  supportsClosedBy() ? Stream.empty : observeOutsidePointer(node);

export const DismissOutside = Mount.makeStream(
  "PaletteDismissOutside",
  { args: {} },
  (node: HTMLElement) => observeDismissOutside(node),
);
