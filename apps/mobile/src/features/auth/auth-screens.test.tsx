import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { ReactElement } from "react";
import { makeI18n } from "../../i18n/i18n-context";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext, type SessionState } from "../../session/session-context";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { TestWindowDimensions } from "../../testing/window-dimensions";
import { parseErrorKind } from "./auth-links";
import type { AuthClient } from "./auth-port";

const replacements: string[] = [];
mock.module("expo-router", () => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    router: {
      ...standIn.router,
      replace: (href: string) => {
        replacements.push(href);
      },
    },
  };
});

const { default: PasskeySetupRoute } = await import("../../../app/passkey-setup");
const { AuthMethods } = await import("./auth-methods");
const { AuthLinkScreen } = await import("./auth-link-screen");
const { BotProofWidget } = await import("./bot-proof-widget");
const { CheckEmailScreen } = await import("./check-email-screen");
const { ErrorScreen } = await import("./error-screen");
const { ResetPasswordScreen } = await import("./reset-password-screen");
const { SignInScreen, safeReturnTo } = await import("./sign-in-screen");
const { buildSignUpMethods } = await import("./auth-method-helpers");
const { SignUpScreen } = await import("./sign-up-screen");

const fakeAuthClient = (overrides: Partial<AuthClient> = {}): AuthClient => ({
  signUpEmail: async () => ({ _tag: "Ok", value: null }),
  signInEmail: async () => ({ _tag: "Cancelled" }),
  sendMagicLink: async () => ({ _tag: "Ok", value: undefined }),
  verifyLink: async () => ({ _tag: "Cancelled" }),
  resendVerification: async () => ({ _tag: "Ok", value: undefined }),
  requestPasswordReset: async () => ({ _tag: "Ok", value: undefined }),
  resetPassword: async () => ({ _tag: "Ok", value: undefined }),
  changePassword: async () => ({ _tag: "Ok", value: undefined }),
  changeEmail: async () => ({ _tag: "Ok", value: undefined }),
  updateUser: async () => ({ _tag: "Ok", value: undefined }),
  passkeySignIn: async () => ({ _tag: "Cancelled" }),
  passkeyAdd: async () => ({ _tag: "Cancelled" }),
  passkeys: async () => ({ _tag: "Ok", value: [] }),
  renamePasskey: async () => ({ _tag: "Ok", value: undefined }),
  removePasskey: async () => ({ _tag: "Ok", value: undefined }),
  sessions: async () => ({ _tag: "Ok", value: [] }),
  revokeSession: async () => ({ _tag: "Ok", value: undefined }),
  signOut: async () => ({ _tag: "Ok", value: undefined }),
  deleteAccount: async () => ({ _tag: "Ok", value: undefined }),
  ...overrides,
});

const withProviders =
  (overlay = recordedOverlay()) =>
  (node: ReactElement) => (
    <TestProviders overlay={overlay}>
      <SessionProvider origin="https://kvitbit.test">{node}</SessionProvider>
    </TestProviders>
  );

describe("auth screens", () => {
  test("safeReturnTo allows relative in-app paths and rejects external/protocol-relative URLs", () => {
    expect(safeReturnTo("/w/acme/documents")).toBe("/w/acme/documents");
    expect(safeReturnTo("/app/w/acme/documents/123?tab=payments#receipt")).toBe(
      "/w/acme/documents/123?tab=payments#receipt",
    );
    expect(safeReturnTo("/app//evil.example")).toBeNull();
    expect(safeReturnTo("/%5c/evil.example")).toBeNull();
    expect(safeReturnTo("/w/../w/evil")).toBeNull();
    expect(safeReturnTo("//evil.example")).toBeNull();
    expect(safeReturnTo("https://evil.example")).toBeNull();
    expect(safeReturnTo("")).toBeNull();
    expect(safeReturnTo(undefined)).toBeNull();
  });

  test("BotProofWidget hides until revealed, shows progress bar without subtitle, and always shows retry on failure", () => {
    const none = hostTree(
      <BotProofWidget state={{ _tag: "NotRequired" }} onRetry={() => undefined} />,
      withProviders(),
    );
    expect(allText(none)).toBe("");

    const hiddenSolving = hostTree(
      <BotProofWidget
        state={{ _tag: "Solving", progress: 0.42 }}
        visible={false}
        onRetry={() => undefined}
      />,
      withProviders(),
    );
    expect(allText(hiddenSolving)).toBe("");

    const solving = hostTree(
      <BotProofWidget
        state={{ _tag: "Solving", progress: 0.42 }}
        visible
        onRetry={() => undefined}
      />,
      withProviders(),
    );
    expect(allText(solving)).toContain("42 %");
    expect(allText(solving)).not.toContain("no puzzle");
    const fill = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; style?: { width?: string } }>(solving, "View"),
        (v) => v.props.testID === "bot-proof-progress-fill",
      ),
    );
    expect(fill?.props.style?.width).toBe("42%");

    let retried = false;
    const failed = hostTree(
      <BotProofWidget
        state={{ _tag: "Failed", error: { _tag: "Offline" } }}
        visible={false}
        onRetry={() => {
          retried = true;
        }}
      />,
      withProviders(),
    );
    expect(allText(failed)).toContain("Try again");
    const retryBtn = findAll<{ onPress?: () => void }>(failed, "Pressable")[0];
    retryBtn?.props.onPress?.();
    expect(retried).toBe(true);
  });

  test("SignInScreen renders mobile brand header above centered password form and auth methods", () => {
    const tree = hostTree(<SignInScreen authClient={fakeAuthClient()} />, withProviders());
    const text = allText(tree);
    expect(text).toContain("Kvitbit");
    expect(text).toContain("Passkey");
    expect(text).toContain("Email link");
    expect(text).not.toContain("Sign in with a password");
    expect(text).not.toContain("Email me a sign-in link");
    expect(text).toContain("Forgot password?");

    const views = findAll<{ testID?: string; className?: string }>(tree, "View");
    const brandHeader = Option.getOrThrow(
      Arr.findFirst(views, (el) => el.props.testID === "sign-in-mobile-brand"),
    );
    const formCenter = Option.getOrThrow(
      Arr.findFirst(views, (el) => el.props.testID === "sign-in-form-center"),
    );
    expect(allText(brandHeader)).toContain("Kvitbit");
    expect(findAll(brandHeader, "Svg").length).toBe(1);
    expect(formCenter.props.className).toContain("grow");
    expect(formCenter.props.className).toContain("justify-center");
    expect(allText(formCenter)).toContain("Sign in");
    expect(allText(formCenter)).not.toContain("Sign in to Kvitbit");
    expect(Arr.some(views, (el) => el.props.testID === "brand-pattern-kb-t4-screen")).toBe(true);

    const scrollView = findAll<{ contentContainerClassName?: string }>(tree, "ScrollView")[0];
    expect(scrollView?.props.contentContainerClassName).toContain("grow");

    const pressables = findAll<{ testID?: string }>(tree, "Pressable");
    expect(Arr.some(pressables, (el) => el.props.testID === "sign-in-passkey")).toBe(true);
    expect(Arr.some(pressables, (el) => el.props.testID === "sign-in-method-magic-link")).toBe(
      true,
    );
  });

  test("SignInScreen centers split shell vertically on wide screens", () => {
    const tree = hostTree(<SignInScreen authClient={fakeAuthClient()} />, (node) => (
      <TestWindowDimensions.Provider value={{ width: 800, height: 1000, scale: 2, fontScale: 1 }}>
        {withProviders()(node)}
      </TestWindowDimensions.Provider>
    ));
    expect(allText(tree)).toContain("Sign in to Kvitbit");
    const views = findAll<{ testID?: string }>(tree, "View");
    expect(Arr.some(views, (el) => el.props.testID === "sign-in-split-shell")).toBe(true);
    expect(Arr.some(views, (el) => el.props.testID === "brand-pattern-kb-t4-rail")).toBe(true);
    const scrollView = findAll<{ contentContainerClassName?: string }>(tree, "ScrollView")[0];
    expect(scrollView?.props.contentContainerClassName).toContain("grow");
    expect(scrollView?.props.contentContainerClassName).toContain("justify-center");
  });

  test("AuthMethods renders stacked large on compact and 2-up large on wide with grey compact row", () => {
    const items = [
      {
        id: "google",
        label: "Continue with Google",
        shortLabel: "Google",
        size: "large" as const,
        icon: null,
        onPress: () => undefined,
        testID: "google-sign-in",
      },
      {
        id: "passkey",
        label: "Passkey",
        size: "large" as const,
        icon: null,
        onPress: () => undefined,
        testID: "sign-in-passkey",
      },
      {
        id: "github",
        label: "Continue with GitHub",
        size: "compact" as const,
        icon: null,
        onPress: () => undefined,
        testID: "oauth-sign-in-github",
      },
      {
        id: "gitlab",
        label: "Continue with GitLab",
        size: "compact" as const,
        icon: null,
        onPress: () => undefined,
        testID: "oauth-sign-in-gitlab",
      },
      {
        id: "magic_link",
        label: "Email link",
        size: "compact" as const,
        icon: null,
        onPress: () => undefined,
        testID: "sign-in-method-magic-link",
      },
    ];
    const compactTree = hostTree(
      <AuthMethods items={items} dividerLabel="or" isWide={false} />,
      withProviders(),
    );
    expect(allText(compactTree)).toContain("Continue with Google");
    expect(allText(compactTree)).toContain("Passkey");
    expect(allText(compactTree)).not.toContain("Continue with GitHub");

    const wideTree = hostTree(
      <AuthMethods items={items} dividerLabel="or" isWide={true} />,
      withProviders(),
    );
    expect(allText(wideTree)).toContain("Google");
    expect(allText(wideTree)).not.toContain("Continue with Google");
    const compactRow = Arr.findFirst(
      findAll<{ testID?: string }>(wideTree, "View"),
      (el) => el.props.testID === "auth-methods-compact",
    );
    expect(Option.isSome(compactRow)).toBe(true);
  });

  test("SignUpScreen reuses login shell and unified auth methods without language or method tabs", () => {
    const tree = hostTree(<SignUpScreen authClient={fakeAuthClient()} />, withProviders());
    const text = allText(tree);
    expect(text).toContain("Create your account");
    expect(text).toContain("Passkey");
    expect(text).toContain("Already have an account?");
    expect(text).not.toContain("Use a password");
    expect(text).not.toContain("Use a passkey");
    expect(text).not.toContain("Language");
    expect(text).not.toContain("Čeština");
    const pressables = findAll<{ testID?: string }>(tree, "Pressable");
    expect(Arr.some(pressables, (el) => el.props.testID === "sign-up-method-passkey")).toBe(true);
    expect(Arr.some(pressables, (el) => el.props.testID === "sign-up-to-signin")).toBe(true);
  });

  test("SignUpScreen renders invitation note, locks email, and hides passkey toggle when invited", () => {
    const tree = hostTree(
      <SignUpScreen
        invitation="inv-123"
        lockedEmail="invited@kvitbit.cz"
        authClient={fakeAuthClient()}
      />,
      withProviders(),
    );
    const text = allText(tree);
    expect(text).toContain("Create your account");
    expect(text).toContain("You will join the workspace you were invited to.");
    const emailInput = Option.getOrUndefined(
      Arr.findFirst(findAll(tree, "TextInput"), (el) => el.props.testID === "sign-up-email"),
    );
    expect(emailInput?.props.value).toBe("invited@kvitbit.cz");
    expect(emailInput?.props.editable).toBe(false);
    const pressables = findAll<{ testID?: string }>(tree, "Pressable");
    expect(Arr.some(pressables, (el) => el.props.testID === "sign-up-method-passkey")).toBe(false);
  });

  test("buildSignUpMethods scales OAuth and passkey toggle into 2 large plus compact row on overflow", () => {
    const { t, local } = makeI18n("en", () => undefined);
    const selected: string[] = [];
    const modes: string[] = [];

    const openOverflow = buildSignUpMethods({
      t,
      local,
      method: "password",
      invited: false,
      busy: false,
      oauthDisabled: false,
      providers: ["github", "google", "gitlab"],
      onSelectOAuth: (p) => selected.push(p),
      onChangeMethod: (m) => modes.push(m),
    });
    expect(Arr.map(openOverflow, (item) => `${item.id}:${item.size}`)).toEqual([
      "google:large",
      "passkey:large",
      "github:compact",
      "gitlab:compact",
    ]);
    openOverflow[0]?.onPress();
    openOverflow[1]?.onPress();
    expect(selected).toEqual(["google"]);
    expect(modes).toEqual(["passkey"]);

    const passkeyMode = buildSignUpMethods({
      t,
      local,
      method: "passkey",
      invited: false,
      busy: false,
      oauthDisabled: true,
      providers: ["google"],
      onSelectOAuth: () => undefined,
      onChangeMethod: (m) => modes.push(m),
    });
    expect(Arr.map(passkeyMode, (item) => `${item.id}:${item.size}`)).toEqual([
      "password:large",
      "google:large",
    ]);
    expect(passkeyMode[1]?.disabled).toBe(true);
    passkeyMode[0]?.onPress();
    expect(modes).toEqual(["passkey", "password"]);

    const invitedOverflow = buildSignUpMethods({
      t,
      local,
      method: "password",
      invited: true,
      busy: false,
      oauthDisabled: false,
      providers: ["github", "google", "gitlab", "chatgpt"],
      onSelectOAuth: () => undefined,
      onChangeMethod: () => undefined,
    });
    expect(Arr.map(invitedOverflow, (item) => `${item.id}:${item.size}`)).toEqual([
      "google:large",
      "github:large",
      "gitlab:compact",
      "chatgpt:compact",
    ]);
  });

  test("CheckEmailScreen displays address and triggers resend when cooldown is 0", async () => {
    const overlay = recordedOverlay();
    let resentTo = "";
    const tree = hostTree(
      <CheckEmailScreen
        email="jana@kvitbit.cz"
        initialCooldown={0}
        authClient={fakeAuthClient({
          resendVerification: (email) => {
            resentTo = email;
            return Promise.resolve({ _tag: "Ok", value: undefined });
          },
        })}
      />,
      withProviders(overlay),
    );
    expect(allText(tree)).toContain("jana@kvitbit.cz");
    const resendBtn = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; disabled?: boolean; onPress?: () => Promise<void> }>(
          tree,
          "Pressable",
        ),
        (el) => el.props.testID === "check-email-resend",
      ),
    );
    expect(resendBtn?.props.disabled).toBe(false);
    await resendBtn?.props.onPress?.();
    expect(resentTo).toBe("jana@kvitbit.cz");
  });

  test("ResetPasswordScreen renders request mode without token and confirm mode with token", () => {
    const reqTree = hostTree(
      <ResetPasswordScreen authClient={fakeAuthClient()} />,
      withProviders(),
    );
    expect(allText(reqTree)).toContain("Send reset link");

    const confirmTree = hostTree(
      <ResetPasswordScreen token="tok-abc" authClient={fakeAuthClient()} />,
      withProviders(),
    );
    expect(allText(confirmTree)).toContain("Set new password");
  });

  const withSessionState = (state: SessionState) => {
    const origin = "https://kvitbit.test";
    const session = {
      state,
      origin,
      auth: makeAuthFetch(origin, () => null),
      signedIn: async () => true,
      refresh: async () => undefined,
      clear: async () => undefined,
    };
    return (node: ReactElement) => (
      <TestProviders>
        <SessionContext.Provider value={session}>{node}</SessionContext.Provider>
      </TestProviders>
    );
  };

  test("signed-in users can skip passkey setup and recover to the dashboard", () => {
    const within = withSessionState({
      status: "signed-in",
      token: null,
      user: { id: "test", name: "Test", email: "test@example.test", emailVerified: true },
    });
    const setup = hostTree(<PasskeySetupRoute />, within);
    expect(allText(setup)).toContain("Skip for now");
    const buttons = findAll<{ onPress?: () => void }>(setup, "Pressable");
    Arr.last(buttons).pipe(Option.getOrThrow).props.onPress?.();
    expect(replacements.at(-1)).toBe("/");
    expect(allText(hostTree(<ErrorScreen kind="not_found" />, within))).toContain(
      "Go to Dashboard",
    );
  });

  test("invalid and missing links offer sign-in to visitors", () => {
    for (const kind of ["invalid_link", "not_found"]) {
      const tree = hostTree(
        <ErrorScreen kind={parseErrorKind(kind)} />,
        withSessionState({ status: "signed-out" }),
      );
      expect(allText(tree)).toContain(kind === "invalid_link" ? "Invalid link" : "Page not found");
      expect(allText(tree)).toContain("Sign in");
      findAll<{ onPress?: () => void }>(tree, "Pressable")[0]?.props.onPress?.();
      expect(replacements.at(-1)).toBe("/sign-in");
    }
  });

  test("ErrorScreen renders offline and server errors with requestId", () => {
    expect(parseErrorKind("offline")).toBe("offline");
    expect(parseErrorKind("weird")).toBe("not_found");

    const serverTree = hostTree(<ErrorScreen kind="server" requestId="req-42" />, withProviders());
    expect(allText(serverTree)).toContain("Something went wrong");
    expect(allText(serverTree)).toContain("req-42");

    const offlineTree = hostTree(<ErrorScreen kind="offline" />, withProviders());
    expect(allText(offlineTree)).toContain("You are offline");
  });
});

describe("verification link continuation", () => {
  const root = clientRoot();

  test("a verified link without a session offers sign-in with the original destination", async () => {
    replacements.length = 0;
    const auth = fakeAuthClient({
      verifyLink: async () => ({ _tag: "Ok", value: null }),
    });
    await root.render(
      withProviders()(
        <AuthLinkScreen
          kind="verify"
          token="test-verification"
          returnTo="/invite/inv1"
          authClient={auth}
        />,
      ),
    );
    expect(replacements).toEqual(["/sign-in?verified=1&returnTo=%2Finvite%2Finv1"]);
  });
});
