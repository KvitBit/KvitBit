import * as EffectRecord from "effect/Record";

import css from "./feedback-overlay.css?inline";

const create = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Readonly<Record<string, string>>,
  ...children: ReadonlyArray<Node | string>
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  for (const [name, value] of EffectRecord.toEntries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
};

const renderAreaControls = () => {
  const highlightTag = create("span", {});
  const highlight = create(
    "div",
    { id: "highlight", "aria-hidden": "true", hidden: "" },
    highlightTag,
  );
  const areaSize = create("span", {});
  const areaSelection = create(
    "div",
    { id: "area-selection", "aria-hidden": "true", hidden: "" },
    areaSize,
  );
  return { highlight, highlightTag, areaSelection, areaSize };
};

const renderToolbarControls = () => {
  const pinList = create("ul", { class: "pin-list", id: "pin-list", hidden: "" });
  const review = create("button", {
    type: "button",
    hidden: "",
    "aria-expanded": "false",
    "aria-controls": "pin-list",
  });
  const pickLabel = create("span", {});
  const pick = create(
    "button",
    { id: "pick", type: "button", "aria-pressed": "false", "aria-keyshortcuts": "f" },
    pickLabel,
    create("kbd", { "aria-hidden": "true" }, "F"),
  );
  const pickError = create("p", { class: "error picker-error", hidden: "" });
  // Actions get their own row so the list's width does not add to theirs.
  const actions = create("div", { class: "toolbar-actions" }, review, pick);
  const toolbar = create("div", { class: "toolbar" }, pinList, pickError, actions);
  return { toolbar, pinList, pickError, review, pick, pickLabel };
};

const renderComposerControls = () => {
  const previous = create("button", { type: "button", class: "chevron" }, "‹");
  const position = create("strong", { id: "pin-position" });
  const next = create("button", { type: "button", class: "chevron" }, "›");
  const close = create("button", { type: "button" }, "×");
  const attachments = create("ul", { class: "attachments" });
  const add = create("button", { type: "button", class: "add-attachment" }, "+");
  const commentLabel = create("label", { for: "comment" });
  const comment = create("textarea", { id: "comment", rows: "3", required: "" });
  const sendButton = create("button", { type: "submit", class: "primary" });
  const error = create("p", { class: "error", role: "alert", hidden: "" });
  const composer = create(
    "form",
    { class: "composer", "aria-labelledby": "pin-position", autocomplete: "off", hidden: "" },
    create("header", {}, create("div", { class: "pager" }, previous, position, next), close),
    create("div", { class: "gallery" }, attachments, add),
    commentLabel,
    comment,
    create("div", { class: "actions" }, sendButton),
    error,
  );
  return {
    composer,
    previous,
    position,
    next,
    attachments,
    add,
    commentLabel,
    comment,
    close,
    send: sendButton,
    error,
  };
};

export const renderAttachment = ({
  previewUrl,
  alt,
  removeLabel,
}: {
  readonly previewUrl: string;
  readonly alt: string;
  readonly removeLabel: string;
}): { readonly item: HTMLLIElement; readonly remove: HTMLButtonElement } => {
  const remove = create(
    "button",
    { type: "button", class: "remove-attachment", "aria-label": removeLabel },
    "×",
  );
  const item = create(
    "li",
    { class: "attachment" },
    create("img", { src: previewUrl, alt }),
    remove,
  );
  return { item, remove };
};

export const renderPinListItem = ({
  label,
  detail,
}: {
  readonly label: string;
  readonly detail: string;
}): { readonly item: HTMLLIElement; readonly open: HTMLButtonElement } => {
  const open = create(
    "button",
    { type: "button" },
    create("strong", {}, label),
    create("span", { class: "pin-detail" }, detail),
  );
  return { item: create("li", {}, open), open };
};

export const renderFeedbackControls = (root: ShadowRoot) => {
  const overlay = renderAreaControls();
  const markers = create("div", {});
  const toolbarControls = renderToolbarControls();
  const composerControls = renderComposerControls();
  const issue = create("a", { target: "_blank", rel: "noopener noreferrer" });
  const dismiss = create("button", { type: "button", class: "toast-dismiss" }, "×");
  const toast = create("div", { class: "toast", hidden: "" }, issue, dismiss);
  const announcement = create("div", { class: "announcement", role: "status" });
  const safeArea = create("div", { class: "safe-area", "aria-hidden": "true" });

  root.append(
    create("style", {}, css),
    safeArea,
    overlay.highlight,
    overlay.areaSelection,
    markers,
    toolbarControls.toolbar,
    composerControls.composer,
    toast,
    announcement,
  );
  return {
    ...overlay,
    markers,
    pick: toolbarControls.pick,
    pickLabel: toolbarControls.pickLabel,
    pickError: toolbarControls.pickError,
    review: toolbarControls.review,
    pinList: toolbarControls.pinList,
    ...composerControls,
    toast,
    issue,
    dismiss,
    announcement,
    safeArea,
  };
};
