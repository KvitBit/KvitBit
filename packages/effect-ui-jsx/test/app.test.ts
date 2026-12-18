import { expect, test } from "bun:test";
import { ReflectedAttributes, unwrapAction } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  _assertPageRequirements,
  collectChildShapes,
  filterRef,
  keyedElements,
  LikeButton,
  Page,
  UiSeparatorBinding,
  wrappedText,
} from "./app";
import { renderDemo } from "./render";

test("loads .tsx directly and renders and interacts with Effect UI", async () => {
  expect(_assertPageRequirements).toBeTrue();
  const { html, tracked } = await Effect.runPromise(renderDemo());
  expect(html).toContain("Effect UI + Standard TSX");
  expect(html).toContain(
    '<style id="demo-theme" media="screen">.page > span { color: inherit; }</style>',
  );
  expect(html).toContain(
    '<object data="/preview/doc.pdf" type="application/pdf" width="320" height="240"><span>PDF fallback</span></object>',
  );
  expect(html).toContain('<span data-testid="reserved-props">prop-key:prop-fallback</span>');
  expect(html).toContain('<section aria-label="Favorites">');
  expect(html).toContain("Star (0)");
  expect(html).toContain('<span data-tone="strong">Favorite item</span>');
  expect(html).toContain("Cart: 2");
  expect(html).toContain('<option data-testid="filter-option" value="all">Current filter</option>');
  expect(html).toContain('<ui-select value="all"></ui-select>');
  expect(html).toContain('<ui-select data-testid="unset-select"></ui-select>');
  expect(html).toContain('<ui-separator orientation="vertical" decorative aria-hidden="true">');
  expect(html).toContain('<ui-separator orientation="horizontal" aria-hidden="false">');
  expect(tracked).toEqual(["like:Star"]);
});

test("preserves custom-element properties alongside their reflected attributes", () => {
  const page = Page.view({ filter: "", lastLikeCount: 0 }, {});
  if (page._tag !== "Element") throw new Error("Expected Page to render an element");
  const elements = Arr.filter(page.children, (node) => node._tag === "Element");
  const separators = Arr.filter(elements, (node) => node.tag === "ui-separator");
  expect(separators).toMatchObject([
    {
      elementKey: "sep-v",
      props: { orientation: "vertical", decorative: true },
      attrs: { orientation: "vertical", decorative: "", "aria-hidden": "true" },
    },
    {
      elementKey: "sep-h",
      props: { orientation: "horizontal", decorative: false },
      attrs: { orientation: "horizontal", "aria-hidden": "false" },
    },
  ]);
  expect(separators[1]?.attrs).not.toHaveProperty("decorative");
  expect(Reflect.get(UiSeparatorBinding, ReflectedAttributes)).toEqual({
    orientation: "orientation",
    decorative: "decorative",
  });
});

test("re-merges JSX key argument back into element and custom-element builders", () => {
  expect(keyedElements.intrinsic).toMatchObject({ tag: "li", elementKey: "row-1" });
  expect(keyedElements.custom).toMatchObject({
    tag: "ui-separator",
    elementKey: "sep-key",
  });
  expect(wrappedText).toMatchObject({ _tag: "Text", text: "Visible" });
});

test("registers custom events under their declared case-sensitive names", () => {
  const view = LikeButton.view({ likes: 0 }, { label: "Star" });
  if (view._tag !== "Element") throw new Error("Expected LikeButton to render an element");
  for (const event of ["action", "valueChanged"]) {
    const handler = view.handlers[event];
    if (!Predicate.isFunction(handler)) throw new Error(`Missing callback for ${event}`);
    expect(unwrapAction(handler({}))).toMatchObject({ _tag: "ClickedLike" });
  }
});

test("forwards refs and issued mounts to Effect UI nodes", () => {
  const page = Page.view({ filter: "", lastLikeCount: 0 }, {});
  expect(page._tag).toBe("Element");
  if (page._tag !== "Element") throw new Error("Expected Page to render an element");
  const input = Arr.findFirst(page.children, (node) =>
    node._tag === "Element" && node.tag === "input" ? Option.some(node) : Option.none(),
  ).pipe(Option.getOrUndefined);
  expect(input?.refKey).toBe(filterRef.key);
  expect(input?.mount?.name).toBe("MountAnalytics");

  const likeButton = LikeButton.view({ likes: 0 }, { label: "Star" });
  expect(likeButton).toMatchObject({
    _tag: "Element",
    tag: "ui-button",
    mount: { name: "MountLike" },
  });
});

test("component props preserve JSX child arity and fragments flatten nested input", () => {
  const childShapes = collectChildShapes();
  expect(childShapes.absent).toEqual({});
  expect(childShapes.single).toEqual({ children: 0 });
  expect(childShapes.many).toEqual({ children: [false, null, [["nested"], true]] });
  expect<unknown>(childShapes.fragment).toEqual([false, null, "nested", "0", false]);
});
