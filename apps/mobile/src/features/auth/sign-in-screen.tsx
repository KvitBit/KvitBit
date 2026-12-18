import type { OAuthProviderId } from "@kvitbit/api-contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import KeyRound from "lucide-react-native/icons/key-round";
import Lock from "lucide-react-native/icons/lock";
import Mail from "lucide-react-native/icons/mail";
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { LocalCopy } from "../../i18n/i18n-context";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { safeReturnTo } from "../../navigation/return-to";
import { navigate } from "../../navigation/routes";
import { Banner, Button, Icon, Text, TextField, useWindowSizeClass } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import { authErrorText } from "./auth-error-text";
import { checkEmailHref } from "./auth-links";
import { makeOAuthMethodItem, partitionOAuthProviders } from "./auth-method-helpers";
import { type AuthMethodItem, AuthMethods } from "./auth-methods";
import type { AuthClient } from "./auth-port";
import { AuthFooterLink, AuthShell } from "./auth-shell";
import { BotProofWidget } from "./bot-proof-widget";
import { useAuthClient } from "./use-auth-client";
import { type BotProofHandle, useBotProof } from "./use-bot-proof";
import { useSignInOAuth } from "./use-sign-in-oauth";

type SignInMode = "password" | "magic_link";

export { safeReturnTo } from "../../navigation/return-to";

const hasIssueCode = (error: UiError, code: string): boolean =>
  error._tag === "Invalid" &&
  Arr.some<{ readonly code: string }>(error.issues, (i) => i.code === code);

type SubmitFeedback = Pick<I18n, "t" | "text"> & {
  readonly auth: AuthClient;
  readonly setBusy: (busy: boolean) => void;
  readonly setErrorBanner: (banner: string | null) => void;
};

type SignInDestination = ReturnType<typeof safeReturnTo>;

const afterSignedIn = (returnTo: SignInDestination) => {
  router.replace(returnTo ?? "/");
};

const submitPassword = Effect.fnUntraced(function* ({
  auth,
  setBusy,
  setErrorBanner,
  t,
  text,
  email,
  password,
  signInBot,
  returnTo,
  failures,
  setFailures,
}: SubmitFeedback & {
  readonly email: string;
  readonly password: string;
  readonly signInBot: BotProofHandle;
  readonly returnTo: SignInDestination;
  readonly failures: number;
  readonly setFailures: (failures: number) => void;
}) {
  const trimmed = Str.trim(email);
  if (trimmed.length === 0 || password.length === 0) {
    setErrorBanner(t("error.invalid"));
    return;
  }
  setBusy(true);
  setErrorBanner(null);

  let proof: string | null = signInBot.payload;
  if (signInBot.state._tag !== "NotRequired") {
    const fresh = yield* Effect.promise(() => signInBot.ensureFresh());
    if (fresh._tag === "Solved") proof = fresh.payload;
    else if (fresh._tag === "Failed") {
      setBusy(false);
      setErrorBanner(t("auth.botProof.failed"));
      return;
    }
  }

  const res = yield* Effect.promise(() => auth.signInEmail({ email: trimmed, password }, proof));
  setBusy(false);

  if (res._tag === "Ok") {
    afterSignedIn(returnTo);
    return;
  }
  if (res._tag === "Cancelled") return;

  if (hasIssueCode(res.error, "auth.email_not_verified")) {
    router.push(checkEmailHref(trimmed, returnTo));
    return;
  }
  const nextFailures = failures + 1;
  setFailures(nextFailures);
  if (
    res.error._tag === "InvalidBotProof" ||
    hasIssueCode(res.error, "auth.bot_proof_required") ||
    nextFailures >= 3
  ) {
    signInBot.restart();
  }
  setErrorBanner(text(describeError(res.error).text));
}, runFeatureEffect);

const submitMagicLink = Effect.fnUntraced(function* ({
  auth,
  setBusy,
  setErrorBanner,
  t,
  text,
  email,
  magicBot,
  returnTo,
  setMagicSent,
}: SubmitFeedback & {
  readonly email: string;
  readonly magicBot: BotProofHandle;
  readonly returnTo: SignInDestination;
  readonly setMagicSent: (sent: boolean) => void;
}) {
  const trimmed = Str.trim(email);
  if (trimmed.length === 0) {
    setErrorBanner(t("issue.form.email_invalid"));
    return;
  }
  setBusy(true);
  setErrorBanner(null);
  const fresh = yield* Effect.promise(() => magicBot.ensureFresh());
  if (fresh._tag === "Failed") {
    setBusy(false);
    setErrorBanner(t("auth.botProof.failed"));
    return;
  }
  const proof = fresh._tag === "Solved" ? fresh.payload : null;
  const res = yield* Effect.promise(() => auth.sendMagicLink(trimmed, proof, returnTo));
  setBusy(false);

  if (res._tag === "Ok") {
    setMagicSent(true);
    return;
  }
  if (res._tag === "Cancelled") return;
  if (res.error._tag === "InvalidBotProof") magicBot.restart();
  setErrorBanner(text(describeError(res.error).text));
}, runFeatureEffect);

const submitPasskey = Effect.fnUntraced(function* ({
  auth,
  setBusy,
  setErrorBanner,
  text,
  returnTo,
}: Omit<SubmitFeedback, "t"> & { readonly returnTo: SignInDestination }) {
  setBusy(true);
  setErrorBanner(null);
  const res = yield* Effect.promise(() => auth.passkeySignIn());
  setBusy(false);
  if (res._tag === "Ok") {
    afterSignedIn(returnTo);
    return;
  }
  // Flow 1.5: cancelling the passkey prompt returns quietly with no error banner.
  if (res._tag === "Cancelled") return;
  setErrorBanner(text(authErrorText(res.error)));
}, runFeatureEffect);

interface SignInScreenProps {
  readonly returnTo?: string;
  readonly emailVerified?: boolean;
  readonly authClient?: AuthClient;
}

function useSignInForm(props: SignInScreenProps) {
  const { t, text } = useI18n();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const returnTo = safeReturnTo(props.returnTo);

  const [mode, setMode] = useState<SignInMode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [magicSent, setMagicSent] = useState<boolean>(false);
  const [failures, setFailures] = useState(0);

  const signInBot = useBotProof({ scope: "sign_in", initial: "idle" });
  const magicBot = useBotProof({
    scope: "magic_link",
    initial: mode === "magic_link" ? "auto" : "idle",
  });

  const feedback = { auth, setBusy, setErrorBanner, t, text };
  const handlePasswordSubmit = () =>
    submitPassword({ ...feedback, email, password, signInBot, returnTo, failures, setFailures });
  const handleMagicLinkSubmit = () =>
    submitMagicLink({ ...feedback, email, magicBot, returnTo, setMagicSent });
  const handlePasskey = () => submitPasskey({ ...feedback, returnTo });

  const handleModeChange = (next: SignInMode) => {
    setMode(next);
    setErrorBanner(null);
    setMagicSent(false);
    if (next === "magic_link") magicBot.start();
  };

  return {
    t,
    emailVerified: props.emailVerified,
    errorBanner,
    magicSent,
    mode,
    onModeChange: handleModeChange,
    email,
    setEmail,
    password,
    setPassword,
    busy,
    activeBot: mode === "password" ? signInBot : magicBot,
    onSubmit: mode === "password" ? handlePasswordSubmit : handleMagicLinkSubmit,
    handlePasskey,
    returnTo,
    setBusy,
    setErrorBanner,
  };
}

const SIGN_IN_SUBTITLE: LocalCopy = {
  en: "Invoicing, VAT recaps, and accounting exports in one workspace.",
  cs: "Fakturace, rekapitulace DPH a účetní exporty na jednom místě.",
  pl: "Fakturowanie, zestawienia VAT i eksporty księgowe w jednym miejscu.",
  sk: "Fakturácia, prehľady DPH a účtovné exporty na jednom mieste.",
  uk: "Рахунки, звіти з ПДВ і бухгалтерські експорти в одному місці.",
  vi: "Lập hóa đơn, báo cáo thuế GTGT và xuất dữ liệu kế toán ở cùng một nơi.",
};

function buildSignInMethods({
  t,
  local,
  mode,
  busy,
  providers,
  onSelectOAuth,
  onModeChange,
  onPasskey,
}: {
  readonly t: I18n["t"];
  readonly local: I18n["local"];
  readonly mode: SignInMode;
  readonly busy: boolean;
  readonly providers: ReadonlyArray<OAuthProviderId>;
  readonly onSelectOAuth: (provider: OAuthProviderId) => void;
  readonly onModeChange: (mode: SignInMode) => void;
  readonly onPasskey: () => void;
}): ReadonlyArray<AuthMethodItem> {
  const compactOverflow = providers.length + 2 > 3;

  const makeOAuthItem = (provider: OAuthProviderId, size: "large" | "compact"): AuthMethodItem =>
    makeOAuthMethodItem({ provider, size, local, busy, onSelect: onSelectOAuth });

  const passkeyItem = (size: "large" | "compact"): AuthMethodItem => ({
    id: "passkey",
    label: t("auth.signIn.methodPasskey"),
    size,
    icon: <Icon icon={KeyRound} size={18} color="onSurface" />,
    disabled: busy,
    busy,
    testID: "sign-in-passkey",
    onPress: onPasskey,
  });

  const emailToggleItem = (size: "large" | "compact"): AuthMethodItem =>
    mode === "magic_link"
      ? {
          id: "password",
          label: t("auth.signIn.methodPassword"),
          size,
          icon: <Icon icon={Lock} size={18} color="onSurface" />,
          disabled: busy,
          testID: "sign-in-method-password",
          onPress: () => onModeChange("password"),
        }
      : {
          id: "magic_link",
          label: t("auth.signIn.methodMagicLink"),
          size,
          icon: <Icon icon={Mail} size={18} color="onSurface" />,
          disabled: busy,
          testID: "sign-in-method-magic-link",
          onPress: () => onModeChange("magic_link"),
        };

  if (!compactOverflow) {
    return [
      passkeyItem("large"),
      emailToggleItem("large"),
      ...Arr.map(providers, (p) => makeOAuthItem(p, "large")),
    ];
  }

  const { primary, rest } = partitionOAuthProviders(providers);

  return [
    ...(primary === undefined ? [] : [makeOAuthItem(primary, "large")]),
    passkeyItem("large"),
    ...Arr.map(rest, (p) => makeOAuthItem(p, "compact")),
    emailToggleItem("compact"),
  ];
}

function SignInFooter({ t }: { readonly t: I18n["t"] }) {
  return (
    <AuthFooterLink
      prompt={t("auth.signIn.noAccount")}
      actionLabel={t("common.action.signUp")}
      onPress={() => navigate({ _tag: "SignUp" })}
      testID="sign-in-to-signup"
    />
  );
}

function SignInFormBody({
  form,
  methods,
  isWide,
}: {
  readonly form: ReturnType<typeof useSignInForm>;
  readonly methods: ReadonlyArray<AuthMethodItem>;
  readonly isWide: boolean;
}) {
  const { t, emailVerified, errorBanner, magicSent, mode, email, setEmail, password, setPassword } =
    form;
  const { busy, activeBot, onSubmit } = form;
  return (
    <View className="gap-4">
      {emailVerified === true && <Banner tone="info" text={t("auth.link.verified")} />}
      {errorBanner !== null && <Banner tone="error" text={errorBanner} />}
      {magicSent && (
        <Banner tone="info" text={t("auth.checkEmail.body", { email: Str.trim(email) })} />
      )}

      <View className="gap-3">
        <TextField
          label={t("common.field.email")}
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          disabled={busy}
          testID="sign-in-email"
        />

        {mode === "password" && (
          <TextField
            label={t("common.field.password")}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="password"
            disabled={busy}
            testID="sign-in-password"
            labelAction={
              <Pressable
                accessibilityRole="button"
                onPress={() => navigate({ _tag: "ResetPassword" })}
                testID="sign-in-forgot"
                className="min-h-12 min-w-12 justify-center active:opacity-70"
              >
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {t("auth.signIn.forgotPassword")}
                </Text>
              </Pressable>
            }
          />
        )}

        <BotProofWidget
          state={activeBot.state}
          visible={activeBot.visible}
          onRetry={() => {
            activeBot.restart();
          }}
        />

        <Button
          label={mode === "password" ? t("auth.signIn.submit") : t("auth.signIn.sendLink")}
          onPress={onSubmit}
          {...(mode === "magic_link" ? { icon: Mail } : {})}
          busy={busy}
          disabled={activeBot.state._tag === "Failed"}
          testID="sign-in-submit"
        />
      </View>

      <AuthMethods items={methods} dividerLabel={t("auth.signIn.or")} isWide={isWide} />
    </View>
  );
}

export function SignInScreen(props: SignInScreenProps) {
  const { local } = useI18n();
  const layout = useWindowSizeClass();
  const form = useSignInForm(props);
  const oauth = useSignInOAuth({
    mode: "signin",
    returnTo: form.returnTo,
    busy: form.busy,
    setBusy: form.setBusy,
    setErrorBanner: form.setErrorBanner,
  });

  const methods = buildSignInMethods({
    t: form.t,
    local,
    mode: form.mode,
    busy: form.busy,
    providers: oauth.providers,
    onSelectOAuth: oauth.onSelect,
    onModeChange: form.onModeChange,
    onPasskey: () => {
      form.handlePasskey();
    },
  });

  return (
    <AuthShell
      brandName={form.t("app.name")}
      title={form.t("auth.signIn.title")}
      compactTitle={form.t("auth.signIn.submit")}
      subtitle={local(SIGN_IN_SUBTITLE)}
      footer={<SignInFooter t={form.t} />}
      isWide={layout.isWide}
      shellTestID="sign-in-split-shell"
      brandRailTestID="sign-in-brand-rail"
      mobileBrandTestID="sign-in-mobile-brand"
      formCenterTestID="sign-in-form-center"
    >
      <SignInFormBody form={form} methods={methods} isWide={layout.isWide} />
    </AuthShell>
  );
}
