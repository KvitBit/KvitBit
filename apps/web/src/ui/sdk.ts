import { Component, Mount } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { reflectCustomAttributes, wrapCustomElement } from "@kvitbit/effect-ui-jsx/runtime";
import { bindPersistentLayer, matchesShortcut } from "@ui-sdk/core";
import { ariaKeyshortcuts, formatShortcut } from "@ui-sdk/core/shortcuts";
import { createToaster } from "@ui-sdk/web";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { replayHeldClicks } from "./early-clicks";

export { ariaKeyshortcuts, bindPersistentLayer, formatShortcut, matchesShortcut };

// One dynamic import per element family, so Vite gives each its own chunk and a page fetches
// only the families it renders.
const UI_SDK_ENTRIES = {
  "alert-dialog": () => import("@ui-sdk/web/alert-dialog"),
  button: () => import("@ui-sdk/web/button"),
  checkbox: () => import("@ui-sdk/web/checkbox"),
  dialog: () => import("@ui-sdk/web/dialog"),
  field: () => import("@ui-sdk/web/field"),
  input: () => import("@ui-sdk/web/input"),
  menu: () => import("@ui-sdk/web/menu"),
  "segmented-control": () => import("@ui-sdk/web/segmented-control"),
  select: () => import("@ui-sdk/web/select"),
  separator: () => import("@ui-sdk/web/separator"),
  tabs: () => import("@ui-sdk/web/tabs"),
  textarea: () => import("@ui-sdk/web/textarea"),
  toast: () => import("@ui-sdk/web/toast"),
  toggle: () => import("@ui-sdk/web/toggle"),
};

type UiSdkEntry = keyof typeof UI_SDK_ENTRIES;

// Longest first, so `ui-alert-dialog-*` resolves to alert-dialog rather than dialog.
const ENTRY_NAMES: ReadonlyArray<UiSdkEntry> = Arr.sort(
  Rec.keys(UI_SDK_ENTRIES),
  Order.mapInput(Order.Number, (name: string) => -name.length),
);

/** The element family that defines `tag`, as `select` for `<ui-select-trigger>`. */
export const uiSdkEntryOf = (tag: string): Option.Option<UiSdkEntry> =>
  Arr.findFirst(ENTRY_NAMES, (name) => tag === `ui-${name}` || Str.startsWith(`ui-${name}-`)(tag));

/** The families of `root` and its descendants that the page renders but hasn't defined yet. */
const undefinedEntries = (root: Element): ReadonlyArray<UiSdkEntry> =>
  Arr.dedupe(
    Arr.flatMap([root, ...root.querySelectorAll(":not(:defined)")], (element) =>
      customElements.get(element.localName) === undefined
        ? Option.toArray(uiSdkEntryOf(element.localName))
        : [],
    ),
  );

/**
 * Defines the UI SDK elements the document renders now, then each family the first time one of
 * its elements is added, so the landing page never loads dialogs, menus or form controls.
 */
export const registerUiSdk = Effect.gen(function* () {
  const requested = new Set<UiSdkEntry>();
  // A family whose chunk fails to load is forgotten, so its next element retries the import.
  const load = (entry: UiSdkEntry) =>
    Effect.promise(UI_SDK_ENTRIES[entry]).pipe(
      Effect.andThen(Effect.sync(replayHeldClicks)),
      Effect.catchCause((cause) =>
        Effect.logWarning("UI SDK chunk failed to load", cause).pipe(
          Effect.andThen(Effect.sync(() => requested.delete(entry))),
        ),
      ),
    );
  const define = (entries: ReadonlyArray<UiSdkEntry>) =>
    Effect.forEach(
      Arr.filter(entries, (entry) => !requested.has(entry)),
      (entry) => {
        requested.add(entry);
        return load(entry);
      },
      { concurrency: "unbounded", discard: true },
    );
  // Observe before the first scan, so no element added in between goes unnoticed.
  const added = yield* Queue.unbounded<Element>();
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) Queue.offerUnsafe(added, node);
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  yield* define(undefinedEntries(document.documentElement));
  yield* Stream.fromQueue(added).pipe(
    Stream.takeUntil(() => requested.size === ENTRY_NAMES.length),
    Stream.runForEach((element) => define(undefinedEntries(element))),
    Effect.ensuring(Effect.sync(() => observer.disconnect())),
    Effect.forkDetach,
  );
});

const ActionDetail = Schema.Struct({});
const OpenChangeDetail = Schema.Struct({ value: Schema.Boolean });
const StringValueChangeDetail = Schema.Struct({ value: Schema.String });
const NullableValueChangeDetail = Schema.Struct({ value: Schema.NullOr(Schema.String) });
const CheckedChangeDetail = Schema.Struct({
  value: Schema.Union([Schema.Boolean, Schema.Literal("indeterminate")]),
});
const PressedChangeDetail = Schema.Struct({ value: Schema.Boolean });

export const UiButton = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-button",
      properties: {
        disabled: Schema.Boolean,
        focusableWhenDisabled: Schema.Boolean,
        pendingAnnouncement: Schema.String,
      },
      events: {
        action: ActionDetail,
      },
    }),
    attributes: { disabled: "disabled", focusableWhenDisabled: "focusable-when-disabled" },
  }),
);

export const UiField = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-field",
      properties: {
        name: Schema.String,
        disabled: Schema.Boolean,
        invalid: Schema.UndefinedOr(Schema.Boolean),
      },
    }),
    attributes: { name: "name", disabled: "disabled", invalid: "invalid" },
  }),
);

export const UiFieldLabel = wrapCustomElement(Html.customElement({ tag: "ui-field-label" }));
export const UiFieldDescription = wrapCustomElement(
  Html.customElement({ tag: "ui-field-description" }),
);
export const UiFieldError = wrapCustomElement(
  Html.customElement({
    tag: "ui-field-error",
    properties: {
      match: Schema.Union([Schema.Boolean, Schema.String]),
    },
  }),
);

export const UiInput = wrapCustomElement(
  Html.customElement({
    tag: "ui-input",
    properties: { value: Schema.String },
    events: { valuechange: StringValueChangeDetail },
  }),
);

export const UiTextarea = wrapCustomElement(
  Html.customElement({
    tag: "ui-textarea",
    properties: {
      value: Schema.String,
      autoResize: Schema.Boolean,
    },
    events: { valuechange: StringValueChangeDetail },
  }),
);

export const UiCheckbox = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-checkbox",
      properties: {
        checked: Schema.Union([Schema.Boolean, Schema.Literal("indeterminate")]),
        disabled: Schema.Boolean,
        name: Schema.String,
      },
      events: { checkedchange: CheckedChangeDetail },
    }),
    attributes: { checked: "checked", disabled: "disabled" },
  }),
);

export const UiCheckboxIndicator = wrapCustomElement(
  Html.customElement({ tag: "ui-checkbox-indicator" }),
);

export const UiSelect = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-select",
      properties: {
        value: Schema.NullOr(Schema.String),
        disabled: Schema.Boolean,
        name: Schema.String,
        placeholder: Schema.String,
      },
      events: {
        valuechange: NullableValueChangeDetail,
        openchange: OpenChangeDetail,
      },
    }),
    attributes: { name: "name", value: "value", disabled: "disabled" },
  }),
);

export const UiSelectTrigger = wrapCustomElement(
  Html.customElement({
    tag: "ui-select-trigger",
    properties: { disabled: Schema.Boolean },
  }),
);
export const UiSelectValue = wrapCustomElement(
  Html.customElement({
    tag: "ui-select-value",
    properties: { placeholder: Schema.String },
  }),
);
export const UiSelectContent = wrapCustomElement(Html.customElement({ tag: "ui-select-content" }));
export const UiSelectList = wrapCustomElement(Html.customElement({ tag: "ui-select-list" }));
export const UiSelectInput = wrapCustomElement(Html.customElement({ tag: "ui-select-input" }));
export const UiSelectEmpty = wrapCustomElement(Html.customElement({ tag: "ui-select-empty" }));
export const UiSelectItem = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-select-item",
      properties: {
        value: Schema.String,
        label: Schema.String,
        disabled: Schema.Boolean,
      },
    }),
    attributes: { value: "value", label: "label" },
  }),
);
export const UiSelectItemText = wrapCustomElement(
  Html.customElement({ tag: "ui-select-item-text" }),
);
export const UiSelectItemIndicator = wrapCustomElement(
  Html.customElement({ tag: "ui-select-item-indicator" }),
);

export const UiSegmentedControl = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-segmented-control",
      properties: {
        value: Schema.NullOr(Schema.String),
        disabled: Schema.Boolean,
        name: Schema.String,
      },
      events: { valuechange: NullableValueChangeDetail },
    }),
    attributes: { value: "value" },
  }),
);
export const UiSegmentedControlIndicator = wrapCustomElement(
  Html.customElement({
    tag: "ui-segmented-control-indicator",
  }),
);
export const UiSegmentedControlItem = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-segmented-control-item",
      properties: {
        value: Schema.String,
        disabled: Schema.Boolean,
      },
    }),
    attributes: { value: "value" },
  }),
);

export const UiTabs = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-tabs",
      properties: {
        value: Schema.NullOr(Schema.String),
        activation: Schema.Literals(["automatic", "manual"]),
      },
      events: { valuechange: NullableValueChangeDetail },
    }),
    attributes: { value: "value" },
  }),
);
export const UiTabsList = wrapCustomElement(Html.customElement({ tag: "ui-tabs-list" }));
export const UiTabsTab = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-tabs-tab",
      properties: {
        value: Schema.String,
        disabled: Schema.Boolean,
      },
    }),
    attributes: { value: "value" },
  }),
);
export const UiTabsIndicator = wrapCustomElement(Html.customElement({ tag: "ui-tabs-indicator" }));

export const UiDialog = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-dialog",
      properties: {
        open: Schema.Boolean,
        dismissible: Schema.Boolean,
      },
      events: { openchange: OpenChangeDetail },
    }),
    attributes: { open: "open" },
  }),
);
export const UiDialogBackdrop = wrapCustomElement(
  Html.customElement({ tag: "ui-dialog-backdrop" }),
);
export const UiDialogContent = wrapCustomElement(Html.customElement({ tag: "ui-dialog-content" }));
export const UiDialogTitle = wrapCustomElement(Html.customElement({ tag: "ui-dialog-title" }));

export const UiAlertDialog = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-alert-dialog",
      properties: {
        open: Schema.Boolean,
        dismissible: Schema.Boolean,
      },
      events: { openchange: OpenChangeDetail },
    }),
    attributes: { open: "open" },
  }),
);
export const UiAlertDialogBackdrop = wrapCustomElement(
  Html.customElement({ tag: "ui-alert-dialog-backdrop" }),
);
export const UiAlertDialogContent = wrapCustomElement(
  Html.customElement({ tag: "ui-alert-dialog-content" }),
);
export const UiAlertDialogTitle = wrapCustomElement(
  Html.customElement({ tag: "ui-alert-dialog-title" }),
);

export const UiMenu = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-menu",
      properties: {
        open: Schema.Boolean,
      },
      events: {
        openchange: OpenChangeDetail,
        action: Schema.Struct({ value: Schema.String }),
      },
    }),
    attributes: { open: "open" },
  }),
);
export const UiMenuTrigger = wrapCustomElement(
  Html.customElement({
    tag: "ui-menu-trigger",
    properties: {
      disabled: Schema.Boolean,
      shortcut: Schema.String,
    },
  }),
);
export const UiMenuContent = wrapCustomElement(Html.customElement({ tag: "ui-menu-content" }));
export const UiMenuItem = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-menu-item",
      properties: {
        value: Schema.String,
        label: Schema.String,
        disabled: Schema.Boolean,
        destructive: Schema.Boolean,
      },
    }),
    attributes: { value: "value", label: "label" },
  }),
);
export const UiMenuSeparator = wrapCustomElement(Html.customElement({ tag: "ui-menu-separator" }));

export const UiToggle = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-toggle",
      properties: {
        pressed: Schema.Boolean,
        disabled: Schema.Boolean,
      },
      events: { pressedchange: PressedChangeDetail },
    }),
    attributes: { pressed: "pressed", disabled: "disabled" },
  }),
);

export const UiSeparator = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-separator",
      properties: {
        orientation: Schema.Literals(["horizontal", "vertical"]),
        decorative: Schema.Boolean,
      },
    }),
    attributes: { orientation: "orientation", decorative: "decorative" },
  }),
);

export const UiToastRegion = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-toast-region",
      properties: {
        maxVisible: Schema.Finite,
        expanded: Schema.Boolean,
      },
    }),
    attributes: { maxVisible: "max-visible" },
  }),
);

const ToastEntry = Schema.Struct({
  id: Schema.Finite,
  text: Schema.String,
  tone: Schema.Literals(["info", "error"]),
});

type WebToaster = ReturnType<typeof createToaster<string>>;

const syncToasts = (
  toaster: WebToaster,
  active: Map<number, string>,
  toasts: ReadonlyArray<typeof ToastEntry.Type>,
  dismissLabel: string,
  onDismiss: (id: number) => void,
) => {
  const wanted = new Set(Arr.map(toasts, (t) => t.id));
  for (const [id, toastId] of active) {
    if (!wanted.has(id)) {
      active.delete(id);
      toaster.dismiss(toastId);
    }
  }
  for (const toast of toasts) {
    if (active.has(toast.id)) continue;
    const toastId = `kb-toast-${toast.id}`;
    active.set(toast.id, toastId);
    const show = toast.tone === "error" ? toaster.error : toaster.info;
    show(toast.text, {
      id: toastId,
      cancel: { label: dismissLabel },
      onDismiss: () => onDismiss(toast.id),
    });
  }
};

const attachToaster = Effect.fn("attachToaster")(function* (
  node: HTMLElement,
  toaster: WebToaster,
  isDisposed: () => boolean,
) {
  if (globalThis.customElements === undefined) return;
  const attach = () => {
    if (!isDisposed()) Reflect.set(node, "toaster", toaster);
  };
  if (globalThis.customElements.get("ui-toast-region") !== undefined) {
    attach();
    return;
  }
  yield* Effect.promise(() => globalThis.customElements.whenDefined("ui-toast-region")).pipe(
    Effect.tap(() => Effect.sync(attach)),
    Effect.forkScoped,
  );
});

export const SyncToasts = Mount.makeStream(
  "SyncToasts",
  {
    args: {
      toasts: Schema.Array(ToastEntry),
      dismissLabel: Schema.String,
    },
  },
  (node: HTMLElement, initial, changes) =>
    Stream.callback<number>(
      Effect.fn("SyncToasts.observe")(function* (queue) {
        const toaster = createToaster<string>({ duration: 5000 });
        const active = new Map<number, string>();
        let disposed = false;

        // Defer property assignment until hydration finishes registering custom elements.
        yield* attachToaster(node, toaster, () => disposed);

        const onDismiss = (id: number) => {
          if (active.delete(id) && !disposed) Queue.offerUnsafe(queue, id);
        };
        const sync = (toasts: ReadonlyArray<typeof ToastEntry.Type>, dismissLabel: string) =>
          syncToasts(toaster, active, toasts, dismissLabel, onDismiss);

        sync(initial.toasts, initial.dismissLabel);

        yield* changes.pipe(
          Stream.runForEach(({ toasts, dismissLabel }) =>
            Effect.sync(() => sync(toasts, dismissLabel)),
          ),
          Effect.forkScoped,
        );

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true;
            active.clear();
            toaster.dismiss();
          }),
        );
      }),
    ),
);

const tabScrollPositions = new Map<string, number>();

export const computeTabScrollLeft = (input: {
  readonly scrollLeft: number;
  readonly listLeft: number;
  readonly listRight: number;
  readonly tabLeft: number;
  readonly tabRight: number;
}): number => {
  if (input.listRight <= input.listLeft || input.tabRight <= input.tabLeft) {
    return input.scrollLeft;
  }
  if (input.tabLeft < input.listLeft) {
    return Math.max(0, input.scrollLeft - (input.listLeft - input.tabLeft));
  }
  if (input.tabRight > input.listRight) {
    return input.scrollLeft + (input.tabRight - input.listRight);
  }
  return input.scrollLeft;
};

const ensureActiveTabVisible = (node: HTMLElement, tabKey: string) => {
  const activeTab = node.querySelector('[aria-selected="true"]');
  if (activeTab !== null) {
    const listRect = node.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    const nextScrollLeft = computeTabScrollLeft({
      scrollLeft: node.scrollLeft,
      listLeft: listRect.left,
      listRight: listRect.right,
      tabLeft: tabRect.left,
      tabRight: tabRect.right,
    });
    if (nextScrollLeft !== node.scrollLeft) {
      node.scrollLeft = nextScrollLeft;
    }
  }
  tabScrollPositions.set(tabKey, node.scrollLeft);
};

const TabScrollArgs = {
  tabKey: Schema.String,
  selected: Schema.String,
} as const;

interface TabScrollInput {
  readonly tabKey: string;
  readonly selected: string;
}

const observeTabsScroll = Effect.fn("SyncTabsScroll.observe")(function* (
  node: HTMLElement,
  initial: TabScrollInput,
  changes: Stream.Stream<TabScrollInput>,
) {
  let currentKey = initial.tabKey;
  const saved = tabScrollPositions.get(currentKey);
  if (saved !== undefined) {
    node.scrollLeft = saved;
  }
  ensureActiveTabVisible(node, currentKey);

  const onScroll = () => {
    tabScrollPositions.set(currentKey, node.scrollLeft);
  };
  node.addEventListener("scroll", onScroll, { passive: true });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      node.removeEventListener("scroll", onScroll);
    }),
  );

  yield* Stream.runForEach(changes, (next) =>
    Effect.sync(() => {
      currentKey = next.tabKey;
      ensureActiveTabVisible(node, currentKey);
    }),
  );
  return Component.noop;
});

export const SyncTabsScroll = Mount.make(
  "SyncTabsScroll",
  { args: TabScrollArgs },
  (node: HTMLElement, initial, changes) => Effect.scoped(observeTabsScroll(node, initial, changes)),
);
