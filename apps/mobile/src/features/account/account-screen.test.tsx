import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Unauthorized } from "@kvitbit/api-contract";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { Href } from "expo-router";
import { act, type ReactElement, type ReactNode } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { type Session, SessionContext } from "../../session/session-context";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import type { Overlay } from "../../ui/overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import type { AuthClient, AuthResult, SessionView } from "../auth/auth-port";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { uiShim } from "../documents/test-ui-shim";
import { ACCOUNT_MENU_TABS, ACCOUNT_TABS, parseAccountTab } from "./account-tab";

let localSearchParams: Record<string, string | string[] | undefined> = {};
const navigated: Href[] = [];
const pushed: Href[] = [];
const replaced: string[] = [];
mock.module("expo-router", () => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    useLocalSearchParams: () => localSearchParams,
    router: {
      ...standIn.router,
      setParams: (params: { tab: string }) => {
        localSearchParams = params;
      },
      navigate: (href: Href) => {
        navigated.push(href);
      },
      push: (href: Href) => {
        pushed.push(href);
      },
      replace: (href: string) => {
        replaced.push(href);
      },
    },
  };
});

const realUi = { ...(await import("../../ui")) };
const { AccountIndexScreen, AccountScreen } = await import("./account-screen");
const { DeleteAccountSection } = await import("./account-danger");
const { default: AccountRoute } = await import("../../../app/account/[tab]");
const { default: WorkspaceAccountIndexRoute } = await import("../../../app/w/[ws]/account/index");
const { default: WorkspaceAccountTabRoute } = await import("../../../app/w/[ws]/account/[tab]");
const { AccountSessions } = await import("./account-sessions");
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

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

const within = (node: ReactElement, overlay: Overlay = recordedOverlay()) => (
  <TestProviders overlay={overlay}>
    <SessionProvider origin="https://kvitbit.test">
      <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
        <ApiProvider token={null} origin="https://kvitbit.test">
          {node}
        </ApiProvider>
      </WorkspaceProvider>
    </SessionProvider>
  </TestProviders>
);

const signedInSession: Session = {
  state: {
    status: "signed-in",
    user: { id: "user-1", email: "filip@example.com", name: "Filip", emailVerified: true },
    token: "tok",
  },
  origin: "https://kvitbit.test",
  auth: async () => ({ status: 200, ok: true, body: null, token: null }),
  signedIn: async () => true,
  refresh: async () => undefined,
  clear: async () => undefined,
};

const withinSignedIn = (node: ReactElement, overlay: Overlay = recordedOverlay()) => (
  <TestProviders overlay={overlay}>
    <SessionContext.Provider value={signedInSession}>
      <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
        <ApiProvider token="tok" origin="https://kvitbit.test">
          {node}
        </ApiProvider>
      </WorkspaceProvider>
    </SessionContext.Provider>
  </TestProviders>
);

describe("AccountScreen", () => {
  test("index drops Back beside the wide workspace rail; leaf account screens always keep Back", () => {
    localSearchParams = {};
    expect(backButtonsAt(390, <WorkspaceAccountIndexRoute />, within)).toBe(1);
    expect(backButtonsAt(600, <WorkspaceAccountIndexRoute />, within)).toBe(0);
    expect(backButtonsAt(1280, <WorkspaceAccountIndexRoute />, within)).toBe(0);
    expect(backButtonsAt(390, <WorkspaceAccountTabRoute />, within)).toBe(1);
    expect(backButtonsAt(600, <WorkspaceAccountTabRoute />, within)).toBe(1);
    expect(backButtonsAt(1280, <WorkspaceAccountTabRoute />, within)).toBe(1);
    expect(backButtonsAt(390, <AccountRoute />, within)).toBe(1);
    expect(backButtonsAt(1280, <AccountRoute />, within)).toBe(1);
  });

  test("legacy ?tab= query on WorkspaceAccountIndexRoute renders that sub-screen with Back", () => {
    localSearchParams = { tab: "security" };
    const tree = hostTree(<WorkspaceAccountIndexRoute />, within);
    const header = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ accessibilityRole?: string }>(tree, "Text"),
        (el) => el.props.accessibilityRole === "header",
      ),
    );
    expect(allText(header)).toBe("Security");
    expect(backButtonsAt(1280, <WorkspaceAccountIndexRoute />, within)).toBe(1);
    localSearchParams = {};
  });

  test("AccountIndexScreen lists all account screens with email subtitle and header Sign out", () => {
    navigated.length = 0;
    pushed.length = 0;
    const tree = hostTree(
      <AccountIndexScreen ws={workspace.slug} authClient={fakeAuth} />,
      withinSignedIn,
    );
    const text = allText(tree);
    for (const label of [
      "Profile",
      "filip@example.com",
      "Appearance",
      "Security",
      "Active sessions",
      "Notifications",
    ]) {
      expect(text).toContain(label);
    }
    expect(text).not.toContain("Delete account");
    const rows = findAll<{
      testID?: string;
      accessibilityLabel?: string;
      onPress?: () => void;
    }>(tree, "Pressable");
    const signOut = Option.getOrUndefined(
      Arr.findFirst(rows, (r) => r.props.testID === "account-sign-out"),
    );
    expect(signOut?.props.accessibilityLabel).toBe("Sign out");
    for (const tab of ACCOUNT_MENU_TABS) {
      const row = Option.getOrUndefined(
        Arr.findFirst(rows, (r) => r.props.testID === `account-nav-${tab}`),
      );
      expect(row).toBeDefined();
      row?.props.onPress?.();
    }
    expect(navigated).toEqual(
      Arr.map(ACCOUNT_MENU_TABS, (tab) => ({
        pathname: "/w/[ws]/account/[tab]",
        params: { ws: "acme", tab },
      })),
    );
    expect(pushed).toEqual([]);
  });

  test("shows each tab's title in the AppBar header", () => {
    const expectedTitles = {
      profile: "Profile",
      appearance: "Appearance",
      security: "Security",
      sessions: "Active sessions",
      notifications: "Notifications",
      danger: "Delete account",
    } as const;
    for (const tab of ACCOUNT_TABS) {
      const tree = hostTree(<AccountScreen tab={tab} authClient={fakeAuth} />, within);
      const header = Option.getOrUndefined(
        Arr.findFirst(
          findAll<{ accessibilityRole?: string }>(tree, "Text"),
          (el) => el.props.accessibilityRole === "header",
        ),
      );
      expect(allText(header)).toBe(expectedTitles[tab]);
    }
  });

  test("switches sections in place and preserves a single matching heading", () => {
    const tree = hostTree(<AccountScreen tab="profile" authClient={fakeAuth} />, within);
    const tabs = findAll<{
      testID?: string;
      accessibilityState?: { selected?: boolean };
      onPress: () => void;
    }>(tree, "Pressable");
    for (const tab of ACCOUNT_MENU_TABS) {
      const button = Option.getOrUndefined(
        Arr.findFirst(tabs, (node) => node.props.testID === `account-tab-${tab}`),
      );
      expect(button?.props.accessibilityState?.selected).toBe(tab === "profile");
      button?.props.onPress();
      expect(localSearchParams).toEqual({ tab });
    }
    localSearchParams = {};
    expect(
      Arr.filter(
        findAll<{ accessibilityRole?: string }>(tree, "Text"),
        (node) => node.props.accessibilityRole === "header" && allText(node) === "Profile",
      ),
    ).toHaveLength(1);
  });

  test("parseAccountTab falls back to profile", () => {
    expect(parseAccountTab("security")).toBe("security");
    expect(parseAccountTab("notifications")).toBe("notifications");
    expect(parseAccountTab("unknown")).toBe("profile");
  });

  test("renders profile, appearance, security, sessions, and danger screens with a tab switcher", () => {
    const profileText = allText(
      hostTree(<AccountScreen tab="profile" authClient={fakeAuth} />, within),
    );
    expect(profileText).toContain("Your name");
    expect(profileText).toContain("Change email");
    expect(profileText).toContain("Active sessions");
    expect(profileText).not.toContain("Delete account");

    const appearanceText = allText(
      hostTree(<AccountScreen tab="appearance" authClient={fakeAuth} />, within),
    );
    expect(appearanceText).toContain("Mode");
    expect(appearanceText).toContain("Style");
    expect(appearanceText).toContain("Contrast");
    expect(appearanceText).toContain("Active sessions");
    expect(appearanceText).not.toContain("Delete account");

    const securityText = allText(
      hostTree(<AccountScreen tab="security" authClient={fakeAuth} />, within),
    );
    expect(securityText).toContain("Passkeys");
    expect(securityText).toContain("Passkey name");
    expect(securityText).toContain("Change password");

    const sessionsText = allText(
      hostTree(<AccountScreen tab="sessions" authClient={fakeAuth} />, within),
    );
    expect(sessionsText).toContain("Active sessions");
    expect(sessionsText).toContain("Sign out other sessions");

    const dangerTree = hostTree(<AccountScreen tab="danger" authClient={fakeAuth} />, within);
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
    const tree = hostTree(<AccountScreen tab="security" authClient={fakeAuth} />, within);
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

  test("puts Sign out in the header as an icon button on every tab", () => {
    for (const tab of ACCOUNT_TABS) {
      const pressables = findAll<{ testID?: string; accessibilityLabel?: string }>(
        hostTree(<AccountScreen tab={tab} authClient={fakeAuth} />, within),
        "Pressable",
      );
      const signOuts = Arr.filter(
        pressables,
        (el) => el.props.accessibilityLabel === "Sign out" || allText(el) === "Sign out",
      );
      expect(Arr.map(signOuts, (el) => el.props.testID)).toEqual(["account-sign-out"]);
      expect(allText(signOuts[0])).toBe("");
    }
  });
});

const FIREFOX_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:160.0) Gecko/20100101 Firefox/160.0";

const sessionView = (overrides: Partial<SessionView> & Pick<SessionView, "id">): SessionView => ({
  current: false,
  userAgent: null,
  ipAddress: null,
  createdAt: "2026-11-01T08:00:00.000Z",
  updatedAt: "2026-11-01T08:00:00.000Z",
  expiresAt: "2026-12-31T08:00:00.000Z",
  ...overrides,
});

interface NodeProps {
  readonly testID?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
  readonly onPress?: () => void;
}

const sessionsTree = (
  sessions: ReadonlyArray<SessionView> | null,
  onRevoke: (id: string) => void = () => undefined,
) => hostTree(<AccountSessions sessions={sessions} busy={false} onRevoke={onRevoke} />, within);

const sessionRows = (tree: ReactNode) =>
  Arr.filter(findAll<NodeProps>(tree, "View"), (el) =>
    Str.startsWith("session-row-")(el.props.testID ?? ""),
  );

const pressableIn = (tree: ReactNode, testID: string) =>
  Option.getOrUndefined(
    Arr.findFirst(findAll<NodeProps>(tree, "Pressable"), (el) => el.props.testID === testID),
  );

describe("AccountSessions", () => {
  test("lists this device first with readable names and an inline Sign out on other rows", () => {
    const onRevoke = mock((_id: string) => undefined);
    const tree = sessionsTree(
      [
        sessionView({
          id: "fx",
          userAgent: FIREFOX_MAC,
          ipAddress: "203.0.113.7",
          updatedAt: "2026-12-01T10:00:00.000Z",
        }),
        sessionView({
          id: "app",
          current: true,
          userAgent: "okhttp/4.9.2",
          ipAddress: "198.51.100.4",
          updatedAt: "2026-12-03T09:00:00.000Z",
        }),
        sessionView({ id: "blank", userAgent: "", updatedAt: "2026-11-20T10:00:00.000Z" }),
      ],
      onRevoke,
    );
    const rows = sessionRows(tree);
    expect(Arr.map(rows, (row) => row.props.testID)).toEqual([
      "session-row-app",
      "session-row-fx",
      "session-row-blank",
    ]);
    const [app, firefox, blank] = rows;

    const appText = allText(app);
    for (const part of ["Kvitbit app", "Android", "198.51.100.4", "This device"]) {
      expect(appText).toContain(part);
    }
    expect(appText).not.toContain("okhttp");
    expect(pressableIn(app, "session-revoke-app")).toBeUndefined();

    const firefoxText = allText(firefox);
    for (const part of ["Firefox", "macOS", "203.0.113.7", "Last active 1 Dec 2026"]) {
      expect(firefoxText).toContain(part);
    }
    expect(firefoxText).not.toContain("Mozilla");
    expect(allText(blank)).toContain("Unknown device");

    // The button sits in the row's trailing action slot, not on a line of its own below it.
    const actionSlot = Option.getOrUndefined(
      Arr.findFirst(findAll<NodeProps>(firefox, "View"), (el) => el.props.className === "shrink-0"),
    );
    const revoke = pressableIn(actionSlot, "session-revoke-fx");
    expect(allText(revoke)).toBe("Sign out");
    expect(revoke?.props.className).toContain("border-outline");
    expect(revoke?.props.disabled).toBe(false);
    revoke?.props.onPress?.();
    expect(onRevoke).toHaveBeenCalledWith("fx");

    expect(Arr.map(rows, (row) => Str.includes("border-b")(row.props.className ?? ""))).toEqual([
      true,
      true,
      false,
    ]);
    expect(pressableIn(tree, "sessions-revoke-others")?.props.disabled).toBe(false);
  });

  test("disables Sign out other sessions when this device is the only session", () => {
    const tree = sessionsTree([
      sessionView({ id: "app", current: true, userAgent: "okhttp/4.9.2" }),
    ]);
    expect(sessionRows(tree)).toHaveLength(1);
    expect(pressableIn(tree, "sessions-revoke-others")?.props.disabled).toBe(true);
  });

  test("shows a list skeleton while sessions load", () => {
    const tree = sessionsTree(null);
    expect(sessionRows(tree)).toHaveLength(0);
    expect(
      Arr.some(
        findAll<NodeProps>(tree, "View"),
        (el) =>
          el.props.accessibilityRole === "progressbar" &&
          el.props.accessibilityLabel === "Loading…",
      ),
    ).toBe(true);
    expect(pressableIn(tree, "sessions-revoke-others")?.props.disabled).toBe(true);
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

  const addPasskeyWith = async (result: Awaited<ReturnType<AuthClient["passkeyAdd"]>>) => {
    const passkeyAdd = mock<AuthClient["passkeyAdd"]>(async () => result);
    await root.render(
      within(<AccountScreen tab="security" authClient={{ ...fakeAuth, passkeyAdd }} />),
    );
    await act(async () => {
      const add = root.container().querySelector('[data-testid="passkey-add-btn"]');
      reactEventHandler(add, "onClick")();
      await Promise.resolve();
    });
    return { passkeyAdd, text: root.container().textContent ?? "" };
  };

  test("a cancelled passkey prompt shows no error banner", async () => {
    const { passkeyAdd, text } = await addPasskeyWith({ _tag: "Cancelled" });
    expect(passkeyAdd).toHaveBeenCalledWith("Passkey");
    expect(text).not.toContain("Some fields need your attention.");
    expect(text).not.toContain("The passkey could not be used");
  });

  test("a failed passkey prompt shows the passkey copy, not the generic field error", async () => {
    const { passkeyAdd, text } = await addPasskeyWith({
      _tag: "Err",
      error: { _tag: "Invalid", issues: [{ path: [], code: "auth.passkey_failed" }] },
    });
    expect(passkeyAdd).toHaveBeenCalledWith("Passkey");
    expect(text).toContain(
      "The passkey could not be used. Try again or use another sign-in method.",
    );
    expect(text).not.toContain("Some fields need your attention.");
  });

  test("keeps the email draft across tabs and submits the trimmed address", async () => {
    const response = Promise.withResolvers<Awaited<ReturnType<AuthClient["changeEmail"]>>>();
    const changeEmail = mock<AuthClient["changeEmail"]>(() => response.promise);
    const auth = { ...fakeAuth, changeEmail };
    const profile = within(<AccountScreen tab="profile" authClient={auth} />);
    const email = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="account-new-email"]');
    await root.render(profile);

    await act(() => {
      reactEventHandler(email(), "onChange")({ target: { value: "  new@example.com  " } });
    });
    await root.render(within(<AccountScreen tab="appearance" authClient={auth} />));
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

  describe("header Sign out", () => {
    beforeEach(() => {
      replaced.length = 0;
    });

    const pressSignOut = async (answer: boolean) => {
      const overlay = recordedOverlay();
      overlay.answer = answer;
      const confirm = spyOn(overlay, "confirm");
      const signOut = mock<AuthClient["signOut"]>(fakeAuth.signOut);
      await root.render(
        within(<AccountScreen tab="sessions" authClient={{ ...fakeAuth, signOut }} />, overlay),
      );
      await act(async () => {
        const button = root.container().querySelector('[data-testid="account-sign-out"]');
        reactEventHandler(button, "onClick")();
        await Effect.runPromise(eventually(() => confirm.mock.calls.length > 0));
      });
      return { confirm, signOut };
    };

    test("asks for a destructive confirmation, then signs out and returns to sign-in", async () => {
      const { confirm, signOut } = await pressSignOut(true);
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Sign out", confirmLabel: "Sign out", destructive: true }),
      );
      await act(() => Effect.runPromise(eventually(() => replaced.length > 0)));
      expect(signOut).toHaveBeenCalledTimes(1);
      expect(replaced).toEqual(["/sign-in"]);
      const button = root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="account-sign-out"]');
      expect(button?.disabled).toBe(false);
    });

    test("does nothing when the confirmation is cancelled", async () => {
      const { confirm, signOut } = await pressSignOut(false);
      expect(confirm).toHaveBeenCalledTimes(1);
      await act(() => Effect.runPromise(Effect.sleep(5)));
      expect(signOut).not.toHaveBeenCalled();
      expect(replaced).toEqual([]);
      const button = root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="account-sign-out"]');
      expect(button?.disabled).toBe(false);
    });
  });

  test("shows a Sign in re-auth action when a sensitive action returns reauthentication_required", async () => {
    pushed.length = 0;
    const { text } = await addPasskeyWith({
      _tag: "Err",
      error: Unauthorized.make({ reason: "reauthentication_required" }),
    });
    expect(text).toContain("For your security, please sign in again.");
    const signInButton = Arr.findFirst(
      Array.from(root.container().querySelectorAll("button")),
      (btn) => btn.textContent === "Sign in",
    );
    expect(Option.isSome(signInButton)).toBe(true);
    const button = Option.getOrThrow(signInButton);
    await act(() => {
      reactEventHandler(button, "onClick")();
    });
    expect(pushed).toEqual(["/sign-in?returnTo=%2Faccount%2Fsecurity"]);
  });

  test("replaces sessions loading skeletons with a Retry action when loading sessions fails", async () => {
    let calls = 0;
    const sessions = mock<AuthClient["sessions"]>(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({ _tag: "Err", error: UiError.unexpected(500, null) });
      }
      return Promise.resolve({
        _tag: "Ok",
        value: [
          {
            id: "tok-1",
            current: true,
            userAgent: "Firefox",
            ipAddress: "127.0.0.1",
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
            expiresAt: "2026-12-25T00:00:00Z",
          },
        ],
      });
    });
    await root.render(
      within(
        <AccountScreen
          key="sessions-retry"
          tab="sessions"
          authClient={{ ...fakeAuth, sessions }}
        />,
      ),
    );
    await waitForRender({
      check: () =>
        Str.includes("Something went wrong on our side.")(root.container().textContent ?? ""),
      attempts: 50,
    });
    expect(root.container().querySelector('[aria-label="Loading…"]')).toBeNull();
    const retryButton = Arr.findFirst(
      Array.from(root.container().querySelectorAll("button")),
      (btn) => btn.textContent === "Try again",
    );
    expect(Option.isSome(retryButton)).toBe(true);
    const retry = Option.getOrThrow(retryButton);
    await act(async () => {
      reactEventHandler(retry, "onClick")();
      await Promise.resolve();
    });
    await waitForRender({
      check: () => root.container().querySelector('[data-testid="session-row-tok-1"]') !== null,
      attempts: 50,
    });
  });

  test("replaces passkey loading skeletons with a Retry action and clears the error banner on recovery", async () => {
    let calls = 0;
    const passkeys = mock<AuthClient["passkeys"]>(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({ _tag: "Err", error: UiError.unexpected(500, null) });
      }
      return Promise.resolve({
        _tag: "Ok",
        value: [
          {
            id: "pk-1",
            name: "YubiKey",
            deviceType: "singleDevice",
            backedUp: false,
            createdAt: "2026-12-01T00:00:00Z",
          },
        ],
      });
    });
    await root.render(
      within(
        <AccountScreen
          key="passkeys-retry"
          tab="security"
          authClient={{ ...fakeAuth, passkeys }}
        />,
      ),
    );
    await waitForRender({
      check: () =>
        Str.includes("Something went wrong on our side.")(root.container().textContent ?? ""),
      attempts: 50,
    });
    expect(root.container().querySelector('[role="progressbar"]')).toBeNull();
    const retryButton = Arr.findFirst(
      Array.from(root.container().querySelectorAll("button")),
      (btn) => btn.textContent === "Try again",
    );
    expect(Option.isSome(retryButton)).toBe(true);
    const retry = Option.getOrThrow(retryButton);
    await act(async () => {
      reactEventHandler(retry, "onClick")();
      await Promise.resolve();
    });
    await waitForRender({
      check: () => Str.includes("YubiKey")(root.container().textContent ?? ""),
      attempts: 50,
    });
    expect(root.container().textContent).not.toContain("Something went wrong on our side.");
  });

  test("DeleteAccountSection shows a Sign in re-auth action using its returnTo destination", async () => {
    pushed.length = 0;
    const deleteAccount = mock<AuthClient["deleteAccount"]>(() =>
      Promise.resolve({
        _tag: "Err",
        error: Unauthorized.make({ reason: "reauthentication_required" }),
      }),
    );
    await root.render(
      withinSignedIn(
        <DeleteAccountSection
          authClient={{ ...fakeAuth, deleteAccount }}
          returnTo="/w/acme/settings/danger-zone"
        />,
      ),
    );
    await act(() => {
      const input = root.container().querySelector('[data-testid="delete-account-phrase"]');
      reactEventHandler(input, "onChange")({ target: { value: "filip@example.com" } });
    });
    await act(async () => {
      const submit = root.container().querySelector('[data-testid="delete-account-submit"]');
      reactEventHandler(submit, "onClick")();
      await Promise.resolve();
    });
    await waitForRender({
      check: () =>
        Str.includes("For your security, please sign in again.")(
          root.container().textContent ?? "",
        ),
      attempts: 50,
    });
    const signInButton = Arr.findFirst(
      Array.from(root.container().querySelectorAll("button")),
      (btn) => btn.textContent === "Sign in",
    );
    expect(Option.isSome(signInButton)).toBe(true);
    const button = Option.getOrThrow(signInButton);
    await act(() => {
      reactEventHandler(button, "onClick")();
    });
    expect(pushed).toEqual(["/sign-in?returnTo=%2Fw%2Facme%2Fsettings%2Fdanger-zone"]);
  });
});
