import { HtmlServer } from "@effect/ui/html";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Analytics, Page, TrackLike } from "./app.etsx";

export const renderDemo = Effect.fn("renderDemo")(function* () {
  const tracked: Array<string> = [];
  const AnalyticsLive = Layer.succeed(Analytics, {
    track: Effect.fn("Analytics.track")((event: string) =>
      Effect.sync(() => {
        tracked.push(event);
      }),
    ),
  });
  const Services = TrackLike.layer.pipe(Layer.provideMerge(AnalyticsLive));
  return yield* Effect.gen(function* () {
    const rendered = yield* HtmlServer.renderToHtml(Page, {});
    const play = yield* HtmlPlay.make(Page, {});
    yield* play.type(HtmlLocator.placeholder("Filter"), "hello");
    yield* play.expect(Locator.testId("filter-option")).toHaveAttribute("value", "hello");
    yield* play.click(HtmlLocator.role("button", { name: "Star (0)" }));
    yield* play.expect(HtmlLocator.role("button", { name: "Star (1)" })).toExist();
    yield* play.expect(Locator.testId("summary")).toHaveText("Filter=hello Likes=1");
    yield* play.expect(Locator.testId("cart-badge")).toHaveText("Cart: 2");
    yield* play.click(HtmlLocator.role("button", { name: "Clear filter" }));
    yield* play.expect(Locator.testId("summary")).toHaveText("Filter= Likes=1");
    return { html: rendered.html, tracked };
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(TestHost.layer(), Services)));
});
