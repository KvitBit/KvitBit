import * as Effect from "effect/Effect";

const rowSelector = "tr, [data-entity-row]";
const primarySelector = "[data-row-primary]";
const controlSelector =
  'a, button, input, select, textarea, label, summary, [contenteditable], [tabindex], [role="button"], [role="link"]';

const primaryAt = (event: MouseEvent) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const row = target.closest(rowSelector);
  if (row === null) return;
  if (row.contains(target.closest(controlSelector))) return;
  const selection = row.ownerDocument.getSelection();
  // Firefox selects the clicked word on Ctrl-click, which also opens links in a tab.
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    selection !== null &&
    !selection.isCollapsed &&
    selection.containsNode(row, true)
  ) {
    return;
  }
  const primary = row.querySelector(primarySelector);
  if (primary?.closest(rowSelector) === row) return primary;
};

const activateRow = (event: MouseEvent) => {
  if (event.defaultPrevented || event.detail === 0 || event.button > 1) return;
  const primary = primaryAt(event);
  if (primary instanceof HTMLAnchorElement) {
    if (event.button === 1) {
      event.preventDefault();
      primary.ownerDocument.defaultView?.open(primary.href, "_blank", "noopener");
      return;
    }
    // Let the browser and the app router handle the link's normal click defaults.
    primary.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      }),
    );
  } else if (primary instanceof HTMLButtonElement && event.button === 0) {
    primary.click();
  }
};

export const listenForRowActivation = (container: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      const options = { signal: controller.signal };
      container.addEventListener("click", activateRow, options);
      container.addEventListener("auxclick", activateRow, options);
      return controller;
    }),
    (controller) => Effect.sync(() => controller.abort()),
  );
