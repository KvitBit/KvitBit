import type { OAuthProviderId } from "@kvitbit/api-contract";
import { InvitationToken } from "@kvitbit/domain/contract";
import { describeError, UiError } from "@kvitbit/ui-port/api";
import type { Locale } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { router } from "expo-router";
import { KeyRound, Lock } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { passkeyBridge } from "../../platform/passkeys/passkey-bridge";
import { useSession } from "../../session/session-provider";
import { tokenStore } from "../../session/token-store";
import {
  Banner,
  Button,
  Icon,
  Screen,
  SwitchRow,
  Text,
  TextField,
  useWindowSizeClass,
} from "../../ui";
import { lastWorkspace } from "../../workspace/last-workspace";
import { forkFeatureEffect, runFeatureEffect } from "../ui-effect";
import { acceptInvitedSignup } from "./accept-invited-signup";
import { checkEmailHref, inviteReturnTo } from "./auth-links";
import { makeOAuthMethodItem, partitionOAuthProviders } from "./auth-method-helpers";
import { type AuthMethodItem, AuthMethods } from "./auth-methods";
import type { AuthClient, AuthResult, AuthSession } from "./auth-port";
import { AuthFooterLink, AuthShell } from "./auth-shell";
import { BotProofWidget } from "./bot-proof-widget";
import { CheckEmailScreen } from "./check-email-screen";
import { useAuthClient } from "./use-auth-client";
import { type BotProofHandle, useBotProof } from "./use-bot-proof";
import { useSignInOAuth } from "./use-sign-in-oauth";

const MIN_PASSWORD_LENGTH = 10;
type SignupMethod = "password" | "passkey";

type SignUpErrors = Partial<Record<"name" | "email" | "password" | "terms", string>>;

function makeSignUpMethodToggle({
  t,
  method,
  busy,
  onChangeMethod,
}: {
  readonly t: I18n["t"];
  readonly method: SignupMethod;
  readonly busy: boolean;
  readonly onChangeMethod: (method: SignupMethod) => void;
}): AuthMethodItem {
  if (method === "passkey") {
    return {
      id: "password",
      label: t("auth.signIn.methodPassword"),
      size: "large",
      icon: <Icon icon={Lock} size={18} color="onSurface" />,
      disabled: busy,
      testID: "sign-up-method-password",
      onPress: () => onChangeMethod("password"),
    };
  }
  return {
    id: "passkey",
    label: t("auth.signIn.methodPasskey"),
    size: "large",
    icon: <Icon icon={KeyRound} size={18} color="onSurface" />,
    disabled: busy,
    testID: "sign-up-method-passkey",
    onPress: () => onChangeMethod("passkey"),
  };
}

function buildSignUpMethods({
  t,
  local,
  method,
  invited,
  busy,
  oauthDisabled,
  providers,
  onSelectOAuth,
  onChangeMethod,
}: {
  readonly t: I18n["t"];
  readonly local: I18n["local"];
  readonly method: SignupMethod;
  readonly invited: boolean;
  readonly busy: boolean;
  readonly oauthDisabled: boolean;
  readonly providers: ReadonlyArray<OAuthProviderId>;
  readonly onSelectOAuth: (provider: OAuthProviderId) => void;
  readonly onChangeMethod: (method: SignupMethod) => void;
}): ReadonlyArray<AuthMethodItem> {
  const oauthItem = (provider: OAuthProviderId, size: "large" | "compact"): AuthMethodItem =>
    makeOAuthMethodItem({
      provider,
      size,
      local,
      busy,
      disabled: oauthDisabled,
      onSelect: onSelectOAuth,
    });
  const toggle = invited ? null : makeSignUpMethodToggle({ t, method, busy, onChangeMethod });

  if (providers.length + (toggle === null ? 0 : 1) <= 3) {
    const oauthItems = Arr.map(providers, (p) => oauthItem(p, "large"));
    return toggle === null ? oauthItems : [toggle, ...oauthItems];
  }

  const { primary, rest } = partitionOAuthProviders(providers);
  const leading = primary === undefined ? [] : [oauthItem(primary, "large")];
  if (toggle !== null) {
    return [...leading, toggle, ...Arr.map(rest, (p) => oauthItem(p, "compact"))];
  }
  const [second, ...remaining] = rest;
  const secondItem = second === undefined ? [] : [oauthItem(second, "large")];
  return [...leading, ...secondItem, ...Arr.map(remaining, (p) => oauthItem(p, "compact"))];
}

function SignUpFooter({
  t,
  returnTo,
}: {
  readonly t: I18n["t"];
  readonly returnTo: string | null;
}) {
  return (
    <AuthFooterLink
      prompt={t("auth.signUp.haveAccount")}
      actionLabel={t("common.action.signIn")}
      onPress={() =>
        navigate(returnTo === null ? { _tag: "SignIn" } : { _tag: "SignIn", returnTo })
      }
      testID="sign-up-to-signin"
    />
  );
}

function SignUpFormBody({
  i18n,
  form,
  actions,
  invited,
  methods,
  isWide,
}: {
  readonly i18n: I18n;
  readonly form: SignUpForm;
  readonly actions: ReturnType<typeof useSignUpActions>;
  readonly invited: boolean;
  readonly methods: ReadonlyArray<AuthMethodItem>;
  readonly isWide: boolean;
}) {
  const { t, local } = i18n;
  const { bot, busy, errorBanner, handleSubmit } = actions;
  return (
    <View className="gap-4">
      {invited ? <Banner tone="info" text={t("auth.signUp.invitationNote")} /> : null}
      {errorBanner === null ? null : <Banner tone="error" text={errorBanner} />}

      <View className="gap-3">
        <TextField
          label={t("common.field.name")}
          value={form.name}
          onChangeText={form.setName}
          error={form.fieldErrors.name ?? null}
          autoComplete="name"
          disabled={busy}
          testID="sign-up-name"
        />

        <TextField
          label={t("common.field.email")}
          value={form.email}
          onChangeText={form.setEmail}
          error={form.fieldErrors.email ?? null}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          disabled={busy || form.emailLocked}
          testID="sign-up-email"
        />

        {form.method === "password" ? (
          <TextField
            label={t("common.field.password")}
            value={form.password}
            onChangeText={form.setPassword}
            error={form.fieldErrors.password ?? null}
            supporting={t("auth.signUp.passwordHint")}
            secureTextEntry
            autoComplete="new-password"
            disabled={busy}
            testID="sign-up-password"
          />
        ) : (
          <Text variant="bodySmall" color="onSurfaceVariant">
            {local({
              cs: "Po potvrzení e-mailu si vytvoříte přístupový klíč.",
              en: "Confirm your email to set up a passkey.",
            })}
          </Text>
        )}

        <SwitchRow
          label={t("auth.signUp.acceptTerms")}
          value={form.acceptedTerms}
          onChange={form.setAcceptedTerms}
          disabled={busy}
        />

        <BotProofWidget
          state={bot.state}
          visible={bot.visible}
          onRetry={() => {
            bot.restart();
          }}
        />

        <Button
          label={t("auth.signUp.submit")}
          onPress={() => {
            handleSubmit();
          }}
          busy={busy}
          disabled={bot.state._tag === "Failed"}
          testID="sign-up-submit"
        />
      </View>

      <AuthMethods items={methods} dividerLabel={t("auth.signIn.or")} isWide={isWide} />
    </View>
  );
}

export function SignUpScreen(props: {
  readonly invitation?: string;
  readonly lockedEmail?: string;
  readonly authClient?: AuthClient;
}) {
  const i18n = useI18n();
  const layout = useWindowSizeClass();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const { origin } = useSession();
  const form = useSignUpForm(props.lockedEmail);
  const actions = useSignUpActions({ auth, i18n, origin, invitation: props.invitation, form });
  const oauth = useSignInOAuth({
    mode: "signup",
    returnTo: actions.returnTo,
    invitationToken: props.invitation,
    disabled: form.acceptedTerms === false,
    busy: actions.busy,
    setBusy: actions.setBusy,
    setErrorBanner: actions.setErrorBanner,
  });
  const { invitedAccount, passkeyEmail } = actions;

  if (props.invitation !== undefined && invitedAccount !== null) {
    const invitation = props.invitation;
    const { t } = i18n;
    return (
      <Screen title={t("app.name")} maxWidth="narrow">
        {actions.errorBanner === null ? null : <Banner tone="error" text={actions.errorBanner} />}
        <Button
          label={t("invitation.landing.accept")}
          onPress={() => {
            actions.retryInvitation(invitation, invitedAccount);
          }}
          busy={actions.busy}
          testID="invited-signup-join"
        />
      </Screen>
    );
  }

  if (passkeyEmail !== null) {
    return (
      <CheckEmailScreen
        email={passkeyEmail}
        authClient={auth}
        resend={() => actions.sendLink(passkeyEmail)}
        onWrongEmail={actions.clearPasskeyEmail}
      />
    );
  }

  const invited = props.invitation !== undefined;
  const methods = buildSignUpMethods({
    t: i18n.t,
    local: i18n.local,
    method: form.method,
    invited,
    busy: actions.busy,
    oauthDisabled: form.acceptedTerms === false,
    providers: oauth.providers,
    onSelectOAuth: oauth.onSelect,
    onChangeMethod: actions.changeMethod,
  });

  return (
    <AuthShell
      brandName={i18n.t("app.name")}
      title={i18n.t("auth.signUp.title")}
      compactTitle={i18n.t("auth.signUp.title")}
      subtitle={i18n.t("auth.signUp.subtitle")}
      footer={<SignUpFooter t={i18n.t} returnTo={actions.returnTo} />}
      isWide={layout.isWide}
      shellTestID="sign-up-split-shell"
      brandRailTestID="sign-up-brand-rail"
      mobileBrandTestID="sign-up-mobile-brand"
      formCenterTestID="sign-up-form-center"
    >
      <SignUpFormBody
        i18n={i18n}
        form={form}
        actions={actions}
        invited={invited}
        methods={methods}
        isWide={layout.isWide}
      />
    </AuthShell>
  );
}

function useSignUpForm(lockedEmail: string | undefined) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState(lockedEmail ?? "");
  const [password, setPassword] = useState("");
  const [method, setMethod] = useState<SignupMethod>("password");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<SignUpErrors>({});
  return {
    name,
    setName,
    email: lockedEmail ?? email,
    setEmail,
    emailLocked: lockedEmail !== undefined,
    password,
    setPassword,
    method,
    setMethod,
    acceptedTerms,
    setAcceptedTerms,
    fieldErrors,
    setFieldErrors,
  };
}

type SignUpForm = ReturnType<typeof useSignUpForm>;
interface SignUpServices {
  readonly auth: AuthClient;
  readonly i18n: I18n;
  readonly origin: string;
  readonly invitation: string | undefined;
}

function useSignUpActions({
  auth,
  i18n,
  origin,
  invitation,
  form,
}: SignUpServices & {
  readonly form: SignUpForm;
}) {
  const [passkeyEmail, setPasskeyEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [invitedAccount, setInvitedAccount] = useState<AuthSession | null>(null);
  const bot = useBotProof({ scope: signUpScope(invitation, form.method), initial: "auto" });
  const returnTo = inviteReturnTo(invitation);
  const sendLink = (address: string) =>
    runFeatureEffect(sendPasskeyLink(auth, bot, address, { name: form.name, locale: i18n.locale }));
  const submit: SignUpSubmission = {
    i18n,
    origin,
    setBusy,
    setErrorBanner,
    auth,
    bot,
    busy,
    invitation,
    returnTo,
    sendLink,
    setPasskeyEmail,
    setInvitedAccount,
  };

  return {
    bot,
    busy,
    setBusy,
    setErrorBanner,
    errorBanner,
    returnTo,
    invitedAccount,
    passkeyEmail,
    sendLink,
    clearPasskeyEmail: () => setPasskeyEmail(null),
    changeMethod: (next: SignupMethod) => {
      if (busy || next === form.method) return;
      form.setMethod(next);
      form.setPassword("");
      form.setFieldErrors({});
      setErrorBanner(null);
    },
    handleSubmit: () => runFeatureEffect(submitSignUp(form, submit)),
    retryInvitation: (token: string, account: AuthSession) => {
      forkFeatureEffect(joinInvitation(submit, token, account));
    },
  };
}

function signUpScope(invitation: string | undefined, method: SignupMethod) {
  if (invitation !== undefined) return "invitation_accept";
  return method === "passkey" ? "magic_link" : "sign_up";
}

interface SignUpSubmission extends SignUpServices {
  readonly bot: BotProofHandle;
  readonly busy: boolean;
  readonly returnTo: string | null;
  readonly sendLink: (address: string) => Promise<AuthResult<void>>;
  readonly setBusy: (busy: boolean) => void;
  readonly setErrorBanner: (error: string | null) => void;
  readonly setPasskeyEmail: (email: string) => void;
  readonly setInvitedAccount: (account: AuthSession) => void;
}

function validateSignUp(
  {
    name,
    email,
    password,
    method,
    acceptedTerms,
  }: Pick<SignUpForm, "name" | "email" | "password" | "method" | "acceptedTerms">,
  t: I18n["t"],
) {
  const errors: SignUpErrors = {};
  if (name.length === 0) errors.name = t("issue.form.required");
  if (!Str.includes("@")(email)) errors.email = t("issue.form.email_invalid");
  if (method === "password" && password.length < MIN_PASSWORD_LENGTH) {
    errors.password = t("issue.form.password_too_short", { min: MIN_PASSWORD_LENGTH });
  }
  if (!acceptedTerms) errors.terms = t("issue.form.terms_required");
  return errors;
}

const submitSignUp = Effect.fn("SignUpScreen.submit")(function* (
  form: SignUpForm,
  actions: SignUpSubmission,
) {
  if (actions.busy) return;
  const input = { name: Str.trim(form.name), email: Str.trim(form.email), password: form.password };
  const errors = validateSignUp(
    { ...input, method: form.method, acceptedTerms: form.acceptedTerms },
    actions.i18n.t,
  );
  if (!Rec.isEmptyReadonlyRecord<string, string | undefined>(errors)) {
    form.setFieldErrors(errors);
    actions.setErrorBanner(errors.terms ?? null);
    return;
  }

  form.setFieldErrors({});
  actions.setErrorBanner(null);
  actions.setBusy(true);

  if (form.method === "passkey") {
    yield* submitWithPasskey(input.email, actions);
    return;
  }
  yield* submitWithPassword(input, actions);
});

const submitWithPasskey = Effect.fn("SignUpScreen.submitWithPasskey")(function* (
  email: string,
  { i18n, sendLink, setBusy, setErrorBanner, setPasskeyEmail }: SignUpSubmission,
) {
  if ((yield* Effect.promise(() => passkeyBridge.availability())) === "unavailable") {
    setBusy(false);
    setErrorBanner(i18n.t("auth.passkey.unsupported"));
    return;
  }
  const result = yield* Effect.promise(() => sendLink(email));
  setBusy(false);
  if (result._tag === "Ok") setPasskeyEmail(email);
  else if (result._tag === "Err") setErrorBanner(i18n.text(describeError(result.error).text));
});

const sendPasskeyLink = Effect.fn("SignUpScreen.sendPasskeyLink")(function* (
  auth: AuthClient,
  bot: BotProofHandle,
  address: string,
  { name, locale }: { readonly name: string; readonly locale: Locale },
) {
  const fresh = yield* Effect.promise(() => bot.ensureFresh());
  if (fresh._tag === "Failed") return { _tag: "Err" as const, error: fresh.error };
  if (fresh._tag !== "Solved" && fresh._tag !== "NotRequired")
    return { _tag: "Err" as const, error: UiError.offline };
  const result = yield* Effect.promise(() =>
    auth.sendMagicLink(address, fresh._tag === "Solved" ? fresh.payload : null, "/passkey-setup", {
      name: Str.trim(name),
      locale,
    }),
  );
  if (result._tag === "Ok" || (result._tag === "Err" && result.error._tag === "InvalidBotProof")) {
    forkFeatureEffect(Effect.promise(bot.restart));
  }
  return result;
});

const submitWithPassword = Effect.fn("SignUpScreen.submitWithPassword")(function* (
  input: { readonly email: string; readonly password: string; readonly name: string },
  actions: SignUpSubmission,
) {
  const { auth, bot, i18n, invitation, returnTo, setBusy, setErrorBanner } = actions;
  const fresh = yield* Effect.promise(() => bot.ensureFresh());
  if (fresh._tag === "Failed") {
    setBusy(false);
    setErrorBanner(i18n.t("auth.botProof.failed"));
    return;
  }
  const proof = fresh._tag === "Solved" ? fresh.payload : null;
  const result = yield* Effect.promise(() =>
    auth.signUpEmail({ ...input, locale: i18n.locale, invitation }, proof),
  );
  setBusy(false);
  if (result._tag === "Cancelled") return;
  if (result._tag === "Err") {
    if (result.error._tag === "InvalidBotProof") forkFeatureEffect(Effect.promise(bot.restart));
    setErrorBanner(i18n.text(describeError(result.error).text));
    return;
  }
  if (invitation === undefined) {
    router.push(checkEmailHref(input.email, returnTo));
    return;
  }
  if (result.value === null) {
    setErrorBanner(i18n.t("auth.genericError"));
    return;
  }
  actions.setInvitedAccount(result.value);
  yield* joinInvitation(actions, invitation, result.value);
});

const joinInvitation = Effect.fn("joinInvitation")(function* (
  {
    i18n,
    origin,
    setBusy,
    setErrorBanner,
  }: Pick<SignUpSubmission, "i18n" | "origin" | "setBusy" | "setErrorBanner">,
  rawToken: string,
  account: AuthSession,
) {
  setBusy(true);
  setErrorBanner(null);
  const token = Schema.decodeOption(InvitationToken)(rawToken);
  if (token._tag === "None") {
    setErrorBanner(i18n.t("auth.genericError"));
    setBusy(false);
    return;
  }
  yield* Effect.gen(function* () {
    const joined = yield* Effect.promise(() =>
      acceptInvitedSignup({
        origin,
        locale: i18n.locale,
        token: token.value,
        bearer: tokenStore.usesBearer ? account.token : null,
      }),
    );
    if (joined._tag === "Err") {
      setErrorBanner(i18n.text(describeError(joined.error).text));
      return;
    }
    yield* Effect.promise(() => lastWorkspace.write(joined.value.slug));
    navigate({ _tag: "Dashboard", ws: joined.value.slug }, { replace: true });
  }).pipe(
    Effect.catchCause(() => Effect.sync(() => setErrorBanner(i18n.t("auth.genericError")))),
    Effect.ensuring(Effect.sync(() => setBusy(false))),
  );
});
