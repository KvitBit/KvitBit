import type { View } from "@effect/ui";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";

export type Markup<R = never> = View.Content<Action, R>;

const withAttributesImpl = <Node>(
  element: Node,
  decorate: ReadonlyArray<(element: NoInfer<Node>) => NoInfer<Node>>,
): Node => Arr.reduce(decorate, element, (node, apply) => apply(node));

export const withAttributes: {
  <Node>(
    decorate: ReadonlyArray<(element: NoInfer<Node>) => NoInfer<Node>>,
  ): (element: Node) => Node;
  <Node>(element: Node, decorate: ReadonlyArray<(element: NoInfer<Node>) => NoInfer<Node>>): Node;
} = Fn.dual(2, withAttributesImpl);

export const svgImage = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;
