import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import type { AuthClient } from "../auth/auth-port";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { uiShim } from "../documents/test-ui-shim";
import { parseAccountTab } from "./account-tab";

mock.module("expo-router", () => expoRouterStandIn());

const realUi = { ...(await import("../../ui")) };
const { AccountScreen } = await import("./account-screen");
const { default: AccountRoute } = await import("../../../app/account/[tab]");
const { default: WorkspaceAccountRoute } = await import("../../../app/w/[ws]/account");

const fakeAuth: AuthClient = {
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
};

const within = (node: ReactElement) => (
  <TestProviders>
    <SessionProvider origin="https://kvitbit.test">
      <ApiProvider token={null} origin="https://kvitbit.test">
        {node}
      </ApiProvider>
    </SessionProvider>
  </TestProviders>
);

describe("AccountScreen", () => {
  test("drops Back beside the wide workspace rail; phones and the standalone route keep it", () => {
    expect(backButtonsAt(390, <WorkspaceAccountRoute />, within)).toBe(1);
    expect(backButtonsAt(600, <WorkspaceAccountRoute />, within)).toBe(0);
    expect(backButtonsAt(1280, <WorkspaceAccountRoute />, within)).toBe(0);
    expect(backButtonsAt(390, <AccountRoute />, within)).toBe(1);
    expect(backButtonsAt(1280, <AccountRoute />, within)).toBe(1);
  });

  test("parseAccountTab falls back to profile", () => {
    expect(parseAccountTab("security")).toBe("security");
    expect(parseAccountTab("notifications")).toBe("notifications");
    expect(parseAccountTab("unknown")).toBe("profile");
  });

  test("renders profile, appearance, security, sessions, and danger tabs", () => {
    const profileText = allText(
      hostTree(
        <AccountScreen onTabChange={() => undefined} tab="profile" authClient={fakeAuth} />,
        within,
      ),
    );
    expect(profileText).toContain("Your name");
    expect(profileText).toContain("Change email");
    expect(profileText).toContain("Sign out");

    const appearanceText = allText(
      hostTree(
        <AccountScreen onTabChange={() => undefined} tab="appearance" authClient={fakeAuth} />,
        within,
      ),
    );
    expect(appearanceText).toContain("Mode");
    expect(appearanceText).toContain("Style");
    expect(appearanceText).toContain("Contrast");

    const securityText = allText(
      hostTree(
        <AccountScreen onTabChange={() => undefined} tab="security" authClient={fakeAuth} />,
        within,
      ),
    );
    expect(securityText).toContain("Passkeys");
    expect(securityText).toContain("Passkey name");
    expect(securityText).toContain("Change password");

    const sessionsText = allText(
      hostTree(
        <AccountScreen onTabChange={() => undefined} tab="sessions" authClient={fakeAuth} />,
        within,
      ),
    );
    expect(sessionsText).toContain("Active sessions");
    expect(sessionsText).toContain("Sign out other sessions");

    const dangerTree = hostTree(
      <AccountScreen onTabChange={() => undefined} tab="danger" authClient={fakeAuth} />,
      within,
    );
    expect(allText(dangerTree)).toContain("Delete my account");
    const delBtn = Option.getOrUndefined(
      Arr.findFirst(
        findAll(dangerTree, "Pressable"),
        (el) => el.props.testID === "delete-account-submit",
      ),
    );
    expect(delBtn?.props.disabled).toBe(true);
  });

  test("puts Add passkey in the Passkey name field's stretch row", () => {
    const tree = hostTree(
      <AccountScreen onTabChange={() => undefined} tab="security" authClient={fakeAuth} />,
      within,
    );
    const row = Option.getOrUndefined(
      Arr.findLast(
        findAll<{ className?: string }>(tree, "View"),
        (view) =>
          Str.includes("items-stretch")(view.props.className ?? "") &&
          Arr.some(findAll(view, "TextInput"), (el) => el.props.testID === "passkey-name-input"),
      ),
    );
    const buttons = findAll<{ testID?: string; accessibilityLabel?: string }>(row, "Pressable");
    expect(Arr.map(buttons, (el) => el.props.testID)).toEqual(["passkey-add-btn"]);
    expect(allText(buttons[0])).toBe("Add");
    expect(buttons[0]?.props.accessibilityLabel).toBe("Add passkey");
  });

  test("renders Sign out as a danger button on the profile and sessions tabs", () => {
    const signOutOn = (tab: "profile" | "sessions", testID: string) =>
      Option.getOrUndefined(
        Arr.findFirst(
          findAll<{ testID?: string; className?: string }>(
            hostTree(
              <AccountScreen onTabChange={() => undefined} tab={tab} authClient={fakeAuth} />,
              within,
            ),
            "Pressable",
          ),
          (el) => el.props.testID === testID,
        ),
      );
    for (const button of [
      signOutOn("profile", "account-sign-out"),
      signOutOn("sessions", "sessions-sign-out"),
    ]) {
      expect(allText(button)).toBe("Sign out");
      expect(button?.props.className).toContain("bg-error");
      expect(button?.props.className).not.toContain("border-outline");
    }
  });
});

describe("AccountScreen profile draft", () => {
  const root = clientRoot();
  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
  });
  afterAll(() => {
    mock.module("../../ui", () => realUi);
  });

  test("keeps the email draft across tabs and submits the trimmed address", async () => {
    const response = Promise.withResolvers<Awaited<ReturnType<AuthClient["changeEmail"]>>>();
    const changeEmail = mock<AuthClient["changeEmail"]>(() => response.promise);
    const auth = { ...fakeAuth, changeEmail };
    const profile = within(
      <AccountScreen onTabChange={() => undefined} tab="profile" authClient={auth} />,
    );
    const email = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="account-new-email"]');
    await root.render(profile);

    await act(() => {
      reactEventHandler(email(), "onChange")({ target: { value: "  new@example.com  " } });
    });
    await root.render(
      within(<AccountScreen onTabChange={() => undefined} tab="appearance" authClient={auth} />),
    );
    await root.render(profile);
    expect(email()?.value).toBe("  new@example.com  ");

    await act(() => {
      const submit = root.container().querySelector('[data-testid="account-change-email"]');
      reactEventHandler(submit, "onClick")();
    });

    expect(changeEmail).toHaveBeenCalledWith("new@example.com");
    expect(email()?.disabled).toBe(true);

    await act(async () => {
      response.resolve({ _tag: "Ok", value: undefined });
      await response.promise;
    });
    expect(email()?.value).toBe("");
    expect(email()?.disabled).toBe(false);
  });
});
