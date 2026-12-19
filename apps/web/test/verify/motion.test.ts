import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { MOTION_CSS_VARIABLES } from "@kvitbit/ui-port/theme";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { Markup } from "../../src/ui/html";
import { Dialog, InfoTip, NativeDialog, Select } from "../../src/ui/kit.etsx";
import { ui } from "../../src/ui/styles";

const CSS_PATH = new URL("../../src/styles/index.css", import.meta.url);
const ALLOW_DISCRETE_SHORTHAND_RE = /transition:\s*[^;]*allow-discrete/;

const readCss = () => Bun.file(CSS_PATH).text();
const withoutComments = Str.replace(/\/\*[\s\S]*?\*\//g, "");

const Closed = Schema.TaggedStruct("Closed", {});

const renderMarkup = (markup: Markup): Promise<string> => {
  const fixture = Html.component({
    name: "MotionFixture",
    model: Schema.Null,
    message: Closed,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, markup),
  });
  return Effect.runPromise(HtmlServer.renderToHtml(fixture, {})).then((r) => r.html);
};

describe("web motion system", () => {
  test("index.css declares every shared M3 motion token with its exact value", async () => {
    const css = withoutComments(await readCss());
    for (const [name, value] of Rec.toEntries(MOTION_CSS_VARIABLES)) {
      expect(css).toContain(`${name}: ${value};`);
    }
  });

  test("index.css does not globally hammer animation/transition durations to 0.01ms", async () => {
    const css = withoutComments(await readCss());
    expect(css).not.toContain("animation-duration: 0.01ms");
    expect(css).not.toContain("transition-duration: 0.01ms");
  });

  test("top-layer overlays use @starting-style, overlay, and standalone allow-discrete", async () => {
    const css = withoutComments(await readCss());
    // Never place allow-discrete inside a transition shorthand (breaks older browsers).
    expect(css).not.toMatch(ALLOW_DISCRETE_SHORTHAND_RE);

    for (const selector of [
      ".kb-palette {",
      ".kb-palette:modal {",
      ".kb-palette::backdrop {",
      ".kb-palette:modal::backdrop {",
      "dialog.kb-dialog {",
      "dialog.kb-dialog:modal {",
      "dialog.kb-dialog::backdrop {",
      "dialog.kb-dialog:modal::backdrop {",
      "[popover].kb-infotip {",
      "[popover].kb-infotip:popover-open {",
    ]) {
      expect(css).toContain(selector);
    }

    expect(css).toContain("transition-behavior: allow-discrete;");
    expect(css).toContain("transition-property: opacity, translate, scale, display, overlay;");
    expect(css).toContain("transition-property: background-color, display, overlay;");
    expect(css).toContain("@starting-style {");
  });

  test("Dialog, NativeDialog, Select, and InfoTip render with semantic motion classes", async () => {
    const send = createSend<typeof Closed.Type>(Symbol("motion-test"));
    const close = send(Closed.make({}));

    const dialogHtml = await renderMarkup(
      Dialog({
        id: "test-dialog",
        title: "Confirm",
        body: ["Body"],
        actions: [],
        onClose: close,
      }),
    );
    expect(dialogHtml).toContain("duration-[var(--kb-motion-duration-dialog-enter)]");
    expect(dialogHtml).toContain("ease-[var(--kb-motion-ease-emphasized-decelerate)]");
    expect(dialogHtml).toContain("ease-[var(--kb-motion-ease-standard-decelerate)]");
    expect(dialogHtml).toContain("data-[ending-style]:duration-[var(--kb-motion-duration-exit)]");

    const nativeDialogHtml = await renderMarkup(
      NativeDialog({
        id: "test-native",
        title: "Native",
        body: ["Body"],
        actions: [],
        onClose: close,
      }),
    );
    expect(nativeDialogHtml).toContain("kb-dialog");

    const selectHtml = await renderMarkup(
      Select({
        id: "test-select",
        label: "Currency",
        value: "CZK",
        options: [{ value: "CZK", label: "CZK" }],
        onChange: () => close,
      }),
    );
    expect(selectHtml).toContain(ui.popupMotion);
    expect(ui.popupMotion).toContain("transition-[opacity,translate]");
    expect(ui.popupMotion).not.toContain("scale-");
    expect(selectHtml).toContain("motion-reduce:transition-none");

    const infoTipHtml = await renderMarkup(
      InfoTip({ id: "test-tip", label: "Info", text: "Helpful note" }),
    );
    expect(infoTipHtml).toContain("kb-infotip");
    expect(infoTipHtml).toContain("ease-[var(--kb-motion-ease-standard)]");
  });
});
