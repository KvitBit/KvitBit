import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Badge } from "../../src/ui/kit.etsx";

const Model = Schema.Struct({ clearable: Schema.Boolean });
const Message = Schema.TaggedStruct("Cleared", {});

const fixture = Html.component({
  name: "BadgeFixture",
  props: Model,
  model: Model,
  message: Message,
}).make({
  init: ($) => $.set($.props),
  update: ($) => $.set($.model),
  view: (h, model) => {
    const send = createSend<typeof Message.Type>(Symbol("test"));
    return renderActions(
      h,
      Badge({
        label: "This document",
        tone: "proforma",
        onClear: model.clearable ? send(Message.make({})) : undefined,
        clearLabel: "Reset to default",
      }),
    );
  },
});

const render = (clearable: boolean) =>
  Effect.runPromise(HtmlServer.renderToHtml(fixture, { clearable })).then((r) => r.html);

describe("Badge", () => {
  test("renders a labelled reset chip only when clearable", async () => {
    const plain = await render(false);
    expect(plain).toContain(">This document<");
    expect(plain).not.toContain("<button");

    const clearable = await render(true);
    expect(clearable).toContain(">This document<");
    expect(clearable).toContain('aria-label="Reset to default"');
  });
});
