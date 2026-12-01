import {
  FEEDBACK_LIMITS,
  FeedbackIssue,
  type FeedbackSubmission,
  sanitizeFeedbackPageUrl,
} from "@kvitbit/api-contract";
import { bindPersistentLayer } from "@ui-sdk/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { fetchBrowser } from "../../app/browser";
import { copy } from "../../app/i18n";
import type { Locale, Prefs } from "../../app/prefs";
import { captureDiagnostics, capturePin } from "./capture";
import {
  type AreaPoint,
  type AreaRect,
  type CapturedScreenshot,
  captureAreaScreenshot,
  normalizeAreaRect,
} from "./screenshot";
import { isFeedbackShortcut } from "./shortcut";
import { renderFeedbackControls } from "./view";

const text = copy({
  cs: {
    pick: "Vizuální zpětná vazba",
    stop: "Ukončit výběr",
    cancelArea: "Zrušit oblast",
    attachArea: "Přidat oblast",
    retakeArea: "Vybrat znovu",
    removeScreenshot: "Odebrat snímek",
    screenshotHeading: "Snímek oblasti",
    screenshotAlt: "Náhled vybrané oblasti obrazovky",
    review: "Zobrazit piny ({total})",
    reviewScreenshot: "Zobrazit snímek",
    reviewBoth: "Zobrazit piny ({total}) + snímek",
    instructions:
      "Vyberte prvek kliknutím nebo přetažením vyberte oblast pro snímek. Výběr ukončíte klávesou Escape.",
    areaInstructions:
      "Přetažením vyberte oblast obrazovky pro snímek. Výběr zrušíte klávesou Escape.",
    areaTooSmall: "Vyberte větší oblast obrazovky.",
    captureFailure: "Snímek oblasti se nepodařilo vytvořit. Zkuste to znovu.",
    capturing: "Ukládání snímku…",
    unavailable: "Prvek nelze jednoznačně určit. Vyberte jiný prvek.",
    pin: "Pin {number}",
    position: "Pin {number} z {total}",
    comment: "Co bychom měli upravit?",
    add: "Přidat pin",
    remove: "Odebrat pin",
    close: "Zavřít",
    submit: "Odeslat na GitHub",
    sending: "Odesílání…",
    failure: "Zpětnou vazbu se nepodařilo odeslat. Zkuste to znovu.",
    created: "Vytvořen požadavek #{number} na GitHubu",
  },
  en: {
    pick: "Visual feedback",
    stop: "Stop picking",
    cancelArea: "Cancel area",
    attachArea: "Attach area",
    retakeArea: "Retake",
    removeScreenshot: "Remove screenshot",
    screenshotHeading: "Area screenshot",
    screenshotAlt: "Selected screen area preview",
    review: "Review pins ({total})",
    reviewScreenshot: "Review screenshot",
    reviewBoth: "Review pins ({total}) + screenshot",
    instructions:
      "Click an element to pin it, drag to capture an area screenshot, or use Tab and Enter. Press Escape to stop.",
    areaInstructions: "Drag to select an area of the screen. Press Escape to cancel.",
    areaTooSmall: "Select a larger area of the screen.",
    captureFailure: "Could not capture the selected area. Try again.",
    capturing: "Capturing…",
    unavailable: "This element cannot be identified uniquely. Pick another element.",
    pin: "Pin {number}",
    position: "Pin {number} of {total}",
    comment: "What should change?",
    add: "Add a pin",
    remove: "Remove pin",
    close: "Close",
    submit: "Send to GitHub",
    sending: "Sending…",
    failure: "Feedback could not be sent. Try again.",
    created: "GitHub issue #{number} created",
  },
});

const PICK_DRAG_THRESHOLD = 12;

interface Pin {
  readonly element: Element;
  readonly marker: HTMLButtonElement;
  readonly snapshot: FeedbackSubmission["pins"][number];
}

const px = (value: number) => `${value}px`;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const place = (element: HTMLElement, x: number, y: number) => {
  element.style.left = px(x);
  element.style.top = px(y);
};

const visibleRect = (element: Element): DOMRect | undefined => {
  if (!element.isConnected) return undefined;
  const box = element.getBoundingClientRect();
  if (
    box.width <= 0 ||
    box.height <= 0 ||
    box.bottom <= 0 ||
    box.top >= innerHeight ||
    box.right <= 0 ||
    box.left >= innerWidth
  )
    return undefined;
  return box;
};

const pageTarget = (event: Event): Element | undefined => {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target === document.documentElement ||
    target === document.body ||
    target.id === "root" ||
    !document.body.contains(target) ||
    target.closest("[data-kb-visual-feedback]") !== null
  ) {
    return undefined;
  }
  return target.closest("svg") ?? target;
};

class FeedbackError extends Schema.TaggedError<FeedbackError, { readonly brand: unique symbol }>()(
  "FeedbackError",
  {
    operation: Schema.String,
  },
) {}

const issuePath = /^\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/;
const issueBody = HttpClientResponse.schemaBodyJson(FeedbackIssue);
const githubIssue = Effect.fn("githubIssue")(function* ({
  issueNumber,
  issueUrl,
  title,
}: FeedbackIssue) {
  const url = yield* Effect.try({
    try: () => new URL(issueUrl),
    catch: () => FeedbackError.make({ operation: "read issue URL" }),
  });
  if (
    url.origin !== "https://github.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !issuePath.test(url.pathname) ||
    !Str.endsWith(`/issues/${issueNumber}`)(url.pathname)
  ) {
    return yield* FeedbackError.make({ operation: "read issue URL" });
  }
  return { number: issueNumber, url: url.href, title };
});

const sendFeedback = Effect.fn("sendFeedback")(function* (submission: FeedbackSubmission) {
  const request = HttpClientRequest.post(new URL("/api/feedback", globalThis.location.origin));
  return yield* HttpClientRequest.bodyJson(request, submission).pipe(
    Effect.flatMap((prepared) =>
      fetchBrowser({ request: prepared, options: { redirect: "error" } }),
    ),
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(issueBody),
    Effect.flatMap(githubIssue),
  );
});

type FeedbackControls = ReturnType<typeof renderFeedbackControls>;
type EnqueueSubmission = (effect: Effect.Effect<void, never, HttpClient.HttpClient>) => void;

const layoutHighlight = (
  { highlight, highlightTag }: FeedbackControls,
  hovered: Element | undefined,
) => {
  const outline = hovered === undefined ? undefined : visibleRect(hovered);
  highlight.hidden = outline === undefined;
  if (outline === undefined || hovered === undefined) return;
  place(highlight, outline.x, outline.y);
  highlight.style.width = px(outline.width);
  highlight.style.height = px(outline.height);
  highlightTag.textContent = hovered.localName;
};

const layoutMarker = ({ element, marker }: Pin) => {
  const box = visibleRect(element);
  marker.hidden = box === undefined;
  if (box !== undefined) {
    place(
      marker,
      clamp(box.right - 15, 2, innerWidth - 32),
      clamp(box.top - 15, 2, innerHeight - 32),
    );
  }
};

const layoutAreaSelection = (
  { areaSelection, areaSize }: FeedbackControls,
  rect: AreaRect | undefined,
) => {
  areaSelection.hidden = rect === undefined;
  if (rect === undefined) return;
  place(areaSelection, rect.x, rect.y);
  areaSelection.style.width = px(rect.width);
  areaSelection.style.height = px(rect.height);
  areaSize.textContent = `${rect.width} × ${rect.height}`;
};

const composerAnchor = (
  review: HTMLButtonElement,
  selected: Pin | undefined,
  screenshot: CapturedScreenshot | undefined,
) => {
  if (selected?.marker.hidden === false) return selected.marker.getBoundingClientRect();
  if (screenshot !== undefined) {
    const { x, y, height } = screenshot.screenshot.rect;
    return { left: x, top: y, bottom: y + height };
  }
  return review.getBoundingClientRect();
};

const layoutComposer = (
  { composer, review }: FeedbackControls,
  selected: Pin | undefined,
  screenshot: CapturedScreenshot | undefined,
) => {
  if (composer.hidden !== false) return;
  const anchor = composerAnchor(review, selected, screenshot);
  const { width, height } = composer.getBoundingClientRect();
  const below = anchor.bottom + 8;
  const x = clamp(anchor.left, 12, innerWidth - width - 12);
  const y = clamp(
    below + height + 12 <= innerHeight ? below : anchor.top - height - 8,
    12,
    innerHeight - height - 12,
  );
  place(composer, x, y);
};

const initializeControls = (
  {
    composer,
    pickLabel,
    screenshotImage,
    retakeArea,
    removeScreenshot,
    commentLabel,
    close,
    dismiss,
    add,
    attachArea,
    remove,
    send,
    comment,
  }: FeedbackControls,
  locale: Locale,
) => {
  const nativePopover = Predicate.isFunction(composer.showPopover);
  if (nativePopover) composer.setAttribute("popover", "manual");
  pickLabel.textContent = text(locale, "pick");
  screenshotImage.alt = text(locale, "screenshotAlt");
  retakeArea.textContent = text(locale, "retakeArea");
  removeScreenshot.textContent = text(locale, "removeScreenshot");
  commentLabel.textContent = text(locale, "comment");
  close.setAttribute("aria-label", text(locale, "close"));
  dismiss.setAttribute("aria-label", text(locale, "close"));
  add.textContent = text(locale, "add");
  attachArea.textContent = text(locale, "attachArea");
  remove.textContent = text(locale, "remove");
  send.textContent = text(locale, "submit");
  comment.maxLength = FEEDBACK_LIMITS.comment;
  return nativePopover;
};

const resolveTheme = (mode: Prefs["mode"]) => {
  if (mode !== "system") return mode;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

const stopEvent = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

class FeedbackOverlay {
  private readonly host = document.createElement("div");
  private readonly controls: FeedbackControls;
  private readonly nativePopover: boolean;
  private readonly pins: Pin[] = [];
  private readonly pagePath: string;
  private readonly pageUrl: ReturnType<typeof sanitizeFeedbackPageUrl>;
  private readonly url: string;
  private readonly diagnostics: ReturnType<typeof captureDiagnostics>;
  private selected: Pin | undefined;
  private screenshot: CapturedScreenshot | undefined;
  private hovered: Element | undefined;
  private dragStart: AreaPoint | undefined;
  private dragCurrent: AreaPoint | undefined;
  private dragPointerId: number | undefined;
  private dragFromPicking: boolean;
  private suppressNextClick: boolean;
  private picking: boolean;
  private selectingArea: boolean;
  private capturing: boolean;
  private submitting: boolean;
  private frame = 0;

  private readonly locale: Locale;
  private readonly mode: Prefs["mode"];
  private readonly signal: AbortSignal;
  private readonly enqueue: EnqueueSubmission;
  private readonly releasePersistentLayer: () => void;

  constructor(
    locale: Locale,
    mode: Prefs["mode"],
    signal: AbortSignal,
    enqueue: EnqueueSubmission,
  ) {
    this.locale = locale;
    this.mode = mode;
    this.signal = signal;
    this.enqueue = enqueue;
    this.picking = false;
    this.selectingArea = false;
    this.capturing = false;
    this.submitting = false;
    this.dragFromPicking = false;
    this.suppressNextClick = false;
    this.host.dataset["kbVisualFeedback"] = "";
    this.host.dataset["mode"] = mode;
    this.host.lang = locale;
    this.controls = renderFeedbackControls(this.host.attachShadow({ mode: "open" }));
    this.nativePopover = initializeControls(this.controls, locale);

    this.pagePath = location.pathname;
    this.pageUrl = sanitizeFeedbackPageUrl(location.href);
    this.url =
      this.pageUrl !== undefined && this.pageUrl.url.length <= FEEDBACK_LIMITS.url
        ? this.pageUrl.url
        : `${location.origin}/[redacted]`;

    this.listenToControls();
    this.listenToPage();
    this.diagnostics = captureDiagnostics(signal);
    document.body.append(this.host);
    if (Predicate.isFunction(this.host.showPopover)) {
      this.host.setAttribute("popover", "manual");
      this.host.showPopover();
    }
    this.releasePersistentLayer = bindPersistentLayer(this.host);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.releasePersistentLayer();
    this.host.remove();
  }

  private listenToControls() {
    this.listenToToolbarControls();
    this.listenToAreaScrim();
    this.listenToScreenshotControls();
    this.listenToComposerControls();
  }

  private listenToPage() {
    const { signal } = this;
    const hoverListener = (event: Event) => this.updateHovered(event);
    const requestLayout = () => this.requestLayout();
    globalThis.addEventListener("click", (event) => this.capture(event), { capture: true, signal });
    globalThis.addEventListener("pointerover", hoverListener, { capture: true, signal });
    globalThis.addEventListener("focusin", hoverListener, { capture: true, signal });
    globalThis.addEventListener("pointerout", (event) => this.clearHoverOutsidePage(event), {
      signal,
    });
    globalThis.addEventListener("keydown", (event) => this.handlePageKey(event), {
      capture: true,
      signal,
    });
    globalThis.addEventListener("keydown", (event) => this.handleShortcut(event), { signal });
    globalThis.addEventListener("scroll", requestLayout, { capture: true, passive: true, signal });
    globalThis.addEventListener("resize", requestLayout, { signal });
    this.listenToPagePointer();
  }

  private listenToPagePointer() {
    const { signal } = this;
    globalThis.addEventListener("pointerdown", (event) => this.handlePagePointerDown(event), {
      capture: true,
      signal,
    });
    globalThis.addEventListener("pointermove", (event) => this.handlePagePointerMove(event), {
      capture: true,
      signal,
    });
    globalThis.addEventListener("pointerup", (event) => this.handlePagePointerUp(event), {
      capture: true,
      signal,
    });
    globalThis.addEventListener("pointercancel", () => this.cancelPickingDrag(), {
      capture: true,
      signal,
    });
  }

  private cancelPickingDrag() {
    if (!this.dragFromPicking) return;
    this.clearDrag();
    this.requestLayout();
  }

  private listenToToolbarControls() {
    const { pick, review, dismiss, toast } = this.controls;
    const { signal } = this;
    pick.addEventListener(
      "click",
      () => {
        if (this.selectingArea) this.setSelectingArea(false);
        else this.setPicking(!this.picking);
      },
      { signal },
    );
    review.addEventListener(
      "click",
      () => {
        if (!this.hasFeedbackTarget()) return;
        this.showComposer(this.selected ?? this.pins[0]);
      },
      { signal },
    );
    dismiss.addEventListener(
      "click",
      () => {
        toast.hidden = true;
        pick.focus({ preventScroll: true });
      },
      { signal },
    );
  }

  private listenToAreaScrim() {
    const { areaScrim } = this.controls;
    const { signal } = this;
    areaScrim.addEventListener("pointerdown", (event) => this.handleScrimPointerDown(event), {
      signal,
    });
    areaScrim.addEventListener("pointermove", (event) => this.handleScrimPointerMove(event), {
      signal,
    });
    areaScrim.addEventListener("pointerup", (event) => this.handleScrimPointerUp(event), {
      signal,
    });
    areaScrim.addEventListener("pointercancel", (event) => this.handleScrimPointerCancel(event), {
      signal,
    });
  }

  private listenToScreenshotControls() {
    const { attachArea, retakeArea, removeScreenshot } = this.controls;
    const { signal } = this;
    attachArea.addEventListener("click", () => this.setSelectingArea(true), { signal });
    retakeArea.addEventListener("click", () => this.setSelectingArea(true), { signal });
    removeScreenshot.addEventListener("click", () => this.removeScreenshot(), { signal });
  }

  private listenToComposerControls() {
    const { pick, add, remove, close, comment, composer } = this.controls;
    const { signal } = this;
    add.addEventListener(
      "click",
      () => {
        this.setPicking(true);
        pick.focus({ preventScroll: true });
      },
      { signal },
    );
    remove.addEventListener("click", () => this.removePin(), { signal });
    close.addEventListener("click", () => this.dismissComposer(), { signal });
    comment.addEventListener("input", () => this.refresh(), { signal });
    composer.addEventListener(
      "submit",
      (event) => {
        event.preventDefault();
        this.submit();
      },
      { signal },
    );
  }

  private dragRect(): AreaRect | undefined {
    if (this.dragStart === undefined || this.dragCurrent === undefined) return undefined;
    const x1 = clamp(this.dragStart.x, 0, innerWidth);
    const y1 = clamp(this.dragStart.y, 0, innerHeight);
    const x2 = clamp(this.dragCurrent.x, 0, innerWidth);
    const y2 = clamp(this.dragCurrent.y, 0, innerHeight);
    const x = Math.round(Math.min(x1, x2));
    const y = Math.round(Math.min(y1, y2));
    const width = Math.round(Math.max(x1, x2)) - x;
    const height = Math.round(Math.max(y1, y2)) - y;
    if (width <= 0 || height <= 0) return undefined;
    return { x, y, width, height };
  }

  private layout() {
    const dragging = this.dragStart !== undefined && this.dragCurrent !== undefined;
    layoutHighlight(this.controls, dragging ? undefined : this.hovered);
    layoutAreaSelection(this.controls, dragging ? this.dragRect() : undefined);
    for (const pin of this.pins) layoutMarker(pin);
    layoutComposer(this.controls, this.selected, this.screenshot);
  }

  private requestLayout() {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.layout();
    });
  }

  private refresh() {
    const busy = this.submitting || this.capturing;
    this.refreshToolbar(busy);
    this.refreshComposerHeader();
    this.refreshScreenshotPreview();
    this.refreshComposerActions(busy);
    this.refreshMarkers(busy);
  }

  private hasFeedbackTarget() {
    return this.pins.length > 0 || this.screenshot !== undefined;
  }

  private reviewLabel() {
    if (this.pins.length > 0 && this.screenshot !== undefined) {
      return text(this.locale, "reviewBoth", { total: this.pins.length });
    }
    if (this.pins.length > 0) {
      return text(this.locale, "review", { total: this.pins.length });
    }
    return text(this.locale, "reviewScreenshot");
  }

  private refreshToolbar(busy: boolean) {
    this.refreshPickButton(busy);
    this.refreshAreaScrim();
    this.refreshReviewButton(busy);
  }

  private refreshPickButton(busy: boolean) {
    const { pickLabel, pick } = this.controls;
    const active = this.picking || this.selectingArea;
    const labelKey = this.capturing
      ? "capturing"
      : this.selectingArea
        ? "cancelArea"
        : this.picking
          ? "stop"
          : "pick";
    pickLabel.textContent = text(this.locale, labelKey);
    pick.setAttribute("aria-pressed", String(active));
    pick.disabled = busy || (!active && this.pins.length >= FEEDBACK_LIMITS.pins);
  }

  private refreshAreaScrim() {
    const { areaScrim } = this.controls;
    areaScrim.hidden = !this.selectingArea;
    areaScrim.dataset["dragging"] = String(
      this.dragStart !== undefined && this.dragCurrent !== undefined,
    );
  }

  private refreshReviewButton(busy: boolean) {
    const { review } = this.controls;
    review.hidden = !this.hasFeedbackTarget();
    review.disabled = busy;
    review.textContent = this.reviewLabel();
  }

  private refreshComposerHeader() {
    const { selector, position } = this.controls;
    if (this.selected === undefined) {
      position.textContent = text(this.locale, "screenshotHeading");
      selector.textContent = "";
      selector.hidden = true;
      return;
    }
    position.textContent = text(this.locale, "position", {
      number: this.pins.indexOf(this.selected) + 1,
      total: this.pins.length,
    });
    selector.textContent = this.selected.snapshot.selector;
    selector.hidden = false;
  }

  private refreshScreenshotPreview() {
    const { screenshotBox, screenshotImage, screenshotMeta } = this.controls;
    if (this.screenshot === undefined) {
      screenshotBox.hidden = true;
      screenshotImage.removeAttribute("src");
      screenshotMeta.textContent = "";
      return;
    }
    screenshotBox.hidden = false;
    if (screenshotImage.src !== this.screenshot.previewUrl) {
      screenshotImage.src = this.screenshot.previewUrl;
    }
    screenshotMeta.textContent = `${this.screenshot.screenshot.width} × ${this.screenshot.screenshot.height}`;
  }

  private refreshComposerActions(busy: boolean) {
    const {
      add,
      attachArea,
      retakeArea,
      removeScreenshot,
      remove,
      send,
      close,
      comment,
      composer,
    } = this.controls;
    add.disabled = busy || this.pins.length >= FEEDBACK_LIMITS.pins;
    attachArea.hidden = this.screenshot !== undefined;
    attachArea.disabled = busy;
    retakeArea.disabled = busy;
    removeScreenshot.disabled = busy;
    remove.hidden = this.selected === undefined;
    remove.disabled = busy;
    send.disabled = busy || !this.hasFeedbackTarget() || Str.trim(comment.value) === "";
    close.disabled = busy;
    comment.readOnly = busy;
    composer.setAttribute("aria-busy", String(busy));
    send.textContent = text(this.locale, this.submitting ? "sending" : "submit");
  }

  private refreshMarkers(busy: boolean) {
    for (const [index, { marker }] of this.pins.entries()) {
      marker.textContent = String(index + 1);
      marker.setAttribute("aria-label", text(this.locale, "pin", { number: index + 1 }));
      marker.disabled = busy;
    }
  }

  private closeComposer() {
    const { composer } = this.controls;
    if (composer.hidden === false && this.nativePopover) composer.hidePopover();
    composer.hidden = true;
  }

  private clearDrag() {
    this.dragStart = undefined;
    this.dragCurrent = undefined;
    this.dragPointerId = undefined;
    this.dragFromPicking = false;
  }

  private setPicking(active: boolean) {
    const { pickError, error, announcement } = this.controls;
    this.picking = active;
    if (active) {
      this.selectingArea = false;
      this.closeComposer();
      error.hidden = true;
    }
    this.clearDrag();
    this.hovered = undefined;
    pickError.hidden = true;
    announcement.textContent = active ? text(this.locale, "instructions") : "";
    this.refresh();
    this.requestLayout();
  }

  private setSelectingArea(active: boolean) {
    const { pickError, error, announcement } = this.controls;
    this.selectingArea = active;
    if (active) {
      this.picking = false;
      this.closeComposer();
      error.hidden = true;
    }
    this.clearDrag();
    this.hovered = undefined;
    pickError.hidden = true;
    announcement.textContent = active ? text(this.locale, "areaInstructions") : "";
    this.refresh();
    this.requestLayout();
  }

  private stopPicking() {
    this.setPicking(false);
    this.controls.pick.focus({ preventScroll: true });
  }

  private stopSelectingArea() {
    this.setSelectingArea(false);
    this.controls.pick.focus({ preventScroll: true });
  }

  private showComposer(pin: Pin | undefined) {
    const { composer, comment } = this.controls;
    this.picking = false;
    this.selectingArea = false;
    this.clearDrag();
    this.hovered = undefined;
    this.selected = pin;
    this.refresh();
    if (composer.hidden !== false) {
      composer.hidden = false;
      if (this.nativePopover) composer.showPopover();
    }
    this.layout();
    comment.focus({ preventScroll: true });
  }

  private addPin(element: Element) {
    const existing = Option.getOrUndefined(
      Arr.findFirst(this.pins, (current) => current.element === element),
    );
    if (existing !== undefined) {
      this.showComposer(existing);
      return;
    }
    const snapshot = capturePin(element, this.pageUrl?.sensitive !== false);
    if (snapshot === undefined) {
      const { pickError, announcement } = this.controls;
      pickError.textContent = text(this.locale, "unavailable");
      pickError.hidden = false;
      announcement.textContent = pickError.textContent;
      return;
    }
    const marker = document.createElement("button");
    marker.type = "button";
    marker.className = "marker";
    const pin = { element, marker, snapshot };
    this.pins.push(pin);
    marker.addEventListener("click", () => this.showComposer(pin), { signal: this.signal });
    this.controls.markers.append(marker);
    this.showComposer(pin);
  }

  private removePin() {
    const { pick, comment, error } = this.controls;
    if (this.selected === undefined) return;
    this.selected.marker.remove();
    this.pins.splice(this.pins.indexOf(this.selected), 1);
    this.selected = undefined;
    const next = this.pins.at(-1);
    if (next !== undefined) this.showComposer(next);
    else if (this.screenshot !== undefined) this.showComposer(undefined);
    else {
      comment.value = "";
      error.hidden = true;
      this.closeComposer();
      this.refresh();
      pick.focus({ preventScroll: true });
    }
  }

  private removeScreenshot() {
    if (this.screenshot === undefined) return;
    this.screenshot = undefined;
    if (this.pins.length > 0) {
      this.showComposer(this.selected ?? this.pins.at(-1));
      return;
    }
    this.controls.comment.value = "";
    this.controls.error.hidden = true;
    this.closeComposer();
    this.refresh();
    this.controls.pick.focus({ preventScroll: true });
  }

  private beginAreaCapture() {
    this.selectingArea = false;
    this.picking = false;
    this.clearDrag();
    this.hovered = undefined;
    this.capturing = true;
    this.controls.pickError.hidden = true;
    this.refresh();
    this.layout();
  }

  private completeAreaCapture(captured: CapturedScreenshot) {
    if (this.signal.aborted) return;
    this.capturing = false;
    this.screenshot = captured;
    this.showComposer(this.selected ?? this.pins.at(-1));
  }

  private failAreaCapture() {
    if (this.signal.aborted) return;
    const { pickError, announcement } = this.controls;
    this.capturing = false;
    pickError.textContent = text(this.locale, "captureFailure");
    pickError.hidden = false;
    announcement.textContent = pickError.textContent;
    this.refresh();
  }

  private captureArea(rect: AreaRect) {
    if (this.capturing || this.submitting || location.pathname !== this.pagePath) return;
    this.beginAreaCapture();
    const sensitive = this.pageUrl?.sensitive !== false;
    this.enqueue(
      captureAreaScreenshot(rect, sensitive).pipe(
        Effect.match({
          onSuccess: (captured) => this.completeAreaCapture(captured),
          onFailure: () => this.failAreaCapture(),
        }),
      ),
    );
  }

  private finishAreaDrag(end: AreaPoint, keepSelectingOnSmall: boolean) {
    const start = this.dragStart;
    this.clearDrag();
    this.requestLayout();
    if (start === undefined) return;
    const rect = normalizeAreaRect({
      start,
      end,
      viewport: { width: innerWidth, height: innerHeight },
    });
    if (rect === undefined) {
      if (keepSelectingOnSmall) {
        const { pickError, announcement } = this.controls;
        pickError.textContent = text(this.locale, "areaTooSmall");
        pickError.hidden = false;
        announcement.textContent = pickError.textContent;
      }
      this.refresh();
      return;
    }
    this.captureArea(rect);
  }

  private capture(event: Event) {
    if (this.suppressNextClick && event.type === "click") {
      this.suppressNextClick = false;
      stopEvent(event);
      return;
    }
    if (!this.picking || location.pathname !== this.pagePath) return;
    const element = pageTarget(event);
    if (element === undefined) return;
    stopEvent(event);
    if (visibleRect(element) !== undefined) this.addPin(element);
  }

  private buildSubmission(message: string): FeedbackSubmission {
    const baseSubmission: FeedbackSubmission = {
      comment: message,
      pins: Arr.map(this.pins, (pin) => pin.snapshot),
      page: {
        url: this.url,
        locale: this.locale,
        theme: resolveTheme(this.mode),
        viewport: { width: innerWidth, height: innerHeight },
        dpr: devicePixelRatio,
      },
      diagnostics: this.diagnostics(),
    };
    return this.screenshot === undefined
      ? baseSubmission
      : { ...baseSubmission, screenshot: this.screenshot.screenshot };
  }

  private canSubmit(message: string): boolean {
    if (this.submitting || this.capturing) return false;
    if (message === "" || !this.hasFeedbackTarget()) return false;
    return location.pathname === this.pagePath;
  }

  private submit() {
    const message = Str.trim(this.controls.comment.value);
    if (!this.canSubmit(message)) return;
    this.submitting = true;
    this.controls.error.hidden = true;
    this.refresh();
    const submission = this.buildSubmission(message);
    this.enqueue(
      sendFeedback(submission).pipe(
        Effect.match({
          onSuccess: (result) => this.completeSubmission(result),
          onFailure: () => this.failSubmission(),
        }),
        Effect.ensuring(Effect.sync(() => this.finishSubmission())),
      ),
    );
  }

  private clearDraft() {
    const { markers, comment, error } = this.controls;
    this.pins.length = 0;
    markers.replaceChildren();
    comment.value = "";
    error.hidden = true;
    this.selected = undefined;
    this.screenshot = undefined;
    this.closeComposer();
  }

  private completeSubmission(result: Effect.Success<ReturnType<typeof githubIssue>>) {
    if (this.signal.aborted) return;
    const { issue, announcement, toast } = this.controls;
    this.clearDraft();
    issue.href = result.url;
    issue.title = result.title;
    issue.textContent = text(this.locale, "created", { number: result.number });
    announcement.textContent = issue.textContent;
    toast.hidden = false;
    issue.focus({ preventScroll: true });
  }

  private failSubmission() {
    if (this.signal.aborted) return;
    const { error } = this.controls;
    error.textContent = text(this.locale, "failure");
    error.hidden = false;
    this.requestLayout();
  }

  private finishSubmission() {
    if (this.signal.aborted) return;
    this.submitting = false;
    this.refresh();
  }

  private dismissComposer() {
    if (this.submitting || this.capturing) return;
    const areaOnly = this.screenshot !== undefined && this.pins.length === 0;
    if (areaOnly || Str.trim(this.controls.comment.value) === "") {
      this.clearDraft();
      this.refresh();
      this.controls.pick.focus({ preventScroll: true });
      return;
    }
    this.closeComposer();
    this.refresh();
    this.controls.review.focus({ preventScroll: true });
  }

  private handleScrimPointerDown(event: PointerEvent) {
    if (!this.selectingArea || event.button !== 0 || location.pathname !== this.pagePath) return;
    stopEvent(event);
    this.controls.pickError.hidden = true;
    this.dragPointerId = event.pointerId;
    this.dragFromPicking = false;
    this.dragStart = { x: event.clientX, y: event.clientY };
    this.dragCurrent = this.dragStart;
    if (Predicate.isFunction(this.controls.areaScrim.setPointerCapture)) {
      this.controls.areaScrim.setPointerCapture(event.pointerId);
    }
    this.refresh();
    this.requestLayout();
  }

  private handleScrimPointerMove(event: PointerEvent) {
    if (!this.selectingArea || this.dragPointerId !== event.pointerId) return;
    stopEvent(event);
    this.dragCurrent = { x: event.clientX, y: event.clientY };
    this.requestLayout();
  }

  private handleScrimPointerUp(event: PointerEvent) {
    if (!this.selectingArea || this.dragPointerId !== event.pointerId) return;
    stopEvent(event);
    this.finishAreaDrag({ x: event.clientX, y: event.clientY }, true);
  }

  private handleScrimPointerCancel(event: PointerEvent) {
    if (this.dragPointerId !== event.pointerId) return;
    this.clearDrag();
    this.refresh();
    this.requestLayout();
  }

  private handlePagePointerDown(event: Event) {
    if (
      !this.picking ||
      this.selectingArea ||
      !(event instanceof PointerEvent) ||
      event.button !== 0 ||
      location.pathname !== this.pagePath
    ) {
      return;
    }
    if (pageTarget(event) === undefined) return;
    this.dragPointerId = event.pointerId;
    this.dragFromPicking = true;
    this.dragStart = { x: event.clientX, y: event.clientY };
    this.dragCurrent = undefined;
  }

  private handlePagePointerMove(event: Event) {
    if (
      !this.dragFromPicking ||
      !(event instanceof PointerEvent) ||
      this.dragPointerId !== event.pointerId ||
      this.dragStart === undefined
    ) {
      return;
    }
    const dx = event.clientX - this.dragStart.x;
    const dy = event.clientY - this.dragStart.y;
    if (this.dragCurrent === undefined && Math.hypot(dx, dy) < PICK_DRAG_THRESHOLD) return;
    stopEvent(event);
    this.dragCurrent = { x: event.clientX, y: event.clientY };
    this.requestLayout();
  }

  private handlePagePointerUp(event: Event) {
    if (
      !this.dragFromPicking ||
      !(event instanceof PointerEvent) ||
      this.dragPointerId !== event.pointerId
    ) {
      return;
    }
    const wasDragging = this.dragCurrent !== undefined;
    if (!wasDragging) {
      this.clearDrag();
      return;
    }
    stopEvent(event);
    this.suppressNextClick = true;
    queueMicrotask(() => {
      this.suppressNextClick = false;
    });
    this.finishAreaDrag({ x: event.clientX, y: event.clientY }, false);
  }

  private updateHovered(event: Event) {
    if (this.picking && this.dragCurrent === undefined) {
      this.hovered = pageTarget(event);
      this.requestLayout();
    }
  }

  private clearHoverOutsidePage(event: Event) {
    if (this.picking && event instanceof PointerEvent && event.relatedTarget === null) {
      this.hovered = undefined;
      this.requestLayout();
    }
  }

  private handlePageKey(event: Event) {
    if (!(event instanceof KeyboardEvent)) return;
    const { composer } = this.controls;
    if (
      event.key === "Escape" &&
      (this.picking ||
        this.selectingArea ||
        (composer.hidden === false && !this.submitting && !this.capturing))
    ) {
      stopEvent(event);
      if (this.selectingArea) this.stopSelectingArea();
      else if (this.picking) this.stopPicking();
      else this.dismissComposer();
    } else if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
      this.capture(event);
    }
  }

  private handleShortcut(event: Event) {
    if (
      !(event instanceof KeyboardEvent) ||
      location.pathname !== this.pagePath ||
      this.controls.pick.disabled ||
      !isFeedbackShortcut(event, document)
    ) {
      return;
    }
    stopEvent(event);
    if (this.picking) this.stopPicking();
    else this.setPicking(true);
  }
}

const installFeedback = (
  locale: Locale,
  mode: Prefs["mode"],
  signal: AbortSignal,
  enqueue: EnqueueSubmission,
) => {
  const overlay = new FeedbackOverlay(locale, mode, signal, enqueue);
  return () => overlay.dispose();
};

export const mountFeedback = ({
  locale,
  mode,
}: {
  readonly locale: Locale;
  readonly mode: Prefs["mode"];
}) =>
  Stream.callback<Effect.Effect<void, never, HttpClient.HttpClient>, FeedbackError>(
    (submissions) => {
      const controller = new AbortController();
      return Effect.acquireRelease(
        Effect.try({
          try: () =>
            installFeedback(locale, mode, controller.signal, (effect) => {
              Queue.offerUnsafe(submissions, effect);
            }),
          catch: () => FeedbackError.make({ operation: "mount controls" }),
        }).pipe(Effect.tapError(() => Effect.sync(() => controller.abort()))),
        (dispose) =>
          Effect.sync(() => {
            controller.abort();
            dispose();
          }),
      );
    },
  ).pipe(Stream.runForEach((submission) => submission));
