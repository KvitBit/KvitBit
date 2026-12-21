import { Mount, UiSchema } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import {
  comp,
  createSend,
  reflectCustomAttributes,
  renderActions,
  tag,
} from "@kvitbit/effect-ui-jsx/runtime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  CartBadge,
  CartProvider,
  filterRef,
  LikeButton,
  MountAnalytics,
  MountFilter,
  Page,
  UiButton,
  UiButtonBinding,
} from "../app";
import { Badge, Card, DemoHeading, LabeledButton } from "../kit";

const Msg = UiSchema.TaggedEnum({
  ClickedOk: {},
  Typed: { value: Schema.String },
});

const send = createSend<typeof Msg.Type>(Symbol("fixture"));

const ForeignMsg = UiSchema.TaggedEnum({
  WrongOne: {},
});

const ForeignMount = Mount.make("ForeignMount", { args: {} }, () =>
  Effect.succeed(ForeignMsg.WrongOne()),
);

const BadView = Html.component({
  name: "BadView",
  model: Schema.Null,
  message: Msg,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    renderActions(
      h,
      <div>
        {/* ERR_WRONG_MSG: lowercase button rejects foreign message */}
        <button type="button" onClick={ForeignMsg.WrongOne()}>
          wrong msg
        </button>

        {/* ERR_NATIVE_CONTROLLED_PROP */}
        <div checked />

        {/* ERR_UNDECLARED_CONTROLLED_PROP */}
        <UiButton value="unbound" />

        {/* ERR_NATIVE_CONTROLLED_SPREAD */}
        <div {...{ id: "forwarded", checked: true }} />

        {/* ERR_UNDECLARED_CONTROLLED_SPREAD */}
        <UiButton {...{ id: "forwarded", value: "unbound" }} />

        {/* ERR_BAD_PAYLOAD: input payload is typed as InputPayload */}
        <input onInput={(e) => send(Msg.Typed({ value: e.notAField }))} />

        {/* biome-ignore lint/correctness/noVoidElementsWithChildren: Intentional TypeScript diagnostic. ERR_VOID_CHILDREN */}
        <input>cannot have children</input>

        {/* ERR_CUSTOM_EL_PROP: UiButton disabled expects boolean */}
        <UiButton disabled="yes">bad prop</UiButton>

        {/* ERR_CUSTOM_EL_MSG: UiButton onAction rejects foreign message */}
        <UiButton onAction={ForeignMsg.WrongOne()}>bad action</UiButton>

        {/* ERR_PLAIN_PROP */}
        <Card title={42} />

        {/* ERR_PLAIN_MISSING_PROP */}
        <Card />

        {/* ERR_HANDLE_ONLY_PROP */}
        <DemoHeading title="unexpected" />

        {/* ERR_PLAIN_MSG */}
        <LabeledButton label="wrong" onClick={ForeignMsg.WrongOne()} />

        {/* ERR_MOUNT_NODE */}
        <button type="button" onMount={MountFilter()} />

        {/* ERR_CUSTOM_MOUNT_NODE */}
        <UiButton onMount={MountFilter()} />

        {/* ERR_MOUNT_MSG */}
        <input onMount={ForeignMount()} />

        {/* ERR_MOUNT_REQUIRES_R: JSX rejects mounts requiring Effect services */}
        <input onMount={MountAnalytics()} />

        {/* ERR_USE_REQUIRES_R: JSX rejects use callbacks requiring Effect services */}
        <input use={(builder) => builder.onMount(MountAnalytics())} />

        {/* ERR_REF_NODE */}
        <button type="button" ref={filterRef} />
      </div>,
    ),
});

// ERR_UNPROVIDED_PROVIDER: CartBadge placed OUTSIDE CartProvider keeps its shared requirement
const MisplacedBadge = Html.component({
  name: "MisplacedBadge",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    renderActions(
      h,
      tag(
        "main",
        null,
        comp(CartBadge, { handle: h }),
        comp(CartProvider, { handle: h, children: () => <p>empty</p> }),
        // ERR_CHILD_PROPS_SEPARATED: component props must live under `props`, separate from child framework options
        comp(LikeButton, { handle: h, label: "Star" }),
      ),
    ),
});

export const badView = () => BadView;

// ERR_MISSING_SERVICE_R: Page requires TrackLike, so Effect.runPromise rejects it without providing TrackLike
export const missingService = () => Effect.runPromise(HtmlServer.renderToHtml(Page, {}));

// ERR_MISPLACED_READER_R: MisplacedBadge still requires CartProvider's shared context
export const misplacedReader = () => Effect.runPromise(HtmlServer.renderToHtml(MisplacedBadge, {}));

export const invalidReflection = reflectCustomAttributes({
  binding: UiButtonBinding,
  attributes: {
    // ERR_UNDECLARED_REFLECTION
    missing: "missing",
  },
});

// ERR_LEAF_CHILDREN
export const invalidLeafChildren = comp(Badge, { label: "Visible", children: "Discarded" });
