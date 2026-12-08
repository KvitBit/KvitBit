import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { act, type ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import type { AuthClient, AuthResult } from "../auth/auth-port";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { uiShim } from "../documents/test-ui-shim";
import { parseAccountTab } from "./account-tab";

mock.module("expo-router", () => expoRouterStandIn());

const realUi = { ...(await import("../../ui")) };
const { AccountScreen } = await import("./account-screen");
const { AccountFormsProbe } = await import("./account-forms.test-probe");

import type { useAccountForms } from "./account-forms";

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
    expect(securityText).toContain("Add passkey");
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

  test("keeps passkey rename open on failed blur flush and closes once saved", async () => {
    let renameResult: AuthResult<void> = { _tag: "Err", error: UiError.offline };
    const renamePasskey = mock<AuthClient["renamePasskey"]>(async () => renameResult);
    const auth: AuthClient = {
      ...fakeAuth,
      renamePasskey,
    };

    let forms: ReturnType<typeof useAccountForms> | undefined;
    const current = () => {
      if (forms === undefined) throw new Error("forms not rendered");
      return forms;
    };

    await root.render(
      within(
        <AccountFormsProbe
          auth={auth}
          sink={(v) => {
            forms = v;
          }}
        />,
      ),
    );

    await act(() => {
      current().passkeys.startRename({
        id: "pk-1",
        name: "Laptop",
        deviceType: "multiDevice",
        backedUp: true,
        createdAt: "2026-11-01T00:00:00Z",
      });
    });
    expect(current().passkeys.renamingId).toBe("pk-1");

    await act(() => {
      current().passkeys.setRenameText("Work Laptop");
      current().passkeys.finishRename();
    });
    await waitForRender({ check: () => renamePasskey.mock.calls.length === 1, attempts: 50 });
    await waitForRender({
      check: () => current().passkeys.renameAutosave.state.status._tag === "Failed",
      attempts: 50,
    });
    // Stays open on failure so Retry is visible.
    expect(current().passkeys.renamingId).toBe("pk-1");

    renameResult = { _tag: "Ok", value: undefined };
    await act(() => {
      current().passkeys.renameAutosave.retry();
    });
    await waitForRender({
      check: () => current().passkeys.renameAutosave.state.status._tag === "Saved",
      attempts: 50,
    });

    // Once saved, finishRename closes immediately.
    await act(() => {
      current().passkeys.finishRename();
    });
    expect(current().passkeys.renamingId).toBeNull();
  });
});
