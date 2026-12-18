/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
/**
 * Screen 03 — Error pages (404 Not Found, 403 No Access, 500 Server Error, Offline)
 * with context-aware recovery links.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { copy, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Button, Card, LinkButton, Separator } from "../../ui/kit";
import { cn, ui } from "../../ui/styles";

export const Route = RouteCases.Error;
export type Route = typeof Route.Type;

export const Model = Schema.Struct({
  route: Route,
  kind: Schema.Literals(["not_found", "no_access", "server", "offline"]),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedRetry: {},
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    backHome: "Zpět na úvodní stránku",
    signIn: "Přihlásit se",
    createWorkspace: "Vytvořit pracovní prostor",
    workspacesTitle: "Vaše pracovní prostory",
  },
  en: {
    backHome: "Back to home",
    signIn: "Sign in",
    createWorkspace: "Create workspace",
    workspacesTitle: "Your workspaces",
  },
  pl: {
    backHome: "Wróć na stronę główną",
    signIn: "Zaloguj się",
    createWorkspace: "Utwórz przestrzeń roboczą",
    workspacesTitle: "Twoje przestrzenie robocze",
  },
  sk: {
    backHome: "Späť na úvodnú stránku",
    signIn: "Prihlásiť sa",
    createWorkspace: "Vytvoriť pracovný priestor",
    workspacesTitle: "Vaše pracovné priestory",
  },
  uk: {
    backHome: "На головну сторінку",
    signIn: "Увійти",
    createWorkspace: "Створити робочий простір",
    workspacesTitle: "Ваші робочі простори",
  },
  vi: {
    backHome: "Về trang chủ",
    signIn: "Đăng nhập",
    createWorkspace: "Tạo không gian làm việc",
    workspacesTitle: "Không gian làm việc của bạn",
  },
});

const CODE: Readonly<Record<Model["kind"], string>> = {
  not_found: "404",
  no_access: "403",
  server: "500",
  offline: "OFFLINE",
};

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => ({
  model: { route, kind: route.kind },
});

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (
  model: Model,
  message: Message,
  _ctx: PageContext,
): PageReturn<Model, Message> =>
  Message.match(message, {
    ClickedRetry: () => ({
      model,
      outMessage: Intent_.reloadSession(),
    }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  switch (model.kind) {
    case "not_found":
      return t.t("public.error.not_found.title");
    case "no_access":
      return t.t("public.error.no_access.title");
    case "server":
      return t.t("public.error.server.title");
    case "offline":
      return t.t("public.error.offline.title");
  }
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const availableWorkspaces = (
  model: Model,
  ctx: PageContext,
  workspaces: Extract<PageContext["session"], { readonly _tag: "SignedIn" }>["workspaces"],
) =>
  model.kind === "no_access" && workspaces.length > 0
    ? [
        <Separator />,
        <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "workspacesTitle")}</span>,
        <div class={ui.row}>
          {Arr.map(workspaces, (ws) => (
            <LinkButton
              label={ws.name}
              href={href({ _tag: "Dashboard", ws: ws.slug })}
              variant="secondary"
              small={true}
            />
          ))}
        </div>,
      ]
    : [];

/** Home is Landing; the routing gate sends a signed-in viewer on to their last active Workspace. */
const errorActions = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  hasWorkspace: boolean,
) => (
  <div class={cn(ui.row, "mt-1.5")}>
    {(model.kind === "server" || model.kind === "offline") && (
      <Button
        label={t.t("common.action.retry")}
        onClick={send(Message.ClickedRetry())}
        variant="primary"
      />
    )}
    <LinkButton
      label={hasWorkspace ? t.t("common.action.goHome") : local(ctx.locale, "backHome")}
      href={href({ _tag: "Landing" })}
      variant={model.kind === "not_found" ? "primary" : "secondary"}
    />
    {model.kind === "no_access" && ctx.session._tag === "Anonymous" && (
      <LinkButton
        label={local(ctx.locale, "signIn")}
        href={href({ _tag: "SignIn" })}
        variant="primary"
      />
    )}
    {model.kind === "no_access" && ctx.session._tag === "SignedIn" && (
      <LinkButton
        label={local(ctx.locale, "createWorkspace")}
        href={href({ _tag: "Onboarding" })}
        variant="ghost"
      />
    )}
  </div>
);

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const heading = title(model, ctx);
  const body =
    model.kind === "not_found"
      ? t.t("public.error.not_found.body")
      : model.kind === "no_access"
        ? t.t("public.error.no_access.body")
        : model.kind === "server"
          ? t.t("public.error.server.body")
          : t.t("public.error.offline.body");

  const workspaces = ctx.session._tag === "SignedIn" ? ctx.session.workspaces : [];

  return (
    <div class="grid flex-1 place-items-center px-4 pt-10 pb-16">
      <Card
        data-error-kind={model.kind}
        padding="spacious"
        class="flex w-[min(520px,100%)] flex-col gap-3.5"
      >
        <div class={ui.row}>
          <Icon name="alert" size={20} />
          <span class="font-mono text-xs uppercase tracking-[0.08em] text-on-surface-variant">
            {CODE[model.kind]}
          </span>
        </div>
        <h1>{heading}</h1>
        <p class={ui.muted}>{body}</p>
        {availableWorkspaces(model, ctx, workspaces)}
        {errorActions(model, ctx, send, t, workspaces.length > 0)}
      </Card>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
