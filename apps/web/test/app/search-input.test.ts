import { describe, expect, test } from "bun:test";
import { UiSchema } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { createSend, renderActions, unwrapActionFor } from "@kvitbit/effect-ui-jsx/runtime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SearchInput } from "../../src/ui/kit";
import { UiInput } from "../../src/ui/sdk";

const Props = Schema.Struct({ value: Schema.String, explicitClear: Schema.Boolean });
const Model = Schema.Struct({
  value: Schema.String,
  explicitClear: Schema.Boolean,
  cleared: Schema.Int,
});
const Message = UiSchema.TaggedEnum({ Typed: { value: Schema.String }, Cleared: {} });

const owner = Symbol("test");
const send = createSend<typeof Message.Type>(owner);

const fixture = Html.component({
  name: "SearchInputFixture",
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: ($) => $.set({ ...$.props, cleared: 0 }),
  update: ($, raw) => {
    const message = unwrapActionFor(owner, raw);
    return message._tag === "Typed"
      ? $.set({ ...$.model, value: message.value })
      : $.set({ ...$.model, value: "", cleared: $.model.cleared + 1 });
  },
  view: (h, model) =>
    h.div.children(
      renderActions(
        h,
        SearchInput({
          value: model.value,
          placeholder: "Search documents",
          clearLabel: "Clear search",
          onInput: (value) => send(Message.Typed({ value })),
          onClear: model.explicitClear ? send(Message.Cleared()) : undefined,
        }),
      ),
      h.output.attr("data-testid", "cleared").children(String(model.cleared)),
    ),
});

const input = Locator.tag("input");
const clearButton = Locator.attr("data-search-clear");
const cleared = Locator.testId("cleared");

const render = (value: string) =>
  Effect.runPromise(HtmlServer.renderToHtml(fixture, { value, explicitClear: false })).then(
    (r) => r.html,
  );

describe("SearchInput", () => {
  test("renders a search field whose clear button shows only while it has text", async () => {
    const empty = await render("");
    expect(empty).toContain('type="search"');
    expect(empty).toContain("[&amp;::-webkit-search-cancel-button]:hidden");
    expect(empty).not.toContain("data-search-clear");

    const filled = await render("acme");
    expect(filled).toContain('aria-label="Clear search"');
    expect(filled).toContain('title="Clear search"');
    expect(filled).toContain('type="button"');
  });

  test("the clear button and Escape empty the field and keep focus in it", async () => {
    const steps = Effect.gen(function* () {
      const scene = yield* HtmlScene.make(fixture, { value: "", explicitClear: false });
      scene
        .expect(clearButton)
        .toBeAbsent()
        .fireElement(UiInput.binding, Locator.tag("ui-input"), "valuechange", { value: "acme" })
        .expect(clearButton)
        .toHaveAttribute("aria-label", "Clear search")
        .expect(clearButton)
        .toHaveAttribute("tabindex", "-1")
        .fire(clearButton, "mousedown")
        .expectIgnored()
        .expectDefaultPrevented()
        .click(clearButton)
        .expect(input)
        .toHaveValue("")
        .expect(clearButton)
        .toBeAbsent()
        .fireElement(UiInput.binding, Locator.tag("ui-input"), "valuechange", { value: "acme" })
        .keydown(input, "Escape", { composing: true })
        .expectIgnored()
        .keydown(input, "Escape")
        .expectDefaultPrevented()
        .expect(input)
        .toHaveValue("")
        .expect(clearButton)
        .toBeAbsent();
    }).pipe(Effect.scoped, Effect.runPromise);
    await expect(steps).resolves.toBeUndefined();
  });

  test("an empty field leaves Escape to its ancestors", async () => {
    const steps = Effect.gen(function* () {
      const scene = yield* HtmlScene.make(fixture, { value: "", explicitClear: false });
      scene.keydown(input, "Escape");
    }).pipe(Effect.scoped, Effect.runPromise);
    await expect(steps).rejects.toThrow("keydown");
  });

  test("an explicit onClear replaces the default empty input", async () => {
    const steps = Effect.gen(function* () {
      const scene = yield* HtmlScene.make(fixture, { value: "acme", explicitClear: true });
      scene
        .click(clearButton)
        .expect(cleared)
        .toHaveText("1")
        .expect(input)
        .toHaveValue("")
        .expect(clearButton)
        .toBeAbsent();
    }).pipe(Effect.scoped, Effect.runPromise);
    await expect(steps).resolves.toBeUndefined();
  });
});
