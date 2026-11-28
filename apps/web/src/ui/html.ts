// @effect-diagnostics missingPipeableSignature:off
import type { View } from "@effect/ui";
import * as Arr from "effect/Array";

export type Markup<Message = never, Requirements = never> = View.Content<Message, Requirements>;

export const withAttributes = <Node>(
  element: Node,
  decorate: ReadonlyArray<(element: NoInfer<Node>) => NoInfer<Node>>,
): Node => Arr.reduce(decorate, element, (node, apply) => apply(node));

export const svgImage = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;
