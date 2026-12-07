import {
  FEEDBACK_LIMITS,
  type FeedbackScreenshot,
  redactFeedbackApiKeys,
  redactFeedbackUrls,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { fetchBrowser } from "../../app/browser";

export interface AreaPoint {
  readonly x: number;
  readonly y: number;
}

export interface AreaViewport {
  readonly width: number;
  readonly height: number;
}

export interface AreaRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CapturedScreenshot {
  readonly screenshot: FeedbackScreenshot;
  readonly previewUrl: string;
}

export class ScreenshotError extends Schema.TaggedError<
  ScreenshotError,
  { readonly brand: unique symbol }
>()("ScreenshotError", {
  operation: Schema.String,
}) {}

export const MIN_AREA_SIZE = 16;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export const normalizeAreaRect = ({
  start,
  end,
  viewport,
}: {
  readonly start: AreaPoint;
  readonly end: AreaPoint;
  readonly viewport: AreaViewport;
}): AreaRect | undefined => {
  if (viewport.width <= 0 || viewport.height <= 0) return undefined;
  const x1 = clamp(start.x, 0, viewport.width);
  const y1 = clamp(start.y, 0, viewport.height);
  const x2 = clamp(end.x, 0, viewport.width);
  const y2 = clamp(end.y, 0, viewport.height);
  const left = Math.round(Math.min(x1, x2));
  const top = Math.round(Math.min(y1, y2));
  const right = Math.round(Math.max(x1, x2));
  const bottom = Math.round(Math.max(y1, y2));
  const width = right - left;
  const height = bottom - top;
  if (width < MIN_AREA_SIZE || height < MIN_AREA_SIZE) return undefined;
  return { x: left, y: top, width, height };
};

const PRIVATE_SELECTOR = ".kb-secret-box, [data-feedback-private]";
const REMOVED_SELECTOR =
  "script, noscript, style, link[rel='stylesheet'], [data-kb-visual-feedback]";
const TOP_LAYER_Z_INDEX = 2_147_483_000;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/g;
const DATA_URL_PREFIX = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]+=*)$/;
const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const assetDataUrlCache = new Map<string, string>();

const redactText = (value: string) => redactFeedbackUrls(redactFeedbackApiKeys(value));

const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return globalThis.btoa(binary);
};

const resolveSameOriginUrl = (rawUrl: string, baseUrl: string): string | undefined => {
  const trimmed = Str.trim(rawUrl);
  if (
    trimmed === "" ||
    Str.startsWith("data:")(trimmed) ||
    Str.startsWith("blob:")(trimmed) ||
    Str.startsWith("#")(trimmed)
  ) {
    return undefined;
  }
  const parsed = Result.try(() => new URL(trimmed, baseUrl));
  if (Result.isFailure(parsed)) return undefined;
  const resolved = parsed.success;
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return undefined;
  return resolved.origin === globalThis.location.origin ? resolved.href : undefined;
};

const fetchSameOriginDataUrl = Effect.fn("fetchSameOriginDataUrl")(function* (
  rawUrl: string,
  baseUrl: string,
) {
  const href = resolveSameOriginUrl(rawUrl, baseUrl);
  if (href === undefined) return;
  const cached = assetDataUrlCache.get(href);
  if (cached !== undefined) return cached;

  const asset = yield* fetchBrowser({
    request: HttpClientRequest.get(href),
    options: { redirect: "error" },
  }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) =>
      response.arrayBuffer.pipe(
        Effect.map((buffer) => ({
          buffer,
          contentType: response.headers["content-type"] ?? "application/octet-stream",
        })),
      ),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  if (asset === undefined || asset.buffer.byteLength === 0) return;

  const contentType = Str.trim(Str.split(asset.contentType, ";")[0]);
  const dataUrl = `data:${contentType};base64,${bytesToBase64(new Uint8Array(asset.buffer))}`;
  assetDataUrlCache.set(href, dataUrl);
  return dataUrl;
});

const loadedFontFamilies = (): ReadonlySet<string> => {
  const families = new Set<string>();
  const fonts = document.fonts;
  if (fonts === undefined) return families;
  for (const font of fonts) {
    if (font.status === "loaded") {
      families.add(Str.toLowerCase(Str.replaceAll(/["']/g, "")(Str.trim(font.family))));
    }
  }
  return families;
};

const isUnusedFontFace = (rule: CSSRule, loadedFamilies: ReadonlySet<string>): boolean => {
  if (loadedFamilies.size === 0 || !(rule instanceof CSSFontFaceRule)) return false;
  const family = Str.toLowerCase(
    Str.replaceAll(/["']/g, "")(Str.trim(rule.style.getPropertyValue("font-family"))),
  );
  return family !== "" && !loadedFamilies.has(family);
};

const extractUniqueCssUrls = (matches: ReadonlyArray<RegExpMatchArray>): ReadonlyArray<string> => {
  const uniqueUrls = new Set<string>();
  for (const match of matches) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (raw !== undefined && raw !== "") uniqueUrls.add(raw);
  }
  return Array.from(uniqueUrls);
};

const resolveCssMatch = (
  match: RegExpMatchArray,
  replacements: ReadonlyMap<string, string>,
): string => {
  const matched = match[0] ?? "";
  const raw = match[1] ?? match[2] ?? match[3];
  const replacement = raw === undefined ? undefined : replacements.get(raw);
  return replacement === undefined ? matched : `url("${replacement}")`;
};

const substituteCssUrls = (
  cssText: string,
  matches: ReadonlyArray<RegExpMatchArray>,
  replacements: ReadonlyMap<string, string>,
): string => {
  const state = Arr.reduce(matches, { output: "", previousEnd: 0 }, (acc, match) => {
    const [matched] = match;
    if (matched === undefined || match.index === undefined) return acc;
    return {
      output:
        acc.output +
        Str.slice(acc.previousEnd, match.index)(cssText) +
        resolveCssMatch(match, replacements),
      previousEnd: match.index + matched.length,
    };
  });
  return state.output + Str.slice(state.previousEnd)(cssText);
};

const replaceCssUrls = Effect.fn("replaceCssUrls")(function* (cssText: string, baseUrl: string) {
  const matches = Array.from(Str.matchAll(CSS_URL_PATTERN)(cssText));
  if (matches.length === 0) return cssText;

  const replacements = new Map<string, string>();
  yield* Effect.forEach(
    extractUniqueCssUrls(matches),
    (raw) =>
      fetchSameOriginDataUrl(raw, baseUrl).pipe(
        Effect.tap((dataUrl) =>
          Effect.sync(() => {
            if (dataUrl !== undefined) replacements.set(raw, dataUrl);
          }),
        ),
      ),
    { concurrency: 6 },
  );
  return replacements.size === 0 ? cssText : substituteCssUrls(cssText, matches, replacements);
});

const extractSheetCss = (sheet: CSSStyleSheet, loadedFamilies: ReadonlySet<string>): string => {
  const rules = Result.try(() => Array.from(sheet.cssRules));
  if (Result.isFailure(rules)) return "";
  return Arr.join(
    Arr.filterMap(rules.success, (rule) =>
      isUnusedFontFace(rule, loadedFamilies)
        ? Result.fail(undefined)
        : Result.succeed(rule.cssText),
    ),
    "\n",
  );
};

const collectInlineStyles = Effect.fn("collectInlineStyles")(function* () {
  const loadedFamilies = loadedFontFamilies();
  const sheets: ReadonlyArray<CSSStyleSheet> = [
    ...Array.from(document.styleSheets),
    ...Array.from(document.adoptedStyleSheets ?? []),
  ];
  const chunks = yield* Effect.forEach(
    sheets,
    (sheet) => {
      const css = extractSheetCss(sheet, loadedFamilies);
      return css === "" ? Effect.succeed("") : replaceCssUrls(css, sheet.href ?? document.baseURI);
    },
    { concurrency: 4 },
  );
  return Arr.join(
    Arr.filter(chunks, (chunk) => chunk !== ""),
    "\n",
  );
});

const redactCloneElement = (clone: Element) => {
  if (clone instanceof HTMLElement) {
    clone.style.color = "transparent";
    clone.style.background = "color-mix(in srgb, currentColor 18%, transparent)";
    clone.style.borderRadius = "4px";
    clone.style.userSelect = "none";
  }
  clone.textContent = "••••••••";
};

const syncInputControl = (original: HTMLInputElement, clone: HTMLInputElement) => {
  if (original.type === "password") {
    clone.setAttribute("value", Str.repeat(Math.min(original.value.length, 12))("•"));
    return;
  }
  if (original.type === "checkbox" || original.type === "radio") {
    if (original.checked) clone.setAttribute("checked", "");
    else clone.removeAttribute("checked");
    return;
  }
  clone.setAttribute("value", redactText(original.value));
};

const syncSelectControl = (original: HTMLSelectElement, clone: HTMLSelectElement) => {
  const targetOptions = Array.from(clone.options);
  for (const [index, sourceOption] of Array.from(original.options).entries()) {
    const targetOption = targetOptions[index];
    if (targetOption === undefined) continue;
    if (sourceOption.selected) targetOption.setAttribute("selected", "");
    else targetOption.removeAttribute("selected");
  }
};

const syncFormControl = (original: Element, clone: Element) => {
  if (original instanceof HTMLInputElement && clone instanceof HTMLInputElement) {
    syncInputControl(original, clone);
    return;
  }
  if (original instanceof HTMLTextAreaElement && clone instanceof HTMLTextAreaElement) {
    clone.textContent = redactText(original.value);
    return;
  }
  if (original instanceof HTMLSelectElement && clone instanceof HTMLSelectElement) {
    syncSelectControl(original, clone);
  }
};

const redactTextNodes = (root: Element) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node !== null) {
    if (node instanceof Text && node.data !== "") {
      const redacted = redactText(node.data);
      if (redacted !== node.data) node.data = redacted;
    }
    node = walker.nextNode();
  }
};

const inlineImageData = Effect.fn("inlineImageData")(function* (
  original: HTMLImageElement,
  clone: HTMLImageElement,
) {
  const source = original.currentSrc || original.src;
  if (source === "" || Str.startsWith("data:")(source)) return;
  const dataUrl = yield* fetchSameOriginDataUrl(source, document.baseURI);
  if (dataUrl !== undefined) {
    clone.setAttribute("src", dataUrl);
    clone.removeAttribute("srcset");
  }
});

const replaceCanvasClone = (original: HTMLCanvasElement, clone: HTMLCanvasElement): boolean => {
  const dataUrl = Result.try(() => original.toDataURL("image/png"));
  if (Result.isFailure(dataUrl)) return false;
  const replacement = document.createElement("img");
  replacement.setAttribute("src", dataUrl.success);
  replacement.className = clone.className;
  const inlineStyle = clone.getAttribute("style");
  if (inlineStyle !== null) replacement.setAttribute("style", inlineStyle);
  replacement.style.width = `${original.clientWidth}px`;
  replacement.style.height = `${original.clientHeight}px`;
  clone.replaceWith(replacement);
  return true;
};

const pinStickyClone = (original: Element, clone: Element) => {
  if (!(clone instanceof HTMLElement)) return;
  if (original === document.documentElement || original === document.body) return;
  if (getComputedStyle(original).position !== "sticky") return;
  const box = original.getBoundingClientRect();
  // Fixed positioning drops the element from flow; a hidden shallow twin keeps its grid or
  // flex slot so siblings (e.g. main content beside the sticky nav) stay where they were.
  const placeholder = clone.cloneNode(false);
  if (placeholder instanceof HTMLElement) {
    placeholder.removeAttribute("id");
    placeholder.style.visibility = "hidden";
    placeholder.style.width = `${box.width}px`;
    placeholder.style.height = `${box.height}px`;
    clone.before(placeholder);
  }
  clone.style.position = "fixed";
  clone.style.left = `${box.left}px`;
  clone.style.top = `${box.top}px`;
  clone.style.width = `${box.width}px`;
  clone.style.height = `${box.height}px`;
  clone.style.margin = "0";
};

const preserveInnerScroll = (original: Element, clone: Element) => {
  if (!(clone instanceof HTMLElement)) return;
  if (original === document.documentElement || original === document.body) return;
  if (original.scrollTop === 0 && original.scrollLeft === 0) return;
  const wrapper = document.createElement("div");
  wrapper.style.transform = `translate(${-original.scrollLeft}px, ${-original.scrollTop}px)`;
  wrapper.append(...Array.from(clone.childNodes));
  clone.style.overflow = "hidden";
  clone.append(wrapper);
};

interface ElementPair {
  readonly original: Element;
  readonly clone: Element;
}

interface ImagePair {
  readonly original: HTMLImageElement;
  readonly clone: HTMLImageElement;
}

const pushChildPairs = (stack: ElementPair[], original: Element, clone: Element) => {
  const origChildren = Array.from(original.children);
  const cloneChildren = Array.from(clone.children);
  for (let index = origChildren.length - 1; index >= 0; index--) {
    const origChild = origChildren[index];
    const cloneChild = cloneChildren[index];
    if (origChild === undefined || cloneChild === undefined) continue;
    stack.push({ original: origChild, clone: cloneChild });
  }
};

const isOpenPopover = (element: Element): boolean => {
  const matched = Result.try(() => element.matches(":popover-open"));
  return Result.isSuccess(matched) && matched.success;
};

// Static SVG foreignObject documents cannot match :popover-open, so keep open top-layer popovers visible.
const preservePopoverClone = (
  original: Element,
  clone: Element,
  toRemove: Element[],
  topLayer: { count: number },
): boolean => {
  if (!original.hasAttribute("popover")) return false;
  if (!isOpenPopover(original)) {
    toRemove.push(clone);
    return true;
  }
  clone.removeAttribute("popover");
  if (clone instanceof HTMLElement) {
    const box = original.getBoundingClientRect();
    clone.style.display = getComputedStyle(original).display;
    clone.style.position = "fixed";
    clone.style.left = `${box.left}px`;
    clone.style.top = `${box.top}px`;
    clone.style.right = "auto";
    clone.style.bottom = "auto";
    clone.style.width = `${box.width}px`;
    clone.style.height = `${box.height}px`;
    clone.style.margin = "0";
    clone.style.zIndex = String(TOP_LAYER_Z_INDEX + topLayer.count++);
  }
  return false;
};

const processElementPair = (
  pair: ElementPair,
  scrolled: boolean,
  toRemove: Element[],
  imagesToInline: ImagePair[],
  stack: ElementPair[],
  topLayer: { count: number },
) => {
  const { original, clone } = pair;
  if (original !== document.documentElement && original.matches(REMOVED_SELECTOR)) {
    toRemove.push(clone);
    return;
  }
  if (preservePopoverClone(original, clone, toRemove, topLayer)) return;
  if (original.matches(PRIVATE_SELECTOR)) {
    redactCloneElement(clone);
    return;
  }
  syncFormControl(original, clone);
  if (original instanceof HTMLImageElement && clone instanceof HTMLImageElement) {
    imagesToInline.push({ original, clone });
  } else if (
    original instanceof HTMLCanvasElement &&
    clone instanceof HTMLCanvasElement &&
    replaceCanvasClone(original, clone)
  ) {
    return;
  }
  if (scrolled) pinStickyClone(original, clone);
  pushChildPairs(stack, original, clone);
  preserveInnerScroll(original, clone);
};

const walkClonedTree = (clonedNode: HTMLElement, scrolled: boolean) => {
  const toRemove: Element[] = [];
  const imagesToInline: ImagePair[] = [];
  const topLayer = { count: 0 };
  const stack: ElementPair[] = [{ original: document.documentElement, clone: clonedNode }];

  while (stack.length > 0) {
    const pair = stack.pop();
    if (pair === undefined) break;
    processElementPair(pair, scrolled, toRemove, imagesToInline, stack, topLayer);
  }
  for (const element of toRemove) element.remove();
  return imagesToInline;
};

const applyCloneViewport = (
  clonedNode: HTMLElement,
  inlineCss: string,
  pageBackground: string,
  viewport: AreaViewport,
  scrolled: boolean,
) => {
  const styleElement = document.createElement("style");
  styleElement.textContent = inlineCss;
  const head = clonedNode.querySelector("head");
  if (head !== null) head.append(styleElement);
  else clonedNode.prepend(styleElement);

  clonedNode.setAttribute("xmlns", XHTML_NS);
  clonedNode.style.width = `${viewport.width}px`;
  clonedNode.style.height = `${viewport.height}px`;
  clonedNode.style.overflow = "hidden";
  clonedNode.style.margin = "0";
  clonedNode.style.padding = "0";
  clonedNode.style.backgroundColor = pageBackground;

  const clonedBody = clonedNode.querySelector("body");
  if (clonedBody instanceof HTMLElement && scrolled) {
    clonedBody.style.marginLeft = `${-globalThis.scrollX}px`;
    clonedBody.style.marginTop = `${-globalThis.scrollY}px`;
  }
};

const prepareClonedDocument = Effect.fn("prepareClonedDocument")(function* (
  sensitive: boolean,
  layout: AreaViewport,
) {
  const clonedNode = document.documentElement.cloneNode(true);
  if (!(clonedNode instanceof HTMLElement)) {
    return yield* ScreenshotError.make({ operation: "clone document" });
  }
  const scrolled = globalThis.scrollX !== 0 || globalThis.scrollY !== 0;
  const imagesToInline = walkClonedTree(clonedNode, scrolled);
  if (sensitive) redactTextNodes(clonedNode);

  yield* Effect.forEach(imagesToInline, ({ original, clone }) => inlineImageData(original, clone), {
    concurrency: 6,
  });

  const inlineCss = yield* collectInlineStyles();
  const pageBackground = resolvePageBackground();
  applyCloneViewport(clonedNode, inlineCss, pageBackground, layout, scrolled);
  return { clonedNode, pageBackground };
});

const isTransparent = (color: string) =>
  color === "" || color === "transparent" || color === "rgba(0, 0, 0, 0)";

const resolvePageBackground = (): string => {
  const bodyColor = getComputedStyle(document.body).backgroundColor;
  if (!isTransparent(bodyColor)) return bodyColor;
  const rootColor = getComputedStyle(document.documentElement).backgroundColor;
  if (!isTransparent(rootColor)) return rootColor;
  return "#ffffff";
};

const loadSvgImage = Effect.fn("loadSvgImage")((svgDataUrl: string) =>
  Effect.callback<HTMLImageElement, ScreenshotError>((resume) => {
    const image = new Image();
    image.decoding = "sync";
    const onLoad = () => resume(Effect.succeed(image));
    const onError = () => resume(Effect.fail(ScreenshotError.make({ operation: "render SVG" })));
    image.addEventListener("load", onLoad, { once: true });
    image.addEventListener("error", onError, { once: true });
    image.src = svgDataUrl;
    return Effect.sync(() => {
      image.removeEventListener("load", onLoad);
      image.removeEventListener("error", onError);
    });
  }),
);

const parseDataUrl = (
  dataUrl: string,
):
  | { readonly mimeType: FeedbackScreenshot["mimeType"]; readonly dataBase64: string }
  | undefined => {
  const match = DATA_URL_PREFIX.exec(dataUrl);
  const mimeType = match?.[1];
  const dataBase64 = match?.[2];
  if (
    (mimeType !== "image/png" && mimeType !== "image/webp") ||
    dataBase64 === undefined ||
    dataBase64.length === 0 ||
    dataBase64.length > FEEDBACK_LIMITS.screenshotMaxBase64
  ) {
    return undefined;
  }
  const estimatedBytes = Math.floor((dataBase64.length * 3) / 4);
  if (estimatedBytes > FEEDBACK_LIMITS.screenshotMaxBytes) return undefined;
  return { mimeType, dataBase64 };
};

export interface ScreenshotFrame {
  readonly svg: AreaViewport;
  readonly layout: AreaViewport;
  readonly source: AreaRect;
}

// An SVG image is its own CSS viewport. Sized to the crop, viewport media queries and vw/vh
// resolve against the crop (a 69px tab hides the min-[901px] sidebar and shifts the page),
// so render the whole window and crop with drawImage's source rect. The page lays out in
// the client box, which excludes classic scrollbars.
export const screenshotFrame = ({
  rect,
  viewport,
  layout,
}: {
  readonly rect: AreaRect;
  readonly viewport: AreaViewport;
  readonly layout: AreaViewport;
}): ScreenshotFrame => {
  const x = clamp(rect.x, 0, Math.max(viewport.width - 1, 0));
  const y = clamp(rect.y, 0, Math.max(viewport.height - 1, 0));
  return {
    svg: viewport,
    layout,
    source: {
      x,
      y,
      width: clamp(rect.width, 1, Math.max(viewport.width - x, 1)),
      height: clamp(rect.height, 1, Math.max(viewport.height - y, 1)),
    },
  };
};

const encodeCanvas = (
  image: HTMLImageElement,
  { source: rect }: ScreenshotFrame,
  pageBackground: string,
  scale: number,
  mimeType: FeedbackScreenshot["mimeType"],
  quality?: number,
): CapturedScreenshot | undefined => {
  const width = clamp(Math.round(rect.width * scale), 1, FEEDBACK_LIMITS.screenshotMaxDimension);
  const height = clamp(Math.round(rect.height * scale), 1, FEEDBACK_LIMITS.screenshotMaxDimension);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) return undefined;
  context.fillStyle = pageBackground;
  context.fillRect(0, 0, width, height);
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height);

  const encoded = Result.try(() =>
    quality === undefined ? canvas.toDataURL(mimeType) : canvas.toDataURL(mimeType, quality),
  );
  if (Result.isFailure(encoded)) return undefined;
  const parsed = parseDataUrl(encoded.success);
  if (parsed === undefined) return undefined;
  return {
    screenshot: {
      mimeType: parsed.mimeType,
      dataBase64: parsed.dataBase64,
      width,
      height,
      rect,
    },
    previewUrl: encoded.success,
  };
};

const buildSvgDataUrl = Effect.fn("buildSvgDataUrl")(function* (
  clonedNode: HTMLElement,
  { svg: size, layout }: ScreenshotFrame,
) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));

  // The foreignObject is the containing block for fixed clones, as the client box is live.
  const foreignObject = document.createElementNS(SVG_NS, "foreignObject");
  foreignObject.setAttribute("width", String(layout.width));
  foreignObject.setAttribute("height", String(layout.height));
  foreignObject.append(clonedNode);
  svg.append(foreignObject);

  const serialized = yield* Effect.try({
    try: () => new XMLSerializer().serializeToString(svg),
    catch: () => ScreenshotError.make({ operation: "serialize SVG" }),
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
});

const encodeBestScreenshot = (
  image: HTMLImageElement,
  frame: ScreenshotFrame,
  pageBackground: string,
): CapturedScreenshot | undefined => {
  const rect = frame.source;
  const maxScale = Math.min(
    Math.min(globalThis.devicePixelRatio || 1, 2),
    FEEDBACK_LIMITS.screenshotMaxDimension / Math.max(rect.width, 1),
    FEEDBACK_LIMITS.screenshotMaxDimension / Math.max(rect.height, 1),
  );
  const attempts: ReadonlyArray<{
    readonly scale: number;
    readonly mimeType: FeedbackScreenshot["mimeType"];
    readonly quality?: number;
  }> = [
    { scale: maxScale, mimeType: "image/png" },
    { scale: maxScale, mimeType: "image/webp", quality: 0.86 },
    { scale: Math.min(maxScale, 1), mimeType: "image/webp", quality: 0.8 },
    { scale: Math.min(maxScale, 1), mimeType: "image/png" },
  ];
  for (const attempt of attempts) {
    const captured = encodeCanvas(
      image,
      frame,
      pageBackground,
      attempt.scale,
      attempt.mimeType,
      attempt.quality,
    );
    if (captured !== undefined) return captured;
  }
  return undefined;
};

export const renderScreenshot = Effect.fn("renderScreenshot")(function* (
  clonedNode: HTMLElement,
  frame: ScreenshotFrame,
  pageBackground: string,
) {
  const svgDataUrl = yield* buildSvgDataUrl(clonedNode, frame);
  const renderedImage = yield* loadSvgImage(svgDataUrl);
  const captured = encodeBestScreenshot(renderedImage, frame, pageBackground);
  if (captured === undefined) {
    return yield* ScreenshotError.make({ operation: "encode screenshot" });
  }
  return captured;
});

export const captureAreaScreenshot = Effect.fn("captureAreaScreenshot")(function* (
  rect: AreaRect,
  sensitive: boolean,
) {
  const { clientWidth, clientHeight } = document.documentElement;
  const frame = screenshotFrame({
    rect,
    viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight },
    layout: { width: clientWidth, height: clientHeight },
  });
  const { clonedNode, pageBackground } = yield* prepareClonedDocument(sensitive, frame.layout);
  return yield* renderScreenshot(clonedNode, frame, pageBackground);
});
