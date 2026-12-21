/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Command, Component, Mount, UiSchema, View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import {
  type Children,
  comp,
  createSend,
  frag,
  reflectCustomAttributes,
  renderActions,
  tag,
  unwrapActionFor,
  wrapCustomElement,
} from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Badge, Card, DemoHeading, LabeledButton } from "./kit";

// 1. Effect service + Command.Service (to prove `R` propagates through programmatic comp/tag calls)
export class Analytics extends Context.Service<
  Analytics,
  { readonly track: (event: string) => Effect.Effect<void> }
>()("@kvitbit/effect-ui-jsx/test/app/Analytics") {}

const LikeMessage = UiSchema.TaggedEnum({
  ClickedLike: {},
  CompletedTrack: {},
});

const likeOwner = Symbol("like");
const sendLike = createSend<typeof LikeMessage.Type>(likeOwner);

const LikeEvents = UiSchema.TaggedEnum({
  Liked: { count: Schema.Finite },
});

export class TrackLike extends Command.Service<TrackLike>()(
  "@kvitbit/effect-ui-jsx/test/app/TrackLike",
  {
    args: { label: Schema.String },
    success: Schema.suspend(() => LikeMessage),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const analytics = yield* Analytics;
      return ({ label }) =>
        analytics.track(`like:${label}`).pipe(Effect.as(LikeMessage.CompletedTrack()));
    }),
  );
}

// 2. Custom elements (same pattern as apps/web/src/ui/sdk.ts)
export const UiButtonBinding = Html.customElement({
  tag: "ui-button",
  properties: {
    disabled: Schema.Boolean,
  },
  events: {
    action: Schema.Struct({}),
    valueChanged: Schema.Struct({}),
  },
});

export const UiButton = wrapCustomElement(UiButtonBinding);

export const UiSeparatorBinding = reflectCustomAttributes({
  binding: Html.customElement({
    tag: "ui-separator",
    properties: {
      orientation: Schema.Literals(["horizontal", "vertical"]),
      decorative: Schema.Boolean,
    },
  }),
  attributes: { orientation: "orientation", decorative: "decorative" },
});

const UiSeparator = wrapCustomElement(UiSeparatorBinding);

const UiSelect = wrapCustomElement(
  reflectCustomAttributes({
    binding: Html.customElement({
      tag: "ui-select",
      properties: { value: Schema.NullOr(Schema.String) },
    }),
    attributes: { value: "value" },
  }),
);

const MountLike = Mount.make("MountLike", { args: {} }, (_node: HTMLElement) =>
  Effect.succeed(Component.noop),
);

export const MountAnalytics = Mount.make(
  "MountAnalytics",
  { args: {} },
  (_node: HTMLInputElement) =>
    Effect.flatMap(Analytics, (analytics) => analytics.track("mount:filter")).pipe(
      Effect.as(Component.noop),
    ),
);

// 3. Child component with required `TrackLike` service + `UiButton` custom element
// @effect-diagnostics-next-line missingPipeableSignature:off
export const LikeButton = Html.component({
  name: "LikeButton",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Struct({ likes: Schema.Finite }),
  message: LikeMessage,
  events: LikeEvents,
}).make({
  init: () => ({ likes: 0 }),
  update: ($, raw) => {
    const message = unwrapActionFor(likeOwner, raw);
    switch (message._tag) {
      case "ClickedLike": {
        const next = $.model.likes + 1;
        return $.set({ likes: next })
          .emit(LikeEvents.Liked({ count: next }))
          .run(TrackLike.make({ label: $.props.label }));
      }
      case "CompletedTrack":
        return $.model;
    }
  },
  view: (h, model) =>
    renderActions(
      h,
      <UiButton
        disabled={false}
        onAction={sendLike(LikeMessage.ClickedLike())}
        onValueChanged={sendLike(LikeMessage.ClickedLike())}
        onMount={MountLike()}
      >
        <button
          class={["btn", model.likes > 0 && "btn-liked"]}
          type="button"
          onClick={sendLike(LikeMessage.ClickedLike())}
        >
          {`${h.props.label} (${model.likes})`}
        </button>
      </UiButton>,
    ),
});

// 4. Shared-state Provider + Reader (via programmatic `comp` where `R` / `reads` / `shares` flow)
const CartMessage = UiSchema.TaggedEnum({
  RequestedAdd: {},
});

// @effect-diagnostics-next-line missingPipeableSignature:off
export const CartProvider = Html.component({
  name: "CartProvider",
  model: Schema.Struct({ items: Schema.Finite }),
  message: CartMessage,
  shares: {
    value: ({ model }) => ({ items: model.items }),
    receives: ["RequestedAdd"],
  },
}).make({
  init: () => ({ items: 2 }),
  update: {
    RequestedAdd: ($) => $.evolve({ items: $.model.items + 1 }),
  },
});

// @effect-diagnostics-next-line missingPipeableSignature:off
export const CartBadge = Html.component({
  name: "CartBadge",
  model: Schema.Null,
  message: Schema.Never,
  reads: { cart: CartProvider },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    renderActions(h, <span data-testid="cart-badge">{`Cart: ${h.reads.cart.items}`}</span>),
});

// 5. Parent Page combining standard .tsx JSX (R = never) with programmatic comp/tag for R-carrying children
const PageMessage = UiSchema.TaggedEnum({
  UpdatedFilter: { value: Schema.String },
  NotedLike: { count: Schema.Finite },
});

const pageOwner = Symbol("page");
const sendPage = createSend<typeof PageMessage.Type>(pageOwner);

// Child component whose own props intentionally use reserved child framework option names.
const ReservedPropChild = Html.component({
  name: "ReservedPropChild",
  props: Schema.Struct({ key: Schema.String, fallback: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    renderActions(
      h,
      <span data-testid="reserved-props">{`${h.props.key}:${h.props.fallback}`}</span>,
    ),
});

export const filterRef = Html.ref("filter", "input");
export const MountFilter = Mount.make("MountFilter", { args: {} }, (_node: HTMLInputElement) =>
  Effect.succeed(Component.noop),
);

// @effect-diagnostics-next-line missingPipeableSignature:off
export const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ filter: Schema.String, lastLikeCount: Schema.Finite }),
  message: PageMessage,
}).make({
  init: () => ({ filter: "", lastLikeCount: 0 }),
  update: ($, raw) => {
    const message = unwrapActionFor(pageOwner, raw);
    switch (message._tag) {
      case "UpdatedFilter":
        return $.evolve({ filter: message.value });
      case "NotedLike":
        return $.evolve({ lastLikeCount: message.count });
    }
  },
  view: (h, model) => {
    const favorite = frag(
      comp(LikeButton, {
        handle: h,
        props: { label: "Star" },
        onEmit: { Liked: ({ count }) => PageMessage.NotedLike({ count }) },
      }),
      <Badge label="Favorite item" tone="strong" />,
    );
    return renderActions(
      h,
      tag(
        "main",
        { class: "page bg-emerald-700 gap-3.5" },
        <style id="demo-theme" media="screen">
          {".page > span { color: inherit; }"}
        </style>,
        <object data="/preview/doc.pdf" type="application/pdf" width={320} height={240}>
          <span>PDF fallback</span>
        </object>,
        <DemoHeading />,
        tag("input", {
          type: "text",
          placeholder: "Filter",
          value: model.filter,
          onMount: MountAnalytics(),
          ref: filterRef,
          onInput: (e) => sendPage(PageMessage.UpdatedFilter({ value: e.value })),
        }),
        <select aria-label="Filter options">
          {Arr.map([model.filter || "all"], (value) => (
            <option key={value} data-testid="filter-option" {...{ value }}>
              Current filter
            </option>
          ))}
        </select>,
        <UiSelect {...{ value: model.filter || "all" }} />,
        <UiSelect value={null} data-testid="unset-select" />,
        Card({ title: "Favorites", children: favorite }),
        <UiSeparator key="sep-v" orientation="vertical" decorative aria-hidden />,
        <UiSeparator key="sep-h" orientation="horizontal" decorative={false} aria-hidden={false} />,
        <LabeledButton
          label="Clear filter"
          onClick={sendPage(PageMessage.UpdatedFilter({ value: "" }))}
        />,
        comp(CartProvider, {
          handle: h,
          children: () => tag("aside", null, comp(CartBadge, { handle: h })),
        }),
        comp(ReservedPropChild, {
          handle: h,
          key: "child-instance-key",
          props: { key: "prop-key", fallback: "prop-fallback" },
        }),
        <p data-testid="summary">{`Filter=${model.filter} Likes=${model.lastLikeCount}`}</p>,
      ),
    );
  },
});

// Compile-time check: Page's requirements include TrackLike and Analytics, and CartProvider's share was satisfied.
type PageReq = typeof Page extends {
  readonly [Component.TypeId]: { readonly _R: (_: never) => infer R };
}
  ? R
  : never;
export const _assertPageRequirements: [PageReq] extends [TrackLike | Analytics]
  ? [TrackLike | Analytics] extends [PageReq]
    ? true
    : never
  : never = true;

class OTHER extends Context.Service<OTHER, { readonly ok: boolean }>()(
  "@kvitbit/effect-ui-jsx/test/app/OTHER",
) {}
const OtherMount = Mount.make("OtherMount", { args: {} }, () => Effect.as(OTHER, Component.noop));

const MappedChildren = Html.component({
  name: "MappedChildren",
  model: Schema.Array(Schema.String),
  message: PageMessage,
}).make({
  init: () => ["First", "Second"],
  update: {
    UpdatedFilter: ($) => $.model,
    NotedLike: ($) => $.model,
  },
  view: (h, labels) =>
    renderActions(
      h,
      tag(
        "div",
        null,
        Arr.map(labels, (label) =>
          comp(LikeButton, {
            handle: h,
            props: { label },
            fallback: () => tag("span", { onMount: OtherMount() }),
          }),
        ),
      ),
    ),
});

type MappedRequirements = typeof MappedChildren extends {
  readonly [Component.TypeId]: { readonly _R: (_: never) => infer R };
}
  ? R
  : never;
type IsAny<T> = 0 extends 1 & T ? true : false;
const _assertMappedRequirements: IsAny<MappedRequirements> extends true
  ? never
  : [MappedRequirements] extends [TrackLike | OTHER]
    ? [TrackLike | OTHER] extends [MappedRequirements]
      ? true
      : never
    : never = true;

const recordedChildCases: Array<{ readonly children?: Children }> = [];
const RecordChildren = (props: { readonly children?: Children }) => {
  recordedChildCases.push(props);
  return <span />;
};

export const collectChildCases = () => {
  recordedChildCases.length = 0;
  const _a = <RecordChildren />;
  const _b = <RecordChildren>{0}</RecordChildren>;
  const _c = (
    <RecordChildren>
      {false}
      {null}
      {[["nested"], true]}
    </RecordChildren>
  );
  const fragment = (
    <>
      {false}
      {null}
      {[["nested"], 0, true]}
    </>
  );
  return {
    absent: recordedChildCases[0],
    single: recordedChildCases[1],
    many: recordedChildCases[2],
    fragment,
    rendered: [_a, _b, _c],
  };
};

const mixedRequirements = tag(
  "div",
  null,
  tag("input", { onMount: MountAnalytics() }),
  tag("span", { onMount: OtherMount() }),
);
const wrappedRequirements = comp(Card, { title: "Services", children: mixedRequirements });
const siblingRequirements = comp(Card, {
  title: "Services",
  children: [tag("input", { onMount: MountAnalytics() }), tag("span", { onMount: OtherMount() })],
});
type MixedRequirements = View.Requirements<typeof wrappedRequirements>;
const _assertMixedRequirements: IsAny<MixedRequirements> extends true
  ? never
  : [MixedRequirements] extends [Analytics | OTHER]
    ? [Analytics | OTHER] extends [MixedRequirements]
      ? true
      : never
    : never = true;

type SiblingRequirements = View.Requirements<typeof siblingRequirements>;
const _assertSiblingRequirements: IsAny<SiblingRequirements> extends true
  ? never
  : [SiblingRequirements] extends [Analytics | OTHER]
    ? [Analytics | OTHER] extends [SiblingRequirements]
      ? true
      : never
    : never = true;

const emptyFragment = <></>;
const textFragment = <>text</>;
const emptyCard = <Card title="Empty" />;
const textCard = <Card title="Text">text</Card>;

const serviceFreeChildren: readonly View.Input<import("@kvitbit/effect-ui-jsx/runtime").Action>[] =
  [emptyFragment, textFragment, emptyCard, textCard];

const Choice = (
  props:
    | { readonly kind: "text"; readonly children: string }
    | { readonly kind: "empty"; readonly label: string },
) => <span>{props.kind === "text" ? props.children : props.label}</span>;

const unionChoices = [<Choice kind="text">Visible</Choice>, <Choice kind="empty" label="Empty" />];

const TextWrapper = (props: { readonly text: string; readonly children?: string }) =>
  View.text(props.children ?? props.text);

export const wrappedText = <TextWrapper text="Visible" />;

export const keyedElements = {
  intrinsic: <li key="row-1">First</li>,
  custom: <UiSeparator key="sep-key" orientation="vertical" />,
};

((
  _?: readonly [
    typeof _assertMappedRequirements,
    typeof _assertMixedRequirements,
    typeof _assertSiblingRequirements,
    typeof serviceFreeChildren,
    typeof unionChoices,
  ],
) => undefined)([
  _assertMappedRequirements,
  _assertMixedRequirements,
  _assertSiblingRequirements,
  serviceFreeChildren,
  unionChoices,
]);
