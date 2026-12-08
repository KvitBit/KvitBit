// The entry chunk imports this module before the app's first stage, so it stays free of imports:
// any dependency would move into, or split, the boot-critical chunk.

// UI SDK families whose element acts on a click only once defined. Containers (dialog, field)
// and native-backed inputs work without their upgrade, so clicks inside them pass through.
const CLICK_FAMILY_TAG = /^ui-(?:button|checkbox|menu|segmented-control|select|tabs|toggle)(?:-|$)/;
const UI_TAG = /^ui-/;
// A tap older than this when its family loads is stale, so it is dropped rather than replayed.
const HOLD_MS = 3000;

interface PendingClick {
  readonly control: Element;
  readonly target: Element;
}

const isPending = (element: Element | null): element is Element =>
  element !== null &&
  CLICK_FAMILY_TAG.test(element.localName) &&
  customElements.get(element.localName) === undefined;

const nearestUiElement = (node: Element): Element | null => {
  let element: Element | null = node;
  while (element !== null && !UI_TAG.test(element.localName)) element = element.parentElement;
  return element;
};

// A label forwards its click only to a defined control, so a tap on its text names the control.
const labelledControl = (node: Element): Element | null => {
  const label = node.closest("label");
  if (label === null) return null;
  return label.htmlFor === ""
    ? label.querySelector(":not(:defined)")
    : document.getElementById(label.htmlFor);
};

/** The undefined UI SDK control a click on `node` was meant for, with the element to replay on. */
const pendingClick = (node: Element): PendingClick | null => {
  const host = nearestUiElement(node);
  if (isPending(host)) return { control: host, target: node };
  const control = labelledControl(node);
  return isPending(control) ? { control, target: control } : null;
};

const isPlainPrimaryClick = (event: Event): event is MouseEvent =>
  event instanceof MouseEvent &&
  !event.defaultPrevented &&
  event.button === 0 &&
  !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);

// Keyed by the control, so repeated taps before it loads count once, as the latest.
const held = new Map<Element, { readonly target: Element; readonly at: number }>();

/**
 * Holds a plain click on a server-rendered or freshly added UI SDK control whose family is not
 * defined yet: the staged boot yields between layers, so such a tap would otherwise be dropped.
 * `replayHeldClicks` dispatches it once the family loads. Returns the listener's remover.
 */
export const holdEarlyClicks = (target: EventTarget): (() => void) => {
  const listener = (event: Event) => {
    const node = event.target;
    if (!(isPlainPrimaryClick(event) && node instanceof Element)) return;
    const pending = pendingClick(node);
    if (pending === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    held.delete(pending.control);
    held.set(pending.control, { target: pending.target, at: performance.now() });
  };
  target.addEventListener("click", listener, { capture: true });
  return () => target.removeEventListener("click", listener, { capture: true });
};

const dispatchClick = (target: Element) => {
  // An icon's SVG has no click(); a bubbling MouseEvent still reaches its control.
  if (target instanceof HTMLElement) target.click();
  else
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }),
    );
};

/**
 * Clicks each held target whose control is now defined, in the order it was tapped, and forgets
 * taps that went stale or whose control was re-rendered away (as after a failed chunk load).
 */
export const replayHeldClicks = (): void => {
  const now = performance.now();
  for (const [control, click] of held) {
    if (!(control.isConnected && click.target.isConnected) || now - click.at > HOLD_MS) {
      held.delete(control);
    } else if (!isPending(control)) {
      held.delete(control);
      dispatchClick(click.target);
    }
  }
};
