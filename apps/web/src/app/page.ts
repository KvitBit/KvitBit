import { Head, Subscription } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { UserId, WorkspaceSummary } from "@kvitbit/domain";
import {
  createSend,
  renderActions,
  type Send,
  unwrapActionFor,
} from "@kvitbit/effect-ui-jsx/runtime";
import { ViewModels } from "@kvitbit/ui-port";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import type { Markup } from "../ui/html";
import type { PageServices } from "./api";
import type { PageCommand } from "./commands";
import { InitialPageData } from "./initial-data";
import { Intent } from "./intent";
import { Locale, Prefs } from "./prefs";
import { SessionState } from "./session";

const Route = ViewModels.Route.pipe(Schema.toTaggedUnion("_tag"));
export const RouteCases = Route.cases;
export type Route = ViewModels.Route;

export const PageContext = Schema.Struct({
  route: ViewModels.Route,
  path: Schema.String,
  today: Schema.String,
  prefs: Prefs,
  locale: Locale,
  session: SessionState,
  workspace: Schema.NullOr(WorkspaceSummary),
  initialData: InitialPageData.pipe(Schema.NullOr, Schema.optionalKey),
});
export type PageContext = typeof PageContext.Type;

const decodeSessionUserId = Schema.decodeUnknownOption(UserId);

const memberCan =
  (check: (caller: Parameters<typeof ViewModels.canManageWorkspaceSettings>[0]) => boolean) =>
  ({ workspace, session, locale }: PageContext): boolean => {
    if (workspace === null || session._tag !== "SignedIn") return false;
    const userId = decodeSessionUserId(session.user.id);
    return (
      Option.isSome(userId) &&
      check({
        _tag: "Member",
        userId: userId.value,
        workspaceId: workspace.id,
        role: workspace.role,
        scopes: "all",
        locale,
        channel: "web",
        client: null,
      })
    );
  };

export const canExportTaxProfile = memberCan(ViewModels.canExportTaxProfile);
export const canManageWorkspaceSettings = memberCan(ViewModels.canManageWorkspaceSettings);
export const canSwitchContactsBackend = memberCan(ViewModels.canSwitchContactsBackend);

export interface PageReturn<Model, Message> {
  readonly model: Model;
  readonly commands?: ReadonlyArray<PageCommand<Message>>;
  readonly outMessage?: Intent | undefined;
}

export type MessageHandlers<Message extends { readonly _tag: string }, Result> = {
  readonly [Tag in Message["_tag"]]: (message: Extract<Message, { readonly _tag: Tag }>) => Result;
};

export interface RouteChange<Message> {
  readonly key: Subscription.Deps;
  readonly message: Message;
}

interface PageDefinition<Model, Message, PageRoute extends Route> {
  readonly Route: Schema.Codec<PageRoute, unknown, never, never>;
  readonly Model: Schema.Codec<Model, unknown, never, never>;
  readonly Message: Schema.Codec<Message, unknown, never, never>;
  readonly init: (route: PageRoute, ctx: PageContext) => PageReturn<Model, Message>;
  readonly update: (model: Model, message: Message, ctx: PageContext) => PageReturn<Model, Message>;
  /**
   * Optional hook for pages whose `instanceKey` keeps them mounted across route changes.
   * `definePage` manages a keyed `page-route-change` Subscription that emits `message`
   * whenever `key` changes while the page stays mounted.
   */
  readonly onRouteChange?: (route: PageRoute, ctx: PageContext) => RouteChange<Message> | null;
  readonly view: (model: Model, ctx: PageContext, send: Send<Message>) => Markup;
  readonly title: (model: Model, ctx: PageContext) => string;
  /** Gets the model so a page subscribes only while it needs to (e.g. while edits are queued). */
  readonly subscriptions?: (
    ctx: PageContext,
    model: Model,
  ) => ReadonlyArray<Subscription.Subscription<Message, PageServices>>;
}

const definePageImpl = <const Name extends string, Model, Message, PageRoute extends Route>(
  name: Name,
  page: PageDefinition<Model, Message, PageRoute>,
) => {
  const owner = Symbol(name);
  const send = createSend<Message>(owner);
  const decodeRoute = Schema.decodeUnknownOption(Schema.toType(page.Route));
  const routeChangeSubscriptions = (
    ctx: PageContext,
  ): ReadonlyArray<Subscription.Subscription<Message, PageServices>> => {
    if (page.onRouteChange === undefined) return [];
    const decoded = decodeRoute(ctx.route);
    if (Option.isNone(decoded)) return [];
    const change = page.onRouteChange(decoded.value, ctx);
    return change === null
      ? []
      : [Subscription.make("page-route-change", change.key, () => Stream.make(change.message))];
  };
  return Html.component({
    name,
    props: PageContext,
    model: page.Model,
    message: page.Message,
    events: Intent,
    // A route mount always starts its own reads and commands.
    restore: false,
  }).make({
    init: ($) => {
      // The route-to-component switch is exhaustive and selects the matching PageRoute.
      const result = page.init(
        Option.getOrThrowWith(
          decodeRoute($.props.route),
          () => new Error(`Invalid route for ${name}`),
        ),
        $.props,
      );
      const step = $.set(result.model).run(...(result.commands ?? []));
      return result.outMessage === undefined ? step : step.emit(result.outMessage);
    },
    update: ($, message) => {
      const result = page.update($.model, unwrapActionFor(owner, message), $.props);
      const step = $.set(result.model).run(...(result.commands ?? []));
      return result.outMessage === undefined ? step : step.emit(result.outMessage);
    },
    subscriptions: ({ props, model }) => [
      ...routeChangeSubscriptions(props),
      ...(page.subscriptions?.(props, model) ?? []),
    ],
    view: (h, model) => renderActions(h, page.view(model, h.props, send)),
    head: ({ model, props }) => {
      const title = page.title(model, props);
      return [Head.title(Str.startsWith("Kvitbit ")(title) ? title : `${title} · Kvitbit`)];
    },
  });
};

export const definePage: {
  <const Name extends string, Model, Message, PageRoute extends Route>(
    page: PageDefinition<Model, Message, PageRoute>,
  ): (name: Name) => ReturnType<typeof definePageImpl<Name, Model, Message, PageRoute>>;
  <const Name extends string, Model, Message, PageRoute extends Route>(
    name: Name,
    page: PageDefinition<Model, Message, PageRoute>,
  ): ReturnType<typeof definePageImpl<Name, Model, Message, PageRoute>>;
} = Fn.dual(2, definePageImpl);
