/**
 * Safe-area guards. index.html sets viewport-fit=cover, so every edge-anchored surface must
 * pad or offset by the insets. Browsers in CI report zero insets, so these tests check the
 * rules and rendered classes rather than measured layout.
 */
import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { NotificationBell, SystemNoticeBar } from "../../src/app/notifications.etsx";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, type Model } from "../../src/app/root";
import { init } from "../../src/main.etsx";
import { composerOrigin, markerOrigin } from "../../src/runtime/feedback/feedback-overlay";
import type { Markup } from "../../src/ui/html";
import { Dialog } from "../../src/ui/kit.etsx";
import { anonymous, ctxFor, renderPath, signedIn, WS } from "../support";

const SRC = new URL("../../src/", import.meta.url);
const read = (path: string) => Bun.file(new URL(path, SRC)).text();
const withoutComments = Str.replace(/\/\*[\s\S]*?\*\//g, "");

const blocks = (css: string, selector: RegExp) =>
  Arr.map(Array.from(Str.matchAll(css, selector)), (match) => match[1] ?? "");

const declarations = (block: string, property: string) =>
  Arr.filter(Arr.map(Str.split(block, ";"), Str.trim), Str.startsWith(`${property}:`));

const tags = /<[^>]+>/g;
const classAttribute = /\bclass="([^"]*)"/;
const whitespace = /\s+/;
const positioned = /(?:^|[\s:])(?:fixed|sticky)(?=\s|$)/;
const quoted = /"([^"\n]*)"/g;
const insetAware = /--kb-inset-|--kb-below-header/;

/** The first rendered opening tag containing `marker`, or "". */
const tagOf = (html: string, marker: string) =>
  Option.getOrElse(
    Option.flatMap(Str.match(html, tags), Arr.findFirst(Str.includes(marker))),
    () => "",
  );

/** Class tokens of the first rendered tag containing `marker`. */
const classOf = (html: string, marker: string): ReadonlyArray<string> => {
  const value = classAttribute.exec(tagOf(html, marker))?.[1];
  return value === undefined ? [] : Str.split(value, whitespace);
};

/** Tokens the tag containing `marker` lacks; the marker itself when no such tag has a class. */
const missingTokens = (html: string, marker: string, tokens: ReadonlyArray<string>) => {
  const classes = classOf(html, marker);
  return classes.length === 0
    ? [`no class on a tag with ${marker}`]
    : Arr.filter(tokens, (token) => !classes.includes(token));
};

describe("safe-area tokens and rules", () => {
  test("index.css defines one inset token per edge from env() with a 0px fallback", async () => {
    const css = withoutComments(await read("styles/index.css"));
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(css).toContain(`--kb-inset-${edge}: env(safe-area-inset-${edge}, 0px);`);
    }
    expect(css).toContain("scroll-padding-top: var(--kb-inset-top);");
    expect(css).toContain("scroll-padding-bottom: var(--kb-inset-bottom);");
    expect(css).toContain("--kb-below-header: calc(3.75rem + var(--kb-inset-top));");
    const [stickyScrollPadding = ""] = blocks(
      css,
      /html:has\(\[data-slot="app"\],\s*\[data-slot="public"\]\)\s*\{([^}]*)\}/g,
    );
    expect(stickyScrollPadding).toContain(
      "scroll-padding-top: calc(var(--kb-below-header) + 0.25rem);",
    );
    expect(css).toContain("scroll-padding-bottom: calc(4.25rem + var(--kb-inset-bottom));");
  });

  test("px-safe adds the side insets to the gutter, using the column inset on the left", async () => {
    const [utility = ""] = blocks(
      withoutComments(await read("styles/index.css")),
      /@utility px-safe \{([^}]*)\}/g,
    );
    expect(utility).toContain("padding-right: calc(var(--kb-gutter, 0px) + var(--kb-inset-right))");
    expect(utility).toContain(
      "padding-left: calc(var(--kb-gutter, 0px) + var(--kb-column-inset-left, var(--kb-inset-left)))",
    );
  });

  test("the command palette sits inside the insets at every width", async () => {
    const palette = blocks(
      withoutComments(await read("styles/index.css")),
      /\.kb-palette \{([^}]*)\}/g,
    );
    expect(palette).toHaveLength(2);
    expect(palette[0]).toContain(
      "inset: var(--kb-inset-top) var(--kb-inset-right) var(--kb-inset-bottom) var(--kb-inset-left)",
    );
    for (const block of palette) {
      for (const width of declarations(block, "width")) {
        expect(width).toContain("var(--kb-inset-left)");
        expect(width).toContain("var(--kb-inset-right)");
      }
      for (const height of declarations(block, "max-height")) {
        expect(height).toContain("var(--kb-inset-top)");
        expect(height).toContain("var(--kb-inset-bottom)");
      }
    }
  });

  test("feedback toolbar, toasts and composer clear the insets", async () => {
    const css = withoutComments(await read("runtime/feedback/feedback-overlay.css"));
    const [bars = ""] = blocks(css, /\.toolbar,\s*\.toast \{([^}]*)\}/g);
    expect(bars).toContain("inset-inline-end: max(16px, env(safe-area-inset-right, 0px))");
    expect(bars).toContain("inset-block-end: calc(16px + env(safe-area-inset-bottom, 0px))");
    expect(bars).toContain("max(16px, env(safe-area-inset-left, 0px))");
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(css).toContain(`--safe-${edge}: max(12px, env(safe-area-inset-${edge}, 0px));`);
    }
    const [probe = ""] = blocks(css, /\.safe-area \{([^}]*)\}/g);
    expect(probe).toContain(
      "inset: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left)",
    );
    const [composer = ""] = blocks(css, /\.composer \{([^}]*)\}/g);
    expect(composer).toContain("calc(100vw - var(--safe-left) - var(--safe-right))");
    expect(composer).toContain("calc(100dvh - var(--safe-top) - var(--safe-bottom))");
  });
});

describe("markerOrigin", () => {
  test("keeps the 30px pin inside a landscape notch safe box for every box corner on the grid", () => {
    const safe = { left: 59, top: 12, right: 844 - 59, bottom: 390 - 21 };
    for (const right of Arr.makeBy(41, (i) => -100 + i * 25)) {
      for (const top of Arr.makeBy(25, (i) => -100 + i * 25)) {
        const { x, y } = markerOrigin({ box: { right, top }, safe });
        expect(x).toBeGreaterThanOrEqual(safe.left);
        expect(x + 30).toBeLessThanOrEqual(safe.right);
        expect(y).toBeGreaterThanOrEqual(safe.top);
        expect(y + 30).toBeLessThanOrEqual(safe.bottom);
      }
    }
  });

  test("centres on the corner when it fits and pins to the safe edge when it does not", () => {
    const safe = { left: 59, top: 47, right: 331, bottom: 810 };
    expect(markerOrigin({ box: { right: 200, top: 300 }, safe })).toEqual({ x: 185, y: 285 });
    expect(markerOrigin({ box: { right: 390, top: 0 }, safe })).toEqual({ x: 301, y: 47 });
    expect(markerOrigin({ box: { right: 0, top: 900 }, safe })).toEqual({ x: 59, y: 780 });
  });
});

describe("composerOrigin", () => {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const grid = (from: number, to: number) => Arr.makeBy((to - from) / 25 + 1, (i) => from + i * 25);
  const anchors = Arr.flatMap(grid(-100, 900), (left) =>
    Arr.map(grid(-100, 500), (top) => ({ left, top, right: left + 30, bottom: top + 30 })),
  );

  test("matches the previous 12px clamp when there are no insets", () => {
    const [width, height] = [844, 390];
    const safe = { left: 12, top: 12, right: width - 12, bottom: height - 12 };
    for (const size of [
      { width: 360, height: 200 },
      { width: 300, height: 366 },
    ]) {
      for (const anchor of anchors) {
        const below = anchor.bottom + 8;
        expect(composerOrigin({ anchor, size, safe })).toEqual({
          x: clamp(anchor.left, 12, width - size.width - 12),
          y: clamp(
            below + size.height + 12 <= height ? below : anchor.top - size.height - 8,
            12,
            height - size.height - 12,
          ),
        });
      }
    }
  });

  test("keeps the whole composer inside a landscape notch safe box for every anchor on the grid", () => {
    const safe = { left: 59, top: 12, right: 844 - 59, bottom: 390 - 21 };
    for (const size of [
      { width: 360, height: 200 },
      { width: safe.right - safe.left, height: safe.bottom - safe.top },
    ]) {
      for (const anchor of anchors) {
        const { x, y } = composerOrigin({ anchor, size, safe });
        expect(x).toBeGreaterThanOrEqual(safe.left);
        expect(x + size.width).toBeLessThanOrEqual(safe.right);
        expect(y).toBeGreaterThanOrEqual(safe.top);
        expect(y + size.height).toBeLessThanOrEqual(safe.bottom);
      }
    }
  });

  test("prefers below the anchor, flips above it, and pins oversize composers top-left", () => {
    const safe = { left: 59, top: 47, right: 331, bottom: 810 };
    const size = { width: 200, height: 300 };
    const anchor = (top: number) => ({ left: 0, top, right: 30, bottom: top + 30 });
    expect(composerOrigin({ anchor: anchor(100), size, safe })).toEqual({ x: 59, y: 138 });
    expect(composerOrigin({ anchor: anchor(600), size, safe })).toEqual({ x: 59, y: 292 });
    expect(
      composerOrigin({ anchor: anchor(600), size: { width: 400, height: 900 }, safe }),
    ).toEqual({
      x: 59,
      y: 47,
    });
  });
});

const bootModel = (): Model =>
  init({ path: `/w/${WS}`, prefs: defaultPrefs("en"), session: signedIn, today: "2026-11-30" })
    .model;

const renderShellPart = async (markup: (send: Send<Message>) => Markup) => {
  const fixture = Html.component({
    name: "SafeAreaShellFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, markup(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

describe("rendered chrome pads by the insets", () => {
  test("the notification inbox stays inside the insets and above the home indicator", async () => {
    const base = bootModel();
    const model: Model = {
      ...base,
      notifications: {
        ...base.notifications,
        inboxOpen: true,
        items: { _tag: "Loaded", seq: 1, data: [] },
      },
    };
    const ctx = ctxFor({ route: model.route, locale: "en" });
    const html = await renderShellPart((send) => NotificationBell({ model, ctx, send }));
    // Below 640px the wrapper is static, so the inbox spans the header's padded content box.
    expect(
      missingTokens(html, 'data-slot="notification-bell"', ["relative", "max-sm:static"]),
    ).toEqual([]);
    expect(
      missingTokens(html, 'data-testid="notification-inbox"', [
        "max-h-[min(480px,70dvh,calc(100dvh-var(--kb-below-header)-1.5rem-var(--kb-inset-bottom)))]",
        "max-sm:right-[calc(var(--kb-gutter)+var(--kb-inset-right))]",
        "max-sm:left-[calc(var(--kb-gutter)+var(--kb-inset-left))]",
        "max-sm:w-auto",
      ]),
    ).toEqual([]);
  });

  test("workspace sidebar, header, main, bottom nav and toasts", async () => {
    const { html } = await renderPath(`/w/${WS}/more`, { locale: "en", session: signedIn });
    expect(
      missingTokens(html, 'data-slot="app"', [
        "min-[901px]:grid-cols-[calc(248px+var(--kb-inset-left))_minmax(0,1fr)]",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, 'data-slot="sidebar"', [
        "pt-[calc(0.875rem+var(--kb-inset-top))]",
        "pb-[calc(0.875rem+var(--kb-inset-bottom))]",
        "pl-[calc(0.75rem+var(--kb-inset-left))]",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, "[--kb-column-inset-left:var(--kb-inset-left)]", [
        "min-[901px]:[--kb-column-inset-left:0px]",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, "sticky top-0 z-20", [
        "pt-[calc(0.625rem+var(--kb-inset-top))]",
        "px-safe",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, 'id="main"', [
        "pr-[var(--kb-inset-right)]",
        "pl-[var(--kb-column-inset-left)]",
        "min-[901px]:pb-[var(--kb-inset-bottom)]",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, 'data-slot="bottom-nav"', [
        "pr-[calc(0.25rem+var(--kb-inset-right))]",
        "pb-[calc(6px+var(--kb-inset-bottom))]",
        "pl-[calc(0.25rem+var(--kb-inset-left))]",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, "z-[60]", [
        "right-[max(1rem,var(--kb-inset-right))]",
        "bottom-[max(1rem,var(--kb-inset-bottom))]",
        "data-[above-nav=true]:max-[901px]:bottom-[calc(4.75rem+var(--kb-inset-bottom))]",
      ]),
    ).toEqual([]);
    // Below 901px the bottom nav shows, so toasts lift above it.
    expect(tagOf(html, "z-[60]")).toContain('data-above-nav="true"');
  });

  test("public header, main, footer and toasts", async () => {
    const { html } = await renderPath("/legal/terms", { locale: "en", session: anonymous });
    const publicShell = classOf(html, 'data-slot="public"');
    expect(publicShell).not.toContain("overflow-hidden");
    expect(publicShell).not.toContain("overflow-auto");
    expect(
      missingTokens(html, "<header", [
        "sticky",
        "top-0",
        "z-20",
        "bg-[color-mix(in_srgb,var(--md-sys-color-surface)_92%,transparent)]",
        "backdrop-blur-sm",
        "pt-[calc(0.625rem+var(--kb-inset-top))]",
        "pb-2.5",
        "px-safe",
      ]),
    ).toEqual([]);
    expect(
      missingTokens(html, 'id="main"', ["pr-[var(--kb-inset-right)]", "pl-[var(--kb-inset-left)]"]),
    ).toEqual([]);
    expect(
      missingTokens(html, "<footer", ["px-safe", "pb-[calc(0.75rem+var(--kb-inset-bottom))]"]),
    ).toEqual([]);
    expect(
      missingTokens(html, "z-[60]", [
        "right-[max(1rem,var(--kb-inset-right))]",
        "bottom-[max(1rem,var(--kb-inset-bottom))]",
      ]),
    ).toEqual([]);
    // No bottom nav outside the workspace, so toasts keep the plain bottom offset.
    expect(tagOf(html, "z-[60]")).toContain('data-above-nav="false"');
  });

  test("a signed-in public header sticks and anchors the notification inbox", async () => {
    // Below 640px the bell wrapper is static, so the sticky header is the inbox's containing block.
    const { html } = await renderPath("/account/security", { locale: "en", session: signedIn });
    const header = Str.indexOf("<header")(html);
    const bell = Str.indexOf('data-slot="notification-bell"')(html);
    const end = Str.indexOf("</header>")(html);
    expect(Option.isSome(bell) && Option.isSome(header) && Option.isSome(end)).toBe(true);
    expect(Option.getOrElse(header, () => -1)).toBeLessThan(Option.getOrElse(bell, () => -1));
    expect(Option.getOrElse(bell, () => -1)).toBeLessThan(Option.getOrElse(end, () => -1));
    expect(
      missingTokens(html, "<header", [
        "sticky",
        "top-0",
        "z-20",
        "bg-[color-mix(in_srgb,var(--md-sys-color-surface)_92%,transparent)]",
        "backdrop-blur-sm",
      ]),
    ).toEqual([]);
  });

  test("the public docs table of contents sticks below the sticky header", async () => {
    const { html } = await renderPath("/developers", { locale: "en", session: anonymous });
    expect(
      missingTokens(html, 'aria-label="Developer docs"', [
        "@[900px]:sticky",
        "@[900px]:top-[calc(var(--kb-below-header)+1rem)]",
        "@[900px]:max-h-[calc(100dvh-2rem-var(--kb-below-header)-var(--kb-inset-bottom))]",
        "@[900px]:self-start",
      ]),
    ).toEqual([]);
  });

  test("system notices clear the side insets and the first one clears the top inset", async () => {
    const base = bootModel();
    const model: Model = {
      ...base,
      notifications: {
        ...base.notifications,
        notices: [
          {
            id: "n1",
            dismissible: true,
            severity: "warning",
            text: { cs: "Údržba", en: "Maintenance" },
          },
        ],
      },
    };
    const ctx = ctxFor({ route: model.route, locale: "en" });
    const html = await renderShellPart((send) => SystemNoticeBar({ model, ctx, send }));
    expect(
      missingTokens(html, "<section", ["first:pt-[calc(0.5rem+var(--kb-inset-top))]", "px-safe"]),
    ).toEqual([]);
  });

  test("dialogs centre inside the insets and shrink by them", async () => {
    const Closed = Schema.TaggedStruct("Closed", {});
    const dialog = (send: Send<typeof Closed.Type>): Markup =>
      Dialog({
        id: "safe-dialog",
        title: "Title",
        body: ["Body"],
        actions: [],
        onClose: send(Closed.make({})),
      });
    const fixture = Html.component({
      name: "SafeAreaDialogFixture",
      model: Schema.Null,
      message: Closed,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, dialog(createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(
      missingTokens(html, 'id="safe-dialog"', [
        "inset-[var(--kb-inset-top)_var(--kb-inset-right)_var(--kb-inset-bottom)_var(--kb-inset-left)]",
        "max-h-[calc(100dvh-32px-var(--kb-inset-top)-var(--kb-inset-bottom))]",
        "w-[min(520px,calc(100vw-32px-var(--kb-inset-left)-var(--kb-inset-right)))]",
      ]),
    ).toEqual([]);
  });
});

/**
 * Fixed and sticky class strings must name an inset (or --kb-below-header, which includes the
 * top inset), so new edge-anchored UI cannot skip it. Each exemption says why it needs none.
 */
const EXEMPT: ReadonlyArray<{ readonly file: string; readonly prefix: string }> = [
  // Dialog backdrop: a full-bleed scrim with no content.
  { file: "ui/kit.etsx", prefix: "fixed inset-0 bg-" },
];

test("every fixed or sticky class string in apps/web/src names a safe-area inset", async () => {
  const files = Array.from(new Bun.Glob("**/*.etsx").scanSync({ cwd: SRC.pathname }));
  const sources = await Promise.all(
    Arr.map(files, (file) => read(file).then((text) => ({ file, text }))),
  );
  const used = new Set<number>();
  const offenders: Array<string> = [];
  for (const { file, text } of sources) {
    for (const [, value = ""] of Str.matchAll(text, quoted)) {
      if (!positioned.test(value) || insetAware.test(value)) continue;
      const exemption = Arr.findFirstIndex(
        EXEMPT,
        (e) => e.file === file && Str.startsWith(value, e.prefix),
      );
      if (Option.isNone(exemption)) offenders.push(`${file}: ${Str.slice(value, 0, 80)}`);
      else used.add(exemption.value);
    }
  }
  expect(offenders).toEqual([]);
  expect(Arr.filter(EXEMPT, (_, i) => !used.has(i))).toEqual([]);
});
