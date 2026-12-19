import type { View } from "@effect/ui";
import {
  type Action,
  type Children,
  frag,
  type HtmlTag,
  type IntrinsicTagProps,
  type JsxComponent,
  type JsxProps,
  renderJsx,
} from "./runtime";

export function Fragment(props: { readonly children?: Children }): View.Children<Action, never> {
  return "children" in props ? frag(props.children) : frag();
}

// Compiler-emitted JSX runtime factories; callers never invoke them in pipes.
// @effect-diagnostics-next-line missingPipeableSignature:off
export function jsx(
  type: HtmlTag | JsxComponent,
  props: JsxProps | null,
  key?: string,
): View.Content<Action> {
  return renderJsx(type, props, key);
}

// @effect-diagnostics-next-line missingPipeableSignature:off
export function jsxs(
  type: HtmlTag | JsxComponent,
  props: JsxProps | null,
  key?: string,
): View.Content<Action> {
  return renderJsx(type, props, key);
}

// biome-ignore lint/style/noNamespace: TypeScript resolves automatic JSX types from the JSX namespace.
export namespace JSX {
  export type Element = View.Content<Action>;
  export type ElementType = keyof IntrinsicElements | JsxComponent;
  export type IntrinsicElements = {
    readonly [K in HtmlTag]: IntrinsicTagProps<K>;
  };
  export interface ElementChildrenAttribute {
    readonly children: Record<never, never>;
  }
}
