import {
  FEEDBACK_LIMITS,
  type FeedbackAttachment,
  type FeedbackElement,
  FeedbackIssue,
  FeedbackSubmission,
  sanitizeFeedbackPageUrl,
} from "@kvitbit/api-contract";
import type { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { responseText, siteOk } from "../../app/api";
import { copy } from "../../app/i18n";
import type { Locale, Prefs } from "../../app/prefs";
import { bindPersistentLayer } from "../../ui/sdk";
import { captureDiagnostics, capturePin } from "./capture";
import {
  type AreaPoint,
  type AreaRect,
  type CapturedScreenshot,
  captureAreaScreenshot,
  MIN_AREA_SIZE,
  normalizeAreaRect,
} from "./screenshot";
import { FEEDBACK_OPEN_EVENT, isFeedbackShortcut } from "./shortcut";
import { renderAttachment, renderFeedbackControls, renderPinListItem } from "./view";

const text = copy({
  cs: {
    pick: "Zpětná vazba",
    stop: "Ukončit výběr",
    pins: "Piny ({total})",
    instructions:
      "Klikněte na prvek nebo přetažením vyberte oblast. Výběr ukončíte klávesou Escape.",
    areaTooSmall: "Vyberte větší oblast obrazovky.",
    captureFailure: "Snímek se nepodařilo vytvořit. Zkuste to znovu.",
    capturing: "Ukládání snímku…",
    pin: "Pin {number}",
    position: "Pin {number} z {total}",
    previous: "Předchozí pin",
    next: "Další pin",
    add: "Přidat snímek",
    image: "Snímek {number}",
    removeImage: "Odebrat snímek {number}",
    images: "Snímků: {total}",
    noComment: "Bez komentáře",
    comment: "Co bychom měli upravit?",
    close: "Zavřít",
    submit: "Odeslat na GitHub",
    failure: "Zpětnou vazbu se nepodařilo odeslat. Zkuste to znovu.",
    sending: "Odesílání zpětné vazby…",
    created: "Zpětná vazba odeslána (#{number})",
  },
  en: {
    pick: "Feedback",
    stop: "Stop picking",
    pins: "Pins ({total})",
    instructions:
      "Click an element or drag to capture an area, or use Tab and Enter. Press Escape to stop.",
    areaTooSmall: "Select a larger area of the screen.",
    captureFailure: "Could not capture a screenshot. Try again.",
    capturing: "Capturing…",
    pin: "Pin {number}",
    position: "Pin {number} of {total}",
    previous: "Previous pin",
    next: "Next pin",
    add: "Add a screenshot",
    image: "Screenshot {number}",
    removeImage: "Remove screenshot {number}",
    images: "{total} screenshots",
    noComment: "No comment yet",
    comment: "What should change?",
    close: "Close",
    submit: "Send to GitHub",
    failure: "Feedback could not be sent. Try again.",
    sending: "Sending feedback…",
    created: "Feedback sent (#{number})",
  },
  pl: {
    pick: "Opinia",
    stop: "Zakończ wybieranie",
    pins: "Znaczniki ({total})",
    instructions:
      "Kliknij element lub przeciągnij, aby zaznaczyć obszar, albo użyj klawiszy Tab i Enter. Naciśnij Escape, aby zakończyć.",
    areaTooSmall: "Zaznacz większy obszar ekranu.",
    captureFailure: "Nie udało się wykonać zrzutu ekranu. Spróbuj ponownie.",
    capturing: "Wykonywanie zrzutu…",
    pin: "Znacznik {number}",
    position: "Znacznik {number} z {total}",
    previous: "Poprzedni znacznik",
    next: "Następny znacznik",
    add: "Dodaj zrzut ekranu",
    image: "Zrzut ekranu {number}",
    removeImage: "Usuń zrzut ekranu {number}",
    images: "Zrzuty ekranu: {total}",
    noComment: "Brak komentarza",
    comment: "Co powinniśmy zmienić?",
    close: "Zamknij",
    submit: "Wyślij na GitHub",
    failure: "Nie udało się wysłać opinii. Spróbuj ponownie.",
    sending: "Wysyłanie opinii…",
    created: "Opinia wysłana (#{number})",
  },
  sk: {
    pick: "Spätná väzba",
    stop: "Ukončiť výber",
    pins: "Značky ({total})",
    instructions:
      "Kliknite na prvok alebo potiahnutím vyberte oblasť, prípadne použite klávesy Tab a Enter. Výber ukončíte klávesom Escape.",
    areaTooSmall: "Vyberte väčšiu oblasť obrazovky.",
    captureFailure: "Snímku obrazovky sa nepodarilo vytvoriť. Skúste to znova.",
    capturing: "Vytvára sa snímka…",
    pin: "Značka {number}",
    position: "Značka {number} z {total}",
    previous: "Predchádzajúca značka",
    next: "Ďalšia značka",
    add: "Pridať snímku obrazovky",
    image: "Snímka {number}",
    removeImage: "Odobrať snímku {number}",
    images: "Snímky: {total}",
    noComment: "Bez komentára",
    comment: "Čo by sme mali zmeniť?",
    close: "Zavrieť",
    submit: "Odoslať na GitHub",
    failure: "Spätnú väzbu sa nepodarilo odoslať. Skúste to znova.",
    sending: "Odosiela sa spätná väzba…",
    created: "Spätná väzba odoslaná (#{number})",
  },
  uk: {
    pick: "Відгук",
    stop: "Завершити вибір",
    pins: "Позначки ({total})",
    instructions:
      "Клацніть елемент або перетягніть, щоб вибрати область, чи скористайтеся клавішами Tab і Enter. Щоб завершити, натисніть Escape.",
    areaTooSmall: "Виберіть більшу область екрана.",
    captureFailure: "Не вдалося зробити знімок екрана. Спробуйте ще раз.",
    capturing: "Створення знімка…",
    pin: "Позначка {number}",
    position: "Позначка {number} з {total}",
    previous: "Попередня позначка",
    next: "Наступна позначка",
    add: "Додати знімок екрана",
    image: "Знімок {number}",
    removeImage: "Видалити знімок {number}",
    images: "Знімки екрана: {total}",
    noComment: "Коментаря ще немає",
    comment: "Що нам варто змінити?",
    close: "Закрити",
    submit: "Надіслати в GitHub",
    failure: "Не вдалося надіслати відгук. Спробуйте ще раз.",
    sending: "Надсилання відгуку…",
    created: "Відгук надіслано (#{number})",
  },
  vi: {
    pick: "Góp ý",
    stop: "Dừng chọn",
    pins: "Ghim ({total})",
    instructions:
      "Nhấp vào một phần tử hoặc kéo để chụp một vùng, hoặc dùng phím Tab và Enter. Nhấn Escape để dừng.",
    areaTooSmall: "Chọn một vùng lớn hơn trên màn hình.",
    captureFailure: "Không thể chụp ảnh màn hình. Vui lòng thử lại.",
    capturing: "Đang chụp…",
    pin: "Ghim {number}",
    position: "Ghim {number}/{total}",
    previous: "Ghim trước",
    next: "Ghim tiếp theo",
    add: "Thêm ảnh chụp màn hình",
    image: "Ảnh chụp {number}",
    removeImage: "Gỡ ảnh chụp {number}",
    images: "{total} ảnh chụp màn hình",
    noComment: "Chưa có nhận xét",
    comment: "Chúng tôi nên thay đổi điều gì?",
    close: "Đóng",
    submit: "Gửi lên GitHub",
    failure: "Không thể gửi góp ý. Vui lòng thử lại.",
    sending: "Đang gửi góp ý…",
    created: "Đã gửi góp ý (#{number})",
  },
});

const PICK_DRAG_THRESHOLD = 12;
const TOAST_TIMEOUT = "10 seconds";

interface Attachment {
  readonly element: Element | undefined;
  readonly snapshot: FeedbackElement | undefined;
  // Area attachments anchor to document coordinates so their marker follows page scroll.
  readonly pageRect: AreaRect;
  readonly captured: CapturedScreenshot;
}

interface Draft {
  readonly attachments: Attachment[];
  readonly marker: HTMLButtonElement;
  comment: string;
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
const issueBody = Schema.decodeEffect(Schema.fromJsonString(FeedbackIssue));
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

const encodeSubmission = Schema.encodeEffect(Schema.toCodecJson(FeedbackSubmission));

/** Posts the report over `LocalStore.site` (redirects fail there) and checks the issue URL. */
export const sendFeedback = Effect.fn("sendFeedback")(function* (submission: FeedbackSubmission) {
  const value = yield* encodeSubmission(submission);
  const response = yield* siteOk({
    method: "POST",
    path: "/api/feedback",
    body: { _tag: "Json", value },
  });
  const issue = yield* issueBody(responseText(response));
  return yield* githubIssue(issue);
});

type FeedbackControls = ReturnType<typeof renderFeedbackControls>;
type EnqueueSubmission = (effect: Effect.Effect<void, never, LocalStore>) => void;

const growToMinimum = (start: number, size: number, limit: number) => {
  if (size >= MIN_AREA_SIZE) return { start, size };
  const grown = Math.min(MIN_AREA_SIZE, limit);
  return { start: clamp(start - (grown - size) / 2, 0, limit - grown), size: grown };
};

/** The element's on-screen box, clipped to the viewport and grown to the minimum capture size. */
const elementCaptureRect = (box: DOMRect): AreaRect => {
  const left = clamp(box.left, 0, innerWidth);
  const top = clamp(box.top, 0, innerHeight);
  const x = growToMinimum(left, clamp(box.right, 0, innerWidth) - left, innerWidth);
  const y = growToMinimum(top, clamp(box.bottom, 0, innerHeight) - top, innerHeight);
  return {
    x: Math.round(x.start),
    y: Math.round(y.start),
    width: Math.round(x.size),
    height: Math.round(y.size),
  };
};

const anchorRect = ({ element, pageRect }: Attachment) => {
  if (element !== undefined) return visibleRect(element);
  const left = pageRect.x - scrollX;
  const top = pageRect.y - scrollY;
  const right = left + pageRect.width;
  const bottom = top + pageRect.height;
  if (right <= 0 || bottom <= 0 || left >= innerWidth || top >= innerHeight) return;
  return { left, top, right, bottom };
};

const commentExcerpt = (comment: string) => {
  const line = Str.trim(Str.split(Str.trim(comment), "\n")[0] ?? "");
  return line.length > 60 ? `${Str.trimEnd(Str.slice(0, 59)(line))}…` : line;
};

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

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The 30px pin marker centres on its attachment's top-right corner, clamped inside `safe`. */
export const markerOrigin = ({
  box,
  safe,
}: {
  readonly box: Pick<Edges, "right" | "top">;
  readonly safe: Edges;
}) => ({
  x: clamp(box.right - 15, safe.left, safe.right - 30),
  y: clamp(box.top - 15, safe.top, safe.bottom - 30),
});

const layoutMarker = ({ attachments, marker }: Draft, safe: DOMRect) => {
  const first = attachments[0];
  const box = first === undefined ? undefined : anchorRect(first);
  marker.hidden = box === undefined;
  if (box !== undefined) {
    const { x, y } = markerOrigin({ box, safe });
    place(marker, x, y);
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

/** Below the anchor when it fits, else above it; clamped inside `safe`, top-left winning. */
export const composerOrigin = ({
  anchor,
  size,
  safe,
}: {
  readonly anchor: Edges;
  readonly size: { readonly width: number; readonly height: number };
  readonly safe: Edges;
}) => {
  const below = anchor.bottom + 8;
  return {
    x: clamp(anchor.left, safe.left, safe.right - size.width),
    y: clamp(
      below + size.height <= safe.bottom ? below : anchor.top - size.height - 8,
      safe.top,
      safe.bottom - size.height,
    ),
  };
};

const layoutComposer = (
  { composer, pick, safeArea }: FeedbackControls,
  current: Draft | undefined,
) => {
  if (composer.hidden !== false) return;
  const anchor = current?.marker.hidden === false ? current.marker : pick;
  const { x, y } = composerOrigin({
    anchor: anchor.getBoundingClientRect(),
    size: composer.getBoundingClientRect(),
    // The probe spans the viewport minus max(12px, safe-area inset) per edge.
    safe: safeArea.getBoundingClientRect(),
  });
  place(composer, x, y);
};

const initializeControls = (
  {
    composer,
    pickLabel,
    commentLabel,
    close,
    dismiss,
    add,
    previous,
    next,
    send,
  }: FeedbackControls,
  locale: Locale,
) => {
  const nativePopover = Predicate.isFunction(composer.showPopover);
  if (nativePopover) composer.setAttribute("popover", "manual");
  pickLabel.textContent = text(locale, "pick");
  commentLabel.textContent = text(locale, "comment");
  close.setAttribute("aria-label", text(locale, "close"));
  dismiss.setAttribute("aria-label", text(locale, "close"));
  add.setAttribute("aria-label", text(locale, "add"));
  add.title = text(locale, "add");
  previous.setAttribute("aria-label", text(locale, "previous"));
  next.setAttribute("aria-label", text(locale, "next"));
  send.textContent = text(locale, "submit");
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

const toAttachment = ({ captured, snapshot }: Attachment): FeedbackAttachment =>
  snapshot === undefined
    ? { screenshot: captured.screenshot }
    : { screenshot: captured.screenshot, element: snapshot };

class FeedbackOverlay {
  private readonly host = document.createElement("div");
  private readonly controls: FeedbackControls;
  private readonly nativePopover: boolean;
  private readonly drafts: Draft[] = [];
  private readonly pagePath: string;
  private readonly pageUrl: ReturnType<typeof sanitizeFeedbackPageUrl>;
  private readonly url: string;
  private readonly diagnostics: ReturnType<typeof captureDiagnostics>;
  private current: Draft | undefined;
  // The draft that "+" picks for; undefined while picking starts a new draft.
  private appendTo: Draft | undefined;
  private hovered: Element | undefined;
  private dragStart: AreaPoint | undefined;
  private dragCurrent: AreaPoint | undefined;
  private dragPointerId: number | undefined;
  private suppressNextClick: boolean;
  private picking: boolean;
  private capturing: boolean;
  // Identifies the visible toast so an older auto-hide cannot close a newer one.
  private toastToken: number;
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
    this.suppressNextClick = false;
    this.picking = false;
    this.capturing = false;
    this.toastToken = 0;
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

    this.listenToToolbarControls();
    this.listenToComposerControls();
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

  private get busy() {
    return this.capturing;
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
    // The command palette asks for the picker with this event (help.feedback).
    globalThis.addEventListener(FEEDBACK_OPEN_EVENT, () => this.openFromPalette(), { signal });
    globalThis.addEventListener("scroll", requestLayout, { capture: true, passive: true, signal });
    globalThis.addEventListener("resize", requestLayout, { signal });
    this.listenToPagePointer();
  }

  private listenToPagePointer() {
    const { signal } = this;
    const options = { capture: true, signal };
    globalThis.addEventListener("pointerdown", (event) => this.handlePointerDown(event), options);
    globalThis.addEventListener("pointermove", (event) => this.handlePointerMove(event), options);
    globalThis.addEventListener("pointerup", (event) => this.handlePointerUp(event), options);
    globalThis.addEventListener("pointercancel", () => this.cancelDrag(), options);
  }

  private listenToToolbarControls() {
    const { pick, review, dismiss, toast } = this.controls;
    const { signal } = this;
    pick.addEventListener("click", () => this.togglePicking(undefined), { signal });
    review.addEventListener("click", () => this.togglePinList(), { signal });
    dismiss.addEventListener(
      "click",
      () => {
        toast.hidden = true;
        pick.focus({ preventScroll: true });
      },
      { signal },
    );
  }

  private listenToComposerControls() {
    const { add, close, comment, composer, previous, next } = this.controls;
    const { signal } = this;
    add.addEventListener("click", () => this.togglePicking(this.current), { signal });
    previous.addEventListener("click", () => this.step(-1), { signal });
    next.addEventListener("click", () => this.step(1), { signal });
    close.addEventListener("click", () => this.dismissComposer(), { signal });
    comment.addEventListener(
      "input",
      () => {
        if (this.current !== undefined) this.current.comment = comment.value;
        this.refresh();
      },
      { signal },
    );
    comment.addEventListener("keydown", (event) => this.handleCommentKey(event), { signal });
    composer.addEventListener(
      "submit",
      (event) => {
        event.preventDefault();
        this.submit();
      },
      { signal },
    );
  }

  private handleCommentKey(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!(event.ctrlKey || event.metaKey)) {
      this.submit();
      return;
    }
    // Ctrl/Cmd+Enter inserts a line break; plain Enter sends.
    const { comment } = this.controls;
    comment.setRangeText("\n", comment.selectionStart, comment.selectionEnd, "end");
    comment.dispatchEvent(new Event("input", { bubbles: true }));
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
    const safe = this.controls.safeArea.getBoundingClientRect();
    for (const draft of this.drafts) layoutMarker(draft, safe);
    layoutComposer(this.controls, this.current);
  }

  private requestLayout() {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.layout();
    });
  }

  private refresh() {
    this.refreshPickButton();
    this.refreshReviewButton();
    this.refreshComposerHeader();
    this.refreshComposerActions();
    this.refreshMarkers();
  }

  private refreshPickButton() {
    const { pickLabel, pick } = this.controls;
    let labelKey: "capturing" | "stop" | "pick" = "pick";
    if (this.capturing) labelKey = "capturing";
    else if (this.picking) labelKey = "stop";
    pickLabel.textContent = text(this.locale, labelKey);
    pick.setAttribute("aria-pressed", String(this.picking));
    pick.disabled = this.busy;
  }

  private refreshReviewButton() {
    const { review, pinList } = this.controls;
    review.hidden = this.drafts.length === 0;
    review.disabled = this.busy;
    review.textContent = text(this.locale, "pins", { total: this.drafts.length });
    if (this.drafts.length === 0) pinList.hidden = true;
    review.setAttribute("aria-expanded", String(pinList.hidden !== true));
  }

  private refreshComposerHeader() {
    const { position, previous, next } = this.controls;
    const index = this.current === undefined ? -1 : this.drafts.indexOf(this.current);
    position.textContent = text(this.locale, "position", {
      number: index + 1,
      total: this.drafts.length,
    });
    previous.disabled = this.busy || index <= 0;
    next.disabled = this.busy || index < 0 || index >= this.drafts.length - 1;
  }

  private renderAttachments() {
    const { attachments } = this.controls;
    const draft = this.current;
    if (draft === undefined) {
      attachments.replaceChildren();
      return;
    }
    attachments.replaceChildren(
      ...Arr.map(draft.attachments, (attachment, index) => {
        const { item, remove } = renderAttachment({
          previewUrl: attachment.captured.previewUrl,
          alt: text(this.locale, "image", { number: index + 1 }),
          removeLabel: text(this.locale, "removeImage", { number: index + 1 }),
        });
        remove.disabled = this.busy;
        remove.addEventListener("click", () => this.removeAttachment(draft, attachment), {
          signal: this.signal,
        });
        return item;
      }),
    );
  }

  private refreshComposerActions() {
    const { add, send, close, comment, composer } = this.controls;
    add.disabled = this.busy;
    send.disabled = this.busy || this.current === undefined || Str.trim(comment.value) === "";
    close.disabled = this.busy;
    comment.readOnly = this.busy;
    composer.setAttribute("aria-busy", String(this.busy));
  }

  private refreshMarkers() {
    for (const [index, { marker }] of this.drafts.entries()) {
      marker.textContent = String(index + 1);
      marker.setAttribute("aria-label", text(this.locale, "pin", { number: index + 1 }));
      marker.disabled = this.busy;
    }
  }

  private togglePinList() {
    const { pinList } = this.controls;
    if (pinList.hidden === true) this.openPinList();
    else pinList.hidden = true;
    this.refresh();
  }

  private pinListItem(draft: Draft, index: number) {
    const excerpt = commentExcerpt(draft.comment);
    const summary = excerpt === "" ? text(this.locale, "noComment") : excerpt;
    const images = text(this.locale, "images", { total: draft.attachments.length });
    const { item, open } = renderPinListItem({
      label: text(this.locale, "pin", { number: index + 1 }),
      detail: `${summary} · ${images}`,
    });
    open.addEventListener("click", () => this.showComposer(draft), { signal: this.signal });
    return item;
  }

  private openPinList() {
    const { pinList } = this.controls;
    pinList.replaceChildren(
      ...Arr.map(this.drafts, (draft, index) => this.pinListItem(draft, index)),
    );
    pinList.hidden = false;
    pinList.querySelector("button")?.focus({ preventScroll: true });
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
  }

  private togglePicking(appendTo: Draft | undefined) {
    if (this.picking) this.stopPicking();
    else this.setPicking(true, appendTo);
  }

  private setPicking(active: boolean, appendTo?: Draft) {
    const { pickError, announcement } = this.controls;
    this.picking = active;
    this.appendTo = active ? appendTo : undefined;
    if (active) this.enterPicking();
    this.clearDrag();
    this.hovered = undefined;
    pickError.hidden = true;
    announcement.textContent = active ? text(this.locale, "instructions") : "";
    this.refresh();
    this.requestLayout();
  }

  private enterPicking() {
    const { error, pinList, pick } = this.controls;
    this.closeComposer();
    pinList.hidden = true;
    error.hidden = true;
    pick.focus({ preventScroll: true });
  }

  private stopPicking() {
    const returnTo = this.appendTo;
    this.setPicking(false);
    if (returnTo !== undefined && this.drafts.includes(returnTo)) this.showComposer(returnTo);
    else this.controls.pick.focus({ preventScroll: true });
  }

  private showComposer(draft: Draft) {
    const { composer, comment, pinList, error } = this.controls;
    if (draft !== this.current) error.hidden = true;
    this.picking = false;
    this.appendTo = undefined;
    this.clearDrag();
    this.hovered = undefined;
    this.current = draft;
    pinList.hidden = true;
    comment.value = draft.comment;
    this.renderAttachments();
    this.refresh();
    if (composer.hidden !== false) {
      composer.hidden = false;
      if (this.nativePopover) composer.showPopover();
    }
    this.layout();
    comment.focus({ preventScroll: true });
  }

  private step(offset: number) {
    if (this.current === undefined) return;
    const next = this.drafts[this.drafts.indexOf(this.current) + offset];
    if (next !== undefined) this.showComposer(next);
  }

  private createDraft(): Draft {
    const marker = document.createElement("button");
    marker.type = "button";
    marker.className = "marker";
    const draft: Draft = { attachments: [], marker, comment: "" };
    marker.addEventListener("click", () => this.showComposer(draft), { signal: this.signal });
    this.drafts.push(draft);
    this.controls.markers.append(marker);
    return draft;
  }

  private removeDraft(draft: Draft) {
    const index = this.drafts.indexOf(draft);
    if (index < 0) return;
    draft.marker.remove();
    this.drafts.splice(index, 1);
    if (this.current === draft) this.current = undefined;
  }

  private closeAfterRemoval(previousIndex: number) {
    const fallback = this.drafts[Math.min(previousIndex, this.drafts.length - 1)];
    if (fallback !== undefined) {
      this.showComposer(fallback);
      return;
    }
    this.controls.error.hidden = true;
    this.closeComposer();
    this.refresh();
    this.controls.pick.focus({ preventScroll: true });
  }

  private removeAttachment(draft: Draft, attachment: Attachment) {
    if (this.busy) return;
    const index = draft.attachments.indexOf(attachment);
    if (index >= 0) draft.attachments.splice(index, 1);
    if (draft.attachments.length > 0) {
      this.renderAttachments();
      this.refresh();
      this.requestLayout();
      return;
    }
    const draftIndex = this.drafts.indexOf(draft);
    this.removeDraft(draft);
    this.closeAfterRemoval(draftIndex);
  }

  private captureScreenshot(rect: AreaRect, element: Element | undefined) {
    if (this.busy || location.pathname !== this.pagePath) return;
    const target = this.appendTo;
    const sensitive = this.pageUrl?.sensitive !== false;
    const snapshot = element === undefined ? undefined : capturePin(element, sensitive);
    const pageRect = { ...rect, x: rect.x + scrollX, y: rect.y + scrollY };
    this.beginCapture();
    this.enqueue(this.runScreenshotCapture(rect, sensitive, target, element, snapshot, pageRect));
  }

  private runScreenshotCapture(
    rect: AreaRect,
    sensitive: boolean,
    target: Draft | undefined,
    element: Element | undefined,
    snapshot: FeedbackElement | undefined,
    pageRect: AreaRect,
  ) {
    return captureAreaScreenshot(rect, sensitive).pipe(
      Effect.matchEffect({
        onSuccess: (captured) =>
          Effect.sync(() =>
            this.completeCapture(target, { element, snapshot, pageRect, captured }),
          ),
        onFailure: (error) =>
          Effect.logWarning("Feedback screenshot capture failed", error).pipe(
            Effect.andThen(Effect.sync(() => this.failCapture(target))),
          ),
      }),
    );
  }

  private beginCapture() {
    this.picking = false;
    this.clearDrag();
    this.hovered = undefined;
    this.capturing = true;
    this.controls.pickError.hidden = true;
    this.refresh();
    this.layout();
  }

  private completeCapture(target: Draft | undefined, attachment: Attachment) {
    if (this.signal.aborted) return;
    this.capturing = false;
    const draft =
      target !== undefined && this.drafts.includes(target) ? target : this.createDraft();
    draft.attachments.push(attachment);
    this.showComposer(draft);
  }

  private failCapture(target: Draft | undefined) {
    if (this.signal.aborted) return;
    const { pickError, announcement } = this.controls;
    this.capturing = false;
    pickError.textContent = text(this.locale, "captureFailure");
    pickError.hidden = false;
    announcement.textContent = pickError.textContent;
    if (target !== undefined && this.drafts.includes(target)) this.showComposer(target);
    else this.refresh();
  }

  private finishAreaDrag(end: AreaPoint) {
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
      const { pickError, announcement } = this.controls;
      pickError.textContent = text(this.locale, "areaTooSmall");
      pickError.hidden = false;
      announcement.textContent = pickError.textContent;
      this.refresh();
      return;
    }
    this.captureScreenshot(rect, undefined);
  }

  private existingDraft(element: Element) {
    return Option.getOrUndefined(
      Arr.findFirst(this.drafts, (draft) =>
        Arr.some(draft.attachments, (attachment) => attachment.element === element),
      ),
    );
  }

  private pickElement(element: Element) {
    const box = visibleRect(element);
    if (box === undefined) return;
    const existing = this.appendTo === undefined ? this.existingDraft(element) : undefined;
    if (existing !== undefined) {
      this.showComposer(existing);
      return;
    }
    this.captureScreenshot(elementCaptureRect(box), element);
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
    this.pickElement(element);
  }

  private buildSubmission(draft: Draft, message: string): FeedbackSubmission {
    return {
      comment: message,
      attachments: Arr.map(draft.attachments, toAttachment),
      page: {
        url: this.url,
        locale: this.locale,
        theme: resolveTheme(this.mode),
        viewport: { width: innerWidth, height: innerHeight },
        dpr: devicePixelRatio,
      },
      diagnostics: this.diagnostics(),
    };
  }

  /** Sending closes the composer at once; a failed send restores the draft with an error. */
  /** Sending closes the composer at once and shows a status toast until GitHub answers. */
  private submit() {
    const draft = this.current;
    const message = Str.trim(this.controls.comment.value);
    if (this.busy || draft === undefined || message === "") return;
    if (location.pathname !== this.pagePath) return;
    const submission = this.buildSubmission(draft, message);
    this.removeDraft(draft);
    this.controls.error.hidden = true;
    this.closeComposer();
    this.refresh();
    this.controls.pick.focus({ preventScroll: true });
    const token = this.showSendingToast();
    this.enqueue(
      sendFeedback(submission).pipe(
        Effect.matchEffect({
          onSuccess: (result) => this.completeSubmission(token, result),
          onFailure: (error) =>
            Effect.logWarning("Feedback submission failed", error).pipe(
              Effect.andThen(Effect.sync(() => this.failSubmission(token, draft))),
            ),
        }),
      ),
    );
  }

  private showSendingToast() {
    const { issue, announcement, toast } = this.controls;
    issue.removeAttribute("href");
    issue.removeAttribute("title");
    issue.textContent = text(this.locale, "sending");
    announcement.textContent = issue.textContent;
    toast.hidden = false;
    this.toastToken += 1;
    return this.toastToken;
  }

  private completeSubmission(
    token: number,
    result: Effect.Success<ReturnType<typeof githubIssue>>,
  ) {
    return Effect.sync(() => this.showIssueToast(token, result)).pipe(
      Effect.andThen(Effect.sleep(TOAST_TIMEOUT)),
      Effect.andThen(Effect.sync(() => this.hideToast(token))),
      Effect.forkDetach,
      Effect.asVoid,
    );
  }

  /** A newer send owns the toast, so an older result does not overwrite its status. */
  private showIssueToast(token: number, result: Effect.Success<ReturnType<typeof githubIssue>>) {
    if (this.signal.aborted || token !== this.toastToken) return;
    const { issue, announcement } = this.controls;
    issue.href = result.url;
    issue.title = result.title;
    issue.textContent = text(this.locale, "created", { number: result.number });
    announcement.textContent = issue.textContent;
  }

  private hideToast(token: number) {
    if (token === this.toastToken) this.controls.toast.hidden = true;
  }

  private failSubmission(token: number, draft: Draft) {
    if (this.signal.aborted) return;
    this.hideToast(token);
    const { error, markers } = this.controls;
    this.drafts.push(draft);
    markers.append(draft.marker);
    this.showComposer(draft);
    error.textContent = text(this.locale, "failure");
    error.hidden = false;
    this.requestLayout();
  }

  /** Closing a draft with no comment discards it, so stray clicks do not leave pins behind. */
  private dismissComposer() {
    if (this.busy) return;
    const draft = this.current;
    if (draft !== undefined && Str.trim(draft.comment) === "") this.removeDraft(draft);
    this.current = undefined;
    this.controls.error.hidden = true;
    this.closeComposer();
    this.refresh();
    const { review, pick } = this.controls;
    (review.hidden === true ? pick : review).focus({ preventScroll: true });
  }

  private handlePointerDown(event: Event) {
    if (
      !(this.picking && event instanceof PointerEvent) ||
      event.button !== 0 ||
      location.pathname !== this.pagePath ||
      pageTarget(event) === undefined
    ) {
      return;
    }
    this.dragPointerId = event.pointerId;
    this.dragStart = { x: event.clientX, y: event.clientY };
    this.dragCurrent = undefined;
  }

  private handlePointerMove(event: Event) {
    if (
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

  private handlePointerUp(event: Event) {
    if (!(event instanceof PointerEvent) || this.dragPointerId !== event.pointerId) return;
    if (this.dragCurrent === undefined) {
      this.clearDrag();
      return;
    }
    stopEvent(event);
    this.suppressNextClick = true;
    queueMicrotask(() => {
      this.suppressNextClick = false;
    });
    this.finishAreaDrag({ x: event.clientX, y: event.clientY });
  }

  private cancelDrag() {
    if (this.dragPointerId === undefined) return;
    this.clearDrag();
    this.requestLayout();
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

  private handleEscape(event: KeyboardEvent) {
    const { composer, pinList, review } = this.controls;
    if (this.picking) {
      stopEvent(event);
      this.stopPicking();
    } else if (composer.hidden === false && !this.busy) {
      stopEvent(event);
      this.dismissComposer();
    } else if (pinList.hidden !== true) {
      stopEvent(event);
      pinList.hidden = true;
      this.refresh();
      review.focus({ preventScroll: true });
    }
  }

  private handlePageKey(event: Event) {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key === "Escape") this.handleEscape(event);
    else if ((event.key === "Enter" || event.key === " ") && !event.repeat) this.capture(event);
  }

  private openFromPalette() {
    if (location.pathname === this.pagePath && !this.controls.pick.disabled)
      this.togglePicking(undefined);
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
    this.togglePicking(undefined);
  }
}

export const mountFeedback = ({
  locale,
  mode,
}: {
  readonly locale: Locale;
  readonly mode: Prefs["mode"];
}) =>
  Stream.callback<Effect.Effect<void, never, LocalStore>, FeedbackError>((submissions) =>
    acquireFeedback(locale, mode, submissions),
  ).pipe(Stream.runForEach((submission) => submission));

function acquireFeedback(
  locale: Locale,
  mode: Prefs["mode"],
  submissions: Queue.Enqueue<Effect.Effect<void, never, LocalStore>>,
) {
  const controller = new AbortController();
  return Effect.acquireRelease(
    openFeedbackControls(locale, mode, controller, submissions),
    (dispose) =>
      Effect.sync(() => {
        controller.abort();
        dispose();
      }),
  );
}

function openFeedbackControls(
  locale: Locale,
  mode: Prefs["mode"],
  controller: AbortController,
  submissions: Queue.Enqueue<Effect.Effect<void, never, LocalStore>>,
) {
  return Effect.try({
    try: () =>
      installFeedback(locale, mode, controller.signal, (effect) => {
        Queue.offerUnsafe(submissions, effect);
      }),
    catch: () => FeedbackError.make({ operation: "mount controls" }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.logDebug("Feedback controls failed to mount", error).pipe(
        Effect.andThen(Effect.sync(() => controller.abort())),
      ),
    ),
  );
}

function installFeedback(
  locale: Locale,
  mode: Prefs["mode"],
  signal: AbortSignal,
  enqueue: EnqueueSubmission,
) {
  const overlay = new FeedbackOverlay(locale, mode, signal, enqueue);
  return () => overlay.dispose();
}
