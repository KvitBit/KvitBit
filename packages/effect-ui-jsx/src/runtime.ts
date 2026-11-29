import { Component, type Mount, type Renderer, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Types from "effect/Types";

export { type Action, assertActionOwner, createSend, type Send } from "./action";

type HtmlTag = Html.ContainerTag | Html.VoidTag | "style";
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

type UseResult<B, Msg> =
  B extends Html.VoidElement<Msg, never, infer E, infer Node, infer Tag>
    ? Html.VoidElement<Msg, unknown, E, Node, Tag>
    : never;

interface CommonHtmlProps<B, Msg, Node> extends DataAriaAttrs {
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
  readonly onMount?: Mount.Issued<Msg | Component.Noop, unknown, Node, never> | undefined;
  readonly ref?: Renderer.Ref<Node> | undefined;
  readonly use?: ((builder: B) => UseResult<B, Msg>) | undefined;
}

type TagProps<K extends HtmlTag, Msg> = CommonHtmlProps<TagBuilder<K, Msg>, Msg, DomNode<K>> &
  ControlledProps<K> &
  EventProps<Html.EventsOf<K>, Msg>;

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
> = Omit<
  CommonHtmlProps<
    Html.CustomElement<Msg, never, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>,
    Msg,
    DomNode<Tag>
  >,
  keyof P
> &
  CustomElementPropAttrs<SchemaTypesOf<P>> & {
    readonly "as-child"?: boolean | undefined;
  } & {
    readonly [Prop in Exclude<ControlledProp, keyof P>]?: never;
  } & EventProps<Omit<Html.Events, keyof E> & SchemaTypesOf<E>, Msg>;

type NonEmptyProps<P> = [keyof P] extends [never] ? Record<never, never> : P;

type ComponentJsxProps<Props, Events, Msg, RF = never> = NonEmptyProps<Props> &
  Omit<View.Child.Options<Props, Events, Msg>, "props"> & {
    readonly fallback?:
      | ((result: AsyncResult.Failure<never, unknown>) => View.Content<Msg, RF>)
      | undefined;
  };

type NullableIfEmpty<P> = Record<never, never> extends P ? P | null : P;

type ChildReqs<C extends ReadonlyArray<unknown>> = View.Requirements<C[number]>;

type CheckedChildren<C, Msg> =
  NoInfer<C> extends ReadonlyArray<View.Input<Msg, unknown>> ? unknown : never;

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
const reflectedAttributes = new WeakMap<WeakKey, AttributeNames>();

/** Register the DOM attributes that represent a custom element's initial properties. */
export function reflectCustomAttributes<T extends CustomTarget>({
  binding,
  attributes,
}: {
  readonly binding: T;
  readonly attributes: ScalarProps<NoInfer<T>>;
}): T {
  reflectedAttributes.set(binding, attributes);
  return binding;
}

type CompProps<Target, Msg> =
  Target extends Html.CustomElementBinding<
    infer Tag,
    infer P extends PropSchemas,
    infer E extends EventSchemas
  >
    ? CustomElementProps<Msg, P, E, Tag> | null
    : Target extends {
          readonly [Component.HeadlessTypeId]: {
            readonly _Props: Types.Invariant<infer Props>;
            readonly _Events: Types.Covariant<infer Events>;
          };
        }
      ? NullableIfEmpty<ComponentJsxProps<Props, Events, Msg>>
      : Target extends {
            readonly [Component.TypeId]: {
              readonly _Props: Types.Invariant<infer Props>;
              readonly _Events: Types.Covariant<infer Events>;
            };
          }
        ? NullableIfEmpty<ComponentJsxProps<Props, Events, Msg>>
        : never;

type CustomBuilder<Target, Msg> =
  Target extends Html.CustomElementBinding<infer Tag, infer P, infer E>
    ? Html.CustomElement<Msg, never, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>
    : never;

type CompChildren<Target, Msg> = Target extends CustomTarget
  ? ReadonlyArray<View.Input<Msg, unknown>>
  : Target extends {
        readonly [Component.HeadlessTypeId]: {
          readonly _Parts: Types.Covariant<infer Parts>;
        };
      }
    ? readonly [(parts: Parts) => View.Content<Msg, unknown>]
    : Target extends { readonly [Component.TypeId]: unknown }
      ? readonly []
      : never;

type CompReturn<Target, Msg, C extends ReadonlyArray<unknown>, RM> =
  Target extends Html.CustomElementBinding<
    infer Tag,
    infer P extends PropSchemas,
    infer E extends EventSchemas
  >
    ? Html.CustomElement<Msg, RM | ChildReqs<C>, SchemaTypesOf<P>, SchemaTypesOf<E>, Tag>
    : Target extends {
          readonly [Component.HeadlessTypeId]: {
            readonly _R: Types.Covariant<infer R>;
            readonly _Sh: Types.Contravariant<infer Sh>;
          };
        }
      ? C extends readonly [(parts: never) => View.Content<Msg, infer RV>]
        ? View.Child<Msg, R | Exclude<RV, Sh>>
        : View.Child<Msg, R>
      : Target extends {
            readonly [Component.TypeId]: {
              readonly _R: Types.Covariant<infer R>;
            };
          }
        ? View.Child<Msg, R>
        : never;

/**
 * The factory selects a component's callable signature before checking its
 * props and children, so diagnostics point at the offending JSX expression.
 */
export interface EffectUiJsx<Msg> {
  readonly h: Html.H<Msg>;

  readonly frag: <const C extends ReadonlyArray<View.Input<Msg, unknown>>>(
    ...children: C
  ) => View.Children<Msg, ChildReqs<C>>;

  readonly tag: {
    <
      Tag extends Exclude<HtmlTag, Html.VoidTag>,
      Child extends View.Children<Msg, unknown>[number],
      RM = never,
      RU = never,
    >(
      tag: Tag,
      props:
        | (TagPropsMap<Msg>[NoInfer<Tag>] &
            ModifierRequirements<BuilderMap<Msg>[NoInfer<Tag>], Msg, RM, RU>)
        | null,
      child: ReadonlyArray<Child>,
    ): Html.Element<Msg, RM | RU | View.Requirements<Child>, Html.EventsOf<Tag>, DomNode<Tag>, Tag>;
    <Tag extends HtmlTag, const C extends ReadonlyArray<unknown>, RM = never, RU = never>(
      tag: Tag,
      props:
        | (TagPropsMap<Msg>[NoInfer<Tag>] &
            ModifierRequirements<BuilderMap<Msg>[NoInfer<Tag>], Msg, RM, RU>)
        | null,
      ...children: C & CheckedChildren<C, Msg> & (Tag extends Html.VoidTag ? readonly [] : unknown)
    ): Tag extends Html.VoidTag
      ? Html.VoidElement<Msg, RM | RU, Html.EventsOf<Tag>, DomNode<Tag>, Tag>
      : Html.Element<Msg, RM | RU | ChildReqs<C>, Html.EventsOf<Tag>, DomNode<Tag>, Tag>;
  };

  readonly comp: {
    <Target extends CustomTarget>(
      target: Target,
    ): <const C extends ReadonlyArray<unknown>, RM = never, RU = never>(
      h: Html.H<Msg>,
      props: CompProps<NoInfer<Target>, Msg> &
        (ModifierRequirements<CustomBuilder<NoInfer<Target>, Msg>, Msg, RM, RU> | null),
      ...children: C & CheckedChildren<C, Msg>
    ) => CompReturn<Target, Msg, C, RM | RU>;

    <Target extends ComponentTarget>(
      target: Target,
    ): <const C extends CompChildren<NoInfer<Target>, Msg> = never>(
      h: Html.H<Msg>,
      props: CompProps<NoInfer<Target>, Msg>,
      ...children: C
    ) => CompReturn<Target, Msg, C, never>;

    // JSX always passes a props object. Handle-only helpers accept only the empty object.
    <Target extends (h: Html.H<Msg>, ...args: never[]) => View.Content<Msg, unknown>>(
      target: Target,
    ): Parameters<Target>["length"] extends 1
      ? (
          h: Html.H<Msg>,
          props: Record<string, never>,
        ) => View.Content<Msg, View.Requirements<ReturnType<Target>>>
      : Target;
  };
}

const RESERVED_CHILD_PROPS = new Set(["key", "onEmit", "onFailure", "fallback", "slots"]);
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
  return builder.attr(
    name,
    Predicate.isBoolean(value) && !Str.startsWith("aria-")(name)
      ? value
        ? ""
        : undefined
      : String(value),
  );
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
  return children.length === 0 ? builder : applyBuilder(builder, "children", children);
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
  const own: Array<Entry> = [];
  const options: Array<Entry> = [];
  for (const entry of Rec.toEntries(rawProps)) {
    const [key, value] = entry;
    if (RESERVED_CHILD_PROPS.has(key) === false) own.push(entry);
    else if (value !== undefined) options.push(entry);
  }
  if (own.length > 0) options.push(["props", Rec.fromEntries(own)]);
  if (children[0] !== undefined) options.push(["view", children[0]]);
  return Rec.fromEntries(options);
}

export function createJsx<Msg>(h: Html.H<Msg>): EffectUiJsx<Msg>;
export function createJsx<Msg>(h: Html.H<Msg>): unknown {
  const frag = (...children: ReadonlyArray<unknown>) => children.flat(Number.POSITIVE_INFINITY);

  const tag = (name: string, props: RuntimeProps | null, ...children: ReadonlyArray<unknown>) => {
    const base = name === "style" ? new Html.Element("style") : Html.tags[name];
    if (base === undefined) {
      throw new TypeError(`Unknown @effect/ui HTML tag: <${name}>`);
    }
    return buildHtmlElement(base, props, children);
  };

  const comp = (target: (scope: Html.H<Msg>, ...args: never[]) => unknown) => {
    if (Predicate.isFunction(target) === false) {
      throw new TypeError(`Unsupported JSX component target: ${String(target)}`);
    }
    if (Component.HeadlessTypeId in target || Component.TypeId in target) {
      return (scope: Html.H<Msg>, props: RuntimeProps, ...children: ReadonlyArray<unknown>) => {
        const child: unknown = Reflect.apply(target, undefined, [
          scope,
          splitComponentOptions(props, children),
        ]);
        return child;
      };
    }
    if ("tag" in target && "properties" in target && "events" in target) {
      const declaredProps = target.properties;
      const events = target.events;
      const attributes = reflectedAttributes.get(target);
      return (scope: Html.H<Msg>, props: RuntimeProps, ...children: ReadonlyArray<unknown>) => {
        const base = target(scope);
        if (
          base instanceof Html.VoidElement === false ||
          Predicate.isObject(declaredProps) === false ||
          Predicate.isObject(events) === false
        ) {
          throw new TypeError("Invalid custom element binding");
        }
        return buildHtmlElement(base, props, children, declaredProps, attributes, Rec.keys(events));
      };
    }
    return target;
  };

  return { h, frag, tag, comp };
}
