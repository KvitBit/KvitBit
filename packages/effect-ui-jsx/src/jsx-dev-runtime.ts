import type { View } from "@effect/ui";
import { type Action, type HtmlTag, type JsxComponent, type JsxProps, renderJsx } from "./runtime";

export type { JSX } from "./jsx-runtime";
export { Fragment } from "./runtime";

// Compiler-emitted dev JSX runtime factory; callers never invoke it in pipes.
// @effect-diagnostics-next-line missingPipeableSignature:off
export function jsxDEV(
  type: HtmlTag | JsxComponent,
  props: JsxProps | null,
  key?: string,
  _isStaticChildren?: boolean,
  _source?: JsxProps,
  _self?: JsxProps,
): View.Content<Action> {
  return renderJsx(type, props, key);
}
