import { Component, type Mount, type Renderer, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Types from "effect/Types";

import type { Action } from "./action";

export {
  type Action,
  ActionEnvelope,
  assertActionOwner,
  createSend,
  type Send,
  unwrapAction,
  unwrapActionFor,
} from "./action";

export type HtmlTag = Html.ContainerTag | Html.VoidTag | "style" | "object";
const CONTROLLED_TAGS = {
  value: ["input", "textarea", "select"],
  checked: ["input"],
  selected: ["option"],
  open: ["details", "dialog"],
  modal: ["dialog"],
} as const satisfies Record<string, readonly HtmlTag[]>;
const controlledTagsByProp = new Map<string, readonly string[]>(Rec.toEntries(CONTROLLED_TAGS));

type ControlledProp = keyof typeof CONTROLLED_TAGS;
type ValueAttributeTag = "button" | "data" | "li" | "meter" | "option" | "progress";
type PropTags<Prop extends ControlledProp> =
  | (typeof CONTROLLED_TAGS)[Prop][number]
  | (Prop extends "value" ? ValueAttributeTag : never);

// Keep the unsupported keys in the type so spread props are checked too.
type ControlledProps<Tag extends HtmlTag> = {
  readonly [Prop in ControlledProp]?: Tag extends PropTags<Prop>
    ? (Prop extends "value" ? string : boolean) | undefined
    : never;
};

type DomNode<K extends string> = K extends keyof HTMLElementTagNameMap
  ? HTMLElementTagNameMap[K]
  : HTMLElement;

type TagBuilder<K extends HtmlTag, Msg> = K extends Html.VoidTag
  ? Html.VoidElement<Msg, never, Html.EventsOf<K>, DomNode<K>, K>
  : Html.Element<Msg, never, Html.EventsOf<K>, DomNode<K>, K>;

type EventProps<E, Msg> = {
  readonly [K in keyof E & string as `on${Capitalize<K>}`]?: View.Handler<Msg, E[K]> | undefined;
};

type SchemaTypesOf<M> = {
  readonly [K in keyof M]: M[K] extends Schema.Decoder<infer T> ? T : never;
};

type CustomElementPropAttrs<P> = {
  readonly [K in keyof P]?: P[K] | undefined;
};

type DataAriaAttrs = {
  readonly [K in `data-${string}` | `aria-${string}`]?: string | boolean | number | undefined;
};

type UseResult<B, Msg, R = unknown> =
  B extends Html.VoidElement<Msg, never, infer E, infer Node, infer Tag>
    ? Html.VoidElement<Msg, R, E, Node, Tag>
    : never;

interface CommonHtmlProps<B, Msg, Node, R = unknown> extends DataAriaAttrs {
  readonly class?: Html.ClassToken | ReadonlyArray<Html.ClassToken> | undefined;
  readonly style?: Html.Style | undefined;
  readonly id?: string | undefined;
  readonly key?: string | undefined;
  readonly title?: string | undefined;
  readonly role?: string | undefined;
  readonly type?: string | undefined;
  readonly href?: string | undefined;
  readonly src?: string | undefined;
  readonly alt?: string | undefined;
  readonly height?: string | number | undefined;
  readonly name?: string | undefined;
  readonly lang?: string | undefined;
  readonly for?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly tabIndex?: number | undefined;
  readonly hidden?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onMount?: Mount.Issued<Msg | Component.Noop, R, Node, never> | undefined;
  readonly ref?: Renderer.Ref<Node> | undefined;
  readonly use?: ((builder: B) => UseResult<B, Msg, R>) | undefined;
}

interface ObjectHtmlProps {
  readonly data?: string | undefined;
  readonly width?: string | number | undefined;
  readonly form?: string | undefined;
}

interface StyleHtmlProps {
  readonly media?: string | undefined;
  readonly nonce?: string | undefined;
}

type ExtraTagProps<K extends HtmlTag> = K extends "object"
  ? ObjectHtmlProps
  : K extends "style"
    ? StyleHtmlProps
    : Record<never, never>;

type TagProps<K extends HtmlTag, Msg, R = unknown> = CommonHtmlProps<
  TagBuilder<K, Msg>,
  Msg,
  DomNode<K>,
  R
> &
  ExtraTagProps<K> &
  ControlledProps<K> &
  EventProps<Html.EventsOf<K>, Msg>;

export type IntrinsicTagProps<K extends HtmlTag> = K extends Html.VoidTag
  ? TagProps<K, Action, never> & { readonly children?: never }
  : TagProps<K, Action, never> & { readonly children?: Children };

type TagPropsMap<Msg> = { readonly [K in HtmlTag]: TagProps<K, Msg> };

type BuilderMap<Msg> = { readonly [K in HtmlTag]: TagBuilder<K, Msg> };

interface ModifierRequirements<B, Msg, RM, RU> {
  readonly onMount?: Mount.Issued<unknown, RM, never, never> | undefined;
  readonly use?: ((builder: B) => View.Content<Msg, RU>) | undefined;
}

export type CustomElementProps<
  Msg,
  P extends PropSchemas,
  E extends EventSchemas,
  Tag extends string,
  R = unknown,
> = Omit<
  CommonHtmlProps<
    Html.CustomElement<Msg, never, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>,
    Msg,
    DomNode<Tag>,
    R
  >,
  keyof P
> &
  CustomElementPropAttrs<SchemaTypesOf<P>> & {
    readonly "as-child"?: boolean | undefined;
  } & {
    readonly [Prop in Exclude<ControlledProp, keyof P>]?: never;
  } & EventProps<Omit<Html.Events, keyof E> & SchemaTypesOf<E>, Msg>;

export type CustomElementJsxProps<
  P extends PropSchemas,
  E extends EventSchemas,
  Tag extends string,
> = CustomElementProps<Action, P, E, Tag, never> & {
  readonly children?: Children;
};

export interface CustomElementComponent<
  Tag extends string,
  P extends PropSchemas,
  E extends EventSchemas,
> {
  (
    props: CustomElementJsxProps<P, E, Tag>,
  ): Html.CustomElement<Action, never, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>;
  readonly binding: Html.CustomElementBinding<Tag, P, E>;
}

export function wrapCustomElement<
  Tag extends string,
  P extends PropSchemas,
  E extends EventSchemas,
>(binding: Html.CustomElementBinding<Tag, P, E>): CustomElementComponent<Tag, P, E> {
  const element = (props: CustomElementJsxProps<P, E, Tag>) => comp(binding, props);
  return Object.assign(element, { binding });
}

type ComponentJsxProps<Props, Events, Msg, RF> = View.Child.Options<Props, Events, Msg> & {
  readonly handle: Html.H<Msg>;
  readonly fallback?:
    | ((result: AsyncResult.Failure<never, unknown>) => View.Content<Action, RF>)
    | undefined;
  readonly slots?: Readonly<Record<string, View.Content<Action>>> | undefined;
};

export type Children<R = never> =
  | View.Content<Action, R>
  | undefined
  | null
  | boolean
  | string
  | number
  | readonly Children<R>[];

type PropSchemas = Readonly<Record<string, Schema.Top>>;
type EventSchemas = Readonly<Record<string, Schema.Decoder<unknown>>>;
type CustomTarget = Pick<
  Html.CustomElementBinding<string, PropSchemas, EventSchemas>,
  "tag" | "properties" | "events"
> &
  ((...args: never[]) => unknown);
type ComponentTarget = Component.Any | Component.Headless.Any;

type AttributeNames = Readonly<Partial<Record<string, string>>>;
type ReflectableKey<P, K extends keyof P> = [NonNullable<P[K]>] extends [never]
  ? never
  : NonNullable<P[K]> extends string | number | boolean
    ? K
    : never;
type ScalarProps<T extends CustomTarget> = {
  readonly [K in keyof T["properties"] as ReflectableKey<
    SchemaTypesOf<T["properties"]>,
    K
  >]?: string;
};
export const ReflectedAttributes: unique symbol = Symbol.for(
  "@kvitbit/effect-ui-jsx/ReflectedAttributes",
);

const getReflectedAttributes = (
  target: (...args: never[]) => unknown,
): AttributeNames | undefined => {
  if (!Predicate.hasProperty(target, ReflectedAttributes)) return undefined;
  const attributes = target[ReflectedAttributes];
  if (!Predicate.isObject(attributes)) return undefined;
  const out: Record<string, string | undefined> = {};
  for (const [key, entry] of Rec.toEntries(attributes)) {
    if (entry !== undefined && !Predicate.isString(entry)) return undefined;
    out[key] = entry;
  }
  return out;
};

/** Register the DOM attributes that represent a custom element's initial properties. */
export function reflectCustomAttributes<T extends CustomTarget>({
  binding,
  attributes,
}: {
  readonly binding: T;
  readonly attributes: ScalarProps<NoInfer<T>>;
}): T {
  Object.defineProperty(binding, ReflectedAttributes, {
    value: Object.freeze({ ...attributes }),
    enumerable: false,
    configurable: true,
  });
  return binding;
}

type CompProps<Target, Msg, RF> = Target extends {
  readonly [Component.HeadlessTypeId]: {
    readonly _Props: Types.Invariant<infer Props>;
    readonly _Events: Types.Covariant<infer Events>;
  };
}
  ? ComponentJsxProps<Props, Events, Msg, RF>
  : Target extends {
        readonly [Component.TypeId]: {
          readonly _Props: Types.Invariant<infer Props>;
          readonly _Events: Types.Covariant<infer Events>;
        };
      }
    ? ComponentJsxProps<Props, Events, Msg, RF>
    : never;

type CompReturn<Target, Msg, RV, RF> = Target extends {
  readonly [Component.HeadlessTypeId]: {
    readonly _R: Types.Covariant<infer R>;
    readonly _Sh: Types.Contravariant<infer Sh>;
  };
}
  ? View.Child<Msg, R | Exclude<RV, Sh> | RF>
  : Target extends {
        readonly [Component.TypeId]: {
          readonly _R: Types.Covariant<infer R>;
        };
      }
    ? View.Child<Msg, R | RF>
    : never;

export function frag<R = never>(...children: readonly Children<R>[]): View.Children<Action, R>;
export function frag<const C extends readonly Children<unknown>[]>(
  ...children: C
): View.Children<Action, View.Requirements<C[number]>>;
export function frag(...children: readonly unknown[]): unknown {
  return normalizeChildren(children);
}

export function tag<Tag extends HtmlTag, R = never, RM = never, RU = never>(
  name: Tag,
  props:
    | (TagPropsMap<Action>[NoInfer<Tag>] &
        ModifierRequirements<BuilderMap<Action>[NoInfer<Tag>], Action, RM, RU>)
    | null,
  ...children: Tag extends Html.VoidTag ? readonly [] : readonly Children<R>[]
): Tag extends Html.VoidTag
  ? Html.VoidElement<Action, RM | RU, Html.EventsOf<Tag>, DomNode<Tag>, Tag>
  : Html.Element<Action, RM | RU | R, Html.EventsOf<Tag>, DomNode<Tag>, Tag>;
export function tag<
  Tag extends Exclude<HtmlTag, Html.VoidTag>,
  const C extends readonly Children<unknown>[],
  RM = never,
  RU = never,
>(
  name: Tag,
  props:
    | (TagPropsMap<Action>[NoInfer<Tag>] &
        ModifierRequirements<BuilderMap<Action>[NoInfer<Tag>], Action, RM, RU>)
    | null,
  ...children: C
): Html.Element<
  Action,
  RM | RU | View.Requirements<C[number]>,
  Html.EventsOf<Tag>,
  DomNode<Tag>,
  Tag
>;
export function tag(
  name: string,
  props: RuntimeProps | null,
  ...children: readonly unknown[]
): unknown {
  const base = baseForTag(name);
  if (base === undefined) {
    throw new TypeError(`Unknown @effect/ui HTML tag: <${name}>`);
  }
  return buildHtmlElement(base, props, children);
}

// Handlers dispatch Action envelopes that update boundaries verify and unwrap via unwrapActionFor.
function renderActionsImpl<Msg, R>(
  handle: Html.H<Msg>,
  content: View.Content<Action, R>,
): View.Content<Msg, R>;
function renderActionsImpl<Handle, Content>(_handle: Handle, content: Content): Content {
  return content;
}

export const renderActions: {
  <R>(content: View.Content<Action, R>): <Msg>(handle: Html.H<Msg>) => View.Content<Msg, R>;
  <Msg, R>(handle: Html.H<Msg>, content: View.Content<Action, R>): View.Content<Msg, R>;
} = Fn.dual(2, renderActionsImpl);

type StatefulChildren<T, RV> = T extends {
  readonly [Component.HeadlessTypeId]: {
    readonly _Parts: Types.Covariant<infer Parts>;
  };
}
  ? { readonly children: (parts: Parts) => View.Content<Action, RV> }
  : { readonly children?: never };

type Container<P> = <R>(props: P & { readonly children: Children<R> }) => View.Content<Action, R>;

type ContainerTarget = (...args: never[]) => View.Content<Action, unknown>;
type ContainerProps<T extends ContainerTarget> = "children" extends keyof Parameters<T>[0]
  ? Omit<Parameters<T>[0], "children">
  : never;

type PlainProps<P> = P extends unknown
  ? "children" extends keyof P
    ? P
    : P & { readonly children?: never }
  : never;

// Compiler-emitted JSX runtime helper; callers never invoke comp in pipes.
// @effect-diagnostics-next-line missingPipeableSignature:off
export function comp<
  Tag extends string,
  P extends PropSchemas,
  E extends EventSchemas,
  R = never,
  RM = never,
  RU = never,
>(
  target: Html.CustomElementBinding<Tag, P, E>,
  props: CustomElementProps<Action, NoInfer<P>, NoInfer<E>, NoInfer<Tag>> &
    ModifierRequirements<
      Html.CustomElement<
        Action,
        never,
        SchemaTypesOf<NoInfer<P>>,
        SchemaTypesOf<NoInfer<E>>,
        NoInfer<Tag>
      >,
      Action,
      RM,
      RU
    > & { readonly children?: Children<R> },
): Html.CustomElement<Action, RM | RU | R, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>;
export function comp<
  Tag extends string,
  P extends PropSchemas,
  E extends EventSchemas,
  const C extends Children<unknown>,
  RM = never,
  RU = never,
>(
  target: Html.CustomElementBinding<Tag, P, E>,
  props: CustomElementProps<Action, NoInfer<P>, NoInfer<E>, NoInfer<Tag>> &
    ModifierRequirements<
      Html.CustomElement<
        Action,
        never,
        SchemaTypesOf<NoInfer<P>>,
        SchemaTypesOf<NoInfer<E>>,
        NoInfer<Tag>
      >,
      Action,
      RM,
      RU
    > & { readonly children: C },
): Html.CustomElement<
  Action,
  RM | RU | View.Requirements<C>,
  SchemaTypesOf<P>,
  SchemaTypesOf<E>,
  Tag
>;
export function comp<T extends ComponentTarget, Msg, RV = never, RF = never>(
  target: T,
  props: CompProps<NoInfer<T>, Msg, RF> & StatefulChildren<NoInfer<T>, RV>,
): CompReturn<T, Action, RV, RF>;
export function comp<T extends ContainerTarget, R = never>(
  target: T & Container<ContainerProps<NoInfer<T>>>,
  props: ContainerProps<NoInfer<T>> & { readonly children: Children<R> },
): View.Content<Action, R>;
export function comp<T extends ContainerTarget, const C extends Children<unknown>>(
  target: T & Container<ContainerProps<NoInfer<T>>>,
  props: ContainerProps<NoInfer<T>> & { readonly children: C },
): View.Content<Action, View.Requirements<C>>;
export function comp<T extends ContainerTarget>(
  target: T &
    (<R>(
      props: ContainerProps<NoInfer<T>> & { readonly children?: Children<R> },
    ) => View.Content<Action, R>),
  props: ContainerProps<NoInfer<T>> & { readonly children?: never },
): ReturnType<T> extends View.Content<Action> ? ReturnType<T> : View.Content<Action>;

export function comp<P, R>(
  target: ((props: P) => R) & {
    readonly tag?: never;
    readonly [Component.TypeId]?: never;
    readonly [Component.HeadlessTypeId]?: never;
  },
  props: NoInfer<PlainProps<P>>,
): R;
export function comp<P>(target: (...args: never[]) => unknown, props: P): unknown {
  return invokeComp(target, props);
}

function invokeComp<P>(target: (...args: never[]) => unknown, props: P): unknown {
  if (!Predicate.isObject(props)) return Reflect.apply(target, undefined, [props]);
  if (Component.HeadlessTypeId in target || Component.TypeId in target) {
    const { handle, children, ...rest } = props;
    return Reflect.apply(target, undefined, [handle, splitComponentOptions(rest, [children])]);
  }
  if ("tag" in target && "properties" in target && "events" in target) {
    const base: unknown = Reflect.apply(target, undefined, []);
    if (
      base instanceof Html.VoidElement === false ||
      Predicate.isObject(target.properties) === false ||
      Predicate.isObject(target.events) === false
    ) {
      throw new TypeError("Invalid custom element binding");
    }
    const children = Rec.has(props, "children") ? [Reflect.get(props, "children")] : [];
    return buildHtmlElement(
      base,
      props,
      children,
      target.properties,
      getReflectedAttributes(target),
      Rec.keys(target.events),
    );
  }
  return Reflect.apply(target, undefined, [props]);
}

export type JsxComponent = (props: never) => Children;

export type JsxProps = RuntimeProps;

export function Fragment(props: { readonly children?: Children }): View.Children<Action, never> {
  return "children" in props ? frag(props.children) : frag();
}

// Compiler-emitted JSX runtime helper; callers never invoke renderJsx in pipes.
// @effect-diagnostics-next-line missingPipeableSignature:off
export function renderJsx(
  type: HtmlTag | JsxComponent,
  rawProps: RuntimeProps | null,
  key?: string,
): View.Content<Action>;
export function renderJsx(
  type: string | ((...args: never[]) => unknown),
  rawProps: RuntimeProps | null,
  key?: string,
): unknown {
  const props = key === undefined ? (rawProps ?? {}) : { ...(rawProps ?? {}), key };
  if (Predicate.isString(type)) {
    const base = baseForTag(type);
    if (base === undefined) {
      throw new TypeError(`Unknown @effect/ui HTML tag: <${type}>`);
    }
    const child = Reflect.get(props, "children");
    const children = Rec.has(props, "children") && child !== undefined ? [child] : [];
    return buildHtmlElement(base, props, children);
  }
  return invokeComp(type, props);
}

function normalizeChildren(children: readonly unknown[]): readonly unknown[] {
  return Arr.map(children.flat(Number.POSITIVE_INFINITY), (child) => {
    if (Predicate.isNumber(child)) return String(child);
    return child === true ? false : child;
  });
}

const CHILD_FRAMEWORK_OPTIONS = new Set([
  "key",
  "onEmit",
  "onFailure",
  "fallback",
  "slots",
  "props",
]);
const BUILDER_PROPS: ReadonlySet<string> = new Set([
  "style",
  "id",
  "key",
  "disabled",
  "onMount",
  "ref",
]);

type Builder = (typeof Html.tags)[string];
type RuntimeProps = Builder["props"];
type Entry = readonly [name: string, value: unknown];

const baseForTag = (name: string): Builder | undefined =>
  name === "style" || name === "object" ? new Html.Element(name) : Html.tags[name];

// The typed factory controls the argument for each builder operation. Its
// runtime sees the property name and the corresponding value dynamically.
function applyBuilder(builder: Builder, operation: string, args: ReadonlyArray<unknown>): Builder {
  const method: unknown = Reflect.get(builder, operation);
  if (Predicate.isFunction(method) === false) {
    throw new TypeError(`Invalid HTML builder operation ${operation}`);
  }
  const next: unknown = Reflect.apply(method, builder, args);
  if (next instanceof Html.VoidElement) return next;
  throw new TypeError(`HTML builder operation ${operation} did not return an element`);
}

function setAttribute(builder: Builder, [name, value]: Entry): Builder {
  if (Predicate.isBoolean(value) && !Str.startsWith("aria-")(name)) {
    return builder.attr(name, value ? "" : undefined);
  }
  return builder.attr(name, String(value));
}

function applyHtmlProp(
  builder: Builder,
  [name, value]: Entry,
  eventNames: readonly string[],
): Builder {
  if (value === undefined) return builder;
  if (name === "class") {
    return applyBuilder(builder, name, Arr.isArray(value) ? value : [value]);
  }
  if (BUILDER_PROPS.has(name)) return applyBuilder(builder, name, [value]);
  const tags = controlledTagsByProp.get(name);
  if (tags !== undefined && Arr.contains(tags, builder.tag)) {
    return applyBuilder(builder, name, [value]);
  }
  if (name === "hidden") return value === true ? builder.attr("hidden", "") : builder;
  if (name === "tabIndex") return builder.attr("tabindex", String(value));
  const first = name[2];
  if (first !== undefined && Str.startsWith("on")(name) && first === Str.toUpperCase(first)) {
    const event = Arr.findFirst(
      eventNames,
      (declaredName) => `on${Str.capitalize(declaredName)}` === name,
    );
    const eventName = Option.getOrElse(event, () => Str.toLowerCase(Str.slice(2)(name)));
    return applyBuilder(builder, "on", [eventName, value]);
  }
  return setAttribute(builder, [name, value]);
}

function buildHtmlElement(
  base: Builder,
  rawProps: RuntimeProps | null,
  children: ReadonlyArray<unknown>,
  declaredProps?: RuntimeProps,
  attributes?: AttributeNames,
  eventNames: readonly string[] = [],
): Builder {
  let builder = base;
  const props = rawProps ?? {};
  const use: unknown = Reflect.get(props, "use");
  if (Predicate.isFunction(use)) {
    const changed: unknown = Reflect.apply(use, undefined, [builder]);
    if (changed instanceof Html.VoidElement === false) {
      throw new TypeError("The use prop must return an HTML builder");
    }
    builder = changed;
  }
  for (const [name, value] of Rec.toEntries(props)) {
    if (name === "use" || name === "children" || value === undefined) continue;
    if (declaredProps !== undefined && Rec.has(declaredProps, name)) {
      builder = applyDeclaredProp(builder, [name, value], attributes);
    } else {
      builder = applyHtmlProp(builder, [name, value], eventNames);
    }
  }
  return children.length === 0
    ? builder
    : applyBuilder(builder, "children", normalizeChildren(children));
}

function applyDeclaredProp(
  builder: Builder,
  [name, value]: Entry,
  attributes: AttributeNames | undefined,
): Builder {
  const updated = builder.prop(name, value);
  const attribute =
    attributes !== undefined && Rec.has(attributes, name) ? attributes[name] : undefined;
  if (attribute === undefined) return updated;
  return Predicate.isBoolean(value) || Predicate.isString(value) || Predicate.isNumber(value)
    ? setAttribute(updated, [attribute, value])
    : updated;
}

function splitComponentOptions(rawProps: RuntimeProps, children: ReadonlyArray<unknown>) {
  const options: Array<Entry> = [];
  for (const entry of Rec.toEntries(rawProps)) {
    const [key, value] = entry;
    if (CHILD_FRAMEWORK_OPTIONS.has(key) && value !== undefined) options.push(entry);
  }
  if (children[0] !== undefined) options.push(["view", children[0]]);
  return Rec.fromEntries(options);
}
