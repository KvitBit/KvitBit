import { describeError, type UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import { KeyRound, Mail } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { safeReturnTo } from "../../navigation/return-to";
import { navigate } from "../../navigation/routes";
import { Banner, Button, Card, Screen, SegmentedChoice, Text, TextField } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import { checkEmailHref } from "./auth-links";
import type { AuthClient } from "./auth-port";
import { BotProofWidget } from "./bot-proof-widget";
import { GoogleSignInButton } from "./google-sign-in-button";
import { useAuthClient } from "./use-auth-client";
import { type BotProofHandle, useBotProof } from "./use-bot-proof";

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

export function SignInScreen(props: SignInScreenProps) {
  const {
    t,
    emailVerified,
    errorBanner,
    magicSent,
    mode,
    onModeChange,
    email,
    setEmail,
    password,
    setPassword,
    busy,
    activeBot,
    onSubmit,
    handlePasskey,
    returnTo,
    setBusy,
    setErrorBanner,
  } = useSignInForm(props);

  return (
    <Screen title={t("auth.signIn.title")} maxWidth="narrow">
      {emailVerified === true ? <Banner tone="info" text={t("auth.link.verified")} /> : null}
      {errorBanner === null ? null : <Banner tone="error" text={errorBanner} />}
      {magicSent ? (
        <Banner tone="info" text={t("auth.checkEmail.body", { email: Str.trim(email) })} />
      ) : null}

      <GoogleSignInButton
        mode="signin"
        returnTo={returnTo}
        busy={busy}
        setBusy={setBusy}
        setErrorBanner={setErrorBanner}
      />

      <Card>
        <SegmentedChoice<SignInMode>
          value={mode}
          onChange={onModeChange}
          choices={[
            { value: "password", label: t("auth.signIn.methodPassword") },
            { value: "magic_link", label: t("auth.signIn.methodMagicLink") },
          ]}
        />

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

        {mode === "password" ? (
          <Button
            kind="text"
            label={t("auth.signIn.forgotPassword")}
            onPress={() => navigate({ _tag: "ResetPassword" })}
            testID="sign-in-forgot"
          />
        ) : null}
      </Card>

      <View className="items-center">
        <Text variant="bodySmall" color="onSurfaceVariant">
          {t("auth.signIn.or")}
        </Text>
      </View>

      <Button
        kind="tonal"
        icon={KeyRound}
        label={t("auth.signIn.withPasskey")}
        onPress={() => {
          handlePasskey();
        }}
        busy={busy}
        testID="sign-in-passkey"
      />

      <View className="flex-row items-center justify-center gap-1">
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("auth.signIn.noAccount")}
        </Text>
        <Button
          kind="text"
          label={t("common.action.signUp")}
          onPress={() => navigate({ _tag: "SignUp" })}
          testID="sign-in-to-signup"
        />
      </View>
    </Screen>
  );
}
