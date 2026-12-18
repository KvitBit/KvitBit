import { expect, test } from "bun:test";
import { ActionEnvelope, tag } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { definePage, RouteCases } from "../../src/app/page";
import { ctxFor, testRunApi, WS } from "../support";

const Message = Schema.Struct({ value: Schema.Finite });
const Page = definePage("ActionOwnershipTest", {
  Route: RouteCases.Landing,
  Model: Schema.Finite,
  Message,
  init: () => ({ model: 0 }),
  update: (model, message) => ({ model: model + message.value }),
  view: (_, __, send) => tag("button", { onClick: send({ value: 2 }) }),
  title: () => "Action ownership",
});

const ForeignPage = definePage("ForeignActionOwnershipTest", {
  Route: RouteCases.Landing,
  Model: Schema.Finite,
  Message,
  init: () => ({ model: 0 }),
  update: (model, message) => ({ model: model + message.value }),
  view: (_, __, send) => tag("button", { onClick: send({ value: 3 }) }),
  title: () => "Foreign action ownership",
});

test("page updates unwrap same-owner action envelopes, accept command messages, and reject foreign envelopes", () => {
  const ctx = ctxFor({ route: { _tag: "Landing" } });
  const view = Page.view(0, ctx);
  const foreignView = ForeignPage.view(0, ctx);
  if (view._tag !== "Element" || foreignView._tag !== "Element") {
    throw new Error("Expected a button");
  }

  const sameOwner = view.handlers[String("click")];
  const foreignOwner = foreignView.handlers[String("click")];
  if (
    sameOwner === undefined ||
    Predicate.isFunction(sameOwner) ||
    foreignOwner === undefined ||
    Predicate.isFunction(foreignOwner)
  ) {
    throw new Error("Expected static click action envelopes");
  }
  expect(Reflect.get(sameOwner, ActionEnvelope)).toBe(true);
  expect(Page.update(0, sameOwner, ctx).model).toBe(2);
  expect(Page.update(0, { value: 5 }, ctx).model).toBe(5);
  expect(() => Page.update(0, foreignOwner, ctx)).toThrow(
    "Action belongs to a different component",
  );
});

test("definePage wires onRouteChange into a keyed page-route-change subscription", async () => {
  const RouteMsg = Schema.Struct({ section: Schema.String });
  const RoutedPage = definePage("RouteChangeTest", {
    Route: Schema.Union([RouteCases.Settings, RouteCases.More]),
    Model: Schema.String,
    Message: RouteMsg,
    init: (route) => ({ model: route._tag === "Settings" ? route.section : "more" }),
    update: (_, msg) => ({ model: msg.section }),
    onRouteChange: (route) =>
      route._tag === "Settings"
        ? { key: route.section, message: { section: route.section } }
        : null,
    view: () => tag("div", null),
    title: () => "Route change",
  });

  const branding = ctxFor({ route: { _tag: "Settings", ws: WS, section: "branding" } });
  const numbering = ctxFor({ route: { _tag: "Settings", ws: WS, section: "numbering" } });
  const more = ctxFor({ route: { _tag: "More", ws: WS } });

  const [subA] = RoutedPage.subscriptions?.("branding", branding) ?? [];
  const [subB] = RoutedPage.subscriptions?.("branding", numbering) ?? [];
  expect(subA?.name).toBe("page-route-change");
  expect(subB?.name).toBe("page-route-change");
  expect(subA?.key).not.toBe(subB?.key);
  if (subB === undefined) throw new Error("Expected route change subscription");
  const emitted = await subB.stream.pipe(
    Stream.runCollect,
    Effect.provide(testRunApi()),
    Effect.runPromise,
  );
  expect(Arr.fromIterable(emitted)).toEqual([{ section: "numbering" }]);
  expect(RoutedPage.subscriptions?.("more", more) ?? []).toEqual([]);
});
