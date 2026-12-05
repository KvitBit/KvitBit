import type { OAuthProviderId } from "@kvitbit/api-contract";
import { brandColors, MARK_VIEW_BOX, markMasters } from "@kvitbit/brand";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import { KeyRound, Lock, Mail } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { safeReturnTo } from "../../navigation/return-to";
import { navigate } from "../../navigation/routes";
import { useAppTheme } from "../../theme/theme-provider";
import { Banner, Button, Card, Icon, Screen, Text, TextField, useWindowSizeClass } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import { checkEmailHref } from "./auth-links";
import { type AuthMethodItem, AuthMethods } from "./auth-methods";
import type { AuthClient } from "./auth-port";
import { BotProofWidget } from "./bot-proof-widget";
import { OAuthProviderIcon } from "./oauth-provider-icon";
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
  setErrorBanner(text(describeError(res.error).text));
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

const PROVIDER_LABELS: Readonly<
  Record<OAuthProviderId, { readonly en: string; readonly cs: string; readonly short: string }>
> = {
  google: { en: "Continue with Google", cs: "Pokračovat přes Google", short: "Google" },
  github: { en: "Continue with GitHub", cs: "Pokračovat přes GitHub", short: "GitHub" },
  gitlab: { en: "Continue with GitLab", cs: "Pokračovat přes GitLab", short: "GitLab" },
  chatgpt: { en: "Continue with ChatGPT", cs: "Pokračovat přes ChatGPT", short: "ChatGPT" },
};

const SIGN_IN_SUBTITLE = {
  en: "Invoicing, VAT recaps, and accounting exports in one workspace.",
  cs: "Fakturace, rekapitulace DPH a účetní exporty na jednom místě.",
} as const;

function SignInBrandMark({ size = 24 }: { readonly size?: number }) {
  const { effective } = useAppTheme();
  const [stem, chevron, bit] = markMasters[effective.scheme].paths;
  const fill = effective.scheme === "dark" ? brandColors.inkOnDark : brandColors.inkOnLight;
  return (
    <Svg width={size} height={size} viewBox={MARK_VIEW_BOX}>
      <Path fill={fill} d={stem} />
      <Path fill={fill} d={chevron} />
      <Path fill={fill} d={bit} />
    </Svg>
  );
}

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

  const makeOAuthItem = (provider: OAuthProviderId, size: "large" | "compact"): AuthMethodItem => ({
    id: provider,
    label: local(PROVIDER_LABELS[provider]),
    shortLabel: PROVIDER_LABELS[provider].short,
    size,
    icon: <OAuthProviderIcon provider={provider} size={18} />,
    disabled: busy,
    busy,
    testID: provider === "google" ? "google-sign-in" : `oauth-sign-in-${provider}`,
    onPress: () => onSelectOAuth(provider),
  });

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

  const primaryProvider = Arr.contains(providers, "google") ? "google" : providers[0];
  const restProviders =
    primaryProvider === undefined
      ? providers
      : Arr.filter(providers, (provider) => provider !== primaryProvider);

  return [
    ...(primaryProvider === undefined ? [] : [makeOAuthItem(primaryProvider, "large")]),
    passkeyItem("large"),
    ...Arr.map(restProviders, (p) => makeOAuthItem(p, "compact")),
    emailToggleItem("compact"),
  ];
}

function SignInFooter({ t }: { readonly t: I18n["t"] }) {
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      <Text variant="bodySmall" color="onSurfaceVariant">
        {t("auth.signIn.noAccount")}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => navigate({ _tag: "SignUp" })}
        testID="sign-in-to-signup"
        className="py-1 active:opacity-70"
      >
        <Text variant="labelLarge" color="primary">
          {t("common.action.signUp")}
        </Text>
      </Pressable>
    </View>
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
      {emailVerified === true ? <Banner tone="info" text={t("auth.link.verified")} /> : null}
      {errorBanner === null ? null : <Banner tone="error" text={errorBanner} />}
      {magicSent ? (
        <Banner tone="info" text={t("auth.checkEmail.body", { email: Str.trim(email) })} />
      ) : null}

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

        {mode === "password" ? (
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
                className="active:opacity-70"
              >
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {t("auth.signIn.forgotPassword")}
                </Text>
              </Pressable>
            }
          />
        ) : null}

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

  if (layout.isWide) {
    return (
      <Screen maxWidth="default">
        <View
          testID="sign-in-split-shell"
          className="w-full max-w-3xl flex-row self-center overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest"
        >
          <View
            testID="sign-in-brand-rail"
            className="w-64 justify-between gap-6 border-r border-outline-variant bg-surface-container-low p-6"
          >
            <View className="gap-4">
              <SignInBrandMark size={28} />
              <View className="gap-1.5">
                <Text variant="headlineSmall" accessibilityRole="header">
                  {form.t("auth.signIn.title")}
                </Text>
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {local(SIGN_IN_SUBTITLE)}
                </Text>
              </View>
            </View>
            <SignInFooter t={form.t} />
          </View>
          <View className="flex-1 p-6">
            <SignInFormBody form={form} methods={methods} isWide={true} />
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen maxWidth="narrow">
      <Card className="gap-4">
        <View className="gap-3">
          <SignInBrandMark size={26} />
          <Text variant="titleLarge" accessibilityRole="header">
            {form.t("auth.signIn.title")}
          </Text>
        </View>
        <SignInFormBody form={form} methods={methods} isWide={false} />
        <SignInFooter t={form.t} />
      </Card>
    </Screen>
  );
}
