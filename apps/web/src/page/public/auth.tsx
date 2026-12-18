/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Command, UiSchema } from "@effect/ui";
/**
 * Screen 02 — Authentication flows:
 * - SignUp (email/password or passkey, terms acceptance, invitation-locked email, quiet ALTCHA)
 * - SignIn (password, magic link, passkey WebAuthn trigger)
 * - CheckEmail (verification/magic-link/reset sent, resend action)
 * - AuthLink (auto-verify verify/magic/reset link tokens)
 * - ResetPassword (request reset link or set new password with token)
 *
 * Plain user-facing copy per DESIGN.md (no "PoW" or "Local cryptographic" jargon).
 */
import { BotScope, OAuthProviderId } from "@kvitbit/api-contract";
import { InvitationPeek, InvitationToken } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { authFetch, Failure, failureFromUnknown } from "../../app/api";
import { apiCommand, defineApiCommand, type PageCommand, RunApi } from "../../app/commands";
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
import { href, magicSignInCallback, routeFromPath, safeReturnTo } from "../../app/routing";
import { performPasskeyAuthentication } from "../../app/webauthn";
import { type AuthMethodItem, AuthMethods } from "../../ui/auth-methods";
import { Lockup, MarkLoader } from "../../ui/brand";
import { OAuthProviderIcon } from "../../ui/google-button";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { Banner, Button, Card, Checkbox, TextField } from "../../ui/kit";
import { botProofVariants, buttonVariants, cn, ui } from "../../ui/styles";
import {
  BotProofState,
  botProofHeader,
  type FetchAndSolveResult,
  fetchAndSolveBotProof,
  isBotProofReady,
} from "./_altcha";
import { callApi, failureMessage, fieldIssue } from "./_shared";
import {
  deviceUnsyncedBanner,
  loadDeviceUnsynced,
  loadSharedDevice,
  rememberSharedDevice,
  sharedDeviceBox,
} from "./_shared-device";

export const Route = Schema.Union([
  RouteCases.SignUp,
  RouteCases.SignIn,
  RouteCases.CheckEmail,
  RouteCases.AuthLink,
  RouteCases.ResetPassword,
]);
export type Route = typeof Route.Type;

const SignInMethod = Schema.Literals(["password", "magic_link", "passkey"]);
const SignUpMethod = Schema.Literals(["password", "passkey"]);

const InvitationRemote = Remote.remoteSchema(InvitationPeek);

export const Model = Schema.Struct({
  route: Route,
  email: Schema.String,
  name: Schema.String,
  password: Schema.String,
  confirmPassword: Schema.String,
  acceptedTerms: Schema.Boolean,
  oauthProviders: Schema.Array(OAuthProviderId),
  signInMethod: SignInMethod,
  signUpMethod: SignUpMethod,
  botProof: BotProofState,
  botSeq: Remote.Seq,
  submitSeq: Remote.Seq,
  submitting: Schema.Boolean,
  submitFailure: Schema.NullOr(Failure),
  localError: Schema.NullOr(Schema.String),
  infoNotice: Schema.NullOr(Schema.String),
  linkState: Schema.Literals(["idle", "sent", "verifying", "verified", "expired"]),
  resetDone: Schema.Boolean,
  resent: Schema.Boolean,
  invitation: InvitationRemote,
  /** The shared-device box: `null` until the remembered choice loads or the user picks one. */
  sharedDevice: Schema.NullOr(Schema.Boolean),
  /** Some account's changes wait in this browser (`LocalStore.deviceUnsynced`). */
  deviceUnsynced: Schema.Boolean,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotOAuthConfig: {
    providers: Schema.Array(OAuthProviderId),
    callbackError: OAuthCallbackError,
  },
  ClickedOAuth: { provider: OAuthProviderId },
  StartedOAuth: { provider: OAuthProviderId, redirected: Schema.Boolean },
  ChangedEmail: { value: Schema.String },
  ChangedName: { value: Schema.String },
  ChangedPassword: { value: Schema.String },
  ChangedConfirmPassword: { value: Schema.String },
  ToggledTerms: { checked: Schema.Boolean },
  ToggledSharedDevice: { checked: Schema.Boolean },
  GotSharedDevice: { sharedDevice: Schema.Boolean },
  GotDeviceUnsynced: { deviceUnsynced: Schema.Boolean },
  RememberedSharedDevice: {},
  SelectedSignInMethod: { method: SignInMethod },
  SelectedSignUpMethod: { method: SignUpMethod },
  GotBotProof: {
    seq: Remote.Seq,
    status: Schema.Literals(["not_required", "solved", "failed"]),
    header: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  },
  ClickedRetryBotProof: {},
  ClickedRetryInvitation: {},
  GotInvitation: { seq: Remote.Seq, peek: InvitationPeek },
  FailedInvitation: { seq: Remote.Seq, failure: Failure },
  SubmittedSignUp: {},
  SubmittedSignIn: {},
  ClickedPasskeySignIn: {},
  ClickedResendEmail: {},
  ClickedChangeEmail: {},
  SubmittedResetRequest: {},
  SubmittedResetConfirm: {},
  CompletedSubmit: {
    seq: Remote.Seq,
    action: Schema.Literals([
      "sign_up",
      "sign_up_passkey",
      "sign_in_password",
      "sign_in_magic",
      "sign_in_passkey",
      "resend",
      "verify_link",
      "reset_request",
      "reset_confirm",
    ]),
    sessionEstablished: Schema.optionalKey(Schema.Boolean),
  },
  FailedSubmit: { seq: Remote.Seq, failure: Failure },
  FailedPasskeyUnsupported: { seq: Remote.Seq },
  CancelledPasskeySignIn: { seq: Remote.Seq },
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    fullName: "Jméno a příjmení",
    emailRequired: "Zadejte e-mailovou adresu.",
    passwordTooShort: "Heslo musí mít alespoň 10 znaků.",
    passwordsMismatch: "Hesla se neshodují.",
    termsRequired: "Pro vytvoření účtu potvrďte souhlas s podmínkami.",
    botWait: "Počkejte na dokončení ověření.",
    retryCheck: "Zkusit znovu",
    backToSignIn: "Zpět na přihlášení",
    signInNow: "Přihlásit se",
    signUpLink: "Vytvořit účet",
    forgotLink: "Zapomenuté heslo?",
    requestNewReset: "Požádat o nový odkaz",
    invitationUnavailable:
      "Pozvánku se nepodařilo ověřit. Zkontrolujte odkaz nebo to zkuste znovu.",
    passkeySignUpHint:
      "Potvrďte e-mail odkazem. Potom si v nastavení zabezpečení vytvoříte přístupový klíč.",
    verifySignIn: "E-mail byl ověřen. Pokračujte přihlášením.",
    changeEmail: "Změnit e-mail",
    signInSubtitle: "Fakturace, rekapitulace DPH a účetní exporty na jednom místě.",
  },
  en: {
    fullName: "Full name",
    emailRequired: "Enter your email address.",
    passwordTooShort: "Password must be at least 10 characters.",
    passwordsMismatch: "Passwords do not match.",
    termsRequired: "Accept the terms and privacy policy to continue.",
    botWait: "Please wait for verification to finish.",
    retryCheck: "Retry",
    backToSignIn: "Back to sign in",
    signInNow: "Sign in",
    signUpLink: "Create account",
    forgotLink: "Forgot password?",
    requestNewReset: "Request a new link",
    invitationUnavailable: "We couldn't verify this invitation. Check the link or try again.",
    passkeySignUpHint:
      "Verify your email with the link we send, then add a passkey in Security settings.",
    verifySignIn: "Your email is verified. Sign in to continue.",
    changeEmail: "Change email",
    signInSubtitle: "Invoicing, VAT recaps, and accounting exports in one workspace.",
  },
  pl: {
    fullName: "Imię i nazwisko",
    emailRequired: "Podaj adres e-mail.",
    passwordTooShort: "Hasło musi mieć co najmniej 10 znaków.",
    passwordsMismatch: "Hasła nie są zgodne.",
    termsRequired: "Aby kontynuować, zaakceptuj regulamin i politykę prywatności.",
    botWait: "Poczekaj na zakończenie weryfikacji.",
    retryCheck: "Spróbuj ponownie",
    backToSignIn: "Wróć do logowania",
    signInNow: "Zaloguj się",
    signUpLink: "Utwórz konto",
    forgotLink: "Nie pamiętasz hasła?",
    requestNewReset: "Poproś o nowy link",
    invitationUnavailable:
      "Nie udało się zweryfikować zaproszenia. Sprawdź link lub spróbuj ponownie.",
    passkeySignUpHint:
      "Potwierdź adres e-mail linkiem, który wyślemy. Potem dodasz klucz dostępu w ustawieniach bezpieczeństwa.",
    verifySignIn: "Adres e-mail został zweryfikowany. Zaloguj się, aby kontynuować.",
    changeEmail: "Zmień adres e-mail",
    signInSubtitle: "Fakturowanie, zestawienia VAT i eksporty księgowe w jednym miejscu.",
  },
  sk: {
    fullName: "Meno a priezvisko",
    emailRequired: "Zadajte e-mailovú adresu.",
    passwordTooShort: "Heslo musí mať aspoň 10 znakov.",
    passwordsMismatch: "Heslá sa nezhodujú.",
    termsRequired: "Na vytvorenie účtu potvrďte súhlas s podmienkami.",
    botWait: "Počkajte na dokončenie overenia.",
    retryCheck: "Skúsiť znova",
    backToSignIn: "Späť na prihlásenie",
    signInNow: "Prihlásiť sa",
    signUpLink: "Vytvoriť účet",
    forgotLink: "Zabudnuté heslo?",
    requestNewReset: "Požiadať o nový odkaz",
    invitationUnavailable:
      "Pozvánku sa nepodarilo overiť. Skontrolujte odkaz alebo to skúste znova.",
    passkeySignUpHint:
      "Potvrďte e-mail odkazom. Potom si v nastaveniach zabezpečenia vytvoríte prístupový kľúč.",
    verifySignIn: "E-mail bol overený. Pokračujte prihlásením.",
    changeEmail: "Zmeniť e-mail",
    signInSubtitle: "Fakturácia, rekapitulácia DPH a účtovné exporty na jednom mieste.",
  },
  uk: {
    fullName: "Ім’я та прізвище",
    emailRequired: "Введіть email-адресу.",
    passwordTooShort: "Пароль має містити щонайменше 10 символів.",
    passwordsMismatch: "Паролі не збігаються.",
    termsRequired: "Щоб продовжити, прийміть умови та політику конфіденційності.",
    botWait: "Зачекайте, доки завершиться перевірка.",
    retryCheck: "Спробувати ще раз",
    backToSignIn: "Назад до входу",
    signInNow: "Увійти",
    signUpLink: "Створити обліковий запис",
    forgotLink: "Забули пароль?",
    requestNewReset: "Запросити нове посилання",
    invitationUnavailable:
      "Не вдалося перевірити це запрошення. Перевірте посилання або спробуйте ще раз.",
    passkeySignUpHint:
      "Підтвердьте email-адресу за посиланням, яке ми надішлемо, а потім додайте ключ доступу в налаштуваннях безпеки.",
    verifySignIn: "Вашу email-адресу підтверджено. Увійдіть, щоб продовжити.",
    changeEmail: "Змінити email-адресу",
    signInSubtitle: "Рахунки, підсумки ПДВ і бухгалтерський експорт в одному робочому просторі.",
  },
  vi: {
    fullName: "Họ và tên",
    emailRequired: "Nhập địa chỉ email của bạn.",
    passwordTooShort: "Mật khẩu phải có ít nhất 10 ký tự.",
    passwordsMismatch: "Mật khẩu không khớp.",
    termsRequired: "Chấp nhận điều khoản và chính sách quyền riêng tư để tiếp tục.",
    botWait: "Vui lòng chờ xác minh hoàn tất.",
    retryCheck: "Thử lại",
    backToSignIn: "Quay lại đăng nhập",
    signInNow: "Đăng nhập",
    signUpLink: "Tạo tài khoản",
    forgotLink: "Quên mật khẩu?",
    requestNewReset: "Yêu cầu liên kết mới",
    invitationUnavailable: "Không thể xác minh lời mời này. Hãy kiểm tra liên kết hoặc thử lại.",
    passkeySignUpHint:
      "Xác minh email bằng liên kết chúng tôi gửi, sau đó thêm khóa truy cập trong phần cài đặt Bảo mật.",
    verifySignIn: "Email của bạn đã được xác minh. Hãy đăng nhập để tiếp tục.",
    changeEmail: "Đổi email",
    signInSubtitle:
      "Lập hóa đơn, tổng hợp thuế GTGT và xuất dữ liệu kế toán trong một không gian làm việc.",
  },
});

const scopeForRoute = (
  route: Route,
  signInMethod: Model["signInMethod"],
  signUpMethod: Model["signUpMethod"] = "password",
): BotScope | null => {
  switch (route._tag) {
    case "SignUp":
      if (route.invitation !== undefined) return "invitation_accept";
      return signUpMethod === "passkey" ? "magic_link" : "sign_up";
    case "SignIn":
      return signInMethod === "magic_link"
        ? "magic_link"
        : signInMethod === "password"
          ? "sign_in"
          : null;
    case "ResetPassword":
      return route.token === undefined ? "password_reset" : null;
    default:
      return null;
  }
};

const mapBotResult = (seq: Remote.Seq, res: FetchAndSolveResult) => {
  switch (res._tag) {
    case "NotRequired":
      return Message.GotBotProof({ seq, status: "not_required", header: null, reason: null });
    case "Solved":
      return Message.GotBotProof({ seq, status: "solved", header: res.header, reason: null });
    case "Failed":
      return Message.GotBotProof({ seq, status: "failed", header: null, reason: res.reason });
  }
};

const botProofCommandName = "AuthBotProof";
const BotProofCmd = defineApiCommand({
  message: Message,
  name: botProofCommandName,
  args: { scope: BotScope, seq: Remote.Seq },
  execute: ({ scope, seq }) => fetchAndSolveBotProof(scope, (res) => mapBotResult(seq, res)),
});

const PeekInviteCmd = defineApiCommand({
  message: Message,
  name: "AuthPeekInvite",
  args: { token: Schema.String, seq: Remote.Seq },
  execute: ({ token, seq }) =>
    callApi(
      (client) => client.invitations.peek({ params: { token: InvitationToken.make(token) } }),
      (peek) => Message.GotInvitation({ seq, peek }),
      (failure) => Message.FailedInvitation({ seq, failure }),
    ),
});

const AuthAction = Schema.Literals([
  "sign_up",
  "sign_up_passkey",
  "sign_in_password",
  "sign_in_magic",
  "sign_in_passkey",
  "resend",
  "verify_link",
  "reset_request",
  "reset_confirm",
]);

/** A Better Auth route below `/api/auth`. */
const AuthPath = Schema.TemplateLiteral(["/", Schema.String]);

const isAuthenticatedResponse = Schema.is(
  Schema.Struct({
    token: Schema.NonEmptyString,
  }),
);

const AuthPostCmd = defineApiCommand({
  message: Message,
  name: "AuthPost",
  args: {
    seq: Remote.Seq,
    action: AuthAction,
    path: AuthPath,
    body: Schema.JsonObject,
    altchaHeader: Schema.NullOr(Schema.String),
    /** The box's state on a sign-in start, or "remembered" for a request that signs in later. */
    sharedDevice: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Literal("remembered")])),
  },
  execute: ({ seq, action, path, body, altchaHeader, sharedDevice }) =>
    Effect.flatMap(
      sharedDevice === "remembered" ? loadSharedDevice : Effect.succeed(sharedDevice === true),
      (marked) =>
        authFetch(
          path,
          { method: "POST", body, altchaHeader: altchaHeader ?? undefined, sharedDevice: marked },
          (json) =>
            Message.CompletedSubmit({
              seq,
              action,
              sessionEstablished: isAuthenticatedResponse(json),
            }),
          (failure) => Message.FailedSubmit({ seq, failure }),
        ),
    ),
});

const AuthGetCmd = defineApiCommand({
  message: Message,
  name: "AuthGet",
  args: {
    seq: Remote.Seq,
    action: AuthAction,
    path: AuthPath,
    /** The request signs the user in: mark it with the device's remembered choice. */
    signsIn: Schema.Boolean,
  },
  execute: ({ seq, action, path, signsIn }) =>
    Effect.flatMap(signsIn ? loadSharedDevice : Effect.succeed(false), (sharedDevice) =>
      authFetch<
        ReturnType<typeof Message.CompletedSubmit> | ReturnType<typeof Message.FailedSubmit>
      >(
        path,
        { method: "GET", sharedDevice },
        () => Message.CompletedSubmit({ seq, action }),
        (failure) => Message.FailedSubmit({ seq, failure }),
      ),
    ),
});

const startBotProof = (scope: BotScope, seq: Remote.Seq) => BotProofCmd({ scope, seq });
const stopBotProof = () => Command.interrupt(RunApi, { name: botProofCommandName });
const restartBotProof = (scope: BotScope, seq: Remote.Seq) => [
  stopBotProof(),
  startBotProof(scope, seq),
];

const runPasskeyAuth = (seq: Remote.Seq, sharedDevice: boolean) =>
  apiCommand(
    Message,
    "AuthPasskey",
    performPasskeyAuthentication(sharedDevice).pipe(
      Effect.map((out) =>
        !out.supported
          ? Message.FailedPasskeyUnsupported({ seq })
          : Message.CompletedSubmit({ seq, action: "sign_in_passkey" }),
      ),
      Effect.catchTag("PasskeyCancelled", () =>
        Effect.succeed(Message.CancelledPasskeySignIn({ seq })),
      ),
      Effect.catch((e) =>
        Effect.succeed(Message.FailedSubmit({ seq, failure: failureFromUnknown(e) })),
      ),
    ),
  );

const isSharedDevice = (model: Model): boolean => model.sharedDevice === true;

/** A sign-in start waits for the remembered choice, so it never goes out unmarked by mistake. */
const startHeld = (model: Model): boolean => model.submitting || model.sharedDevice === null;

const loadSharedDeviceCmd = apiCommand(
  Message,
  "Auth.SharedDevice",
  Effect.map(loadSharedDevice, (sharedDevice) => Message.GotSharedDevice({ sharedDevice })),
);

const loadDeviceUnsyncedCmd = apiCommand(
  Message,
  "Auth.DeviceUnsynced",
  Effect.map(loadDeviceUnsynced, (deviceUnsynced) => Message.GotDeviceUnsynced({ deviceUnsynced })),
);

const rememberSharedDeviceCmd = (checked: boolean) =>
  apiCommand(
    Message,
    "Auth.RememberSharedDevice",
    Effect.as(rememberSharedDevice(checked), Message.RememberedSharedDevice()),
  );

const invitationPath = (model: Model) =>
  model.route._tag === "SignUp" && model.route.invitation !== undefined
    ? href({ _tag: "Invitation", token: model.route.invitation })
    : undefined;

const signInPath = (returnTo: string | undefined) =>
  href(returnTo === undefined ? { _tag: "SignIn" } : { _tag: "SignIn", returnTo });

const initialModel = (route: Route): Model => ({
  route,
  email: route._tag === "CheckEmail" ? route.email : "",
  name: "",
  password: "",
  confirmPassword: "",
  acceptedTerms: false,
  oauthProviders: [],
  signInMethod: "password",
  signUpMethod: "password",
  botProof: { _tag: "Idle" },
  botSeq: 0,
  submitSeq: 0,
  submitting: false,
  submitFailure: null,
  localError: null,
  infoNotice: null,
  linkState: "idle",
  resetDone: false,
  resent: false,
  invitation: Remote.idle,
  sharedDevice: null,
  deviceUnsynced: false,
});

const initAuthLink = (
  route: Extract<Route, { readonly _tag: "AuthLink" }>,
): PageReturn<Model, Message> => {
  const model = { ...initialModel(route), linkState: "verifying" as const };
  if (route.kind === "reset") {
    return {
      model,
      outMessage: Intent_.navigate(href({ _tag: "ResetPassword", token: route.token }), true),
    };
  }
  const verifyPath: typeof AuthPath.Type =
    route.kind === "verify"
      ? `/verify-email?token=${encodeURIComponent(route.token)}`
      : `/magic-link/verify?token=${encodeURIComponent(route.token)}`;
  return {
    model: { ...model, submitSeq: 1 },
    commands: [
      AuthGetCmd({
        seq: 1,
        action: "verify_link",
        path: verifyPath,
        signsIn: route.kind === "magic",
      }),
    ],
  };
};

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => {
  if (route._tag === "AuthLink") return initAuthLink(route);

  const model = initialModel(route);
  const scope = scopeForRoute(route, model.signInMethod);
  const commands: Array<PageCommand<Message>> = [];
  if (scope !== null) commands.push(startBotProof(scope, 1));
  let invitation = model.invitation;
  if (route._tag === "SignUp" && route.invitation !== undefined) {
    invitation = Remote.load(Remote.idle);
    commands.push(PeekInviteCmd({ token: route.invitation, seq: Remote.seqOf(invitation) }));
  }
  if (route._tag === "SignIn" || route._tag === "SignUp") {
    commands.push(apiCommand(Message, "Auth.OAuthConfig", loadOAuthSignIn(Message.GotOAuthConfig)));
    commands.push(loadSharedDeviceCmd, loadDeviceUnsyncedCmd);
  }
  return {
    model: {
      ...model,
      botProof: scope !== null ? { _tag: "Solving", seq: 1 } : model.botProof,
      botSeq: scope !== null ? 1 : 0,
      invitation,
    },
    commands,
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const submitOAuth = (
  model: Model,
  provider: OAuthProviderId,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const { route } = model;
  if (!Arr.contains(model.oauthProviders, provider) || startHeld(model)) return { model };
  if (route._tag !== "SignUp" && route._tag !== "SignIn") return { model };
  if (route._tag === "SignUp" && !model.acceptedTerms) {
    return { model: { ...model, localError: local(ctx.locale, "termsRequired") } };
  }
  const callback = route._tag === "SignUp" ? invitationPath(model) : safeReturnTo(route.returnTo);
  const target = routeFromPath(callback ?? "/");
  const invitation = target._tag === "Invitation" ? target.token : undefined;
  return {
    model: { ...model, submitting: true, localError: null, submitFailure: null },
    commands: [
      apiCommand(
        Message,
        "Auth.StartOAuth",
        startOAuth({
          provider,
          path: "/sign-in/social",
          callbackURL: callback ?? "/",
          errorPath: href(route),
          invitationToken: invitation,
          sharedDevice: isSharedDevice(model),
        }).pipe(Effect.map((redirected) => Message.StartedOAuth({ provider, redirected }))),
      ),
    ],
  };
};

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    GotOAuthConfig: ({ providers, callbackError }) => ({
      model: {
        ...model,
        oauthProviders: providers,
        localError:
          callbackError !== null
            ? oauthCopy({
                locale: ctx.locale,
                provider: callbackError.provider,
                key: callbackError.error,
              })
            : model.localError,
      },
    }),
    ClickedOAuth: ({ provider }) => submitOAuth(model, provider, ctx),
    StartedOAuth: ({ provider, redirected }) =>
      redirected
        ? { model }
        : {
            model: {
              ...model,
              submitting: false,
              localError: oauthCopy({ locale: ctx.locale, provider, key: "failed" }),
            },
          },
    ChangedEmail: ({ value }) =>
      invitationPath(model) !== undefined || model.submitting
        ? { model }
        : {
            model: {
              ...model,
              email: value,
              infoNotice: null,
              localError: null,
              submitFailure: null,
            },
          },
    ChangedName: ({ value }) => ({
      model: { ...model, name: value, localError: null, submitFailure: null },
    }),
    ChangedPassword: ({ value }) => ({
      model: { ...model, password: value, localError: null, submitFailure: null },
    }),
    ChangedConfirmPassword: ({ value }) => ({
      model: { ...model, confirmPassword: value, localError: null, submitFailure: null },
    }),
    ToggledTerms: ({ checked }) => ({
      model: { ...model, acceptedTerms: checked, localError: null },
    }),
    ToggledSharedDevice: ({ checked }) => ({
      model: { ...model, sharedDevice: checked },
      commands: [rememberSharedDeviceCmd(checked)],
    }),
    GotSharedDevice: ({ sharedDevice }) => ({
      model: { ...model, sharedDevice: model.sharedDevice ?? sharedDevice },
    }),
    GotDeviceUnsynced: ({ deviceUnsynced }) => ({ model: { ...model, deviceUnsynced } }),
    RememberedSharedDevice: () => ({ model }),
    SelectedSignUpMethod: (event) => selectSignUpMethod(model, event),
    SelectedSignInMethod: (event) => selectSignInMethod(model, event),
    GotBotProof: (event) => applyBotProof(model, event),
    ClickedRetryBotProof: () => retryBotProof(model),
    GotInvitation: (event) => applyInvitation(model, event),
    FailedInvitation: ({ seq, failure }) => ({
      model: { ...model, invitation: Remote.fail(model.invitation, seq, failure) },
    }),
    ClickedRetryInvitation: () => retryInvitation(model),
    SubmittedSignUp: () => submitSignUp(model, ctx),
    SubmittedSignIn: () => submitSignIn(model, ctx),
    ClickedPasskeySignIn: () => submitPasskeySignIn(model),
    ClickedChangeEmail: () => changeEmail(model),
    ClickedResendEmail: () => {
      const seq = model.submitSeq + 1;
      return {
        model: { ...model, submitSeq: seq, submitting: true, submitFailure: null },
        commands: [
          AuthPostCmd({
            seq,
            action: "resend",
            path: "/send-verification-email",
            body: { email: Str.trim(model.email) },
            altchaHeader: null,
          }),
        ],
      };
    },
    SubmittedResetRequest: () => submitResetRequest(model, ctx),
    SubmittedResetConfirm: () => submitResetConfirm(model, ctx),
    CompletedSubmit: (event) => completeAuthSubmission(model, ctx, event),
    FailedSubmit: (event) => failAuthSubmission(model, event),
    // Flow 1.5: a dismissed prompt returns to the form with no error banner,
    // and restarts bot proof so password and magic-link submit stay usable.
    CancelledPasskeySignIn: ({ seq }) => cancelPasskeySignIn(model, seq),
    FailedPasskeyUnsupported: ({ seq }) =>
      seq !== model.submitSeq
        ? { model }
        : {
            model: {
              ...model,
              submitting: false,
              localError: translator(ctx.locale).t("auth.passkey.unsupported"),
            },
          },
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

const cancelPasskeySignIn = (model: Model, seq: Remote.Seq): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq) return { model };
  const scope = scopeForRoute(model.route, model.signInMethod, model.signUpMethod);
  if (scope === null || isBotProofReady(model.botProof)) {
    return { model: { ...model, submitting: false } };
  }
  const botSeq = model.botSeq + 1;
  return {
    model: { ...model, submitting: false, botSeq, botProof: { _tag: "Solving", seq: botSeq } },
    commands: restartBotProof(scope, botSeq),
  };
};

const selectSignUpMethod = (
  model: Model,
  { method }: Extract<Message, { readonly _tag: "SelectedSignUpMethod" }>,
): PageReturn<Model, Message> => {
  if (model.submitting || model.signUpMethod === method || invitationPath(model) !== undefined)
    return { model };
  const route = model.route;
  const scope = scopeForRoute(route, model.signInMethod, method);
  if (scope === null) {
    return {
      model: { ...model, signUpMethod: method, localError: null, submitFailure: null },
    };
  }
  const botSeq = model.botSeq + 1;
  return {
    model: {
      ...model,
      signUpMethod: method,
      botSeq,
      botProof: { _tag: "Solving", seq: botSeq },
      localError: null,
      submitFailure: null,
    },
    commands: restartBotProof(scope, botSeq),
  };
};

const selectSignInMethod = (
  model: Model,
  { method }: Extract<Message, { readonly _tag: "SelectedSignInMethod" }>,
): PageReturn<Model, Message> => {
  if (model.submitting || model.signInMethod === method) return { model };
  const route = model.route;
  const scope = scopeForRoute(route, method);
  if (scope === null) {
    return {
      model: {
        ...model,
        signInMethod: method,
        infoNotice: null,
        botSeq: model.botSeq + 1,
        botProof: { _tag: "Idle" },
        localError: null,
        submitFailure: null,
      },
      commands: [stopBotProof()],
    };
  }
  const botSeq = model.botSeq + 1;
  return {
    model: {
      ...model,
      signInMethod: method,
      infoNotice: null,
      botSeq,
      botProof: { _tag: "Solving", seq: botSeq },
      localError: null,
      submitFailure: null,
    },
    commands: restartBotProof(scope, botSeq),
  };
};

const submitSignUp = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (startHeld(model) || model.route._tag !== "SignUp") return { model };
  const route = model.route;
  const invite = invitationPath(model);
  const peek = Remote.dataOf(model.invitation);
  if (invite !== undefined && (model.invitation._tag !== "Loaded" || peek?.status !== "pending")) {
    return { model: { ...model, localError: local(ctx.locale, "invitationUnavailable") } };
  }
  const email = Str.trim(peek?.email ?? model.email);
  if (email === "") {
    return { model: { ...model, localError: local(ctx.locale, "emailRequired") } };
  }
  if (model.signUpMethod === "password" && model.password.length < 10) {
    return { model: { ...model, localError: local(ctx.locale, "passwordTooShort") } };
  }
  if (!model.acceptedTerms) {
    return { model: { ...model, localError: local(ctx.locale, "termsRequired") } };
  }
  if (!isBotProofReady(model.botProof)) {
    return { model: { ...model, localError: local(ctx.locale, "botWait") } };
  }
  const seq = model.submitSeq + 1;
  const displayName = Str.trim(model.name) || Str.split(email, "@")[0] || email;
  const isPasskeySignUp = model.signUpMethod === "passkey";
  const credentials = {
    email,
    name: displayName,
    password: model.password,
    callbackURL: signInPath(invite),
  };
  const signUpBody =
    route.invitation === undefined
      ? credentials
      : { ...credentials, invitationToken: route.invitation };
  return {
    model: {
      ...model,
      submitSeq: seq,
      submitting: true,
      localError: null,
      submitFailure: null,
    },
    commands: [
      AuthPostCmd({
        seq,
        action: isPasskeySignUp ? "sign_up_passkey" : "sign_up",
        path: isPasskeySignUp ? "/sign-in/magic-link" : "/sign-up/email",
        body: isPasskeySignUp
          ? {
              email,
              name: displayName,
              callbackURL: href({ _tag: "Account", tab: "security" }),
            }
          : signUpBody,
        altchaHeader: botProofHeader(model.botProof) ?? null,
        sharedDevice: isSharedDevice(model),
      }),
    ],
  };
};

const submitSignIn = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (startHeld(model) || model.route._tag !== "SignIn" || model.signInMethod === "passkey") {
    return { model };
  }
  const email = Str.trim(model.email);
  if (email === "") {
    return { model: { ...model, localError: local(ctx.locale, "emailRequired") } };
  }
  if (!isBotProofReady(model.botProof)) {
    return { model: { ...model, localError: local(ctx.locale, "botWait") } };
  }
  const seq = model.submitSeq + 1;
  if (model.signInMethod === "magic_link") {
    return {
      model: {
        ...model,
        submitSeq: seq,
        submitting: true,
        infoNotice: null,
        localError: null,
        submitFailure: null,
      },
      commands: [
        AuthPostCmd({
          seq,
          action: "sign_in_magic",
          path: "/sign-in/magic-link",
          body: {
            email,
            callbackURL: safeReturnTo(model.route.returnTo) ?? magicSignInCallback,
          },
          altchaHeader: botProofHeader(model.botProof) ?? null,
          sharedDevice: isSharedDevice(model),
        }),
      ],
    };
  }
  return {
    model: {
      ...model,
      submitSeq: seq,
      submitting: true,
      infoNotice: null,
      localError: null,
      submitFailure: null,
    },
    commands: [
      AuthPostCmd({
        seq,
        action: "sign_in_password",
        path: "/sign-in/email",
        body: { email, password: model.password },
        altchaHeader: botProofHeader(model.botProof) ?? null,
        sharedDevice: isSharedDevice(model),
      }),
    ],
  };
};

const submitResetRequest = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const email = Str.trim(model.email);
  if (email === "") {
    return { model: { ...model, localError: local(ctx.locale, "emailRequired") } };
  }
  if (!isBotProofReady(model.botProof)) {
    return { model: { ...model, localError: local(ctx.locale, "botWait") } };
  }
  const seq = model.submitSeq + 1;
  return {
    model: {
      ...model,
      submitSeq: seq,
      submitting: true,
      localError: null,
      submitFailure: null,
    },
    commands: [
      AuthPostCmd({
        seq,
        action: "reset_request",
        path: "/request-password-reset",
        body: { email, redirectTo: href({ _tag: "ResetPassword" }) },
        altchaHeader: botProofHeader(model.botProof) ?? null,
      }),
    ],
  };
};

const submitResetConfirm = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (model.password.length < 10) {
    return { model: { ...model, localError: local(ctx.locale, "passwordTooShort") } };
  }
  if (model.password !== model.confirmPassword) {
    return { model: { ...model, localError: local(ctx.locale, "passwordsMismatch") } };
  }
  const seq = model.submitSeq + 1;
  const route = model.route;
  if (route._tag !== "ResetPassword") return { model };
  return {
    model: {
      ...model,
      submitSeq: seq,
      submitting: true,
      localError: null,
      submitFailure: null,
    },
    commands: [
      AuthPostCmd({
        seq,
        action: "reset_confirm",
        path: "/reset-password",
        body: { token: route.token ?? "", newPassword: model.password },
        altchaHeader: null,
        // The server signs a verified user in after the reset.
        sharedDevice: "remembered",
      }),
    ],
  };
};

const applyBotProof = (
  model: Model,
  { seq, status, header, reason }: Extract<Message, { readonly _tag: "GotBotProof" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.botSeq || model.botProof._tag !== "Solving") return { model };
  const botProof: BotProofState =
    status === "not_required"
      ? { _tag: "NotRequired" }
      : status === "solved" && header !== null
        ? { _tag: "Solved", seq, header }
        : { _tag: "Failed", seq, reason: reason ?? "failed" };
  return { model: { ...model, botProof } };
};

const retryBotProof = (model: Model): PageReturn<Model, Message> => {
  const scope = scopeForRoute(model.route, model.signInMethod, model.signUpMethod);
  if (scope === null) return { model };
  const botSeq = model.botSeq + 1;
  return {
    model: { ...model, botSeq, botProof: { _tag: "Solving", seq: botSeq }, localError: null },
    commands: restartBotProof(scope, botSeq),
  };
};

const applyInvitation = (
  model: Model,
  { seq, peek }: Extract<Message, { readonly _tag: "GotInvitation" }>,
): PageReturn<Model, Message> => {
  const invitation = Remote.succeed(model.invitation, seq, peek);
  if (invitation === model.invitation) return { model };
  return {
    model: {
      ...model,
      invitation,
      email: invitation._tag === "Loaded" ? peek.email : model.email,
    },
  };
};

const retryInvitation = (model: Model): PageReturn<Model, Message> => {
  if (model.route._tag !== "SignUp" || model.route.invitation === undefined) return { model };
  const invitation = Remote.load(model.invitation);
  return {
    model: { ...model, invitation, localError: null },
    commands: [PeekInviteCmd({ token: model.route.invitation, seq: Remote.seqOf(invitation) })],
  };
};

const submitPasskeySignIn = (model: Model): PageReturn<Model, Message> => {
  if (startHeld(model) || model.route._tag !== "SignIn") {
    return { model };
  }
  const seq = model.submitSeq + 1;
  const botSeq = model.botSeq + 1;
  return {
    model: {
      ...model,
      submitSeq: seq,
      botSeq,
      botProof: { _tag: "Idle" },
      submitting: true,
      localError: null,
      submitFailure: null,
    },
    commands: [stopBotProof(), runPasskeyAuth(seq, isSharedDevice(model))],
  };
};

const changeEmail = (model: Model): PageReturn<Model, Message> => {
  const scope = scopeForRoute(model.route, model.signInMethod, model.signUpMethod);
  if (scope === null) return { model };
  const botSeq = model.botSeq + 1;
  return {
    model: { ...model, linkState: "idle", botSeq, botProof: { _tag: "Solving", seq: botSeq } },
    commands: restartBotProof(scope, botSeq),
  };
};

const completeAuthSubmission = (
  model: Model,
  ctx: PageContext,
  { seq, action, sessionEstablished }: Extract<Message, { readonly _tag: "CompletedSubmit" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq) return { model };
  const t = translator(ctx.locale);
  switch (action) {
    case "sign_up": {
      if (sessionEstablished === true) {
        if (model.route._tag === "SignUp" && model.route.invitation !== undefined) {
          // The invitation page accepts once the shell has activated the new session; the local
          // store refuses writes before that.
          return {
            model: { ...model, submitting: false, password: "" },
            outMessage: Intent_.reloadSession({
              _tag: "Path",
              path: href({ _tag: "Invitation", token: model.route.invitation, accept: "1" }),
              replace: true,
            }),
          };
        }
        return {
          model: { ...model, submitting: false, password: "" },
          outMessage: Intent_.reloadSession({ _tag: "DefaultSignedIn" }),
        };
      }
      return {
        model: { ...model, submitting: false, password: "" },
        outMessage: Intent_.navigate(href({ _tag: "CheckEmail", email: Str.trim(model.email) })),
      };
    }
    case "sign_up_passkey":
    case "sign_in_magic":
      return { model: { ...model, submitting: false, linkState: "sent" } };
    case "reset_request":
      return {
        model: { ...model, submitting: false },
        outMessage: Intent_.navigate(
          href({ _tag: "CheckEmail", email: Str.trim(model.email) }),
          false,
        ),
      };
    case "sign_in_password":
    case "sign_in_passkey": {
      const returnTo =
        model.route._tag === "SignIn" ? safeReturnTo(model.route.returnTo) : undefined;
      return {
        model: { ...model, submitting: false },
        outMessage:
          returnTo !== undefined
            ? Intent_.reloadSession({ _tag: "Path", path: returnTo, replace: true })
            : Intent_.reloadSession({ _tag: "DefaultSignedIn" }),
      };
    }
    case "resend":
      return {
        model: {
          ...model,
          submitting: false,
          resent: true,
          infoNotice: t.t("auth.checkEmail.resent"),
        },
      };
    case "verify_link":
      return {
        model: { ...model, submitting: false, linkState: "verified" },
        outMessage:
          model.route._tag === "AuthLink" && model.route.kind === "magic"
            ? Intent_.reloadSession({ _tag: "DefaultSignedIn" })
            : undefined,
      };
    case "reset_confirm":
      // The server signs a verified user in after a reset; an unverified one gets the sign-in link.
      return sessionEstablished === true
        ? {
            model: { ...model, submitting: false },
            outMessage: Intent_.reloadSession({ _tag: "DefaultSignedIn" }),
          }
        : { model: { ...model, submitting: false, resetDone: true } };
  }
};

const failAuthSubmission = (
  model: Model,
  { seq, failure }: Extract<Message, { readonly _tag: "FailedSubmit" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq) return { model };
  if (model.route._tag === "AuthLink") {
    return {
      model: { ...model, submitting: false, linkState: "expired", submitFailure: failure },
    };
  }
  // If the server rejected the bot proof, automatically fetch a fresh challenge.
  const scope = scopeForRoute(model.route, model.signInMethod, model.signUpMethod);
  if (failure.freshBotProof && scope !== null) {
    const botSeq = model.botSeq + 1;
    return {
      model: {
        ...model,
        submitting: false,
        submitFailure: failure,
        botSeq,
        botProof: { _tag: "Solving", seq: botSeq },
      },
      commands: restartBotProof(scope, botSeq),
    };
  }
  return {
    model: { ...model, submitting: false, submitFailure: failure },
  };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  switch (model.route._tag) {
    case "SignUp":
      return t.t("auth.signUp.title");
    case "SignIn":
      return t.t("auth.signIn.title");
    case "CheckEmail":
      return t.t("auth.checkEmail.title");
    case "AuthLink":
      return model.linkState === "expired"
        ? t.t("auth.link.expired.title")
        : t.t("auth.link.verifying");
    case "ResetPassword":
      return t.t("auth.resetPassword.title");
    default:
      return t.t("auth.signIn.title");
  }
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const BotProofBar = ({
  model,
  ctx,
  send,
}: {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup => {
  const t = translator(ctx.locale);
  const state = model.botProof._tag;
  const visible = state === "Solving" || state === "Solved" || state === "Failed";
  const stackedSlot = "grid [&>*]:[grid-area:1/1] [&>*]:min-w-0";
  return (
    <div
      key="auth-bot-proof"
      data-active={String(visible)}
      class="mt-3.5 flex items-center justify-between gap-3 border-t border-outline-variant pt-3 data-[active=false]:invisible"
    >
      <div class={stackedSlot}>
        <div class={stackedSlot} role="status">
          <div
            class={botProofVariants({ state: "idle" })}
            data-active={String(state === "Solving")}
          >
            {t.t("auth.botProof.verifying")}
          </div>
          <div
            class={botProofVariants({ state: "verified" })}
            data-active={String(state === "Solved")}
          >
            <span class="inline-flex text-paid">
              <Icon name="check" size={14} />
            </span>
            <span>{t.t("auth.botProof.verified")}</span>
          </div>
        </div>
        <div class={botProofVariants({ state: "failed" })} data-active={String(state === "Failed")}>
          <Icon name="alert" size={14} />
          <span role="alert">{t.t("auth.botProof.failed")}</span>
          <Button
            label={local(ctx.locale, "retryCheck")}
            onClick={send(Message.ClickedRetryBotProof())}
            variant="ghost"
            small={true}
          />
        </div>
      </div>
      <span class={cn(ui.footnote, "select-none tracking-wider text-outline")}>ALTCHA</span>
    </div>
  );
};

const authFooterClass =
  "flex flex-wrap items-center justify-between gap-2 text-xs text-on-surface-variant";
const authHeaderClass = "flex flex-col gap-1.5";
const authFormClass = "flex flex-col gap-3.5";
const signUpMethods = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): ReadonlyArray<AuthMethodItem> => {
  const oauthItem = (provider: Model["oauthProviders"][number], size: "large" | "compact") =>
    oauthMethodItem(model, ctx, send, provider, size);
  const invited = invitationPath(model) !== undefined;
  if (invited) {
    if (Remote.dataOf(model.invitation)?.status !== "pending") return [];
    return scaleSignUpProviders(model.oauthProviders, null, oauthItem);
  }
  return scaleSignUpProviders(model.oauthProviders, signUpMethodToggle(model, send, t), oauthItem);
};

function scaleSignUpProviders(
  providers: Model["oauthProviders"],
  toggle: AuthMethodItem | null,
  oauthItem: (
    provider: Model["oauthProviders"][number],
    size: "large" | "compact",
  ) => AuthMethodItem,
): ReadonlyArray<AuthMethodItem> {
  const extra = toggle === null ? 0 : 1;
  if (providers.length + extra <= 3) {
    const items = Arr.map(providers, (provider) => oauthItem(provider, "large"));
    return toggle === null ? items : [toggle, ...items];
  }
  const { primary, rest } = partitionProviders(providers);
  const leading = primary === undefined ? [] : [oauthItem(primary, "large")];
  if (toggle !== null) {
    return [...leading, toggle, ...Arr.map(rest, (provider) => oauthItem(provider, "compact"))];
  }
  const [second, ...remaining] = rest;
  const secondItem = second === undefined ? [] : [oauthItem(second, "large")];
  return [
    ...leading,
    ...secondItem,
    ...Arr.map(remaining, (provider) => oauthItem(provider, "compact")),
  ];
}

function signUpMethodToggle(
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): AuthMethodItem {
  if (model.signUpMethod === "passkey") {
    return {
      id: "password",
      label: t.t("auth.signIn.methodPassword"),
      size: "large",
      icon: <Icon name="lock" size={16} />,
      disabled: model.submitting,
      onClick: send(Message.SelectedSignUpMethod({ method: "password" })),
      testId: "auth-method-password",
    };
  }
  return {
    id: "passkey",
    label: t.t("auth.signIn.methodPasskey"),
    size: "large",
    icon: <Icon name="key" size={16} />,
    disabled: model.submitting,
    onClick: send(Message.SelectedSignUpMethod({ method: "passkey" })),
    testId: "auth-method-passkey",
  };
}

function partitionProviders(providers: Model["oauthProviders"]) {
  const primary = Arr.contains(providers, "google") ? "google" : providers[0];
  if (primary === undefined) return { primary: undefined, rest: providers };
  return { primary, rest: Arr.filter(providers, (provider) => provider !== primary) };
}

const sharedDeviceField = (model: Model, ctx: PageContext, send: Send<Message>, id: string) =>
  sharedDeviceBox({
    id,
    locale: ctx.locale,
    checked: isSharedDevice(model),
    disabled: startHeld(model),
    onToggle: (checked) => send(Message.ToggledSharedDevice({ checked })),
  });

const signUpForm = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
) => {
  const invited = Remote.dataOf(model.invitation);
  const invite = invitationPath(model);
  const emailLocked = invite !== undefined;
  const inviteReady = model.invitation._tag === "Loaded" && invited?.status === "pending";
  return (
    <form
      class={authFormClass}
      data-slot="auth-form"
      use={(element) =>
        element
          .attr("method", "post")
          .attr("novalidate", "")
          .on("submit", send(Message.SubmittedSignUp()), { preventDefault: true })
      }
    >
      {deviceUnsyncedBanner({ show: model.deviceUnsynced, locale: ctx.locale })}
      {invited !== undefined && <Banner text={t.t("auth.signUp.invitationNote")} tone="info" />}
      {model.invitation._tag === "Failed" && [
        <Banner text={local(ctx.locale, "invitationUnavailable")} tone="error" />,
        <Button
          label={t.t("common.action.retry")}
          onClick={send(Message.ClickedRetryInvitation())}
          variant="secondary"
        />,
      ]}
      {errorText !== null && <Banner text={errorText} tone="error" />}
      <TextField
        id="auth-signup-email"
        label={t.t("common.field.email")}
        type="email"
        value={model.email}
        onInput={(value) => send(Message.ChangedEmail({ value }))}
        autocomplete="email"
        required={true}
        disabled={emailLocked}
        error={fieldIssue(t, model.submitFailure, "email")}
      />
      <TextField
        id="auth-signup-name"
        label={local(ctx.locale, "fullName")}
        value={model.name}
        onInput={(value) => send(Message.ChangedName({ value }))}
        autocomplete="name"
      />
      {model.signUpMethod === "password"
        ? [
            <TextField
              id="auth-signup-password"
              label={t.t("common.field.password")}
              type="password"
              value={model.password}
              onInput={(value) => send(Message.ChangedPassword({ value }))}
              hint={t.t("auth.signUp.passwordHint")}
              autocomplete="new-password"
              required={true}
              error={fieldIssue(t, model.submitFailure, "password")}
            />,
          ]
        : [<p class={cn(ui.small, ui.muted)}>{local(ctx.locale, "passkeySignUpHint")}</p>]}
      <Checkbox
        id="auth-signup-terms"
        label={t.t("auth.signUp.acceptTerms")}
        checked={model.acceptedTerms}
        native={true}
        onToggle={(checked) => send(Message.ToggledTerms({ checked }))}
      />
      {sharedDeviceField(model, ctx, send, "auth-signup-shared-device")}
      <Button
        label={t.t("auth.signUp.submit")}
        type="submit"
        variant="primary"
        busy={model.submitting}
        disabled={
          startHeld(model) || !isBotProofReady(model.botProof) || (emailLocked && !inviteReady)
        }
        testId="auth-signup-submit"
      />
      <AuthMethods
        items={signUpMethods(model, ctx, send, t)}
        dividerLabel={t.t("auth.signIn.or")}
      />
      <BotProofBar model={model} ctx={ctx} send={send} />
    </form>
  );
};

const signInMethods = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): ReadonlyArray<AuthMethodItem> => {
  const totalCount = model.oauthProviders.length + 2;
  const compactOverflow = totalCount > 3;

  const makeEmailToggle = (size: "large" | "compact"): AuthMethodItem =>
    model.signInMethod === "magic_link"
      ? {
          id: "password",
          label: t.t("auth.signIn.methodPassword"),
          size,
          icon: <Icon name="lock" size={16} />,
          disabled: model.submitting,
          onClick: send(Message.SelectedSignInMethod({ method: "password" })),
          testId: "auth-method-password",
        }
      : {
          id: "magic_link",
          label: t.t("auth.signIn.methodMagicLink"),
          size,
          icon: <Icon name="mail" size={16} />,
          disabled: model.submitting,
          onClick: send(Message.SelectedSignInMethod({ method: "magic_link" })),
          testId: "auth-method-magic-link",
        };

  const makePasskey = (size: "large" | "compact"): AuthMethodItem => ({
    id: "passkey",
    label: t.t("auth.signIn.methodPasskey"),
    size,
    icon: <Icon name="key" size={16} />,
    disabled: startHeld(model),
    onClick: send(Message.ClickedPasskeySignIn()),
    testId: "auth-method-passkey",
  });

  if (!compactOverflow) {
    return [
      makePasskey("large"),
      makeEmailToggle("large"),
      ...oauthMethodItems(model, ctx, send, "large"),
    ];
  }

  const primaryProvider = Arr.contains(model.oauthProviders, "google")
    ? "google"
    : model.oauthProviders[0];
  const restProviders =
    primaryProvider === undefined
      ? model.oauthProviders
      : Arr.filter(model.oauthProviders, (provider) => provider !== primaryProvider);

  return [
    ...(primaryProvider === undefined
      ? []
      : [oauthMethodItem(model, ctx, send, primaryProvider, "large")]),
    makePasskey("large"),
    ...Arr.map(restProviders, (provider) => oauthMethodItem(model, ctx, send, provider, "compact")),
    makeEmailToggle("compact"),
  ];
};

const oauthMethodItem = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  provider: Model["oauthProviders"][number],
  size: "large" | "compact",
): AuthMethodItem => ({
  id: provider,
  label: oauthCopy({ locale: ctx.locale, provider, key: "continue" }),
  size,
  icon: <OAuthProviderIcon provider={provider} />,
  disabled: startHeld(model),
  onClick: send(Message.ClickedOAuth({ provider })),
  testId: `auth-method-${provider}`,
});

const oauthMethodItems = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  size: "large" | "compact" = "large",
): ReadonlyArray<AuthMethodItem> =>
  Arr.map(model.oauthProviders, (provider) => oauthMethodItem(model, ctx, send, provider, size));

const isEmailNotVerified = (failure: Failure | null): boolean =>
  failure !== null &&
  Arr.some(failure.issues, (issue) => issue.text.key === "issue.auth.email_not_verified");

const signInSubmitButton = (model: Model, t: ReturnType<typeof translator>) =>
  model.signInMethod === "passkey" ? (
    <Button
      label={t.t("auth.signIn.withPasskey")}
      type="submit"
      variant="primary"
      icon={<Icon name="key" size={16} />}
      busy={model.submitting}
      disabled={startHeld(model)}
      testId="auth-passkey-btn"
    />
  ) : (
    <Button
      label={
        model.signInMethod === "magic_link"
          ? t.t("auth.signIn.sendLink")
          : t.t("auth.signIn.submit")
      }
      type="submit"
      variant="primary"
      busy={model.submitting}
      disabled={startHeld(model) || !isBotProofReady(model.botProof)}
      testId="auth-signin-submit"
    />
  );

const signInFields = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) =>
  model.signInMethod === "passkey" ? (
    <p class={ui.muted}>{t.t("auth.passkey.prompt")}</p>
  ) : (
    <>
      <TextField
        id="auth-signin-email"
        label={t.t("common.field.email")}
        type="email"
        value={model.email}
        onInput={(value) => send(Message.ChangedEmail({ value }))}
        autocomplete="email"
        required={true}
        error={fieldIssue(t, model.submitFailure, "email")}
      />
      {model.signInMethod === "password" && (
        <TextField
          id="auth-signin-password"
          label={t.t("common.field.password")}
          type="password"
          value={model.password}
          onInput={(value) => send(Message.ChangedPassword({ value }))}
          autocomplete="current-password"
          required={true}
          error={fieldIssue(t, model.submitFailure, "password")}
          labelAction={
            <a
              class="text-xs text-on-surface-variant no-underline hover:underline"
              href={href({ _tag: "ResetPassword" })}
            >
              {local(ctx.locale, "forgotLink")}
            </a>
          }
        />
      )}
    </>
  );

const signInForm = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
) => {
  const emailNotVerified = isEmailNotVerified(model.submitFailure);
  const onSubmit =
    model.signInMethod === "passkey"
      ? send(Message.ClickedPasskeySignIn())
      : send(Message.SubmittedSignIn());
  return (
    <form
      class={authFormClass}
      data-slot="auth-form"
      use={(element) =>
        element
          .attr("method", "post")
          .attr("novalidate", "")
          .on("submit", onSubmit, { preventDefault: true })
      }
    >
      {deviceUnsyncedBanner({ show: model.deviceUnsynced, locale: ctx.locale })}
      {model.infoNotice !== null && <Banner text={model.infoNotice} tone="info" />}
      {!emailNotVerified && errorText !== null && <Banner text={errorText} tone="error" />}
      {emailNotVerified && (
        <Button
          label={t.t("auth.checkEmail.resend")}
          onClick={send(Message.ClickedResendEmail())}
          variant="secondary"
          busy={model.submitting}
          disabled={model.submitting || Str.trim(model.email) === ""}
          testId="auth-signin-resend"
        />
      )}
      {signInFields(model, ctx, send, t)}
      {sharedDeviceField(model, ctx, send, "auth-signin-shared-device")}
      {signInSubmitButton(model, t)}
      <AuthMethods
        items={signInMethods(model, ctx, send, t)}
        dividerLabel={t.t("auth.signIn.or")}
      />
      <BotProofBar model={model} ctx={ctx} send={send} />
    </form>
  );
};

const authShell = ({
  slot,
  heading,
  subtitle,
  footerPrompt,
  footerLabel,
  footerHref,
  body,
}: {
  readonly slot: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly footerPrompt: string;
  readonly footerLabel: string;
  readonly footerHref: string;
  readonly body: Markup;
}): Markup => (
  <div
    data-slot={slot}
    class="grid w-[min(440px,100%)] grid-cols-1 overflow-hidden rounded-panel border-[length:var(--kb-panel-border-width,1px)] border-outline-variant bg-surface-container-lowest @[640px]:w-[min(780px,100%)] @[640px]:grid-cols-[minmax(224px,272px)_1fr]"
  >
    <div
      data-slot="auth-brand-rail"
      class="relative isolate flex flex-col justify-between gap-6 px-6 pt-6 pb-0 @[640px]:border-r @[640px]:border-outline-variant @[640px]:bg-surface-container-low @[640px]:p-7"
    >
      <div
        aria-hidden="true"
        class="kb-pattern pointer-events-none absolute inset-0 hidden opacity-35 @[640px]:block"
      />
      <div class="relative z-10 flex flex-col gap-3 @[640px]:gap-5">
        <div class={ui.row}>
          <Lockup layout="horizontal" height={22} />
        </div>
        <div class="flex flex-col gap-1.5">
          <h1 class="@[640px]:text-xl @[640px]:leading-7">{heading}</h1>
          <p class="hidden text-xs leading-4.5 text-on-surface-variant @[640px]:block">
            {subtitle}
          </p>
        </div>
      </div>
      <div class="relative z-10 hidden flex-wrap items-center gap-1.5 text-xs text-on-surface-variant @[640px]:flex">
        <span>{footerPrompt}</span>
        <a class="font-medium text-on-surface" href={footerHref}>
          {footerLabel}
        </a>
      </div>
    </div>
    <div class="flex flex-col gap-4.5 px-6 pt-4.5 pb-3.5 @[640px]:px-7 @[640px]:pt-7 @[640px]:pb-3.5">
      {body}
      <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 text-xs text-on-surface-variant @[640px]:hidden">
        <span>
          {footerPrompt}{" "}
          <a class="font-medium text-on-surface" href={footerHref}>
            {footerLabel}
          </a>
        </span>
      </div>
    </div>
  </div>
);

const signInShell = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
): Markup =>
  authShell({
    slot: "auth-signin-shell",
    heading: t.t("auth.signIn.title"),
    subtitle: local(ctx.locale, "signInSubtitle"),
    footerPrompt: t.t("auth.signIn.noAccount"),
    footerLabel: local(ctx.locale, "signUpLink"),
    footerHref: href({ _tag: "SignUp" }),
    body: signInForm(model, ctx, send, t, errorText),
  });

const signUpShell = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
): Markup =>
  authShell({
    slot: "auth-signup-shell",
    heading: t.t("auth.signUp.title"),
    subtitle: t.t("auth.signUp.subtitle"),
    footerPrompt: t.t("auth.signUp.haveAccount"),
    footerLabel: local(ctx.locale, "signInNow"),
    footerHref: signInPath(invitationPath(model)),
    body: signUpForm(model, ctx, send, t, errorText),
  });

const checkEmailView = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
) => (
  <div class={authFormClass} data-slot="auth-form">
    <div class={authHeaderClass}>
      <div class={ui.row}>
        <Icon name="mail" size={22} />
        <h1>{t.t("auth.checkEmail.title")}</h1>
      </div>
      <p class={ui.muted}>{t.t("auth.checkEmail.body", { email: model.email })}</p>
    </div>
    {model.infoNotice !== null && <Banner text={model.infoNotice} tone="info" />}
    {errorText !== null && <Banner text={errorText} tone="error" />}
    <Button
      label={t.t("auth.checkEmail.resend")}
      onClick={send(Message.ClickedResendEmail())}
      variant="secondary"
      busy={model.submitting}
      disabled={model.submitting}
    />
    <div class={authFooterClass}>
      <a href={href({ _tag: "SignIn" })}>{t.t("auth.checkEmail.wrongEmail")}</a>
    </div>
  </div>
);

const authLinkView = (model: Model, ctx: PageContext, t: ReturnType<typeof translator>) => {
  if (model.linkState === "verified") {
    return (
      <div class={authFormClass} data-slot="auth-form">
        <Banner text={local(ctx.locale, "verifySignIn")} tone="info" />
        <a class={buttonVariants({ variant: "primary" })} href={signInPath(undefined)}>
          {local(ctx.locale, "signInNow")}
        </a>
      </div>
    );
  }
  if (model.linkState === "expired") {
    return (
      <div class={authFormClass} data-slot="auth-form">
        <h1>{t.t("auth.link.expired.title")}</h1>
        <p class={ui.muted}>{t.t("auth.link.expired.body")}</p>
        <a class={buttonVariants({ variant: "primary" })} href={href({ _tag: "SignIn" })}>
          {t.t("auth.link.sendNew")}
        </a>
      </div>
    );
  }
  return (
    <div class={authFormClass} data-slot="auth-form" aria-busy={String(true)}>
      <MarkLoader height={32} label={t.t("auth.link.verifying")} />
      <h1>{t.t("auth.link.verifying")}</h1>
    </div>
  );
};

const resetPasswordForm = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
  route: Extract<Route, { readonly _tag: "ResetPassword" }>,
) => {
  if (model.resetDone) {
    return (
      <div class={authFormClass} data-slot="auth-form">
        <Banner text={t.t("auth.resetPassword.done")} tone="info" />
        <a class={buttonVariants({ variant: "primary" })} href={href({ _tag: "SignIn" })}>
          {local(ctx.locale, "signInNow")}
        </a>
      </div>
    );
  }
  if (route.token !== undefined) {
    return (
      <div class={authFormClass} data-slot="auth-form">
        <h1 class="text-2xl leading-8">{t.t("auth.resetPassword.title")}</h1>
        {errorText !== null && <Banner text={errorText} tone="error" />}
        <TextField
          id="auth-reset-new"
          label={t.t("auth.resetPassword.newPassword")}
          type="password"
          value={model.password}
          onInput={(value) => send(Message.ChangedPassword({ value }))}
          hint={t.t("auth.signUp.passwordHint")}
          autocomplete="new-password"
          required={true}
        />
        <TextField
          id="auth-reset-confirm"
          label={t.t("auth.resetPassword.confirmPassword")}
          type="password"
          value={model.confirmPassword}
          onInput={(value) => send(Message.ChangedConfirmPassword({ value }))}
          autocomplete="new-password"
          required={true}
        />
        <Button
          label={t.t("auth.resetPassword.submit")}
          onClick={send(Message.SubmittedResetConfirm())}
          variant="primary"
          busy={model.submitting}
          disabled={model.submitting}
        />
      </div>
    );
  }
  return (
    <div class={authFormClass} data-slot="auth-form">
      <div class={authHeaderClass}>
        <h1 class="text-2xl leading-8">{t.t("auth.resetPassword.title")}</h1>
        <p class={ui.muted}>{t.t("auth.resetPassword.requestBody")}</p>
      </div>
      {errorText !== null && <Banner text={errorText} tone="error" />}
      <TextField
        id="auth-reset-email"
        label={t.t("common.field.email")}
        type="email"
        value={model.email}
        onInput={(value) => send(Message.ChangedEmail({ value }))}
        autocomplete="email"
        required={true}
      />
      <Button
        label={t.t("auth.resetPassword.send")}
        onClick={send(Message.SubmittedResetRequest())}
        variant="primary"
        busy={model.submitting}
        disabled={model.submitting || !isBotProofReady(model.botProof)}
      />
      <div class={authFooterClass}>
        <a href={href({ _tag: "SignIn" })}>{local(ctx.locale, "backToSignIn")}</a>
      </div>
      <BotProofBar model={model} ctx={ctx} send={send} />
    </div>
  );
};

const sentLinkView = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) => (
  <div class={authFormClass} data-slot="auth-form">
    <h1>{t.t("auth.checkEmail.title")}</h1>
    <p class={ui.muted}>{t.t("auth.checkEmail.body", { email: model.email })}</p>
    <Button
      label={local(ctx.locale, "changeEmail")}
      onClick={send(Message.ClickedChangeEmail())}
      variant="secondary"
    />
  </div>
);

const authRouteView = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  errorText: string | null,
): Markup | string => {
  switch (model.route._tag) {
    case "SignUp":
      return signUpForm(model, ctx, send, t, errorText);

    case "SignIn":
      return signInForm(model, ctx, send, t, errorText);

    case "CheckEmail":
      return checkEmailView(model, send, t, errorText);

    case "AuthLink":
      return authLinkView(model, ctx, t);

    case "ResetPassword":
      return resetPasswordForm(model, ctx, send, t, errorText, model.route);

    default:
      return "";
  }
};

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const errorText =
    model.localError ??
    (model.submitFailure !== null ? failureMessage(t, model.submitFailure) : null);

  if (
    model.linkState === "idle" &&
    (model.route._tag === "SignIn" || model.route._tag === "SignUp")
  ) {
    return (
      <div class="@container grid flex-1 place-items-center px-4 pt-8 pb-14">
        {model.route._tag === "SignIn"
          ? signInShell(model, ctx, send, t, errorText)
          : signUpShell(model, ctx, send, t, errorText)}
      </div>
    );
  }

  const body =
    model.linkState === "sent"
      ? sentLinkView(model, ctx, send, t)
      : authRouteView(model, ctx, send, t, errorText);

  return (
    <div class="@container grid flex-1 place-items-center px-4 pt-8 pb-14">
      <Card padding="comfortable" class="flex w-[min(440px,100%)] flex-col gap-4.5">
        <div class={ui.row}>
          <Lockup layout="horizontal" height={22} />
        </div>
        {body}
      </Card>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
