import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { InfoTip } from "../../src/ui/kit";

const STYLES_URL = new URL("../../src/styles/index.css", import.meta.url);

const renderInfoTip = async ({
  id,
  label,
  text,
}: {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}): Promise<string> => {
  const fixture = Html.component({
    name: "InfoTipFixture",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => renderActions(h, InfoTip({ id, label, text })),
  });
  const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
  return html;
};

describe("InfoTip popover and viewport positioning contract", () => {
  test("renders a native popover toggletip without a duplicate native title attribute", async () => {
    const html = await renderInfoTip({
      id: "kb-tip-bank",
      label: "Bank mail notifications",
      text: "Moneta Money Bank sends email notifications only for amounts of 100 CZK and above.",
    });

    expect(html).toContain('popovertarget="kb-tip-bank"');
    expect(html).toContain('aria-label="Bank mail notifications"');
    expect(html).toContain('id="kb-tip-bank"');
    expect(html).toContain('class="kb-infotip"');
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('popover="auto"');
    expect(html).not.toContain("title=");
  });

  test("styles [popover].kb-infotip with centered fallback and anchor-centered viewport-clamped positioning", async () => {
    const css = await Bun.file(STYLES_URL).text();
    const start = Option.getOrThrow(Str.indexOf("[popover].kb-infotip")(css));
    const block = Str.slice(start)(css);

    // Fallback for browsers without CSS Anchor Positioning restores UA centering after Tailwind Preflight.
    expect(block).toContain("margin: auto;");
    expect(block).toContain(
      "inset: var(--kb-inset-top) var(--kb-inset-right) var(--kb-inset-bottom) var(--kb-inset-left);",
    );
    expect(block).toContain("overflow-y: auto;");

    // Progressive CSS Anchor Positioning spans the viewport width, centers over the trigger, and flips vertically.
    expect(block).toContain(
      "@supports (position-area: block-end) and (justify-self: anchor-center)",
    );
    expect(block).toContain("position-area: block-end span-all;");
    expect(block).toContain("justify-self: anchor-center;");
    expect(block).toContain("position-try-fallbacks: flip-block;");
    expect(block).toContain("margin-left: max(0.75rem, var(--kb-inset-left));");
    expect(block).toContain("margin-right: max(0.75rem, var(--kb-inset-right));");
  });
});
