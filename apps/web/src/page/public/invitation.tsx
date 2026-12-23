/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 05 — Workspace Invitation Landing (/invite/:token).
 * Previews workspace, inviter, role, and invited email; supports accept/decline for signed-in
 * matching users, wrong-account guidance, and sign-in/sign-up redirects when anonymous.
 */
import { OAuthProviderId } from "@kvitbit/api-contract";
import { InvitationPeek, InvitationToken, WorkspaceSummary } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure } from "../../app/api";
import { apiCommand, defineApiCommand } from "../../app/commands";
import { loadOAuthSignIn, OAuthCallbackError, oauthCopy, startOAuth } from "../../app/google-auth";
import { copy, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import { OAuthProviderButton } from "../../ui/google-button";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Badge, Banner, Button, Card, Dl, LinkButton } from "../../ui/kit";
import { SkeletonInvitationCard } from "../../ui/skeletons";
import { ui } from "../../ui/styles";
import { callApi, failureMessage } from "./_shared";
import {
  deviceUnsyncedBanner,
  loadDeviceUnsynced,
  loadSharedDevice,
  rememberSharedDevice,
  sharedDeviceBox,
} from "./_shared-device";

export const Route = RouteCases.Invitation;
export type Route = typeof Route.Type;

const InviteRemote = Remote.remoteSchema(InvitationPeek);

export const Model = Schema.Struct({
  route: Route,
  token: Schema.String,
  peek: InviteRemote,
  acceptSeq: Remote.Seq,
  accepting: Schema.Boolean,
  oauthProviders: Schema.Array(OAuthProviderId),
  startingProvider: Schema.NullOr(OAuthProviderId),
  oauthError: OAuthCallbackError,
  acceptFailure: Schema.NullOr(Failure),
  declined: Schema.Boolean,
  acceptedWorkspace: Schema.NullOr(WorkspaceSummary),
  /** The shared-device box: `null` until the remembered choice loads or the user picks one. */
  sharedDevice: Schema.NullOr(Schema.Boolean),
  deviceUnsynced: Schema.Boolean,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotOAuthConfig: {
    providers: Schema.Array(OAuthProviderId),
    callbackError: OAuthCallbackError,
  },
  ClickedOAuth: { provider: OAuthProviderId },
  ToggledSharedDevice: { checked: Schema.Boolean },
  GotSharedDevice: { sharedDevice: Schema.Boolean },
  GotDeviceUnsynced: { deviceUnsynced: Schema.Boolean },
  RememberedSharedDevice: {},
  StartedOAuth: { provider: OAuthProviderId, redirected: Schema.Boolean },
  GotPeek: { seq: Remote.Seq, peek: InvitationPeek },
  FailedPeek: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  ClickedAccept: {},
  ClickedDecline: {},
  ClickedOpenWorkspace: {},
  CompletedAccept: { seq: Remote.Seq, workspace: WorkspaceSummary },
  FailedAccept: { seq: Remote.Seq, failure: Failure },
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    decline: "Odmítnout",
    declinedNotice:
      "Pozvánku jste odmítli. Můžete toto okno zavřít nebo se vrátit na úvodní stránku.",
    backHome: "Zpět na úvodní stránku",
    invitedEmail: "Pozvaný e-mail",
    roleLabel: "Role",
    expiresLabel: "Platnost do",
    switchAccount: "Přihlásit se jiným účtem",
    joinedNotice: "Připojeno k pracovnímu prostoru {workspace}.",
  },
  en: {
    decline: "Decline",
    declinedNotice: "You declined this invitation. You can close this page or return home.",
    backHome: "Back to home",
    invitedEmail: "Invited email",
    roleLabel: "Role",
    expiresLabel: "Expires",
    switchAccount: "Sign in with another account",
    joinedNotice: "Joined {workspace}.",
  },
  pl: {
    decline: "Odrzuć",
    declinedNotice:
      "Zaproszenie zostało odrzucone. Możesz zamknąć tę stronę albo wrócić na stronę główną.",
    backHome: "Wróć na stronę główną",
    invitedEmail: "Zaproszony adres e-mail",
    roleLabel: "Rola",
    expiresLabel: "Ważne do",
    switchAccount: "Zaloguj się na inne konto",
    joinedNotice: "Dołączono do przestrzeni roboczej {workspace}.",
  },
  sk: {
    decline: "Odmietnuť",
    declinedNotice:
      "Pozvánku ste odmietli. Toto okno môžete zavrieť alebo sa vrátiť na úvodnú stránku.",
    backHome: "Späť na úvodnú stránku",
    invitedEmail: "Pozvaný e-mail",
    roleLabel: "Rola",
    expiresLabel: "Platnosť do",
    switchAccount: "Prihlásiť sa iným účtom",
    joinedNotice: "Pripojené k pracovnému priestoru {workspace}.",
  },
  uk: {
    decline: "Відхилити",
    declinedNotice:
      "Ви відхилили це запрошення. Можете закрити цю сторінку або повернутися на головну.",
    backHome: "На головну сторінку",
    invitedEmail: "Запрошена email-адреса",
    roleLabel: "Роль",
    expiresLabel: "Діє до",
    switchAccount: "Увійти з іншим обліковим записом",
    joinedNotice: "Ви приєдналися до робочого простору {workspace}.",
  },
  vi: {
    decline: "Từ chối",
    declinedNotice: "Bạn đã từ chối lời mời này. Bạn có thể đóng trang này hoặc quay về trang chủ.",
    backHome: "Về trang chủ",
    invitedEmail: "Email được mời",
    roleLabel: "Vai trò",
    expiresLabel: "Hết hạn",
    switchAccount: "Đăng nhập bằng tài khoản khác",
    joinedNotice: "Đã tham gia {workspace}.",
  },
});

const FetchPeek = defineApiCommand({
  message: Message,
  name: "InvitationPeek",
  args: { token: Schema.String, seq: Remote.Seq },
  execute: ({ token, seq }) =>
    callApi(
      (client) => client.invitations.peek({ params: { token: InvitationToken.make(token) } }),
      (peek) => Message.GotPeek({ seq, peek }),
      (failure) => Message.FailedPeek({ seq, failure }),
    ),
});

const AcceptInvite = defineApiCommand({
  message: Message,
  name: "InvitationAccept",
  args: { token: Schema.String, seq: Remote.Seq },
  execute: ({ token, seq }) =>
    callApi(
      (client) => client.invitations.accept({ params: { token: InvitationToken.make(token) } }),
      (workspace) => Message.CompletedAccept({ seq, workspace }),
      (failure) => Message.FailedAccept({ seq, failure }),
    ),
});

/** An anonymous visitor may start a sign-in here: the shared-device box and the warning. */
const deviceCommands = [
  apiCommand(
    Message,
    "Invitation.SharedDevice",
    Effect.map(loadSharedDevice, (sharedDevice) => Message.GotSharedDevice({ sharedDevice })),
  ),
  apiCommand(
    Message,
    "Invitation.DeviceUnsynced",
    Effect.map(loadDeviceUnsynced, (deviceUnsynced) =>
      Message.GotDeviceUnsynced({ deviceUnsynced }),
    ),
  ),
];

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const config = apiCommand(
    Message,
    "Invitation.OAuthConfig",
    loadOAuthSignIn(Message.GotOAuthConfig),
  );
  if (ctx.initialData?._tag === "Invitation" && ctx.initialData.token === route.token) {
    return {
      model: {
        route,
        token: route.token,
        peek: Remote.loaded(ctx.initialData.peek),
        acceptSeq: 0,
        accepting: false,
        oauthProviders: [],
        startingProvider: null,
        oauthError: null,
        acceptFailure: null,
        declined: false,
        acceptedWorkspace: null,
        sharedDevice: null,
        deviceUnsynced: false,
      },
      commands: [config, ...deviceCommands],
    };
  }
  const peek = Remote.load(Remote.idle);
  const seq = Remote.seqOf(peek);
  const autoAccept = route.accept === "1" && ctx.session._tag === "SignedIn";
  return {
    model: {
      route,
      token: route.token,
      peek,
      acceptSeq: autoAccept ? 1 : 0,
      accepting: autoAccept,
      oauthProviders: [],
      startingProvider: null,
      oauthError: null,
      acceptFailure: null,
      declined: false,
      acceptedWorkspace: null,
      sharedDevice: null,
      deviceUnsynced: false,
    },
    commands: autoAccept
      ? [
          FetchPeek({ token: route.token, seq }),
          AcceptInvite({ token: route.token, seq: 1 }),
          config,
          ...deviceCommands,
        ]
      : [FetchPeek({ token: route.token, seq }), config, ...deviceCommands],
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    GotOAuthConfig: ({ providers, callbackError }) => ({
      model: { ...model, oauthProviders: providers, oauthError: callbackError },
    }),
    ToggledSharedDevice: ({ checked }) => ({
      model: { ...model, sharedDevice: checked },
      commands: [
        apiCommand(
          Message,
          "Invitation.RememberSharedDevice",
          Effect.as(rememberSharedDevice(checked), Message.RememberedSharedDevice()),
        ),
      ],
    }),
    GotSharedDevice: ({ sharedDevice }) => ({
      model: { ...model, sharedDevice: model.sharedDevice ?? sharedDevice },
    }),
    GotDeviceUnsynced: ({ deviceUnsynced }) => ({ model: { ...model, deviceUnsynced } }),
    RememberedSharedDevice: () => ({ model }),
    ClickedOAuth: ({ provider }) => {
      if (
        !Arr.contains(model.oauthProviders, provider) ||
        model.startingProvider !== null ||
        model.sharedDevice === null ||
        ctx.session._tag !== "Anonymous" ||
        Remote.dataOf(model.peek)?.status !== "pending" ||
        model.declined
      )
        return { model };
      return {
        model: { ...model, startingProvider: provider, oauthError: null },
        commands: [
          apiCommand(
            Message,
            "Invitation.StartOAuth",
            startOAuth({
              provider,
              path: "/sign-in/social",
              callbackURL: href(model.route),
              errorPath: href(model.route),
              invitationToken: model.token,
              sharedDevice: model.sharedDevice === true,
            }).pipe(Effect.map((redirected) => Message.StartedOAuth({ provider, redirected }))),
          ),
        ],
      };
    },
    StartedOAuth: ({ provider, redirected }) =>
      redirected
        ? { model }
        : {
            model: {
              ...model,
              startingProvider: null,
              oauthError: { provider, error: "failed" },
            },
          },
    GotPeek: ({ seq, peek }) => ({
      model: { ...model, peek: Remote.succeed(model.peek, seq, peek) },
    }),
    FailedPeek: ({ seq, failure }) => ({
      model: { ...model, peek: Remote.fail(model.peek, seq, failure) },
    }),
    ClickedRetry: () => {
      const peek = Remote.load(model.peek);
      const seq = Remote.seqOf(peek);
      return {
        model: { ...model, peek },
        commands: [FetchPeek({ token: model.token, seq })],
      };
    },
    ClickedAccept: () => {
      const seq = model.acceptSeq + 1;
      return {
        model: { ...model, acceptSeq: seq, accepting: true, acceptFailure: null },
        commands: [AcceptInvite({ token: model.token, seq })],
      };
    },
    ClickedDecline: () => ({
      model: { ...model, declined: true },
    }),
    ClickedOpenWorkspace: () => {
      if (model.acceptedWorkspace === null) return { model };
      return {
        model,
        outMessage: Intent_.reloadSession({
          _tag: "Path",
          path: href({ _tag: "Dashboard", ws: model.acceptedWorkspace.slug }),
          replace: false,
        }),
      };
    },
    CompletedAccept: ({ seq, workspace }) => {
      if (seq !== model.acceptSeq) return { model };
      if (model.route.accept === "1") {
        return {
          model: { ...model, accepting: false, acceptedWorkspace: workspace },
          outMessage: Intent_.reloadSession({
            _tag: "Path",
            path: href({ _tag: "Dashboard", ws: workspace.slug }),
            replace: true,
          }),
        };
      }
      return {
        model: { ...model, accepting: false, acceptedWorkspace: workspace },
        outMessage: Intent_.reloadSession(),
      };
    },
    FailedAccept: ({ seq, failure }) => {
      if (seq !== model.acceptSeq) return { model };
      return { model: { ...model, accepting: false, acceptFailure: failure } };
    },
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  const peek = Remote.dataOf(model.peek);
  return peek !== undefined
    ? t.t("invitation.landing.title", { workspace: peek.workspaceName })
    : t.t("invitation.landing.notFound");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);

  const inviteShellClass = "grid flex-1 place-items-center px-4 pt-9 pb-16";
  const inviteCardClass = "flex w-[min(500px,100%)] flex-col gap-4 p-7";

  if (model.peek._tag === "Loading" || model.peek._tag === "Idle") {
    return (
      <div class={inviteShellClass} data-slot="invite-shell" aria-busy={String(true)}>
        <SkeletonInvitationCard
          labels={[
            local(ctx.locale, "invitedEmail"),
            local(ctx.locale, "roleLabel"),
            local(ctx.locale, "expiresLabel"),
          ]}
        />
      </div>
    );
  }

  if (model.peek._tag === "Failed") {
    const missing = model.peek.failure.tag === "NotFound";
    return (
      <div class={inviteShellClass} data-slot="invite-shell">
        <Card class={inviteCardClass}>
          <div class={ui.row}>
            <Icon name="alert" size={20} />
            <h1>{missing ? t.t("invitation.landing.notFound") : t.t("common.state.error")}</h1>
          </div>
          {!missing
            ? [
                <p class={ui.muted}>{failureMessage(t, model.peek.failure)}</p>,
                <div class={ui.row}>
                  <Button
                    label={t.t("common.action.retry")}
                    onClick={send(Message.ClickedRetry())}
                    variant="primary"
                  />
                </div>,
              ]
            : [
                <LinkButton
                  label={local(ctx.locale, "backHome")}
                  href={href({ _tag: "Landing" })}
                  variant="secondary"
                />,
              ]}
        </Card>
      </div>
    );
  }

  if (model.acceptedWorkspace !== null) {
    return (
      <div class={inviteShellClass} data-slot="invite-shell">
        <Card class={inviteCardClass}>
          <Banner
            text={local(ctx.locale, "joinedNotice", { workspace: model.acceptedWorkspace.name })}
            tone="info"
          />
          <div class={ui.row}>
            <Button
              label={t.t("invitation.landing.open")}
              onClick={send(Message.ClickedOpenWorkspace())}
              testId="invitation-open-workspace"
              variant="primary"
            />
          </div>
        </Card>
      </div>
    );
  }

  const peek = model.peek.data;
  const roleLabel = t.translate(I18n.enumText({ name: "role", value: peek.role }));
  const statusLabel = t.translate(I18n.enumText({ name: "invitationStatus", value: peek.status }));
  let statusBadgeTone: "proforma" | "paid" | "error" = "error";
  if (peek.status === "pending") statusBadgeTone = "proforma";
  else if (peek.status === "accepted") statusBadgeTone = "paid";

  const wrongAccount =
    ctx.session._tag === "SignedIn" &&
    Str.toLowerCase(ctx.session.user.email) !== Str.toLowerCase(peek.email);

  return (
    <div class={inviteShellClass} data-slot="invite-shell">
      <Card class={inviteCardClass}>
        <div class={ui.spread}>
          <h1>{t.t("invitation.landing.title", { workspace: peek.workspaceName })}</h1>
          <Badge label={statusLabel} tone={statusBadgeTone} />
        </div>
        <p class={ui.muted}>
          {t.t("invitation.landing.body", {
            inviter: peek.inviterName,
            workspace: peek.workspaceName,
            role: roleLabel,
          })}
        </p>
        <Dl
          rows={[
            [local(ctx.locale, "invitedEmail"), peek.email],
            [local(ctx.locale, "roleLabel"), roleLabel],
            [
              local(ctx.locale, "expiresLabel"),
              Format.formatInstantDate({ locale: ctx.locale, instant: peek.expiresAt }),
            ],
          ]}
        />
        {model.acceptFailure !== null && (
          <Banner text={failureMessage(t, model.acceptFailure)} tone="error" />
        )}
        {model.oauthError !== null && (
          <Banner
            text={oauthCopy({
              locale: ctx.locale,
              provider: model.oauthError.provider,
              key: model.oauthError.error,
            })}
            tone="error"
          />
        )}
        {invitationActions(model, ctx, send, t, peek, wrongAccount)}
      </Card>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const invitationActions = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  peek: InvitationPeek,
  wrongAccount: boolean,
) => {
  if (model.declined)
    return [
      <Banner text={local(ctx.locale, "declinedNotice")} tone="neutral" />,
      <LinkButton
        label={local(ctx.locale, "backHome")}
        href={href({ _tag: "Landing" })}
        variant="secondary"
      />,
    ];
  if (peek.status === "expired")
    return [<Banner text={t.t("invitation.landing.expired")} tone="error" />];
  if (peek.status === "revoked")
    return [<Banner text={t.t("invitation.landing.revoked")} tone="error" />];
  if (peek.status === "accepted")
    return [
      <Banner text={t.t("invitation.landing.accepted")} tone="info" />,
      <LinkButton
        label={local(ctx.locale, "backHome")}
        href={href({ _tag: "Landing" })}
        variant="secondary"
      />,
    ];
  if (ctx.session._tag === "Anonymous")
    return [
      deviceUnsyncedBanner({ show: model.deviceUnsynced, locale: ctx.locale }),
      <div class={ui.row}>
        <LinkButton
          label={t.t("invitation.landing.signUpToAccept")}
          href={href({ _tag: "SignUp", invitation: model.token })}
          variant="primary"
        />
        <LinkButton
          label={t.t("invitation.landing.signInToAccept")}
          href={href({ _tag: "SignIn", returnTo: href(model.route) })}
          variant="secondary"
        />
      </div>,
      ...Arr.map(model.oauthProviders, (provider) => (
        <OAuthProviderButton
          provider={provider}
          label={oauthCopy({ locale: ctx.locale, provider, key: "continue" })}
          busy={model.startingProvider === provider}
          disabled={
            model.sharedDevice === null ||
            (model.startingProvider !== null && model.startingProvider !== provider)
          }
          onClick={send(Message.ClickedOAuth({ provider }))}
        />
      )),
      sharedDeviceBox({
        id: "invitation-shared-device",
        locale: ctx.locale,
        checked: model.sharedDevice === true,
        disabled: model.sharedDevice === null || model.startingProvider !== null,
        onToggle: (checked) => send(Message.ToggledSharedDevice({ checked })),
      }),
    ];
  if (wrongAccount)
    return [
      <Banner text={t.t("invitation.landing.wrongAccount", { email: peek.email })} tone="error" />,
      <LinkButton
        label={local(ctx.locale, "switchAccount")}
        href={href({ _tag: "SignIn", returnTo: href(model.route) })}
        variant="secondary"
      />,
    ];
  return [
    <div class={ui.spread}>
      <Button
        label={local(ctx.locale, "decline")}
        onClick={send(Message.ClickedDecline())}
        variant="ghost"
        disabled={model.accepting}
      />
      <Button
        label={t.t("invitation.landing.accept")}
        onClick={send(Message.ClickedAccept())}
        variant="primary"
        busy={model.accepting}
        disabled={model.accepting}
        testId="invitation-accept"
      />
    </div>,
  ];
};
