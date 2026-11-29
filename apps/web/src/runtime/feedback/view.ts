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
  const areaScrim = create("div", { id: "area-scrim", "aria-hidden": "true", hidden: "" });
  const areaSize = create("span", {});
  const areaSelection = create(
    "div",
    { id: "area-selection", "aria-hidden": "true", hidden: "" },
    areaSize,
  );
  return { highlight, highlightTag, areaScrim, areaSelection, areaSize };
};

const renderToolbarControls = () => {
  const review = create("button", { type: "button", hidden: "" });
  const area = create("button", { id: "area", type: "button", "aria-pressed": "false" });
  const pickLabel = create("span", {});
  const pick = create(
    "button",
    { id: "pick", type: "button", "aria-pressed": "false", "aria-keyshortcuts": "k" },
    pickLabel,
    create("kbd", { "aria-hidden": "true" }, "K"),
  );
  const pickError = create("p", { class: "error picker-error", hidden: "" });
  const toolbar = create("div", { class: "toolbar" }, pickError, review, area, pick);
  return { toolbar, pickError, review, area, pick, pickLabel };
};

const renderScreenshotControls = () => {
  const screenshotImage = create("img", { class: "screenshot-image" });
  const screenshotMeta = create("span", { class: "screenshot-meta" });
  const retakeArea = create("button", { type: "button" });
  const removeScreenshot = create("button", { type: "button" });
  const screenshotBox = create(
    "div",
    { class: "screenshot", hidden: "" },
    screenshotImage,
    create("div", { class: "screenshot-bar" }, screenshotMeta, retakeArea, removeScreenshot),
  );
  return { screenshotBox, screenshotImage, screenshotMeta, retakeArea, removeScreenshot };
};

const renderComposerControls = (screenshotBox: HTMLDivElement) => {
  const position = create("strong", { id: "pin-position" });
  const close = create("button", { type: "button" }, "×");
  const selector = create("code", {});
  const commentLabel = create("label", { for: "comment" });
  const comment = create("textarea", { id: "comment", rows: "3", required: "" });
  const add = create("button", { type: "button" });
  const attachArea = create("button", { type: "button" });
  const remove = create("button", { type: "button" });
  const sendButton = create("button", { type: "submit", class: "primary" });
  const error = create("p", { class: "error", role: "alert", hidden: "" });
  const composer = create(
    "form",
    { class: "composer", "aria-labelledby": "pin-position", autocomplete: "off", hidden: "" },
    create("header", {}, position, close),
    selector,
    screenshotBox,
    commentLabel,
    comment,
    create("div", { class: "actions" }, add, attachArea, remove, sendButton),
    error,
  );
  return {
    composer,
    position,
    selector,
    commentLabel,
    comment,
    add,
    attachArea,
    remove,
    close,
    send: sendButton,
    error,
  };
};

export const renderFeedbackControls = (root: ShadowRoot) => {
  const overlay = renderAreaControls();
  const markers = create("div", {});
  const toolbarControls = renderToolbarControls();
  const screenshotControls = renderScreenshotControls();
  const composerControls = renderComposerControls(screenshotControls.screenshotBox);
  const issue = create("a", { target: "_blank", rel: "noopener noreferrer" });
  const dismiss = create("button", { type: "button" }, "×");
  const toast = create("div", { class: "toast", hidden: "" }, issue, dismiss);
  const announcement = create("div", { class: "announcement", role: "status" });

  root.append(
    create("style", {}, css),
    overlay.highlight,
    overlay.areaScrim,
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
    area: toolbarControls.area,
    pick: toolbarControls.pick,
    pickLabel: toolbarControls.pickLabel,
    pickError: toolbarControls.pickError,
    review: toolbarControls.review,
    ...screenshotControls,
    ...composerControls,
    toast,
    issue,
    dismiss,
    announcement,
  };
};
