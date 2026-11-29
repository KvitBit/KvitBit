// @effect-diagnostics missingPipeableSignature:off
import type { View } from "@effect/ui";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";

export type Markup<R = never> = View.Content<Action, R>;

export const withAttributes = <Node>(
  element: Node,
  decorate: ReadonlyArray<(element: NoInfer<Node>) => NoInfer<Node>>,
): Node => Arr.reduce(decorate, element, (node, apply) => apply(node));

export const svgImage = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;
